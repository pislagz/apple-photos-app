import { type Page, expect, test } from "@playwright/test";

// Dev-only login printed by scripts/dev_demo.py for the synthetic demo library.
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = process.env.SHOTS_DIR ?? "e2e/screenshots/fix579";

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
}

// #579: iPhone Months is one card per month (name + year), not day cards.
for (const scheme of ["light", "dark"] as const) {
  test(`iPhone Years / Months / Days (${scheme})`, async ({ page }, info) => {
    test.skip(info.project.name === "desktop", "iPhone layout");
    await page.emulateMedia({ colorScheme: scheme });
    await signIn(page);
    for (const view of ["Years", "Months", "Days"] as const) {
      await page.getByRole("tab", { name: view, exact: true }).click();
      await expect(page.getByRole("tab", { name: view, exact: true })).toHaveAttribute("aria-selected", "true");
      const card = page.getByTestId("period-card").last();
      await expect(card).toBeVisible();
      await expect.poll(() => page.locator(".period-card__image.is-loaded").count(), { timeout: 15000 }).toBeGreaterThan(0);
      const key = (await card.getAttribute("data-period-key"))!;
      expect(key).toMatch(view === "Years" ? /^\d{4}$/ : view === "Months" ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/);
      if (view === "Months") {
        expect(await card.evaluate((el) => el.getBoundingClientRect().height)).toBe(300);
        await expect(card.locator(".period-card__count")).toHaveText(/^\d{4}$/);
      }
      await page.screenshot({ path: `${SHOTS}/iphone-${view.toLowerCase()}-${scheme}.png` });
    }
  });
}

test("iPhone: a Month card opens Days at that month", async ({ page }, info) => {
  test.skip(info.project.name === "desktop", "iPhone layout");
  await signIn(page);
  await page.getByRole("tab", { name: "Months", exact: true }).click();
  const card = page.getByTestId("period-card").last();
  const key = (await card.getAttribute("data-period-key"))!;
  await card.click();
  await expect(page.getByRole("tab", { name: "Days", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(`.period-grid--days [data-period-key^="${key}-"]`).first()).toBeInViewport();
});
