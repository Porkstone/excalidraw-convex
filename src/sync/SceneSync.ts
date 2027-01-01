import {
  CaptureUpdateAction,
  isInvisiblySmallElement,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";
import type { OrderedExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import type { ConvexReactClient } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";

export type DrawingAccess = { drawingId: Id<"drawings">; shareKey?: string };
export type SaveStatus = "saved" | "saving" | "error";
type Changes = FunctionReturnType<typeof api.elements.changes>;
type SharedAppState = Changes["appState"];
type RemoteElements = Parameters<typeof reconcileElements>[1];

const PUSH_INTERVAL_MS = 150;
const RETRY_MS = 3000;
// Server limits are 500 elements and 16 MiB per call.
const MAX_PUSH_ELEMENTS = 300;
const MAX_PUSH_CHARS = 2_000_000;
// Beyond this, the live subscription moves on to a newer cursor.
const MAX_LIVE_ELEMENTS = 100;
const MAX_LIVE_CHARS = 200_000;

/** Two copies of an element with the same key are identical. */
const keyOf = (e: { version: number; versionNonce: number }) =>
  `${e.version}:${e.versionNonce}`;

const sharedAppState = (s: AppState): SharedAppState => ({
  viewBackgroundColor: s.viewBackgroundColor,
  gridModeEnabled: s.gridModeEnabled,
  gridSize: s.gridSize,
  gridStep: s.gridStep,
});

const parse = (elements: string[]) =>
  restoreElements(
    elements.map((e) => JSON.parse(e)),
    null,
  );

/**
 * Keeps one open Excalidraw editor in sync with its drawing in Convex.
 *
 * Call `load` for the initial scene, `attach` once the editor is up, and
 * `onChange` from the editor's own `onChange`.
 */
export class SceneSync {
  /** For each element, the version the server is known to have. */
  private synced = new Map<string, string>();
  private cursor = 0;
  private prunedRev: number | undefined;
  private editor: ExcalidrawImperativeAPI | null = null;
  private elements: readonly OrderedExcalidrawElement[] = [];
  private localAppState: SharedAppState | null = null;
  private syncedAppState = "";
  private remoteAppState = "";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pushing = false;
  private unsubscribe: (() => void) | undefined;

  constructor(
    private convex: ConvexReactClient,
    private access: DrawingAccess,
    private canEdit: boolean,
    private on: {
      status: (status: SaveStatus) => void;
      /** This tab was away for too long to catch up: start over. */
      reset: () => void;
      tooLarge: () => void;
    },
  ) {}

  async load() {
    const elements: string[] = [];
    let page: Changes;
    do {
      page = await this.convex.query(api.elements.changes, this.position());
      if (page.reset) {
        elements.length = 0;
        this.prunedRev = undefined;
        this.cursor = 0;
        continue;
      }
      elements.push(...page.elements);
      this.cursor = page.cursor;
      this.prunedRev = page.prunedRev;
    } while (page.hasMore);
    // An element edited while loading shows up twice; the later one is newer.
    const latest = new Map(
      elements.map((json) => [JSON.parse(json).id as string, json]),
    );
    const restored = parse([...latest.values()]);
    for (const e of restored) this.synced.set(e.id, keyOf(e));
    this.remoteAppState = JSON.stringify(page.appState);
    return {
      // Draws in the right order: elements arrive in order of modification.
      elements: reconcileElements(
        [],
        restored as unknown as RemoteElements,
        {} as AppState,
      ),
      appState: page.appState,
    };
  }

  attach(editor: ExcalidrawImperativeAPI) {
    this.editor = editor;
    this.subscribe();
    window.addEventListener("beforeunload", this.onBeforeUnload);
  }

  /** Stops syncing, after sending off what is still unsaved. */
  dispose() {
    clearTimeout(this.timer);
    this.unsubscribe?.();
    window.removeEventListener("beforeunload", this.onBeforeUnload);
    if (this.editor !== null) {
      for (let batch; (batch = this.takeUnsynced()).length > 0; ) {
        for (const e of batch) this.synced.set(e.id, e.key);
        void this.push(batch).catch(console.error);
      }
    }
    this.editor = null;
  }

  onChange(elements: readonly OrderedExcalidrawElement[], appState: AppState) {
    this.elements = elements;
    this.localAppState = sharedAppState(appState);
    // The first call reports the scene just loaded.
    this.syncedAppState ||= JSON.stringify(this.localAppState);
    if (this.canEdit && this.isDirty()) this.schedule(PUSH_INTERVAL_MS);
  }

  private position() {
    return { ...this.access, since: this.cursor, prunedRev: this.prunedRev };
  }

  private subscribe() {
    const previous = this.unsubscribe;
    const watch = this.convex.watchQuery(api.elements.changes, this.position());
    const receive = () => {
      let changes: Changes | undefined;
      try {
        changes = watch.localQueryResult();
      } catch {
        // Access was lost. The drawing's own query tells the user.
        return;
      }
      if (changes === undefined || this.editor === null) return;
      if (changes.reset) {
        this.on.reset();
        return;
      }
      this.receive(changes);
      const chars = changes.elements.reduce((n, e) => n + e.length, 0);
      if (
        changes.hasMore ||
        changes.elements.length > MAX_LIVE_ELEMENTS ||
        chars > MAX_LIVE_CHARS
      ) {
        this.cursor = changes.cursor;
        this.subscribe();
      }
    };
    this.unsubscribe = watch.onUpdate(receive);
    previous?.();
    receive();
  }

  private receive(changes: Changes) {
    const editor = this.editor!;
    const local =
      editor.getSceneElementsIncludingDeleted() as OrderedExcalidrawElement[];
    const localKeys = new Map(local.map((e) => [e.id, keyOf(e)]));
    const unseen = parse(changes.elements).filter(
      (e) => this.synced.get(e.id) !== keyOf(e),
    );
    // Before updateScene, so that its onChange doesn't push them back.
    for (const e of unseen) this.synced.set(e.id, keyOf(e));
    // Our own pushes come back too. They must not replace the objects in the
    // editor, even by equal ones: Excalidraw holds on to an object it is still
    // working on, such as an image being loaded, and changes it in place.
    const news = unseen.filter((e) => localKeys.get(e.id) !== keyOf(e));
    if (news.length > 0) {
      editor.updateScene({
        elements: reconcileElements(
          local,
          news as unknown as RemoteElements,
          editor.getAppState(),
        ),
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }

    const remote = JSON.stringify(changes.appState);
    if (remote !== this.remoteAppState && !this.isAppStateDirty()) {
      this.remoteAppState = remote;
      const merged = {
        ...sharedAppState(editor.getAppState()),
        ...changes.appState,
      };
      this.syncedAppState = JSON.stringify(merged);
      editor.updateScene({
        appState: merged as Pick<AppState, keyof SharedAppState>,
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
  }

  private isAppStateDirty() {
    return (
      this.localAppState !== null &&
      JSON.stringify(this.localAppState) !== this.syncedAppState
    );
  }

  private isUnsynced = (e: OrderedExcalidrawElement) => {
    const synced = this.synced.get(e.id);
    if (synced === keyOf(e)) return false;
    // Nobody needs to know about elements that came and went unseen.
    return (
      synced !== undefined || !(e.isDeleted || isInvisiblySmallElement(e))
    );
  };

  private isDirty() {
    return this.isAppStateDirty() || this.elements.some(this.isUnsynced);
  }

  private takeUnsynced() {
    const batch: { id: string; key: string; json: string }[] = [];
    let chars = 0;
    for (const e of this.elements) {
      if (batch.length >= MAX_PUSH_ELEMENTS || chars >= MAX_PUSH_CHARS) break;
      if (!this.isUnsynced(e)) continue;
      const json = JSON.stringify(e);
      chars += json.length;
      batch.push({ id: e.id, key: keyOf(e), json });
    }
    return this.canEdit ? batch : [];
  }

  private async push(batch: { json: string }[]) {
    const { tooLarge } = await this.convex.mutation(api.elements.push, {
      ...this.access,
      elements: batch.map((e) => e.json),
    });
    if (tooLarge.length > 0) this.on.tooLarge();
  }

  private schedule(delay: number) {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delay);
  }

  private async flush() {
    // One at a time. The one under way schedules the next when it's done.
    if (this.pushing) return;
    this.pushing = true;
    this.on.status("saving");
    let delay = PUSH_INTERVAL_MS;
    try {
      const batch = this.takeUnsynced();
      if (batch.length > 0) {
        await this.push(batch);
        for (const e of batch) this.synced.set(e.id, e.key);
      }
      if (this.isAppStateDirty()) {
        const appState = this.localAppState!;
        await this.convex.mutation(api.elements.setAppState, {
          ...this.access,
          appState,
        });
        this.syncedAppState = JSON.stringify(appState);
      }
      this.on.status(this.isDirty() ? "saving" : "saved");
    } catch (error) {
      console.error("Saving failed, trying again", error);
      this.on.status("error");
      delay = RETRY_MS;
    } finally {
      this.pushing = false;
    }
    if (this.editor !== null && this.isDirty()) this.schedule(delay);
  }

  private onBeforeUnload = (event: BeforeUnloadEvent) => {
    if (!this.canEdit || !(this.pushing || this.isDirty())) return;
    void this.flush();
    event.preventDefault();
  };
}
