import { useEffect, useRef, useState } from "react";
import { useConvex, useMutation, useQuery } from "convex/react";
import { useSender } from "@convex-dev/batched-replay/react";
import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type {
  AppState,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import { api } from "../convex/_generated/api";
import { Collaborators, useHeartbeat } from "./Collaborators";
import { ImageSync } from "./sync/ImageSync";
import { SceneSync } from "./sync/SceneSync";
import type { DrawingAccess, SaveStatus } from "./sync/SceneSync";

const REJECTIONS: Record<string, string> = {
  TOO_LARGE: "An image is over 4 MB and was not saved",
  UNSUPPORTED_TYPE: "An image has an unsupported format and was not saved",
  TOO_MANY_FILES: "This drawing has too many images; the last was not saved",
};

type Props = {
  access: DrawingAccess;
  canEdit: boolean;
  cursorRoom: string;
  guestName: string;
  onStatus: (status: SaveStatus) => void;
};

/** Loads the scene, then shows it in an editor that stays in sync. */
export default function Editor(props: Props) {
  const convex = useConvex();
  const { access, canEdit, onStatus } = props;
  const { drawingId, shareKey } = access;
  const [generation, setGeneration] = useState(0);
  const [loaded, setLoaded] = useState<{
    scene: SceneSync;
    images: ImageSync;
    initialData: ExcalidrawInitialDataState;
  } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const editor = useRef<ExcalidrawImperativeAPI | null>(null);

  useEffect(() => {
    let cancelled = false;
    const access = { drawingId, shareKey };
    const toast = (message: string) => editor.current?.setToast({ message });
    const scene = new SceneSync(convex, access, canEdit, {
      status: onStatus,
      reset: () => setGeneration((g) => g + 1),
      tooLarge: () => toast("An element is too large and was not saved"),
    });
    const images = new ImageSync(convex, access, (reason) =>
      toast(REJECTIONS[reason] ?? reason),
    );
    scene.load().then(
      (initialData) => {
        if (!cancelled) {
          setLoaded({
            scene,
            images,
            initialData: { ...initialData, scrollToContent: true },
          });
        }
      },
      (e) => !cancelled && setError(e),
    );
    return () => {
      cancelled = true;
      scene.dispose();
      images.dispose();
      setLoaded(null);
    };
  }, [convex, drawingId, shareKey, canEdit, onStatus, generation]);

  if (error !== null)
    return <p className="notice">Could not load the drawing.</p>;
  if (loaded === null) return <p className="notice">Loading…</p>;
  return (
    <LoadedEditor
      key={generation}
      {...props}
      {...loaded}
      onEditor={(api) => (editor.current = api)}
    />
  );
}

function LoadedEditor({
  access,
  canEdit,
  cursorRoom,
  guestName,
  scene,
  images,
  initialData,
  onEditor,
}: Props & {
  scene: SceneSync;
  images: ImageSync;
  initialData: ExcalidrawInitialDataState;
  onEditor: (editor: ExcalidrawImperativeAPI) => void;
}) {
  const [editor, setEditor] = useState<ExcalidrawImperativeAPI | null>(null);
  const [sessionId] = useState(() => crypto.randomUUID());
  const selfId = useHeartbeat(access, sessionId, guestName);

  useEffect(() => {
    if (editor === null) return;
    onEditor(editor);
    scene.attach(editor);
    // For the end-to-end tests.
    if (import.meta.env.DEV || import.meta.env.VITE_E2E) {
      Object.assign(window, { excalidraw: editor });
    }
  }, [editor, scene]);

  const remoteFiles = useQuery(api.files.list, access);
  useEffect(() => {
    if (editor !== null && remoteFiles !== undefined) {
      images.downloadNew(remoteFiles, editor);
      if (canEdit) {
        images.uploadNew(editor.getSceneElements(), editor.getFiles());
      }
    }
  }, [editor, images, remoteFiles, canEdit]);

  const sendCursor = useSender(api.cursors.append, {
    room: cursorRoom,
    stream: sessionId,
    onError: () => {},
  });

  const select = useMutation(api.presence.select);
  const selection = useRef("");
  const shareSelection = (appState: AppState) => {
    const ids = Object.keys(appState.selectedElementIds).sort();
    if (selfId === null || ids.join() === selection.current) return;
    selection.current = ids.join();
    select({
      drawingId: access.drawingId,
      sessionId,
      selectedElementIds: ids,
    }).catch(() => {
      // Most likely too many at once. Send it with the next change.
      selection.current = "";
    });
  };

  return (
    <>
      <Excalidraw
        initialData={initialData}
        excalidrawAPI={setEditor}
        isCollaborating
        // It fills the page, so its shortcuts should work without a click first.
        handleKeyboardGlobally
        autoFocus
        viewModeEnabled={!canEdit}
        onChange={(elements, appState, files) => {
          scene.onChange(elements, appState);
          shareSelection(appState);
          // Not before knowing which images are already there.
          if (canEdit && remoteFiles !== undefined) {
            images.uploadNew(elements, files);
          }
        }}
        onPointerUpdate={({ pointer, button }) => {
          if (selfId === null) return;
          sendCursor({
            x: Math.round(pointer.x),
            y: Math.round(pointer.y),
            tool: pointer.tool,
            button,
          });
        }}
      />
      {editor !== null && selfId !== null && (
        <Collaborators
          access={access}
          cursorRoom={cursorRoom}
          sessionId={sessionId}
          selfId={selfId}
          editor={editor}
        />
      )}
    </>
  );
}
