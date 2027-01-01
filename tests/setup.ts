/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import batchedReplay from "@convex-dev/batched-replay/test";
import rateLimiter from "@convex-dev/rate-limiter/test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.ts");

export function setup() {
  const t = convexTest(schema, modules);
  registerCore(t);
  registerPassword(t);
  registerUsername(t);
  batchedReplay.register(t);
  rateLimiter.register(t);
  return t;
}
export type Backend = Pick<
  ReturnType<typeof setup>,
  "query" | "mutation" | "run" | "withIdentity"
>;

export async function signUp(t: Backend, username: string) {
  const result = await t.mutation(api.auth.signUpWithUsernamePassword, {
    username,
    password: "correct horse battery staple",
  });
  if (result.status !== "complete") throw new Error("sign-up failed");
  return t.withIdentity(sessionIdentity(result.tokens));
}

export function element(
  id: string,
  version = 1,
  more: Record<string, unknown> = {},
) {
  return JSON.stringify({
    id,
    type: "rectangle",
    version,
    versionNonce: 100,
    isDeleted: false,
    ...more,
  });
}

/** Creates a drawing and, optionally, a share link for it. */
export async function createDrawing(
  owner: Awaited<ReturnType<typeof signUp>>,
  linkAccess: "none" | "view" | "edit" = "none",
): Promise<{ drawingId: Id<"drawings">; shareKey: string }> {
  const drawingId = await owner.mutation(api.drawings.create, {
    title: "Plan",
  });
  await owner.mutation(api.drawings.setLinkAccess, { drawingId, linkAccess });
  const drawing = await owner.query(api.drawings.get, { drawingId });
  return { drawingId, shareKey: drawing!.sharing!.shareKey };
}
