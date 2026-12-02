import { expect, test, type Page } from "@playwright/test";

// #578: Photo Format panel fits the window; iPhone ••• menu offers Download
// Unmodified Original for edited items only (has_edited patched as in #535).
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = "e2e/screenshots/fix578";

async function signIn(page: Page, edited = false) {
  if (edited) {
    await page.route(/\/api\/libraries\/\d+\/assets\/[^/?]+$/, async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...(await response.json()), has_edited: true } });
    });
  }
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
}

for (const scheme of ["light", "dark"] as const) {
  test(`desktop Photo Format panel fits, ${scheme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop only");
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    for (const [name, size] of [["1280x720", { width: 1280, height: 720 }], ["narrow", { width: 1000, height: 480 }]] as const) {
      await page.setViewportSize(size);
      await page.reload();
      await page.waitForLoadState("networkidle");
      await page.getByRole("button", { name: "Account menu" }).click();
      await page.getByRole("menuitem", { name: "Photo Format" }).click();
      const sub = page.locator('[data-submenu="format"]');
      await expect(sub).toBeVisible();
      await expect(sub).not.toContainText("On Mac");
      await page.waitForTimeout(400);
      const box = (await sub.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(size.width);
      expect(box.y + box.height).toBeLessThanOrEqual(size.height);
      await page.screenshot({ path: `${SHOTS}/desktop-${scheme}-${name}.png` });
    }
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`iPhone ••• menu on an edited item, ${scheme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "iphone", "iPhone only");
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page, true);
    await page.locator("[data-asset-id]").first().click();
    await page.getByTestId("mobile-viewer").getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: "Download Unmodified Original" })).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/iphone-${scheme}-more-menu-edited.png` });
  });

  test(`iPhone More > Photo Format, ${scheme}`, async ({ page }, info) => {
    test.skip(info.project.name !== "iphone", "iPhone only");
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "More" }).click();
    const group = page.getByRole("radiogroup", { name: "Photo Format" });
    await group.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await page.screenshot({ path: `${SHOTS}/iphone-${scheme}-photo-format.png` });
  });
}

test("iPhone ••• menu on an unedited item has no Unmodified Original", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "iPhone only");
  await signIn(page);
  await page.locator("[data-asset-id]").first().click();
  await page.getByTestId("mobile-viewer").getByRole("button", { name: "More" }).click();
  await page.waitForTimeout(800);
  await expect(page.getByRole("menuitem", { name: "Download Unmodified Original" })).toHaveCount(0);
});
