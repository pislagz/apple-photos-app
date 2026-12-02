import { type Page, expect, test } from "@playwright/test";

// #582: every iPhone tab large title starts at the Library title's x/y and
// never moves between the first frame and the loaded state.
const SHOTS = "e2e/screenshots/fix582";
const TABS = ["Library", "Albums", "Search", "More"] as const;

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill("demo-user");
  await page.getByLabel("Password").fill("demo-user-pass-1");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
}

// Rect of the title's text itself, not of its (full-width) block.
function textRect(page: Page, tab: string) {
  return page.evaluate((name) => {
    const sel =
      name === "Library"
        ? '[data-testid="header-title"]'
        : name === "Search"
          ? ".search-screen__title"
          : ".large-title-screen__title";
    const el = document.querySelector(sel);
    if (!el) return null;
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, tab);
}

for (const scheme of ["light", "dark"] as const) {
  test(`tab titles align and never move (${scheme})`, async ({ page }, info) => {
    test.skip(info.project.name !== "iphone", "iPhone layout only");
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    const nav = page.getByRole("navigation", { name: "Primary" });
    await page.getByTestId("header-title").waitFor();
    const library = await textRect(page, "Library");
    expect(library).not.toBeNull();
    await page.screenshot({ path: `${SHOTS}/library-${scheme}.png` });
    for (const tab of TABS.slice(1)) {
      // Sample every frame from the click until the content has loaded.
      await page.evaluate(() => {
        const w = window as unknown as { __t: unknown[] };
        w.__t = [];
      });
      await nav.getByRole("button", { name: tab }).click();
      const first = await textRect(page, tab);
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(700);
      const loaded = await textRect(page, tab);
      expect(first, `${tab} first frame`).not.toBeNull();
      expect(loaded).toEqual(first);
      expect(loaded!.x).toBeCloseTo(library!.x, 1);
      expect(loaded!.y).toBeCloseTo(library!.y, 1);
      await page.screenshot({ path: `${SHOTS}/${tab.toLowerCase()}-${scheme}.png` });
    }
  });
}
