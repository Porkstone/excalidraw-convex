import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { fail, getAccess, requireOwner, requireUserId } from "./access";
import { callerKey, limit } from "./limits";
import { vLinkAccess } from "./schema";

const MAX_TITLE_LENGTH = 200;

function cleanTitle(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length > MAX_TITLE_LENGTH) {
    fail(
      "INVALID_ARGUMENT",
      `Titles are limited to ${MAX_TITLE_LENGTH} characters`,
    );
  }
  return trimmed === "" ? "Untitled" : trimmed;
}

function newSecret(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

export const create = mutation({
  args: { title: v.optional(v.string()) },
  returns: v.id("drawings"),
  handler: async (ctx, args) => {
    const ownerId = await requireUserId(ctx);
    await limit(ctx, "createDrawing", await callerKey(ctx, ownerId));
    const drawingId = await ctx.db.insert("drawings", {
      ownerId,
      title: cleanTitle(args.title ?? ""),
      linkAccess: "none",
      shareKey: newSecret(),
      cursorRoom: newSecret(),
      updatedAt: Date.now(),
    });
    await ctx.db.insert("scenes", {
      drawingId,
      rev: 0,
      prunedRev: 0,
      appState: {},
    });
    return drawingId;
  },
});

/** The caller's own drawings, most recently edited first. */
export const list = query({
  args: {
    trashed: v.boolean(),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    v.object({
      _id: v.id("drawings"),
      title: v.string(),
      linkAccess: vLinkAccess,
      updatedAt: v.number(),
      trashedAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx, args) => {
    const ownerId = await requireUserId(ctx);
    const result = await ctx.db
      .query("drawings")
      .withIndex("by_ownerId_and_trashedAt_and_updatedAt", (q) =>
        args.trashed
          ? q.eq("ownerId", ownerId).gt("trashedAt", 0)
          : q.eq("ownerId", ownerId).eq("trashedAt", undefined),
      )
      .order("desc")
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page.map((d) => ({
        _id: d._id,
        title: d.title,
        linkAccess: d.linkAccess,
        updatedAt: d.updatedAt,
        trashedAt: d.trashedAt,
      })),
    };
  },
});

/** Null when the drawing does not exist or the caller has no access to it. */
export const get = query({
  // A plain string, because it usually comes straight out of a URL.
  args: { drawingId: v.string(), shareKey: v.optional(v.string()) },
  returns: v.union(
    v.null(),
    v.object({
      _id: v.id("drawings"),
      title: v.string(),
      role: v.union(
        v.literal("owner"),
        v.literal("editor"),
        v.literal("viewer"),
      ),
      cursorRoom: v.string(),
      // Only for the owner.
      sharing: v.union(
        v.null(),
        v.object({ linkAccess: vLinkAccess, shareKey: v.string() }),
      ),
    }),
  ),
  handler: async (ctx, args) => {
    const drawingId = ctx.db.normalizeId("drawings", args.drawingId);
    if (drawingId === null) return null;
    const access = await getAccess(ctx, { ...args, drawingId });
    if (access === null) return null;
    const { drawing, role } = access;
    return {
      _id: drawing._id,
      title: drawing.title,
      role,
      cursorRoom: drawing.cursorRoom,
      sharing:
        role === "owner"
          ? { linkAccess: drawing.linkAccess, shareKey: drawing.shareKey }
          : null,
    };
  },
});

export const rename = mutation({
  args: { drawingId: v.id("drawings"), title: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.drawingId);
    await ctx.db.patch("drawings", args.drawingId, {
      title: cleanTitle(args.title),
    });
    return null;
  },
});

/**
 * Turning link access off also replaces the key, so links that were already
 * handed out stay dead if sharing is turned on again later.
 */
export const setLinkAccess = mutation({
  args: { drawingId: v.id("drawings"), linkAccess: vLinkAccess },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.drawingId);
    await ctx.db.patch("drawings", args.drawingId, {
      linkAccess: args.linkAccess,
      ...(args.linkAccess === "none"
        ? { shareKey: newSecret(), cursorRoom: newSecret() }
        : {}),
    });
    return null;
  },
});

/** Reversible for 30 days, after which a cron deletes the drawing for good. */
export const trash = mutation({
  args: { drawingId: v.id("drawings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const drawing = await requireOwner(ctx, args.drawingId);
    if (drawing.trashedAt === undefined) {
      await ctx.db.patch("drawings", args.drawingId, { trashedAt: Date.now() });
    }
    return null;
  },
});

export const restore = mutation({
  args: { drawingId: v.id("drawings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await requireOwner(ctx, args.drawingId);
    await ctx.db.patch("drawings", args.drawingId, { trashedAt: undefined });
    return null;
  },
});

/** Permanent. Only for drawings that are already in the trash. */
export const deleteForever = mutation({
  args: { drawingId: v.id("drawings") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const drawing = await requireOwner(ctx, args.drawingId);
    if (drawing.trashedAt === undefined) {
      fail("INVALID_ARGUMENT", "Move the drawing to the trash first");
    }
    await ctx.db.delete("drawings", args.drawingId);
    await ctx.scheduler.runAfter(0, internal.maintenance.deleteDrawingData, {
      drawingId: args.drawingId,
    });
    return null;
  },
});
