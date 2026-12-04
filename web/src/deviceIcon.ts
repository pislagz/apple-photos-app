// #590: the app icon is a per-device choice (Light default, Dark, or a custom
// image). It lives in this browser's localStorage next to a random device id,
// never in the login session, so logging out or an expired session leaves it
// alone. Safari and the iPhone Home Screen app have separate storage, so the
// choice has to be made in each.
//
// Light touches nothing: index.html's static links and /manifest.webmanifest
// stay as they are. Dark and Custom swap the <head> links to the per-device
// manifest and icon files under /app-icons/dark or /api/device-app (neither
// is cached by the service worker).
import { ApiError, mutate } from "./api";

export type AppIconMode = "light" | "dark" | "custom";

export interface CustomIcon {
  key: string;
  secret: string;
  version: string;
}

interface Saved {
  deviceId: string;
  mode: AppIconMode;
  custom?: CustomIcon;
}

export const APP_ICON_STORAGE_KEY = "fotky.appIcon";
export const MAX_ICON_BYTES = 5 * 1024 * 1024;

function newDeviceId(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

function load(): Saved | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(APP_ICON_STORAGE_KEY) ?? "null") as Saved | null;
    if (parsed && typeof parsed.deviceId === "string" && ["light", "dark", "custom"].includes(parsed.mode)) return parsed;
  } catch {
    // unreadable or storage blocked: behave as a device that never chose
  }
  return null;
}

function save(saved: Saved): void {
  try {
    localStorage.setItem(APP_ICON_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // storage blocked (private mode): the choice still applies until reload
  }
}

function ensureDeviceId(): string {
  return load()?.deviceId ?? newDeviceId();
}

export function getAppIcon(): { mode: AppIconMode; custom?: CustomIcon } {
  const saved = load();
  if (!saved) return { mode: "light" };
  if (saved.mode === "custom" && !saved.custom) return { mode: "light" };
  return { mode: saved.mode, custom: saved.custom };
}

interface Hrefs {
  manifest: string;
  ico: string | null; // null: keep the default /favicon.ico
  png: Record<"16" | "32" | "96", string>;
  apple: string;
}

const LIGHT: Hrefs = {
  manifest: "/manifest.webmanifest",
  ico: null,
  png: { "16": "/icons/favicon-16x16.png", "32": "/icons/favicon-32x32.png", "96": "/icons/favicon-96x96.png" },
  apple: "/icons/apple-touch-icon.png",
};

export function iconHrefs(mode: AppIconMode, custom?: CustomIcon): Hrefs {
  if (mode === "custom" && custom) {
    const base = `/api/device-app/icons/${custom.key}/${custom.secret}`;
    const v = `?v=${custom.version}`;
    const query = new URLSearchParams({ icon: "custom", k: custom.key, s: custom.secret, v: custom.version });
    return {
      manifest: `/api/device-app/manifest.webmanifest?${query}`,
      ico: `${base}/favicon-32x32.png${v}`,
      png: {
        "16": `${base}/favicon-16x16.png${v}`,
        "32": `${base}/favicon-32x32.png${v}`,
        "96": `${base}/favicon-96x96.png${v}`,
      },
      apple: `${base}/apple-touch-icon.png${v}`,
    };
  }
  if (mode === "dark") {
    const base = "/app-icons/dark";
    return {
      manifest: "/api/device-app/manifest.webmanifest?icon=dark",
      ico: `${base}/favicon-32x32.png`,
      png: { "16": `${base}/favicon-16x16.png`, "32": `${base}/favicon-32x32.png`, "96": `${base}/favicon-96x96.png` },
      apple: `${base}/apple-touch-icon.png`,
    };
  }
  return LIGHT;
}

// Replacing the element (not just its href) is what makes browsers re-read a
// tab favicon straight away.
function setLink(selector: string, href: string, type?: string): void {
  const old = document.head.querySelector<HTMLLinkElement>(selector);
  if (!old) return;
  const link = old.cloneNode() as HTMLLinkElement;
  link.setAttribute("href", href);
  if (type) link.setAttribute("type", type);
  else if (selector.includes('sizes="any"')) link.removeAttribute("type");
  old.replaceWith(link);
}

export function applyAppIcon(mode: AppIconMode, custom?: CustomIcon): void {
  const hrefs = iconHrefs(mode, custom);
  setLink('link[rel="manifest"]', hrefs.manifest);
  setLink('link[rel="icon"][sizes="any"]', hrefs.ico ?? "/favicon.ico", hrefs.ico ? "image/png" : undefined);
  for (const size of ["16", "32", "96"] as const) {
    setLink(`link[rel="icon"][sizes="${size}x${size}"]`, hrefs.png[size]);
  }
  setLink('link[rel="apple-touch-icon"]', hrefs.apple);
}

// Called once at startup. A device that never chose stays untouched.
export function installAppIcon(): void {
  const saved = getAppIcon();
  if (saved.mode !== "light") applyAppIcon(saved.mode, saved.custom);
}

export function chooseAppIcon(mode: "light" | "dark"): void {
  const saved = load();
  save({ deviceId: ensureDeviceId(), mode, custom: saved?.custom });
  applyAppIcon(mode);
}

export function selectCustomIcon(): void {
  const saved = load();
  if (!saved?.custom) return;
  save({ ...saved, mode: "custom" });
  applyAppIcon("custom", saved.custom);
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.readAsDataURL(file);
  });
}

export function describeUploadError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return "Sign in again to upload an image.";
    if (error.status === 413) return "That image is too large. Use one under 5 MB.";
    if (error.status === 415) return "Use a PNG, JPEG or WebP image.";
    if (error.status === 422) return "That image is too small. Use one at least 64 px wide.";
  }
  return "Couldn’t use that image. Try another.";
}

// Throws a user-presentable error; nothing changes on failure.
export async function uploadCustomIcon(file: File): Promise<void> {
  if (file.size > MAX_ICON_BYTES) throw new ApiError(413, "too large");
  const deviceId = ensureDeviceId();
  const custom = await mutate<CustomIcon>("PUT", `/api/device-app/${deviceId}`, { image: await readBase64(file) });
  save({ deviceId, mode: "custom", custom });
  applyAppIcon("custom", custom);
}

export async function resetAppIcon(): Promise<void> {
  const saved = load();
  save({ deviceId: saved?.deviceId ?? newDeviceId(), mode: "light" });
  applyAppIcon("light");
  if (saved?.custom) {
    try {
      await mutate("DELETE", `/api/device-app/${saved.deviceId}`);
    } catch {
      // Offline: the server drops it after 90 days unused.
    }
  }
}
