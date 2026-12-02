import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

// #534: a finished share sheet / Download is confirmed, a failure is explained,
// a cancel is silent. navigator.share is stubbed (no real share sheet in
// Chromium); fetch is real against the demo server.
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = "e2e/screenshots";
mkdirSync(SHOTS, { recursive: true });

async function signIn(page: Page, mode: "ok" | "cancel" | "fail") {
  await page.addInitScript((mode) => {
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: () => true,
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async () => {
        if (mode === "cancel")
          throw new DOMException("cancelled", "AbortError");
        if (mode === "fail") throw new TypeError("Type error");
      },
    });
  }, mode);
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.getByRole("tab", { name: "All Photos", exact: true }).click();
}

const hud = (page: Page) => page.getByTestId("transfer-hud");

test.describe("Save confirmation on the iPhone layout", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "iphone", "iPhone viewport");
  });

  test("share sheet with 2 photos: 'Done 2 Items', then it fades out", async ({
    page,
  }) => {
    await signIn(page, "ok");
    const cells = page.locator("img.mobile-library__cell");
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await cells.nth(0).click();
    await cells.nth(1).click();
    await page
      .getByTestId("select-bar")
      .getByRole("button", { name: "Share", exact: true })
      .click();
    await expect(hud(page)).toHaveAttribute("data-phase", "notice");
    await expect(hud(page)).toContainText("Done");
    await expect(hud(page)).toContainText("2 Items");
    await expect(
      hud(page).locator(".transfer-hud__glyph--ok svg"),
    ).toBeVisible();
    await expect(hud(page).locator(".transfer-hud__glyph--ok")).toHaveText("");
    await page.screenshot({ path: `${SHOTS}/534-share-2-items.png` });
    await expect(hud(page)).toHaveCount(0, { timeout: 5000 });
  });

  test("viewer ••• Download: confirmation after the export", async ({
    page,
  }) => {
    await signIn(page, "ok");
    await page.locator("img.mobile-library__cell").nth(0).click();
    await page
      .getByTestId("mobile-viewer")
      .getByRole("button", { name: "More" })
      .tap();
    await page.getByRole("menuitem", { name: "Download" }).click();
    await expect(hud(page)).toContainText("Done");
    await expect(hud(page)).toContainText("1 Item");
    await page.screenshot({ path: `${SHOTS}/534-viewer-download.png` });
  });

  test("cancelling the share sheet shows nothing", async ({ page }) => {
    await signIn(page, "cancel");
    await page.locator("img.mobile-library__cell").nth(0).click();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await page.waitForTimeout(800);
    await expect(hud(page)).toHaveCount(0);
  });

  test("a failing share shows an error with Try Again", async ({ page }) => {
    await signIn(page, "fail");
    await page.locator("img.mobile-library__cell").nth(0).click();
    await page.getByRole("button", { name: "Share", exact: true }).click();
    await expect(hud(page)).toHaveAttribute("data-phase", "error");
    await expect(page.getByTestId("transfer-retry")).toBeVisible();
    await expect(
      hud(page).locator(".transfer-hud__glyph--warn svg"),
    ).toBeVisible();
    await expect(hud(page).locator(".transfer-hud__glyph--warn")).toHaveText(
      "",
    );
    await page.screenshot({ path: `${SHOTS}/534-share-error.png` });
  });

  // pp's iPhone round: the "Preparing…" HUD sat under the iOS share sheet.
  for (const scheme of ["light", "dark"] as const) {
    test.describe(scheme, () => {
      test.use({ colorScheme: scheme });
      test("slow export: the preparing HUD is gone when share() is called", async ({
        page,
      }) => {
        await page.addInitScript(() => {
          (window as unknown as { hudAtShare: unknown }).hudAtShare = "unset";
          Object.defineProperty(navigator, "canShare", {
            configurable: true,
            value: () => true,
          });
          Object.defineProperty(navigator, "share", {
            configurable: true,
            value: async () => {
              (window as unknown as { hudAtShare: unknown }).hudAtShare =
                document.querySelector('[data-testid="transfer-hud"]')
                  ? "visible"
                  : "hidden";
              await new Promise((resolve) => setTimeout(resolve, 1500)); // the sheet is open
            },
          });
        });
        await page.route("**/original/**", async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 1500));
          await route.continue();
        });
        await page.goto("/");
        await page.getByLabel("Username").fill(USER.username);
        await page.getByLabel("Password").fill(USER.password);
        await page
          .getByRole("button", { name: "Sign in", exact: true })
          .click();
        await page
          .getByRole("tab", { name: "All Photos", exact: true })
          .click();
        await page.locator("img.mobile-library__cell").nth(0).click();
        await page.getByRole("button", { name: "Share", exact: true }).click();
        await expect(hud(page)).toContainText("Preparing");
        await page.screenshot({
          path: `${SHOTS}/fix534-share-sheet/preparing-${scheme}.png`,
        });
        await expect
          .poll(() =>
            page.evaluate(
              () => (window as unknown as { hudAtShare: string }).hudAtShare,
            ),
          )
          .toBe("hidden");
        await expect(hud(page)).toHaveCount(0); // sheet open: nothing of ours underneath
        await page.screenshot({
          path: `${SHOTS}/fix534-share-sheet/sheet-open-${scheme}.png`,
        });
        await expect(hud(page)).toContainText("Done"); // only once the sheet is gone
      });
    });
  }
});
