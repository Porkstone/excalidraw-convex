import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { drawingArgs, fail, requireEdit, requireView } from "./access";
import { takeWithin } from "./bounded";
import { callerKey, limit } from "./limits";
import { sharedAppStateFields } from "./schema";

// A Convex document is limited to 1 MiB, and the other fields need some room.
const MAX_ELEMENT_BYTES = 1_000_000;
const MAX_ELEMENTS_PER_PUSH = 500;
const MAX_PAGE_ELEMENTS = 1000;
const TOUCH_INTERVAL_MS = 30_000;

async function getScene(
  ctx: QueryCtx | MutationCtx,
  drawingId: Id<"drawings">,
): Promise<Doc<"scenes">> {
  const scene = await ctx.db
    .query("scenes")
    .withIndex("by_drawingId", (q) => q.eq("drawingId", drawingId))
    .unique();
  if (scene === null) throw new Error(`Drawing ${drawingId} has no scene`);
  return scene;
}

async function touch(ctx: MutationCtx, drawing: Doc<"drawings">) {
  const now = Date.now();
  if (now - drawing.updatedAt > TOUCH_INTERVAL_MS) {
    await ctx.db.patch("drawings", drawing._id, { updatedAt: now });
  }
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/** Reads the fields the server needs out of an element's JSON. */
function parseElement(data: string) {
  let element: unknown;
  try {
    element = JSON.parse(data);
  } catch {
    fail("INVALID_ARGUMENT", "An element is not valid JSON");
  }
  const { id, version, versionNonce, isDeleted } = (element ?? {}) as Record<
    string,
    unknown
  >;
  if (
    typeof id !== "string" ||
    id === "" ||
    id.length > 200 ||
    !Number.isSafeInteger(version) ||
    !Number.isSafeInteger(versionNonce)
  ) {
    fail("INVALID_ARGUMENT", "An element has no valid id or version");
  }
  return {
    elementId: id,
    version: version as number,
    versionNonce: versionNonce as number,
    isDeleted: isDeleted === true,
  };
}

/**
 * Everything that changed after position `since` in the drawing's change log.
 *
 * To load a drawing, call it with `since: 0` and keep going from the returned
 * `cursor` until `hasMore` is false. To follow a drawing, stay subscribed from
 * the last cursor. The subscription's result accumulates, so move on to a newer
 * cursor every now and then to keep updates small.
 *
 * Pass back the `prunedRev` of the first page. It lets the server notice that
 * deletions the client hasn't seen were garbage collected in the meantime, in
 * which case it answers `reset: true` and the client must load from 0 again.
 */
export const changes = query({
  args: {
    ...drawingArgs,
    since: v.number(),
    prunedRev: v.optional(v.number()),
  },
  returns: v.object({
    reset: v.boolean(),
    elements: v.array(v.string()),
    cursor: v.number(),
    hasMore: v.boolean(),
    prunedRev: v.number(),
    appState: v.object(sharedAppStateFields),
  }),
  handler: async (ctx, args) => {
    await requireView(ctx, args);
    const scene = await getScene(ctx, args.drawingId);
    const basis = args.prunedRev ?? scene.prunedRev;
    if (scene.prunedRev > basis && args.since < scene.prunedRev) {
      return {
        reset: true,
        elements: [],
        cursor: 0,
        hasMore: true,
        prunedRev: scene.prunedRev,
        appState: scene.appState,
      };
    }
    const { docs, hasMore } = await takeWithin(
      ctx.db
        .query("elements")
        .withIndex("by_drawingId_and_rev", (q) =>
          q.eq("drawingId", args.drawingId).gt("rev", args.since),
        ),
      MAX_PAGE_ELEMENTS,
    );
    return {
      reset: false,
      elements: docs.map((d) => d.data),
      cursor: docs.at(-1)?.rev ?? args.since,
      hasMore,
      prunedRev: basis,
      appState: scene.appState,
    };
  },
});

/**
 * Stores new versions of elements, each given as its JSON.
 *
 * Conflicts are settled by the same rule as Excalidraw's `reconcileElements`:
 * the higher `version` wins, and for equal versions the lower `versionNonce`.
 * Server and clients therefore converge whatever order pushes arrive in, and
 * repeating a push is harmless. Deletions are ordinary versions with
 * `isDeleted: true`.
 */
export const push = mutation({
  args: { ...drawingArgs, elements: v.array(v.string()) },
  returns: v.object({
    // Ids of elements too large to store. Everything else was handled.
    tooLarge: v.array(v.string()),
  }),
  handler: async (ctx, args) => {
    const { drawing, userId } = await requireEdit(ctx, args);
    const caller = await callerKey(ctx, userId);
    await limit(ctx, "push", caller);
    if (args.elements.length > MAX_ELEMENTS_PER_PUSH) {
      fail(
        "INVALID_ARGUMENT",
        `Push at most ${MAX_ELEMENTS_PER_PUSH} elements at a time`,
      );
    }
    const scene = await getScene(ctx, args.drawingId);
    const tooLarge: string[] = [];
    const now = Date.now();
    let rev = scene.rev;
    let addedBytes = 0;

    for (const data of args.elements) {
      const incoming = parseElement(data);
      const bytes = byteLength(data);
      if (bytes > MAX_ELEMENT_BYTES) {
        tooLarge.push(incoming.elementId);
        continue;
      }
      const stored = await ctx.db
        .query("elements")
        .withIndex("by_drawingId_and_elementId", (q) =>
          q.eq("drawingId", args.drawingId).eq("elementId", incoming.elementId),
        )
        .unique();
      if (stored === null) {
        await ctx.db.insert("elements", {
          drawingId: args.drawingId,
          ...incoming,
          data,
          rev: ++rev,
          updatedAt: now,
        });
        addedBytes += bytes;
      } else if (
        incoming.version > stored.version ||
        (incoming.version === stored.version &&
          incoming.versionNonce < stored.versionNonce)
      ) {
        await ctx.db.patch("elements", stored._id, {
          ...incoming,
          data,
          rev: ++rev,
          updatedAt: now,
        });
        addedBytes += Math.max(0, bytes - byteLength(stored.data));
      }
    }
    await limit(ctx, "storedBytes", caller, addedBytes);

    if (rev !== scene.rev) {
      await ctx.db.patch("scenes", scene._id, { rev });
      await touch(ctx, drawing);
    }
    return { tooLarge };
  },
});

/** Updates the shared canvas settings. Fields left out keep their value. */
export const setAppState = mutation({
  args: { ...drawingArgs, appState: v.object(sharedAppStateFields) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { drawing, userId } = await requireEdit(ctx, args);
    await limit(ctx, "push", await callerKey(ctx, userId));
    if ((args.appState.viewBackgroundColor?.length ?? 0) > 100) {
      fail("INVALID_ARGUMENT", "Invalid background color");
    }
    const scene = await getScene(ctx, args.drawingId);
    await ctx.db.patch("scenes", scene._id, {
      appState: { ...scene.appState, ...args.appState },
    });
    await touch(ctx, drawing);
    return null;
  },
});
