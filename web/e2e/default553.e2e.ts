import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { type APIRequestContext, type Page, expect, request as pwRequest, test } from "@playwright/test";

// #553: default library per user. The demo has one library, so beforeAll registers a
// copy of it ("Second 553 Library", ~5 MB) for demo-user and afterAll removes it again.
const ADMIN = { username: "demo-admin", password: "demo-admin-pass-1" };
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = process.env.SHOTS_DIR ?? "e2e/screenshots";
const BASE = process.env.DEMO_URL ?? "http://127.0.0.1:8000";

let admin: APIRequestContext | undefined;
let secondId: number | undefined;
let copyDir: string | undefined;

test.beforeAll(async () => {
  admin = await pwRequest.newContext({ baseURL: BASE });
  expect((await admin.post("/api/auth/login", { data: ADMIN })).ok()).toBeTruthy();
  const libs = (await (await admin.get("/api/admin/libraries")).json()) as { id: number; path: string }[];
  const demo = libs.find((l) => l.path.endsWith(".photoslibrary"));
  if (!demo) throw new Error("no demo library registered");
  // The server shares this filesystem (dev_demo.py), and a path can only be registered once.
  copyDir = mkdtempSync(join(dirname(dirname(demo.path)), "second553-"));
  const copy = join(copyDir, "Second553.photoslibrary");
  cpSync(demo.path, copy, { recursive: true });
  const res = await admin.post("/api/admin/libraries", {
    data: { path: copy, display_name: "Second 553 Library" },
  });
  expect(res.ok()).toBeTruthy();
  secondId = ((await res.json()) as { id: number }).id;
  const users = (await (await admin.get("/api/admin/users")).json()) as { id: number; username: string }[];
  const user = users.find((u) => u.username === USER.username);
  expect(user).toBeTruthy();
  const grant = await admin.put(`/api/admin/users/${user!.id}/libraries/${secondId}`, { data: {} });
  expect(grant.ok()).toBeTruthy();
});

test.afterAll(async () => {
  if (admin && secondId !== undefined) await admin.delete(`/api/admin/libraries/${secondId}`, { data: {} });
  await admin?.dispose();
  if (copyDir) rmSync(copyDir, { recursive: true, force: true });
});

async function signIn(page: Page, who: { username: string; password: string }, path = "/") {
  await page.goto(path);
  await page.getByLabel("Username").fill(who.username);
  await page.getByLabel("Password").fill(who.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
}

test("iPhone switcher menu and Default library list", async ({ page }, info) => {
  test.skip(info.project.name !== "iphone", "iphone only");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signIn(page, USER, "/more");
  await page.getByRole("button", { name: "Library switcher" }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/553-iphone-more-light.png` });
  await page.getByRole("button", { name: "Library switcher" }).click();
  await expect(page.getByRole("menu", { name: "Library" })).toBeVisible();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/553-iphone-switcher-light.png` });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/553-iphone-switcher-dark.png` });
  await page.keyboard.press("Escape");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  const list = page.getByRole("radiogroup", { name: "Default library" });
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `${SHOTS}/553-iphone-settings-default-light.png` });
});

test("Admin > People default library", async ({ page }, info) => {
  test.skip(info.project.name === "small", "desktop and iphone only");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signIn(page, ADMIN, "/admin");
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name: "People" }).click();
  await page.getByRole("button", { name: /demo-user/ }).first().click();
  const select = page.getByRole("combobox", { name: "Default library for demo-user" });
  await select.scrollIntoViewIfNeeded();
  await expect(select).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/553-admin-user-default-${info.project.name}.png` });
});

test("Mac account menu Default Library submenu", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "desktop only");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await signIn(page, USER, "/");
  await page.getByRole("button", { name: "Account menu" }).click();
  await page.getByRole("menuitem", { name: /Default Library/ }).hover();
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/553-desktop-default-submenu.png` });
});
