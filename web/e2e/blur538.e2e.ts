import { type Page, expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";

// #538: the top blur / scrim sits UNDER header text and buttons. Scrolled
// content under the header, iPhone viewport. Screenshots: e2e/screenshots/538-*.png.
const USER = { username: "demo-user", password: "demo-user-pass-1" };

test.beforeEach(({}, info) => {
  test.skip(info.project.name !== "iphone", "iPhone viewport only");
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.locator(".tab-bar")).toBeVisible({ timeout: 20000 });
}

// Header text and controls must not sit inside a backdrop-filter element, and no
// positioned layer with a filter may be painted after (above) them. elementsFromPoint
// skips pointer-events:none layers, so this walks the DOM and computed styles instead.
async function expectOnTop(page: Page, sel: string) {
  const problems = await page.locator(sel).first().evaluate((el) => {
    const out: string[] = [];
    const filtered = (n: Element) => {
      const cs = getComputedStyle(n);
      return (cs.backdropFilter || cs.getPropertyValue("-webkit-backdrop-filter") || "none") !== "none";
    };
    for (let n: Element | null = el.parentElement; n && n !== document.body; n = n.parentElement) {
      if (filtered(n)) out.push(`ancestor with backdrop-filter: ${n.className}`);
    }
    const r = el.getBoundingClientRect();
    for (const n of document.querySelectorAll("*")) {
      if (n === el || n.contains(el) || el.contains(n) || !filtered(n)) continue;
      const nr = n.getBoundingClientRect();
      const overlaps = nr.left < r.right && nr.right > r.left && nr.top < r.bottom && nr.bottom > r.top;
      // DOCUMENT_POSITION_FOLLOWING (4): n comes after el, so it paints above at equal z-index.
      if (overlaps && el.compareDocumentPosition(n) & 4 && getComputedStyle(n).zIndex !== "-1") {
        const cz = Number(getComputedStyle(n).zIndex) || 0;
        if (cz >= 0 && !n.closest(".tab-bar,.mobile-library__view-switch")) out.push(`later blur layer over it: ${n.className}`);
      }
    }
    return out;
  });
  expect(problems, `${sel} is covered or blurred`).toEqual([]);
}

test("#538 Library header is sharp over scrolled photos", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.locator(".tab-bar").getByRole("button", { name: "Library" }).click();
  await page.getByRole("tab", { name: "All Photos" }).click();
  const scroller = page.locator(".mobile-library__scroll:visible").first();
  await expect(async () => {
    await scroller.evaluate((el) => (el.scrollTop = Math.max(0, el.scrollHeight / 2)));
    await page.waitForTimeout(300);
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  }).toPass({ timeout: 10000 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: "e2e/screenshots/538-library-all.png" });
  // The blur layer must span the status bar through the buttons and extend below them.
  const reach = await page.evaluate(() => {
    const bg = document.querySelector(".top-blur") as HTMLElement;
    const r = bg.getBoundingClientRect();
    const cs = getComputedStyle(bg);
    const lowest = Math.max(
      ...[".mobile-library__large-title", ".mobile-library__subtitle", ".mobile-library__select-button"].map(
        (s) => document.querySelector(s)?.getBoundingClientRect().bottom ?? 0,
      ),
    );
    return { top: r.top, bottom: r.bottom, lowest, blur: cs.backdropFilter, mask: cs.maskImage || cs.webkitMaskImage };
  });
  expect(reach.top).toBeLessThanOrEqual(0);
  expect(reach.bottom).toBeGreaterThanOrEqual(reach.lowest + 16);
  expect(reach.blur).toMatch(/blur\(/);
  expect(reach.mask).toContain("linear-gradient");
  for (const sel of [".mobile-library__large-title", ".mobile-library__subtitle", ".mobile-library__select-button"]) {
    if (await page.locator(`${sel}:visible`).count()) await expectOnTop(page, `${sel}:visible`);
  }
});

test("#538 viewer header is sharp over the photo", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.locator(".tab-bar").getByRole("button", { name: "Library" }).click();
  await page.getByRole("tab", { name: "All Photos" }).click();
  await page.locator(".mobile-library__scroll:visible img").first().click();
  await expect(page.locator(".mobile-viewer__topbar")).toBeVisible();
  await page.waitForTimeout(800);
  await page.screenshot({ path: "e2e/screenshots/538-viewer.png" });
  for (const sel of [".mobile-viewer__title-primary", ".mobile-viewer__topbar .mobile-viewer__icon-button"]) {
    if (await page.locator(sel).count()) await expectOnTop(page, sel);
  }
});

const shot = (page: Page, name: string) => page.screenshot({ path: `e2e/screenshots/538-${name}.png` });

async function scrollUnder(page: Page, sel: string) {
  const scroller = page.locator(`${sel}:visible`).first();
  await scroller.evaluate((el) => (el.scrollTop = Math.min(el.scrollHeight, 400)));
  await page.waitForTimeout(500);
}

test("#538 Collections (Albums) large title and bar blur are sharp", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Albums" }).click();
  await expect(page.locator(".large-title-screen").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await shot(page, "collections-rest");
  const scroll = page.getByTestId("large-title-scroll");
  await scroll.evaluate((el) => (el.scrollTop = Math.min(el.scrollHeight - el.clientHeight, 200)));
  await page.waitForTimeout(500);
  await shot(page, "collections-scrolled");
  await expectOnTop(page, ".large-title-bar__title");
  await expectOnTop(page, ".tab-bar__label >> nth=0");
});

test("#538 album view header is sharp over scrolled photos", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Albums" }).click();
  const tile = page.locator(".album-card").first();
  await expect(tile).toBeVisible({ timeout: 15000 });
  await tile.click();
  await expect(page.locator(".mobile-library__top-bar--nav")).toBeVisible();
  await page.waitForTimeout(800);
  await scrollUnder(page, ".mobile-library__scroll");
  await shot(page, "album");
  for (const sel of [".mobile-library__back", ".mobile-library__top-bar--nav h1"]) {
    if (await page.locator(`${sel}:visible`).count()) await expectOnTop(page, `${sel}:visible`);
  }
});

test("#538 search screen is sharp", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "Search", exact: true }).click();
  const field = page.getByRole("searchbox", { name: "Search photos" });
  await field.fill("a");
  await page.waitForTimeout(1200);
  await shot(page, "search");
  await expectOnTop(page, ".search-box");
});

test("#538 viewer Info sheet is sharp", async ({ page }) => {
  mkdirSync("e2e/screenshots", { recursive: true });
  await signIn(page);
  await page.locator(".tab-bar").getByRole("button", { name: "Library" }).click();
  await page.getByRole("tab", { name: "All Photos" }).click();
  await page.locator(".mobile-library__scroll:visible img").first().click();
  await page.getByRole("button", { name: "Info", exact: true }).click();
  const sheet = page.getByTestId("viewer-info-sheet");
  await expect(sheet).toBeVisible();
  await page.waitForTimeout(800);
  await shot(page, "sheet");
  await expectOnTop(page, '[data-testid="viewer-info-sheet"] h2, [data-testid="viewer-info-sheet"] button');
});

// Guard: in every phone view, no backdrop-filter element contains the header text or
// buttons (a button may carry its OWN glass; that is the button, not a layer over others).
async function noFilteredAncestors(page: Page, selectors: string[]) {
  const bad = await page.evaluate((sels) => {
    const out: string[] = [];
    const filtered = (n: Element) => {
      const cs = getComputedStyle(n);
      return (cs.backdropFilter || cs.getPropertyValue("-webkit-backdrop-filter") || "none") !== "none";
    };
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        if (!(el as HTMLElement).offsetParent && getComputedStyle(el).position !== "fixed") continue;
        const own = el.closest("button, a");
        for (let n: Element | null = el.parentElement; n && n !== document.body; n = n.parentElement) {
          if (n === own) continue;
          if (filtered(n)) out.push(`${sel} inside ${n.className}`);
        }
      }
    }
    return out;
  }, selectors);
  expect(bad).toEqual([]);
}

test("#538 guard: Library, viewer, Albums, More, Search and Admin have no filtered ancestor over header text", async ({ page }) => {
  await signIn(page);
  const nav = page.getByRole("navigation", { name: "Primary" });
  const common = [".tab-bar__label"];
  await nav.getByRole("button", { name: "Library" }).click();
  for (const view of ["Years", "Months", "Days", "All Photos"]) {
    await page.getByRole("tab", { name: view }).click();
    await page.waitForTimeout(300);
    await noFilteredAncestors(page, [
      ...common,
      ".mobile-library__top-bar *",
      ".mobile-library__large-title",
      ".mobile-library__subtitle",
      ".mobile-library__select-button",
    ]);
  }
  await page.locator(".mobile-library__scroll:visible img").first().click();
  await expect(page.locator(".mobile-viewer__topbar")).toBeVisible();
  await noFilteredAncestors(page, [".mobile-viewer__topbar *", ".mobile-viewer__bottombar *"]);
  await page.getByRole("button", { name: "Close" }).click();
  for (const name of ["Albums", "More"]) {
    await nav.getByRole("button", { name }).click();
    await page.waitForTimeout(300);
    await noFilteredAncestors(page, [...common, ".large-title-bar *", ".large-title-screen__title"]);
  }
  await nav.getByRole("button", { name: "Search", exact: true }).click();
  await noFilteredAncestors(page, [...common, ".search-screen *"]);
  await page.goto("/admin");
  await page.waitForTimeout(800);
  await noFilteredAncestors(page, [".admin-nav *", ".admin-main h1"]);
});

// Sharpness: with only the blur layer on (tint hidden), the title's ink pixels are the
// same whether real photos or a flat colour are behind it.
test("#538 Library title pixels are identical with and without photos under the blur", async ({ browser }) => {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    colorScheme: "dark",
  });
  const page = await ctx.newPage();
  await signIn(page);
  await page.locator(".tab-bar").getByRole("button", { name: "Library" }).click();
  await page.getByRole("tab", { name: "All Photos" }).click();
  const scroller = page.locator(".mobile-library__scroll:visible").first();
  await expect(async () => {
    await scroller.evaluate((el) => (el.scrollTop = 600));
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(100);
  }).toPass({ timeout: 10000 });
  await page.evaluate(() => document.querySelectorAll<HTMLElement>(".top-tint").forEach((e) => (e.style.display = "none")));
  await page.waitForTimeout(500);
  const title = page.locator(".mobile-library__large-title:visible").first();
  const box = (await title.boundingBox())!;
  const clip = { x: box.x, y: box.y, width: Math.min(box.width, 200), height: box.height };
  const ink = async () => {
    const png = await page.screenshot({ clip });
    return await page.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const d = g.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) n++;
      return n;
    }, png.toString("base64"));
  };
  const over = await ink();
  await scroller.evaluate((el) => ((el as HTMLElement).style.visibility = "hidden"));
  await page.waitForTimeout(200);
  const flat = await ink();
  expect(over).toBeGreaterThan(50);
  expect(Math.abs(over - flat) / flat).toBeLessThan(0.05);
  await ctx.close();
});
