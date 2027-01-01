import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { groupIp } from "../convex/limits";
import { createDrawing, element, setup, signUp } from "./setup";

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const from = (t: ReturnType<typeof setup>, ip: string) =>
  t.withRequestMetadata({ ip, userAgent: "test" });

test("sign-ups are limited per address and recover", async () => {
  const t = setup();
  const attacker = from(t, "203.0.113.1");
  for (let i = 0; i < 20; i++) await signUp(attacker, `bot${i}`);
  await expect(signUp(attacker, "bot20")).rejects.toThrow("RATE_LIMITED");
  // Nothing is left behind by the refused one, and others aren't affected.
  await signUp(from(t, "203.0.113.2"), "bot20");
  vi.advanceTimersByTime(HOUR);
  await signUp(attacker, "bot21");
}, 30_000);

test("rejected sign-ups don't count", async () => {
  const t = from(setup(), "203.0.113.1");
  for (let i = 0; i < 25; i++) {
    const result = await t.mutation(api.auth.signUpWithUsernamePassword, {
      username: "alice",
      password: "short",
    });
    expect(result.status).toBe("error");
  }
  await signUp(t, "alice");
});

test("one IPv6 connection counts as one address", () => {
  const same = [
    "2001:db8:0:1::1",
    "2001:0db8:0000:0001:ffff::",
    "2001:DB8:0:1:1:2:3:4",
  ];
  expect(new Set(same.map(groupIp))).toEqual(new Set(["2001:db8:0:1"]));
  expect(groupIp("2001:db8:0:2::1")).toBe("2001:db8:0:2");
  expect(groupIp("2001:db8::1")).toBe("2001:db8:0:0");
  expect(groupIp("::1")).toBe("0:0:0:0");
  expect(groupIp("::ffff:203.0.113.1")).toBe("203.0.113.1");
  expect(groupIp("203.0.113.1")).toBe("203.0.113.1");
});

test("new drawings are limited per user", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const bob = await signUp(t, "bob");
  for (let i = 0; i < 30; i++) await alice.mutation(api.drawings.create, {});
  await expect(alice.mutation(api.drawings.create, {})).rejects.toThrow(
    "RATE_LIMITED",
  );
  await bob.mutation(api.drawings.create, {});
});

test("stored data is limited by growth, separately for guests and owner", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "edit");
  const guest = from(t, "203.0.113.1");
  const big = "x".repeat(990_000);
  let version = 0;
  const push = (client: Pick<typeof guest, "mutation">, ids: number[]) =>
    client.mutation(api.elements.push, {
      drawingId,
      shareKey,
      elements: ids.map((i) => element(`e${i}`, ++version, { big })),
    });
  const batch = (from: number) =>
    Array.from({ length: 10 }, (_, i) => from + i);

  for (let i = 0; i < 210; i += 10) await push(guest, batch(i));
  await expect(push(guest, [900])).resolves.toBeDefined();
  await expect(push(guest, batch(1000))).rejects.toThrow("RATE_LIMITED");
  // Editing what is there stays possible, and so does everything for others.
  await push(guest, batch(0));
  await push(alice, batch(2000));
  // An image is refused before it is uploaded.
  await expect(
    guest.mutation(api.files.generateUploadUrl, { drawingId, shareKey }),
  ).rejects.toThrow("RATE_LIMITED");
}, 30_000);

test("cursor updates are limited per tab", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId } = await createDrawing(alice);
  const room = (await alice.query(api.drawings.get, { drawingId }))!.cursorRoom;
  const sessionId = "alice-session-0001";
  await alice.mutation(api.presence.heartbeat, { drawingId, sessionId });
  const send = () =>
    alice.mutation(api.cursors.append, {
      room,
      stream: sessionId,
      samples: [
        {
          t: 0,
          v: { x: 1, y: 2, tool: "pointer" as const, button: "up" as const },
        },
      ],
      duration: 0,
    });
  for (let i = 0; i < 30; i++) await send();
  await expect(send()).rejects.toThrow("RATE_LIMITED");
  vi.advanceTimersByTime(1000);
  await send();
});
