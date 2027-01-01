import { v } from "convex/values";
import { components } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import { drawingArgs, fail, requireView } from "./access";
import { callerKey, limit } from "./limits";

// Clients send a heartbeat every 10 seconds.
const STALE_AFTER_MS = 30_000;
const MAX_COLLABORATORS = 100;
const MAX_SELECTED = 200;

export async function getSession(
  ctx: MutationCtx,
  args: { drawingId: Id<"drawings">; sessionId: string },
): Promise<Doc<"presence"> | null> {
  return await ctx.db
    .query("presence")
    .withIndex("by_drawingId_and_sessionId", (q) =>
      q.eq("drawingId", args.drawingId).eq("sessionId", args.sessionId),
    )
    .unique();
}

/**
 * Joins the drawing, or stays in it. `sessionId` is a random id per tab. Returns
 * the id under which the others see this tab, here and in `cursors`.
 * `guestName` is ignored for signed-in users, who always appear under their
 * username.
 *
 * Also clears out tabs that vanished without saying goodbye. Anyone who could
 * see such a ghost is sending heartbeats, so no cron is needed for it.
 */
export const heartbeat = mutation({
  args: {
    ...drawingArgs,
    sessionId: v.string(),
    guestName: v.optional(v.string()),
  },
  returns: v.id("presence"),
  handler: async (ctx, args) => {
    const { userId } = await requireView(ctx, args);
    await limit(ctx, "heartbeat", await callerKey(ctx, userId));
    if (args.sessionId.length < 16 || args.sessionId.length > 100) {
      fail("INVALID_ARGUMENT", "Invalid session id");
    }
    const now = Date.now();
    const username =
      userId === null
        ? null
        : await ctx.runQuery(components.authUsername.public.getUsername, {
            userId,
          });
    const name = username ?? (args.guestName?.trim().slice(0, 40) || "Guest");

    let id = (await getSession(ctx, args))?._id;
    if (id === undefined) {
      id = await ctx.db.insert("presence", {
        drawingId: args.drawingId,
        sessionId: args.sessionId,
        name,
        selectedElementIds: [],
        lastSeenAt: now,
      });
    } else {
      await ctx.db.patch("presence", id, { name, lastSeenAt: now });
    }

    const stale = await ctx.db
      .query("presence")
      .withIndex("by_drawingId_and_lastSeenAt", (q) =>
        q
          .eq("drawingId", args.drawingId)
          .lt("lastSeenAt", now - STALE_AFTER_MS),
      )
      .take(MAX_COLLABORATORS);
    for (const row of stale) await ctx.db.delete("presence", row._id);
    return id;
  },
});

/** Shows the others what this tab has selected. */
export const select = mutation({
  args: {
    drawingId: v.id("drawings"),
    sessionId: v.string(),
    selectedElementIds: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    // Having a session means access was checked by the latest heartbeat.
    const session = await getSession(ctx, args);
    if (session === null) return null;
    await limit(ctx, "select", session._id);
    await ctx.db.patch("presence", session._id, {
      selectedElementIds: args.selectedElementIds.slice(0, MAX_SELECTED),
    });
    return null;
  },
});

export const leave = mutation({
  args: { drawingId: v.id("drawings"), sessionId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await getSession(ctx, args);
    if (session !== null) await ctx.db.delete("presence", session._id);
    return null;
  },
});

/** Everyone else in the drawing. */
export const list = query({
  args: { ...drawingArgs, sessionId: v.string() },
  returns: v.array(
    v.object({
      id: v.id("presence"),
      name: v.string(),
      selectedElementIds: v.array(v.string()),
    }),
  ),
  handler: async (ctx, args) => {
    await requireView(ctx, args);
    const sessions = await ctx.db
      .query("presence")
      .withIndex("by_drawingId_and_sessionId", (q) =>
        q.eq("drawingId", args.drawingId),
      )
      .take(MAX_COLLABORATORS);
    return sessions
      .filter((s) => s.sessionId !== args.sessionId)
      .map((s) => ({
        id: s._id,
        name: s.name,
        selectedElementIds: s.selectedElementIds,
      }));
  },
});
