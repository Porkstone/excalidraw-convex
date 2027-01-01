import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const vLinkAccess = v.union(
  v.literal("none"),
  v.literal("view"),
  v.literal("edit"),
);

/** The parts of Excalidraw's AppState that belong to the drawing, not the viewer. */
export const sharedAppStateFields = {
  viewBackgroundColor: v.optional(v.string()),
  gridModeEnabled: v.optional(v.boolean()),
  gridSize: v.optional(v.number()),
  gridStep: v.optional(v.number()),
};

export default defineSchema({
  // Usernames and credentials live in the Convex Auth components.
  users: defineTable({}),

  drawings: defineTable({
    ownerId: v.id("users"),
    title: v.string(),
    linkAccess: vLinkAccess,
    // Secret carried by share links. Replaced whenever link access is revoked.
    shareKey: v.string(),
    // Name of the room that cursors are exchanged in (see `cursors.ts`). Known
    // only to people with access, and replaced together with `shareKey`.
    cursorRoom: v.string(),
    // Coarse: bumped at most every 30s while drawing, so that dashboards are
    // not invalidated by every stroke.
    updatedAt: v.number(),
    trashedAt: v.optional(v.number()),
  })
    .index("by_ownerId_and_trashedAt_and_updatedAt", [
      "ownerId",
      "trashedAt",
      "updatedAt",
    ])
    .index("by_trashedAt", ["trashedAt"])
    .index("by_cursorRoom", ["cursorRoom"]),

  // One per drawing. Separate from `drawings` because it changes on every push.
  scenes: defineTable({
    drawingId: v.id("drawings"),
    // Increases by one for every stored element write.
    rev: v.number(),
    // Highest `rev` of any tombstone that has been garbage collected.
    prunedRev: v.number(),
    appState: v.object(sharedAppStateFields),
  }).index("by_drawingId", ["drawingId"]),

  elements: defineTable({
    drawingId: v.id("drawings"),
    elementId: v.string(),
    version: v.number(),
    versionNonce: v.number(),
    isDeleted: v.boolean(),
    // Position in the drawing's change log (see `scenes.rev`).
    rev: v.number(),
    // The element as JSON. Not a Convex object, because freehand strokes can
    // exceed Convex's 8192-item array limit and `customData` can hold any key.
    data: v.string(),
    updatedAt: v.number(),
  })
    .index("by_drawingId_and_elementId", ["drawingId", "elementId"])
    .index("by_drawingId_and_rev", ["drawingId", "rev"])
    .index("by_isDeleted_and_updatedAt", ["isDeleted", "updatedAt"]),

  // Images. `fileId` is Excalidraw's content hash.
  files: defineTable({
    drawingId: v.id("drawings"),
    fileId: v.string(),
    storageId: v.id("_storage"),
    mimeType: v.string(),
    size: v.number(),
  })
    .index("by_drawingId_and_fileId", ["drawingId", "fileId"])
    .index("by_storageId", ["storageId"]),

  // Who has the drawing open: one row per tab. Cursors are in `cursors.ts`.
  presence: defineTable({
    drawingId: v.id("drawings"),
    // Chosen by the client and never sent to other clients: knowing it is what
    // lets a tab update its own row.
    sessionId: v.string(),
    name: v.string(),
    selectedElementIds: v.array(v.string()),
    lastSeenAt: v.number(),
  })
    .index("by_drawingId_and_sessionId", ["drawingId", "sessionId"])
    .index("by_drawingId_and_lastSeenAt", ["drawingId", "lastSeenAt"]),
});
