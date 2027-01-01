import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { drawingArgs, fail, requireEdit, requireView } from "./access";
import { callerKey, checkLimit, limit } from "./limits";

// Excalidraw's own limit for images.
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_FILES_PER_DRAWING = 500;
const ALLOWED_MIME_TYPES = new Set([
  "image/svg+xml",
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/x-icon",
  "image/avif",
  "image/jfif",
]);

/**
 * Step 1 of adding an image: POST the bytes to the returned URL with their
 * Content-Type, then pass the `storageId` from the response to `save`. Uploads
 * that are never saved are removed by a cron.
 */
export const generateUploadUrl = mutation({
  args: drawingArgs,
  returns: v.string(),
  handler: async (ctx, args) => {
    const { userId } = await requireEdit(ctx, args);
    const caller = await callerKey(ctx, userId);
    await limit(ctx, "upload", caller);
    // Say so before the upload, not after.
    await checkLimit(ctx, "storedBytes", caller, MAX_FILE_BYTES);
    return await ctx.storage.generateUploadUrl();
  },
});

/** Step 2. Saving a `fileId` the drawing already has is a no-op. */
export const save = mutation({
  args: {
    ...drawingArgs,
    fileId: v.string(),
    storageId: v.id("_storage"),
  },
  // Rejections are returned, not thrown: throwing would undo the clean-up.
  returns: v.union(
    v.object({ ok: v.literal(true) }),
    v.object({
      ok: v.literal(false),
      reason: v.union(
        v.literal("TOO_LARGE"),
        v.literal("UNSUPPORTED_TYPE"),
        v.literal("TOO_MANY_FILES"),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const { userId } = await requireEdit(ctx, args);
    if (args.fileId === "" || args.fileId.length > 200) {
      fail("INVALID_ARGUMENT", "Invalid file id");
    }
    const upload = await ctx.db.system.get("_storage", args.storageId);
    const claimed = await ctx.db
      .query("files")
      .withIndex("by_storageId", (q) => q.eq("storageId", args.storageId))
      .first();
    // Also keeps the deletes below from ever touching a file that is in use.
    if (upload === null || claimed !== null) {
      fail("INVALID_ARGUMENT", "Unknown upload");
    }

    const existing = await ctx.db
      .query("files")
      .withIndex("by_drawingId_and_fileId", (q) =>
        q.eq("drawingId", args.drawingId).eq("fileId", args.fileId),
      )
      .unique();
    if (existing !== null) {
      await ctx.storage.delete(args.storageId);
      return { ok: true as const };
    }

    const mimeType = upload.contentType ?? "";
    const others = await ctx.db
      .query("files")
      .withIndex("by_drawingId_and_fileId", (q) =>
        q.eq("drawingId", args.drawingId),
      )
      .take(MAX_FILES_PER_DRAWING);
    const reason =
      upload.size > MAX_FILE_BYTES
        ? ("TOO_LARGE" as const)
        : !ALLOWED_MIME_TYPES.has(mimeType)
          ? ("UNSUPPORTED_TYPE" as const)
          : others.length >= MAX_FILES_PER_DRAWING
            ? ("TOO_MANY_FILES" as const)
            : null;
    if (reason !== null) {
      await ctx.storage.delete(args.storageId);
      return { ok: false as const, reason };
    }

    await limit(ctx, "storedBytes", await callerKey(ctx, userId), upload.size);
    await ctx.db.insert("files", {
      drawingId: args.drawingId,
      fileId: args.fileId,
      storageId: args.storageId,
      mimeType,
      size: upload.size,
    });
    return { ok: true as const };
  },
});

/** All images of a drawing, with URLs to download them from. */
export const list = query({
  args: drawingArgs,
  returns: v.array(
    v.object({
      fileId: v.string(),
      mimeType: v.string(),
      url: v.string(),
      created: v.number(),
    }),
  ),
  handler: async (ctx, args) => {
    await requireView(ctx, args);
    const files = await ctx.db
      .query("files")
      .withIndex("by_drawingId_and_fileId", (q) =>
        q.eq("drawingId", args.drawingId),
      )
      .take(MAX_FILES_PER_DRAWING);
    const withUrls = await Promise.all(
      files.map(async (f) => ({
        fileId: f.fileId,
        mimeType: f.mimeType,
        url: await ctx.storage.getUrl(f.storageId),
        created: f._creationTime,
      })),
    );
    return withUrls.flatMap((f) =>
      f.url === null ? [] : [{ ...f, url: f.url }],
    );
  },
});
