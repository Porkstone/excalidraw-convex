import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";

declare global {
  interface Window {
    excalidraw: ExcalidrawImperativeAPI;
  }
}

async function newPage(browser: Browser) {
  const context = await browser.newContext();
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("page error:", e.message));
  return page;
}

async function signUp(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "I’m new here" }).click();
  const username = `user-${crypto.randomUUID().slice(0, 8)}`;
  await page.getByLabel("Username").fill(username);
  await page.getByLabel("Password").fill("correct horse battery staple");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByText("No drawings yet.")).toBeVisible();
  return username;
}

async function newDrawing(page: Page) {
  await page.getByRole("button", { name: "New drawing" }).click();
  await editorReady(page);
}

async function editorReady(page: Page) {
  await expect(page.locator("canvas.interactive")).toBeVisible();
  await page.waitForFunction(() => window.excalidraw !== undefined);
}

async function shareLink(page: Page, access: "view" | "edit") {
  await page.getByLabel("Link access").selectOption(access);
  const link = await page
    .getByRole("button", { name: "Copy link" })
    .getAttribute("data-link");
  return link!;
}

/** Draws with the mouse. `key` is Excalidraw's shortcut for the tool. */
async function draw(page: Page, key: string, x: number, y: number) {
  await page.keyboard.press(key);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y + 40, { steps: 4 });
  await page.mouse.move(x + 120, y + 80, { steps: 4 });
  await page.mouse.up();
}

const scene = (page: Page) =>
  page.evaluate(() =>
    window.excalidraw
      .getSceneElements()
      .map(
        (e) => `${e.type} ${Math.round(e.x)},${Math.round(e.y)} ${e.version}`,
      )
      .sort(),
  );
const types = (page: Page) =>
  page.evaluate(() =>
    window.excalidraw
      .getSceneElements()
      .map((e) => e.type)
      .sort(),
  );
const saved = (page: Page) =>
  expect(page.getByRole("status")).toHaveText("Saved");

test("two people draw together, one of them without an account", async ({
  browser,
}) => {
  const alice = await newPage(browser);
  const username = await signUp(alice);
  await newDrawing(alice);
  await draw(alice, "r", 400, 300);
  await saved(alice);

  // The guest gets what was there before.
  const guest = await newPage(browser);
  await guest.goto(await shareLink(alice, "edit"));
  await editorReady(guest);
  await expect.poll(() => types(guest)).toEqual(["rectangle"]);

  // Edits travel both ways, also when made at the same time.
  await Promise.all([draw(alice, "o", 400, 500), draw(guest, "d", 800, 300)]);
  await expect
    .poll(() => types(alice))
    .toEqual(["diamond", "ellipse", "rectangle"]);
  // Down to the same version of every element.
  await expect(async () => {
    expect(await scene(guest)).toEqual(await scene(alice));
  }).toPass({ timeout: 10_000 });

  // They see each other's names and cursors.
  await guest.getByLabel("Your name").fill("Gus");
  await guest.getByLabel("Your name").blur();
  const collaborators = (page: Page) =>
    page.evaluate(() =>
      [...window.excalidraw.getAppState().collaborators.values()].map((c) => [
        c.username,
        c.pointer !== undefined,
      ]),
    );
  await expect(async () => {
    await guest.mouse.move(600 + Math.random() * 50, 600);
    await alice.mouse.move(700 + Math.random() * 50, 600);
    expect(await collaborators(alice)).toEqual([["Gus", true]]);
    expect(await collaborators(guest)).toEqual([[username, true]]);
  }).toPass({ timeout: 15_000, intervals: [300] });

  // Deleting and undoing reach the other side.
  await guest.keyboard.press("Escape");
  await guest.keyboard.press("Control+a");
  await guest.keyboard.press("Delete");
  await expect.poll(() => types(alice)).toEqual([]);
  await guest.keyboard.press("Control+z");
  await expect
    .poll(() => types(alice))
    .toEqual(["diamond", "ellipse", "rectangle"]);

  // Everything is still there after a reload.
  await saved(guest);
  await saved(alice);
  const before = await types(alice);
  await alice.reload();
  await editorReady(alice);
  await expect.poll(() => types(alice)).toEqual(before);

  // Ending the sharing locks the guest out right away.
  await alice.getByLabel("Link access").selectOption("none");
  await expect(guest.getByText("This link doesn’t work")).toBeVisible();
});

test("images and the canvas color are shared; viewers can't edit", async ({
  browser,
}) => {
  const alice = await newPage(browser);
  await signUp(alice);
  await newDrawing(alice);
  const viewer = await newPage(browser);
  await viewer.goto(await shareLink(alice, "view"));
  await editorReady(viewer);

  // Paste a 2x2 PNG, like a screenshot.
  await alice.mouse.move(600, 400);
  await alice.evaluate(async () => {
    const canvas = new OffscreenCanvas(2, 2);
    canvas.getContext("2d")!.fillRect(0, 0, 2, 2);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([blob], "x.png", { type: "image/png" }));
    document.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, bubbles: true }),
    );
  });
  const images = (page: Page) =>
    page.evaluate(() => {
      const files = window.excalidraw.getFiles();
      return window.excalidraw
        .getSceneElements()
        .map((e) => e.type === "image" && files[e.fileId!]?.dataURL);
    });
  await expect
    .poll(() => images(viewer))
    .toEqual([expect.stringMatching(/^data:image\/png;base64,/)]);
  expect(await images(viewer)).toEqual(await images(alice));

  await alice.evaluate(() =>
    window.excalidraw.updateScene({
      appState: { viewBackgroundColor: "#ffc9c9" },
    }),
  );
  await expect
    .poll(() =>
      viewer.evaluate(
        () => window.excalidraw.getAppState().viewBackgroundColor,
      ),
    )
    .toBe("#ffc9c9");

  await expect(viewer.getByRole("status")).toHaveText("View only");
  await draw(viewer, "r", 400, 300);
  expect(await types(viewer)).toEqual(["image"]);
});

test("edits made just before leaving are not lost", async ({ browser }) => {
  const alice = await newPage(browser);
  await signUp(alice);
  await newDrawing(alice);
  await draw(alice, "r", 400, 300);
  await alice.getByRole("link", { name: "← Drawings" }).click();
  await alice.getByRole("link", { name: "Untitled" }).click();
  await editorReady(alice);
  await expect.poll(() => types(alice)).toEqual(["rectangle"]);
});

test("edits made offline arrive after reconnecting", async ({ browser }) => {
  const alice = await newPage(browser);
  await signUp(alice);
  await newDrawing(alice);
  const guest = await newPage(browser);
  await guest.goto(await shareLink(alice, "edit"));
  await editorReady(guest);

  await guest.context().setOffline(true);
  await draw(guest, "r", 400, 300);
  await draw(alice, "o", 700, 300);
  await saved(alice);
  await guest.context().setOffline(false);
  for (const page of [alice, guest]) {
    await expect
      .poll(() => types(page), { timeout: 30_000 })
      .toEqual(["ellipse", "rectangle"]);
  }
});
