import { ConvexError, v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { callerKey, limit } from "./limits";

export type Role = "owner" | "editor" | "viewer";

/** Arguments that every function operating on a drawing takes. */
export const drawingArgs = {
  drawingId: v.id("drawings"),
  // From the share link. Not needed by the owner.
  shareKey: v.optional(v.string()),
};

export type ErrorCode =
  "NOT_SIGNED_IN" | "NOT_FOUND" | "READ_ONLY" | "INVALID_ARGUMENT";

export function fail(code: ErrorCode, message: string): never {
  throw new ConvexError({ code, message });
}

export async function requireUserId(
  ctx: QueryCtx | MutationCtx,
): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) fail("NOT_SIGNED_IN", "Sign in first");
  return userId;
}

/**
 * What the caller may do with a drawing, or null for nothing at all. Trashed
 * drawings are inaccessible to everyone until the owner restores them.
 */
export async function getAccess(
  ctx: QueryCtx | MutationCtx,
  args: { drawingId: Id<"drawings">; shareKey?: string },
): Promise<{
  drawing: Doc<"drawings">;
  role: Role;
  userId: Id<"users"> | null;
} | null> {
  const drawing = await ctx.db.get("drawings", args.drawingId);
  if (drawing === null || drawing.trashedAt !== undefined) return null;
  const userId = await getAuthUserId(ctx);
  if (userId === drawing.ownerId) return { drawing, role: "owner", userId };
  if (drawing.linkAccess === "none" || args.shareKey !== drawing.shareKey) {
    return null;
  }
  const role = drawing.linkAccess === "edit" ? "editor" : "viewer";
  return { drawing, role, userId };
}

/** "Doesn't exist" and "not yours" are deliberately the same error. */
export async function requireView(
  ctx: QueryCtx | MutationCtx,
  args: { drawingId: Id<"drawings">; shareKey?: string },
) {
  const access = await getAccess(ctx, args);
  if (access === null) fail("NOT_FOUND", "Drawing not found");
  return access;
}

export async function requireEdit(
  ctx: QueryCtx | MutationCtx,
  args: { drawingId: Id<"drawings">; shareKey?: string },
) {
  const access = await requireView(ctx, args);
  if (access.role === "viewer") fail("READ_ONLY", "This link is view-only");
  return access;
}

/** For managing the drawing itself. Also finds trashed drawings. */
export async function requireOwner(
  ctx: MutationCtx,
  drawingId: Id<"drawings">,
): Promise<Doc<"drawings">> {
  const userId = await requireUserId(ctx);
  await limit(ctx, "manageDrawing", await callerKey(ctx, userId));
  const drawing = await ctx.db.get("drawings", drawingId);
  if (drawing === null || drawing.ownerId !== userId) {
    fail("NOT_FOUND", "Drawing not found");
  }
  return drawing;
}
