import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { createDrawing, setup, signUp } from "./setup";
import type { Backend } from "./setup";

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/**
 * convex-test doesn't record a Content-Type for stored blobs, so set it the way
 * a real upload would.
 */
async function upload(t: Backend, size = 10, type = "image/png") {
  return await t.run(async (ctx) => {
    const id = await ctx.storage.store(
      new Blob([new Uint8Array(size)], { type }),
    );
    await (ctx.db as any).patch(id, { contentType: type });
    return id;
  });
}
const blobs = (t: Backend) =>
  t.run(
    async (ctx) => (await ctx.db.system.query("_storage").collect()).length,
  );

test("images are saved once and listed with a URL", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId } = await createDrawing(alice);
  const save = async (storageId: Id<"_storage">) =>
    alice.mutation(api.files.save, { drawingId, fileId: "hash", storageId });

  expect(await save(await upload(t))).toEqual({ ok: true });
  expect(await save(await upload(t))).toEqual({ ok: true });
  expect(await blobs(t)).toBe(1);
  const files = await alice.query(api.files.list, { drawingId });
  expect(files).toMatchObject([{ fileId: "hash", mimeType: "image/png" }]);
});

test("unsuitable uploads are rejected and removed", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId } = await createDrawing(alice);
  const save = async (storageId: Id<"_storage">) =>
    alice.mutation(api.files.save, { drawingId, fileId: "hash", storageId });
  expect(await save(await upload(t, 4 * 1024 * 1024 + 1))).toEqual({
    ok: false,
    reason: "TOO_LARGE",
  });
  expect(await save(await upload(t, 10, "text/html"))).toEqual({
    ok: false,
    reason: "UNSUPPORTED_TYPE",
  });
  expect(await blobs(t)).toBe(0);
});

test("a file in use can't be claimed or destroyed through another drawing", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const mallory = await signUp(t, "mallory");
  const hers = await createDrawing(alice);
  const his = await createDrawing(mallory);
  const storageId = await upload(t);
  await alice.mutation(api.files.save, {
    drawingId: hers.drawingId,
    fileId: "hash",
    storageId,
  });
  await expect(
    mallory.mutation(api.files.save, {
      drawingId: his.drawingId,
      fileId: "hash",
      storageId,
    }),
  ).rejects.toThrow("INVALID_ARGUMENT");
  expect(await blobs(t)).toBe(1);
});

test("only abandoned uploads are cleaned up", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId } = await createDrawing(alice);
  await alice.mutation(api.files.save, {
    drawingId,
    fileId: "hash",
    storageId: await upload(t),
  });
  await upload(t);
  const clean = () =>
    t.mutation(internal.maintenance.removeOrphanedUploads, {});
  await clean();
  expect(await blobs(t)).toBe(2);
  vi.advanceTimersByTime(1.5 * DAY);
  await clean();
  expect(await blobs(t)).toBe(1);
  expect(await alice.query(api.files.list, { drawingId })).toHaveLength(1);
});

test("presence shows the others, with names that can't be faked", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "view");
  const a = { drawingId, sessionId: "alice-session-0001" };
  const g = { drawingId, sessionId: "guest-session-0001" };
  await alice.mutation(api.presence.heartbeat, { ...a, guestName: "Bob" });
  await t.mutation(api.presence.heartbeat, {
    ...g,
    shareKey,
    guestName: " Visitor ",
  });
  await t.mutation(api.presence.select, { ...g, selectedElementIds: ["e"] });

  const seenByAlice = await alice.query(api.presence.list, a);
  expect(seenByAlice).toMatchObject([
    { name: "Visitor", selectedElementIds: ["e"] },
  ]);
  expect(JSON.stringify(seenByAlice)).not.toContain(g.sessionId);
  expect(await t.query(api.presence.list, { ...g, shareKey })).toMatchObject([
    { name: "alice" },
  ]);

  await t.mutation(api.presence.leave, g);
  expect(await alice.query(api.presence.list, a)).toEqual([]);
});

test("heartbeats clear out tabs that vanished", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "view");
  const a = { drawingId, sessionId: "alice-session-0001" };
  await alice.mutation(api.presence.heartbeat, a);
  await t.mutation(api.presence.heartbeat, {
    drawingId,
    shareKey,
    sessionId: "guest-session-0001",
  });
  vi.advanceTimersByTime(20_000);
  await alice.mutation(api.presence.heartbeat, a);
  expect(await alice.query(api.presence.list, a)).toHaveLength(1);
  vi.advanceTimersByTime(15_000);
  await alice.mutation(api.presence.heartbeat, a);
  expect(await alice.query(api.presence.list, a)).toEqual([]);
});

test("cursors need access and appear under the tab's public id", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "view");
  const room = (await t.query(api.drawings.get, { drawingId, shareKey }))!
    .cursorRoom;
  const sessionId = "guest-session-0001";
  const send = (to: string, stream: string) =>
    t.mutation(api.cursors.append, {
      room: to,
      stream,
      samples: [
        {
          t: 0,
          v: { x: 1, y: 2, tool: "pointer" as const, button: "up" as const },
        },
      ],
      duration: 0,
    });

  await expect(send(room, sessionId)).rejects.toThrow("NOT_FOUND");
  const id = await t.mutation(api.presence.heartbeat, {
    drawingId,
    shareKey,
    sessionId,
  });
  await expect(send("guess", sessionId)).rejects.toThrow("NOT_FOUND");
  // The public id doesn't let anyone else write as this tab.
  await expect(send(room, id)).rejects.toThrow("NOT_FOUND");
  await send(room, sessionId);
  const { streams } = await alice.query(api.cursors.streams, { room });
  expect(streams).toMatchObject([{ stream: id }]);

  await alice.mutation(api.drawings.setLinkAccess, {
    drawingId,
    linkAccess: "none",
  });
  await expect(t.query(api.cursors.streams, { room })).rejects.toThrow(
    "NOT_FOUND",
  );
});
