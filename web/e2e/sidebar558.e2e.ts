import { type Page, expect, test } from "@playwright/test";

// #558: the toggle stays clickable while the narrow overlay is open.
const ADMIN = { username: "demo-admin", password: "demo-admin-pass-1" };
const SHOTS = "e2e-shots-558";

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await expect(page.locator(".shell__toolbar .segmented-control")).toBeVisible({ timeout: 20000 });
}

for (const { name, width, height } of [
  { name: "narrow", width: 800, height: 700 },
  { name: "wide", width: 1440, height: 900 },
]) {
  test(`toggle visible and working, ${name} window`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop layout only");
    await page.setViewportSize({ width, height });
    await signIn(page);
    await page.waitForTimeout(450);
    const side = page.locator("aside.sidebar");
    if (name === "narrow") {
      await expect(page.getByRole("button", { name: "Show sidebar" })).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${name}-closed.png` });
      await page.getByRole("button", { name: "Show sidebar" }).click();
    } else {
      await expect(side).toBeVisible();
      await page.screenshot({ path: `${SHOTS}/${name}-open.png` });
    }
    await page.waitForTimeout(400);
    await expect(side).toBeVisible();
    if (name === "narrow") await page.screenshot({ path: `${SHOTS}/${name}-open.png` });
    // A real click must reach the button, not the sidebar covering it.
    await page.getByRole("button", { name: "Hide sidebar" }).click();
    await page.waitForTimeout(400);
    await expect(side).toBeHidden();
    await page.screenshot({ path: `${SHOTS}/${name}-hidden.png` });
    await expect(page.getByRole("button", { name: "Show sidebar" })).toBeVisible();
  });
}
