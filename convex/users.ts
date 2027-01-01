import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { components } from "./_generated/api";
import { internalMutation, query } from "./_generated/server";
import { ipKey, limit } from "./limits";

/**
 * Called by Convex Auth when someone signs up, once the input has been found
 * valid and before the password is hashed. Throwing rejects the sign-up.
 */
export const createUser = internalMutation({
  args: {
    method: v.object({
      name: v.literal("usernamePassword"),
      profile: v.object({}),
    }),
  },
  returns: v.id("users"),
  handler: async (ctx) => {
    await limit(ctx, "signUp", await ipKey(ctx));
    await limit(ctx, "signUpTotal");
    return await ctx.db.insert("users", {});
  },
});

export const me = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({ _id: v.id("users"), username: v.string() }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (userId === null) return null;
    const username = await ctx.runQuery(
      components.authUsername.public.getUsername,
      { userId },
    );
    return { _id: userId, username: username ?? "Unknown" };
  },
});
