import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { type Page, expect, test } from "@playwright/test";

// #590: per-device app icon. Switches Light / Dark / Custom and checks that
// the favicon, apple-touch-icon and manifest links change (and that Light is
// restored). Screenshots + the icon files themselves: e2e/screenshots/feat590/
const USER = { username: "demo-user", password: "demo-user-pass-1" };
const SHOTS = "e2e/screenshots/feat590";

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

// A 128x128 diagonal magenta/teal PNG, no dependencies.
function testPng(): Buffer {
  const size = 128;
  const raw = Buffer.alloc((size * 3 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const o = y * (size * 3 + 1) + 1 + x * 3;
      const t = (x + y) / (2 * size);
      raw[o] = Math.round(220 * (1 - t));
      raw[o + 1] = Math.round(40 + 150 * t);
      raw[o + 2] = Math.round(200 - 60 * t);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

async function signIn(page: Page) {
  await page.goto("/");
  await page.getByLabel("Username").fill(USER.username);
  await page.getByLabel("Password").fill(USER.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByLabel("Username")).toHaveCount(0);
  await page.waitForLoadState("networkidle");
}

async function openDialog(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole("navigation", { name: "Primary" }).getByRole("button", { name: "More" }).click();
    await page.getByRole("button", { name: "App icon (this device)" }).click();
  } else {
    await page.locator(".account-menu__row-trigger").click();
    await page.getByRole("menuitem", { name: "App Icon (This Device)…" }).click();
  }
  await expect(page.getByRole("dialog", { name: "App icon (this device)" })).toBeVisible();
}

const links = (page: Page) =>
  page.evaluate(() => {
    const href = (sel: string) => document.head.querySelector(sel)?.getAttribute("href") ?? null;
    return {
      manifest: href('link[rel="manifest"]'),
      ico: href('link[rel="icon"][sizes="any"]'),
      png32: href('link[rel="icon"][sizes="32x32"]'),
      apple: href('link[rel="apple-touch-icon"]'),
    };
  });

for (const scheme of ["light", "dark"] as const) {
  test(`app icon Light / Dark / Custom (${scheme})`, async ({ page, isMobile }, info) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    mkdirSync(SHOTS, { recursive: true });
    const tag = `${info.project.name}-${scheme}`;
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await signIn(page);

    // A device that never touched the setting keeps the static links.
    expect(await links(page)).toEqual({
      manifest: "/manifest.webmanifest",
      ico: "/favicon.ico",
      png32: "/icons/favicon-32x32.png",
      apple: "/icons/apple-touch-icon.png",
    });

    await openDialog(page, isMobile);
    await page.screenshot({ path: `${SHOTS}/${tag}-1-light.png` });

    // Dark
    await page.getByRole("radio", { name: "Dark" }).click();
    expect((await links(page)).apple).toBe("/app-icons/dark/apple-touch-icon.png");
    const dark = await links(page);
    expect(dark.png32).toBe("/app-icons/dark/favicon-32x32.png");
    const darkManifest = await (await page.request.get(dark.manifest!)).json();
    expect(darkManifest.icons.map((i: { src: string }) => i.src)).toContain("/app-icons/dark/android-chrome-512x512.png");
    await page.screenshot({ path: `${SHOTS}/${tag}-2-dark.png` });
    const darkIcon = await page.request.get(dark.apple!);
    expect(darkIcon.headers()["content-type"]).toBe("image/png");
    writeFileSync(`${SHOTS}/${tag}-icon-dark.png`, await darkIcon.body());

    // Custom: upload, the links get the unguessable versioned URL.
    await page.locator('input[type="file"]').setInputFiles({ name: "icon.png", mimeType: "image/png", buffer: testPng() });
    await expect(page.getByRole("radio", { name: "Custom image" })).toHaveAttribute("aria-checked", "true");
    const custom = await links(page);
    expect(custom.apple).toMatch(/^\/api\/device-app\/icons\/[0-9a-f]{32}\/[\w-]{20,}\/apple-touch-icon\.png\?v=[0-9a-f]{12}$/);
    expect(custom.manifest).toContain("/api/device-app/manifest.webmanifest?icon=custom");
    const customManifest = await (await page.request.get(custom.manifest!)).json();
    expect(customManifest.icons).toHaveLength(4);
    expect(customManifest.icons[0].src).toContain("/api/device-app/icons/");
    // No login needed to read it.
    const anon = await page.context().browser()!.newContext();
    const anonIcon = await anon.request.get(new URL(custom.apple!, page.url()).href);
    expect(anonIcon.status()).toBe(200);
    writeFileSync(`${SHOTS}/${tag}-icon-custom.png`, await anonIcon.body());
    const wrong = await anon.request.get(new URL(custom.apple!.replace(/\/[\w-]{20,}\/apple/, "/aaaaaaaaaaaaaaaaaaaaaaaaaaaa/apple"), page.url()).href);
    expect(wrong.status()).toBe(404);
    await anon.close();
    await expect(page.getByText(/anyone who has the link/i)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/${tag}-3-custom.png` });

    // The choice outlives a reload and a log out (it is not in the session).
    await page.reload();
    expect((await links(page)).apple).toBe(custom.apple);
    await page.request.post("/api/auth/logout", { headers: { "Content-Type": "application/json" } });
    await page.reload();
    expect((await links(page)).apple).toBe(custom.apple);
    await signIn(page);

    // Reset to default
    await openDialog(page, isMobile);
    await page.getByRole("button", { name: "Reset to default" }).click();
    await expect(page.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(await links(page)).toEqual({
      manifest: "/manifest.webmanifest",
      ico: "/favicon.ico",
      png32: "/icons/favicon-32x32.png",
      apple: "/icons/apple-touch-icon.png",
    });
    await page.screenshot({ path: `${SHOTS}/${tag}-4-reset.png` });
    expect((await page.request.get(custom.apple!)).status()).toBe(404);
    expect(errors).toEqual([]);
  });
}
