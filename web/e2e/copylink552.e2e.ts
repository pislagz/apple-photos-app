import { expect, test, type Page } from "@playwright/test";

// #552: Copy Link only while the library is shared with another user.
// Screenshots go to e2e/screenshots/552-*.png (gitignored).
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const ADMIN = { username: "demo-admin", password: "demo-admin-pass-1" };
const SHOTS = "e2e/screenshots";
const OTHER = { username: "demo-sharer-552", password: "demo-sharer-pass-552" };

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
}

// Admin API from a separate context so the viewer's own session is untouched.
async function setShared(baseURL: string, shared: boolean) {
  const { request } = await import("@playwright/test");
  const api = await request.newContext({ baseURL, extraHTTPHeaders: { Origin: baseURL, "Content-Type": "application/json" } });
  await api.post("/api/auth/login", { data: { username: ADMIN.username, password: ADMIN.password } });
  const libraries = (await (await api.get("/api/admin/libraries")).json()) as { id: number }[];
  const users = (await (await api.get("/api/admin/users")).json()) as { id: number; username: string }[];
  let other = users.find((u) => u.username === OTHER.username);
  if (!other && shared) {
    other = (await (await api.post("/api/admin/users", { data: { ...OTHER, role: "user" } })).json()) as { id: number; username: string };
  }
  if (other) {
    const url = `/api/admin/users/${other.id}/libraries/${libraries[0].id}`;
    const response = shared ? await api.put(url) : await api.delete(url);
    expect(response.ok()).toBeTruthy();
  }
  // The demo admin is assigned to the library too, so it counts as "another user".
  const adminUrl = `/api/admin/users/1/libraries/${libraries[0].id}`;
  const adminResponse = shared ? await api.put(adminUrl) : await api.delete(adminUrl);
  expect(adminResponse.ok()).toBeTruthy();
  await api.dispose();
}

test.afterAll(async ({}, info) => {
  await setShared(String(info.project.use.baseURL ?? process.env.DEMO_URL ?? "http://127.0.0.1:8000"), false);
});

async function openMenu(page: Page, project: string) {
  if (project === "desktop") {
    await page.locator("[data-asset-id]").nth(2).dispatchEvent("contextmenu", { clientX: 600, clientY: 300, bubbles: true });
    const menu = page.getByTestId("context-menu");
    await expect(menu).toBeVisible();
    return menu;
  }
  await page.getByRole("tab", { name: "All Photos", exact: true }).click();
  await page.locator("img.mobile-library__cell").nth(0).click();
  await page.waitForTimeout(600);
  await page.getByTestId("mobile-viewer").getByRole("button", { name: "More" }).tap();
  const menu = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  return menu;
}

for (const shared of [false, true]) {
  test(`menu ${shared ? "with" : "without"} Copy Link`, async ({ page, baseURL }, info) => {
    test.skip(info.project.name === "small", "iphone and desktop only");
    await setShared(baseURL!, shared);
    await signIn(page);
    await page.waitForTimeout(500);
    const menu = await openMenu(page, info.project.name);
    const link = menu.getByRole("menuitem", { name: "Copy Link" });
    if (shared) await expect(link).toBeVisible();
    else await expect(link).toHaveCount(0);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${SHOTS}/552-${info.project.name}-${shared ? "with" : "without"}-copy-link.png` });
  });
}
