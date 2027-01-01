import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalMutation } from "./_generated/server";
import { takeWithin } from "./bounded";

const DAY_MS = 24 * 60 * 60 * 1000;
const TRASH_RETENTION_MS = 30 * DAY_MS;
const TOMBSTONE_RETENTION_MS = 7 * DAY_MS;
const BATCH = 200;

/** Deletes what belonged to a drawing whose own document is already gone. */
export const deleteDrawingData = internalMutation({
  args: { drawingId: v.id("drawings") },
  returns: v.null(),
  handler: async (ctx, { drawingId }) => {
    const elements = await takeWithin(
      ctx.db
        .query("elements")
        .withIndex("by_drawingId_and_rev", (q) => q.eq("drawingId", drawingId)),
      BATCH,
    );
    for (const doc of elements.docs) await ctx.db.delete("elements", doc._id);

    const files = await ctx.db
      .query("files")
      .withIndex("by_drawingId_and_fileId", (q) => q.eq("drawingId", drawingId))
      .take(BATCH);
    for (const file of files) {
      await ctx.storage.delete(file.storageId);
      await ctx.db.delete("files", file._id);
    }

    const presence = await ctx.db
      .query("presence")
      .withIndex("by_drawingId_and_sessionId", (q) =>
        q.eq("drawingId", drawingId),
      )
      .take(BATCH);
    for (const row of presence) await ctx.db.delete("presence", row._id);

    if (
      elements.hasMore ||
      files.length === BATCH ||
      presence.length === BATCH
    ) {
      await ctx.scheduler.runAfter(0, internal.maintenance.deleteDrawingData, {
        drawingId,
      });
      return null;
    }
    const scene = await ctx.db
      .query("scenes")
      .withIndex("by_drawingId", (q) => q.eq("drawingId", drawingId))
      .unique();
    if (scene !== null) await ctx.db.delete("scenes", scene._id);
    return null;
  },
});

export const purgeTrash = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const expired = await ctx.db
      .query("drawings")
      .withIndex("by_trashedAt", (q) =>
        q.gt("trashedAt", 0).lt("trashedAt", Date.now() - TRASH_RETENTION_MS),
      )
      .take(BATCH);
    for (const drawing of expired) {
      await ctx.db.delete("drawings", drawing._id);
      await ctx.scheduler.runAfter(0, internal.maintenance.deleteDrawingData, {
        drawingId: drawing._id,
      });
    }
    if (expired.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.maintenance.purgeTrash, {});
    }
    return null;
  },
});

/** Forgets elements that were deleted a week ago. See `elements.changes`. */
export const pruneTombstones = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const { docs, hasMore } = await takeWithin(
      ctx.db
        .query("elements")
        .withIndex("by_isDeleted_and_updatedAt", (q) =>
          q
            .eq("isDeleted", true)
            .lt("updatedAt", Date.now() - TOMBSTONE_RETENTION_MS),
        ),
      BATCH,
    );
    const prunedRevs = new Map<Id<"drawings">, number>();
    for (const doc of docs) {
      await ctx.db.delete("elements", doc._id);
      prunedRevs.set(
        doc.drawingId,
        Math.max(prunedRevs.get(doc.drawingId) ?? 0, doc.rev),
      );
    }
    for (const [drawingId, rev] of prunedRevs) {
      const scene = await ctx.db
        .query("scenes")
        .withIndex("by_drawingId", (q) => q.eq("drawingId", drawingId))
        .unique();
      if (scene !== null && rev > scene.prunedRev) {
        await ctx.db.patch("scenes", scene._id, { prunedRev: rev });
      }
    }
    if (hasMore) {
      await ctx.scheduler.runAfter(0, internal.maintenance.pruneTombstones, {});
    }
    return null;
  },
});

/**
 * Removes uploads that were never passed to `files.save`. Each upload is looked
 * at on the days it is between one and three days old, rather than scanning all
 * of storage every time.
 */
export const removeOrphanedUploads = internalMutation({
  args: { after: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const uploads = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q
          .gt("_creationTime", args.after ?? now - 3 * DAY_MS)
          .lt("_creationTime", now - DAY_MS),
      )
      .take(BATCH);
    for (const upload of uploads) {
      const file = await ctx.db
        .query("files")
        .withIndex("by_storageId", (q) => q.eq("storageId", upload._id))
        .first();
      if (file === null) await ctx.storage.delete(upload._id);
    }
    if (uploads.length === BATCH) {
      await ctx.scheduler.runAfter(
        0,
        internal.maintenance.removeOrphanedUploads,
        { after: uploads[BATCH - 1]._creationTime },
      );
    }
    return null;
  },
});
