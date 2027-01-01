import { v } from "convex/values";
import { exposeApi } from "@convex-dev/batched-replay";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { fail } from "./access";
import { limit } from "./limits";
import { getSession } from "./presence";

export const vCursor = v.object({
  x: v.number(),
  y: v.number(),
  tool: v.union(v.literal("pointer"), v.literal("laser")),
  button: v.union(v.literal("up"), v.literal("down")),
});

/** Knowing a drawing's room name is what proves access; see the schema. */
async function requireDrawing(ctx: QueryCtx | MutationCtx, room: string) {
  const drawing = await ctx.db
    .query("drawings")
    .withIndex("by_cursorRoom", (q) => q.eq("cursorRoom", room))
    .unique();
  if (drawing === null || drawing.trashedAt !== undefined) {
    fail("NOT_FOUND", "Drawing not found");
  }
  return drawing;
}

/**
 * Live cursors. Tabs send their movements in a few batches per second, and the
 * others play them back smoothly, slightly behind.
 *
 * A tab asks to write with its `sessionId` and is then known to the others by
 * its presence id, so it can't pose as another tab.
 */
export const { append, latest, history, streams } = exposeApi<
  typeof vCursor,
  DataModel
>(components.batchedReplay, {
  value: vCursor,
  retentionMs: 60_000,
  authorizeRead: async (ctx, { room }) => {
    await requireDrawing(ctx, room);
  },
  authorizeWrite: async (ctx, { room, stream }) => {
    const drawing = await requireDrawing(ctx, room);
    const session = await getSession(ctx, {
      drawingId: drawing._id,
      sessionId: stream ?? "",
    });
    if (session === null) fail("NOT_FOUND", "Send a heartbeat first");
    await limit(ctx, "cursor", session._id);
    return session._id;
  },
});
