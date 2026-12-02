import { mkdirSync } from "node:fs";
import { expect, test } from "@playwright/test";

// #580: the Mac sidebar's folder tree starts collapsed; only a clicked folder opens.
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const OUT = "e2e/screenshots/fix580";

for (const scheme of ["light", "dark"] as const) {
  test(`sidebar folders start collapsed (${scheme})`, async ({ page }, info) => {
    test.skip(info.project.name !== "desktop", "desktop layout only");
    mkdirSync(OUT, { recursive: true });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await page.getByLabel("Username").fill(USER.username);
    await page.getByLabel("Password").fill(USER.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    const folders = page.locator("details.sidebar__folder");
    await expect(folders.first()).toBeAttached();
    const n = await folders.count();
    for (let i = 0; i < n; i++) await expect(folders.nth(i)).not.toHaveAttribute("open", "");
    const sidebar = page.locator(".sidebar").first();
    await sidebar.screenshot({ path: `${OUT}/desktop-${scheme}-fresh.png` });

    await folders.first().locator("> summary").click();
    await expect(folders.first()).toHaveAttribute("open", "");
    for (let i = 1; i < n; i++) {
      // Nested folders inside the opened one stay closed too.
      await expect(folders.nth(i)).not.toHaveAttribute("open", "");
    }
    await sidebar.screenshot({ path: `${OUT}/desktop-${scheme}-one-expanded.png` });
  });
}
