import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { createDrawing, element, setup, signUp } from "./setup";

const DAY = 24 * 60 * 60 * 1000;
const firstPage = { numItems: 10, cursor: null };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("drawings are private until shared", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const bob = await signUp(t, "bob");
  const { drawingId, shareKey } = await createDrawing(alice);

  for (const stranger of [t, bob]) {
    expect(
      await stranger.query(api.drawings.get, { drawingId, shareKey }),
    ).toBeNull();
    await expect(
      stranger.query(api.elements.changes, { drawingId, shareKey, since: 0 }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      stranger.mutation(api.elements.push, {
        drawingId,
        shareKey,
        elements: [element("a")],
      }),
    ).rejects.toThrow("NOT_FOUND");
    await expect(
      stranger.query(api.files.list, { drawingId, shareKey }),
    ).rejects.toThrow("NOT_FOUND");
  }
  await expect(
    bob.mutation(api.drawings.rename, { drawingId, title: "Mine" }),
  ).rejects.toThrow("NOT_FOUND");
  await expect(t.mutation(api.drawings.create, {})).rejects.toThrow(
    "NOT_SIGNED_IN",
  );
  const bobs = await bob.query(api.drawings.list, {
    trashed: false,
    paginationOpts: firstPage,
  });
  expect(bobs.page).toEqual([]);
});

test("share links grant exactly the chosen access, without an account", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "view");

  expect(await t.query(api.drawings.get, { drawingId })).toBeNull();
  expect(
    await t.query(api.drawings.get, { drawingId, shareKey: "wrong" }),
  ).toBeNull();
  const viewed = await t.query(api.drawings.get, { drawingId, shareKey });
  expect(viewed).toMatchObject({ role: "viewer", sharing: null });

  const push = () =>
    t.mutation(api.elements.push, {
      drawingId,
      shareKey,
      elements: [element("a")],
    });
  await expect(push()).rejects.toThrow("READ_ONLY");
  await expect(
    t.mutation(api.files.generateUploadUrl, { drawingId, shareKey }),
  ).rejects.toThrow("READ_ONLY");
  await expect(
    t.mutation(api.elements.setAppState, { drawingId, shareKey, appState: {} }),
  ).rejects.toThrow("READ_ONLY");

  await alice.mutation(api.drawings.setLinkAccess, {
    drawingId,
    linkAccess: "edit",
  });
  await push();
});

test("links that were revoked stay revoked", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "edit");
  for (const linkAccess of ["none", "edit"] as const) {
    await alice.mutation(api.drawings.setLinkAccess, { drawingId, linkAccess });
    expect(
      await t.query(api.drawings.get, { drawingId, shareKey }),
    ).toBeNull();
  }
});

test("get tolerates nonsense ids from URLs", async () => {
  const t = setup();
  expect(await t.query(api.drawings.get, { drawingId: "nope" })).toBeNull();
});

test("trash hides a drawing and restore brings it back", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId, shareKey } = await createDrawing(alice, "edit");
  const list = async (trashed: boolean) =>
    (
      await alice.query(api.drawings.list, {
        trashed,
        paginationOpts: firstPage,
      })
    ).page.length;

  await expect(
    alice.mutation(api.drawings.deleteForever, { drawingId }),
  ).rejects.toThrow("INVALID_ARGUMENT");
  await alice.mutation(api.drawings.trash, { drawingId });
  expect(await t.query(api.drawings.get, { drawingId, shareKey })).toBeNull();
  expect([await list(false), await list(true)]).toEqual([0, 1]);

  await alice.mutation(api.drawings.restore, { drawingId });
  expect([await list(false), await list(true)]).toEqual([1, 0]);
  expect(
    await t.query(api.drawings.get, { drawingId, shareKey }),
  ).not.toBeNull();
});

test("expired trash is deleted with everything in it, and nothing else", async () => {
  const t = setup();
  const alice = await signUp(t, "alice");
  const doomed = await createDrawing(alice);
  const kept = await createDrawing(alice);
  for (const { drawingId } of [doomed, kept]) {
    // More than one clean-up batch.
    await alice.mutation(api.elements.push, {
      drawingId,
      elements: Array.from({ length: 450 }, (_, i) => element(`e${i}`)),
    });
    const storageId = await t.run((ctx) =>
      ctx.storage.store(new Blob(["x"], { type: "image/png" })),
    );
    await t.run((ctx) =>
      ctx.db.insert("files", {
        drawingId,
        fileId: "f",
        storageId,
        mimeType: "image/png",
        size: 1,
      }),
    );
  }
  await alice.mutation(api.drawings.trash, { drawingId: doomed.drawingId });

  const purge = async () => {
    await t.mutation(internal.maintenance.purgeTrash, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  };
  const counts = () =>
    t.run(async (ctx) => ({
      drawings: (await ctx.db.query("drawings").collect()).length,
      scenes: (await ctx.db.query("scenes").collect()).length,
      elements: (await ctx.db.query("elements").collect()).length,
      files: (await ctx.db.query("files").collect()).length,
      blobs: (await ctx.db.system.query("_storage").collect()).length,
    }));

  vi.advanceTimersByTime(29 * DAY);
  await purge();
  expect((await counts()).drawings).toBe(2);
  vi.advanceTimersByTime(2 * DAY);
  await purge();
  expect(await counts()).toEqual({
    drawings: 1,
    scenes: 1,
    elements: 450,
    files: 1,
    blobs: 1,
  });
});
