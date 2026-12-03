import { type Page, expect, test } from "@playwright/test";

// #560/#572: the sidebar scrollbar is drawn above the glass title bar, wide and narrow.
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = "e2e/screenshots/fix572";

async function signIn(page: Page) {
  await page.route("**/api/libraries/*/albums", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    for (let i = 0; i < 60; i++) {
      body.tree.push({ id: `X${i}`, kind: "album", title: `Long list album ${i + 1}`, count: 3, cover_id: null, children: [] });
    }
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await expect(page.locator("aside.sidebar").getByText("Long list album 60")).toBeAttached();
}

for (const scheme of ["light", "dark"] as const) {
  for (const width of [1440, 800]) {
    test(`scrollbar above glass bar, ${width} ${scheme}`, async ({ page }, info) => {
      test.skip(info.project.name !== "desktop", "desktop only");
      await page.emulateMedia({ colorScheme: scheme });
      await page.setViewportSize({ width, height: 800 });
      await signIn(page);
      const aside = page.locator("aside.sidebar");
      if (width < 980) {
        await page.locator(".sidebar-toggle").click();
        await expect(aside).toBeVisible();
        await page.waitForTimeout(400);
      }
      const scroller = aside.locator(".sidebar__scroll");
      const geo = await scroller.evaluate((e) => {
        const bar = e.querySelector(".sidebar__titlebar")!.getBoundingClientRect();
        const r = e.getBoundingClientRect();
        return { top: r.top, barTop: bar.top, scrollbar: e.offsetWidth - e.clientWidth, right: r.right, asideRight: e.closest("aside")!.getBoundingClientRect().right };
      });
      // Scroller (and so its scrollbar) starts at the very top, level with the bar.
      expect(geo.barTop).toBe(geo.top);
      // Headless Chromium uses overlay scrollbars (no layout width), so only geometry is asserted.
      await scroller.evaluate((e) => (e.scrollTop = 140));
      await expect(aside).toHaveClass(/sidebar--scrolled/);
      await page.screenshot({ path: `${SHOTS}/${width}-${scheme}-scrolled.png`, clip: { x: 0, y: 0, width: 360, height: 360 } });
    });
  }
}
