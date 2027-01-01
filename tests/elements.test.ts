import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { createDrawing, element, setup, signUp } from "./setup";

const DAY = 24 * 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function start() {
  const t = setup();
  const alice = await signUp(t, "alice");
  const { drawingId } = await createDrawing(alice);
  return {
    t,
    alice,
    drawingId,
    push: (...elements: string[]) =>
      alice.mutation(api.elements.push, { drawingId, elements }),
    changes: (since = 0, prunedRev?: number) =>
      alice.query(api.elements.changes, { drawingId, since, prunedRev }),
  };
}

test("the log returns only what changed since the cursor", async () => {
  const { push, changes } = await start();
  await push(element("a"), element("b"));
  const first = await changes();
  expect(first.elements).toEqual([element("a"), element("b")]);
  expect(first.hasMore).toBe(false);

  expect((await changes(first.cursor)).elements).toEqual([]);
  await push(element("a", 2));
  const second = await changes(first.cursor);
  expect(second.elements).toEqual([element("a", 2)]);
  // A fresh load sees each element once, in its latest version.
  expect((await changes()).elements).toEqual([element("b"), element("a", 2)]);
});

test("conflicts converge to the same winner in any order", async () => {
  const versions = [
    element("a", 2, { versionNonce: 50 }),
    element("a", 3, { versionNonce: 70 }),
    element("a", 3, { versionNonce: 20 }),
    element("a", 1, { versionNonce: 1 }),
  ];
  for (const order of [versions, versions.toReversed()]) {
    const { push, changes } = await start();
    for (const v of order) await push(v);
    expect((await changes()).elements).toEqual([versions[2]]);
  }
});

test("repeating a push changes nothing", async () => {
  const { push, changes } = await start();
  await push(element("a"));
  const { cursor } = await changes();
  await push(element("a"));
  expect((await changes()).cursor).toBe(cursor);
});

// Takes a few seconds: convex-test is slow with this many documents.
test("long drawings load in pages without gaps or repeats", async () => {
  const { push, changes } = await start();
  const ids = Array.from({ length: 2300 }, (_, i) => `e${i}`);
  for (let i = 0; i < ids.length; i += 500) {
    await push(...ids.slice(i, i + 500).map((id) => element(id)));
  }
  const seen: string[] = [];
  let pages = 0;
  for (let since = 0, hasMore = true; hasMore; pages++) {
    const page = await changes(since);
    seen.push(...page.elements.map((e) => JSON.parse(e).id));
    since = page.cursor;
    hasMore = page.hasMore;
  }
  expect(seen).toEqual(ids);
  expect(pages).toBe(3);
}, 30_000);

test("pages are also limited by size", async () => {
  const { push, changes } = await start();
  const big = "x".repeat(900_000);
  for (let i = 0; i < 6; i++) await push(element(`e${i}`, 1, { big }));
  const page = await changes();
  expect(page.elements).toHaveLength(5);
  expect(page.hasMore).toBe(true);
  expect((await changes(page.cursor)).elements).toHaveLength(1);
});

test("an oversized element is reported and doesn't block the rest", async () => {
  const { push, changes } = await start();
  const result = await push(
    element("huge", 1, { big: "x".repeat(1_000_001) }),
    element("ok"),
  );
  expect(result.tooLarge).toEqual(["huge"]);
  expect((await changes()).elements).toEqual([element("ok")]);
});

test("malformed elements are refused", async () => {
  const { push } = await start();
  for (const bad of ["{", "null", "{}", element("a", 1.5), element("")]) {
    await expect(push(bad)).rejects.toThrow("INVALID_ARGUMENT");
  }
});

test("pruned deletions force a reset only for clients that missed them", async () => {
  const { t, push, changes } = await start();
  await push(element("a"), element("b"));
  const before = await changes();
  await push(element("a", 2, { isDeleted: true }));
  const after = await changes(before.cursor, before.prunedRev);

  const prune = () => t.mutation(internal.maintenance.pruneTombstones, {});
  await prune();
  expect((await changes()).elements).toHaveLength(2);
  vi.advanceTimersByTime(8 * DAY);
  await prune();

  expect((await changes(before.cursor, before.prunedRev)).reset).toBe(true);
  expect((await changes(after.cursor, after.prunedRev)).reset).toBe(false);
  // Loading from scratch works, also when it takes several pages.
  const fresh = await changes();
  expect(fresh).toMatchObject({ reset: false, elements: [element("b")] });
  expect((await changes(1, fresh.prunedRev)).reset).toBe(false);
});

test("canvas settings merge", async () => {
  const { alice, drawingId, changes } = await start();
  const set = (appState: { viewBackgroundColor?: string; gridSize?: number }) =>
    alice.mutation(api.elements.setAppState, { drawingId, appState });
  await set({ viewBackgroundColor: "#fff" });
  await set({ gridSize: 10 });
  expect((await changes()).appState).toEqual({
    viewBackgroundColor: "#fff",
    gridSize: 10,
  });
});
