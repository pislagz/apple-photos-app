import { type Page, expect, test } from "@playwright/test";

// #581: Libraries rows keep their height while data loads, admin pickers are plain
// (value + chevrons), Settings > Advanced is an obvious disclosure row.
// Screenshots: web/e2e/screenshots/fix581/<project>-<scheme>-*.png (gitignored)
const ADMIN = { username: "demo-admin", password: "demo-admin-pass-1" };
const SHOTS = "e2e/screenshots/fix581";

async function signIn(page: Page) {
  await page.goto("/admin");
  await page.getByLabel("Username").fill(ADMIN.username);
  await page.getByLabel("Password").fill(ADMIN.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("navigation", { name: "Admin sections" })).toBeVisible();
}

async function section(page: Page, name: string) {
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name }).click();
  await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
}

for (const scheme of ["light", "dark"] as const) {
  test(`admin polish (${scheme})`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    const tag = `${SHOTS}/${info.project.name}-${scheme}`;
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await signIn(page);
    // Libraries may be the landing screen and already loaded; leave it so it mounts fresh below.
    await section(page, "Devices");

    // Slow network: the list and then every status arrive late.
    let releaseList!: () => void;
    let releaseStatus!: () => void;
    const listGate = new Promise<void>((r) => (releaseList = r));
    const statusGate = new Promise<void>((r) => (releaseStatus = r));
    await page.route("**/api/admin/libraries", async (route) => {
      await listGate;
      await route.continue();
    });
    await page.route("**/api/admin/libraries/*/status", async (route) => {
      await statusGate;
      await route.continue();
    });
    await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name: "Libraries" }).click();
    await expect(page.getByRole("heading", { name: "Libraries", level: 1 })).toBeVisible();

    const skeleton = page.locator(".admin-skeleton");
    await expect(skeleton.first()).toBeVisible();
    const heights = async (selector: string) =>
      page.locator(selector).evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height * 10) / 10));
    const skeletonHeights = await heights(".admin-skeleton");
    expect(skeletonHeights.length).toBeGreaterThan(0);
    await page.screenshot({ path: `${tag}-libraries-1-skeleton.png` });

    releaseList();
    const rows = page.locator(".admin-libraries .admin-row-item .admin-row");
    await expect(rows.first()).toBeVisible();
    const listHeights = await heights(".admin-libraries .admin-row-item .admin-row");
    await page.screenshot({ path: `${tag}-libraries-2-no-status.png` });

    releaseStatus();
    await expect(rows.first().locator(".admin-row__pending")).toHaveCount(0);
    await page.waitForTimeout(300);
    const loadedHeights = await heights(".admin-libraries .admin-row-item .admin-row");
    await page.screenshot({ path: `${tag}-libraries-3-loaded.png` });

    expect(listHeights).toEqual(loadedHeights);
    // The skeleton has the same height as the final rows.
    expect(skeletonHeights[0]).toBe(loadedHeights[0]);

    // Activity: pickers are plain (no border, no background), chevrons visible.
    await section(page, "Activity");
    const select = page.getByLabel("Library", { exact: true });
    await expect(select).toBeVisible();
    const style = await select.evaluate((el) => {
      const s = getComputedStyle(el);
      return { border: s.borderTopWidth, bg: s.backgroundColor };
    });
    expect(style.border).toBe("0px");
    expect(style.bg).toBe("rgba(0, 0, 0, 0)");
    await expect(page.locator(".admin-activity .admin-select__chevrons")).toHaveCount(2);
    await page.screenshot({ path: `${tag}-activity.png`, fullPage: true });

    // Settings: pickers plain too; Advanced is a row with a chevron that turns when opened.
    await section(page, "Settings");
    await expect(page.getByLabel("On computers", { exact: true })).toBeVisible();
    const summary = page.locator("details.admin-disclosure > summary");
    await expect(summary).toContainText("Advanced");
    await expect(summary.locator(".admin-disclosure__chevron")).toBeVisible();
    await summary.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${tag}-settings-advanced-closed.png`, fullPage: true });
    const before = await summary.locator(".admin-disclosure__chevron").evaluate((el) => getComputedStyle(el).transform);
    await summary.click();
    await expect(page.getByLabel("Who can open the app", { exact: true })).toBeVisible();
    const after = await summary.locator(".admin-disclosure__chevron").evaluate((el) => getComputedStyle(el).transform);
    expect(after).not.toBe(before);
    await page.screenshot({ path: `${tag}-settings-advanced-open.png`, fullPage: true });
    expect(errors).toEqual([]);
  });
}
