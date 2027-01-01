import { HOUR, MINUTE, RateLimiter, SECOND } from "@convex-dev/rate-limiter";
import type { RateLimitConfig } from "@convex-dev/rate-limiter";
import { ConvexError } from "convex/values";
import { components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";

const MB = 1024 * 1024;

/**
 * Far above what people do, low enough to bound what a script can do. Except
 * for the first two, all are per caller: see `callerKey`. Guests in the same
 * office share an IP address, so those leave room for a workshop.
 */
const limits = {
  // Per IP address.
  signUp: { kind: "token bucket", rate: 20, period: HOUR },
  // For the whole deployment, against someone with many addresses.
  signUpTotal: { kind: "token bucket", rate: 300, period: HOUR },

  createDrawing: { kind: "token bucket", rate: 60, period: HOUR, capacity: 30 },
  manageDrawing: { kind: "token bucket", rate: 120, period: MINUTE },
  // The app pushes at most 7 times a second per tab.
  push: { kind: "token bucket", rate: 3000, period: MINUTE },
  upload: { kind: "token bucket", rate: 300, period: HOUR, capacity: 150 },
  // By how many bytes stored elements and images grow. Changing an element
  // without making it larger is free.
  storedBytes: { kind: "token bucket", rate: 200 * MB, period: HOUR },
  // The app sends one every 10 seconds per tab.
  heartbeat: { kind: "token bucket", rate: 300, period: MINUTE },

  // These two are per tab. The app sends 4 cursor batches a second.
  cursor: { kind: "token bucket", rate: 10, period: SECOND, capacity: 30 },
  select: { kind: "token bucket", rate: 10, period: SECOND, capacity: 50 },
} satisfies Record<string, RateLimitConfig>;

type LimitName = keyof typeof limits;

const rateLimiter = new RateLimiter(components.rateLimiter, limits);

/** Throws RATE_LIMITED, which undoes the whole mutation, if over the limit. */
export async function limit(
  ctx: MutationCtx,
  name: LimitName,
  key?: string,
  count = 1,
) {
  if (count <= 0) return;
  const { ok, retryAfter } = await rateLimiter.limit(ctx, name, { key, count });
  if (!ok) throwLimited(retryAfter);
}

/** Like `limit`, without using anything up. */
export async function checkLimit(
  ctx: MutationCtx,
  name: LimitName,
  key: string,
  count: number,
) {
  const { ok, retryAfter } = await rateLimiter.check(ctx, name, { key, count });
  if (!ok) throwLimited(retryAfter);
}

function throwLimited(retryAfterMs: number): never {
  throw new ConvexError({
    code: "RATE_LIMITED",
    message: "Too many requests, try again later",
    retryAfterMs,
  });
}

/** Who to count a call against: the account, or for guests the IP address. */
export async function callerKey(
  ctx: MutationCtx,
  userId: Id<"users"> | null,
): Promise<string> {
  return userId === null ? `ip:${await ipKey(ctx)}` : `user:${userId}`;
}

export async function ipKey(ctx: MutationCtx): Promise<string> {
  const { ip } = await ctx.meta.getRequestMetadata();
  return ip === null ? "unknown" : groupIp(ip);
}

/**
 * IPv6 connections typically come with a /64 block, all of it usable by one
 * person, so those count as one address.
 */
export function groupIp(ip: string): string {
  const mappedIpv4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (mappedIpv4) return mappedIpv4[1];
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::");
  const start = head === "" ? [] : head.split(":");
  const end = tail ? tail.split(":") : [];
  const zeros = tail === undefined ? 0 : 8 - start.length - end.length;
  return [...start, ...Array<string>(Math.max(zeros, 0)).fill("0"), ...end]
    .slice(0, 4)
    .map((part) => part.replace(/^0+(?=.)/, ""))
    .join(":");
}
