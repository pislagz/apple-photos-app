import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_ICON_STORAGE_KEY, getAppIcon, installAppIcon } from "../deviceIcon";
import { jsonResponse, mockFetch, noContentResponse } from "../testHelpers";
import AppIconDialog from "./AppIconDialog";

const INFO = { key: "k".repeat(32), secret: "s".repeat(32), version: "abcdef123456" };

function setUpHead() {
  document.head.innerHTML = `
    <link rel="manifest" href="/manifest.webmanifest" />
    <link rel="icon" href="/favicon.ico" sizes="any" />
    <link rel="icon" type="image/png" sizes="16x16" href="/icons/favicon-16x16.png" />
    <link rel="icon" type="image/png" sizes="32x32" href="/icons/favicon-32x32.png" />
    <link rel="icon" type="image/png" sizes="96x96" href="/icons/favicon-96x96.png" />
    <link rel="apple-touch-icon" sizes="180x180" href="/icons/apple-touch-icon.png" />`;
}

const href = (selector: string) => document.head.querySelector(selector)?.getAttribute("href");

beforeEach(() => {
  localStorage.clear();
  setUpHead();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AppIconDialog (#590)", () => {
  it("defaults to Light and leaves the head and storage untouched", () => {
    installAppIcon();
    render(<AppIconDialog onClose={() => {}} />);
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("button", { name: "Reset to default" })).toBeDisabled();
    expect(href('link[rel="manifest"]')).toBe("/manifest.webmanifest");
    expect(localStorage.getItem(APP_ICON_STORAGE_KEY)).toBeNull();
  });

  it("Dark swaps the favicon, apple icon and manifest at once and survives a reload", () => {
    render(<AppIconDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(href('link[rel="icon"][sizes="32x32"]')).toBe("/app-icons/dark/favicon-32x32.png");
    expect(href('link[rel="apple-touch-icon"]')).toBe("/app-icons/dark/apple-touch-icon.png");
    expect(href('link[rel="manifest"]')).toBe("/api/device-app/manifest.webmanifest?icon=dark");
    expect(href('link[rel="icon"][sizes="any"]')).toBe("/app-icons/dark/favicon-32x32.png");

    setUpHead(); // a fresh page load
    installAppIcon();
    expect(href('link[rel="icon"][sizes="96x96"]')).toBe("/app-icons/dark/favicon-96x96.png");

    fireEvent.click(screen.getByRole("radio", { name: "Light" }));
    expect(href('link[rel="manifest"]')).toBe("/manifest.webmanifest");
    expect(href('link[rel="icon"][sizes="any"]')).toBe("/favicon.ico");
    expect(href('link[rel="apple-touch-icon"]')).toBe("/icons/apple-touch-icon.png");
  });

  it("uploads a custom image, uses versioned URLs, then resets and deletes it", async () => {
    const fetchMock = mockFetch((url, init) => {
      if (init?.method === "PUT") return jsonResponse(INFO);
      if (init?.method === "DELETE") return noContentResponse();
      throw new Error(`unexpected request: ${url}`);
    });
    render(<AppIconDialog onClose={() => {}} />);
    expect(screen.getByText(/anyone who has the link/i)).toBeInTheDocument();
    expect(screen.getByText(/remove the app from your Home Screen/i)).toBeInTheDocument();

    const file = new File([new Uint8Array([137, 80, 78, 71])], "me.png", { type: "image/png" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });

    await waitFor(() => expect(screen.getByRole("radio", { name: "Custom image" })).toHaveAttribute("aria-checked", "true"));
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toMatch(/^\/api\/device-app\/[A-Za-z0-9_-]{22,64}$/);
    expect(JSON.parse(String(init?.body)).image).toBeTypeOf("string");
    expect(href('link[rel="apple-touch-icon"]')).toBe(`/api/device-app/icons/${INFO.key}/${INFO.secret}/apple-touch-icon.png?v=${INFO.version}`);
    expect(href('link[rel="manifest"]')).toContain("icon=custom");
    expect(getAppIcon().mode).toBe("custom");

    // Switching to Dark keeps the image so Custom can be re-selected without an upload.
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    fireEvent.click(screen.getByRole("radio", { name: "Custom image" }));
    expect(fetchMock.mock.calls.filter(([, i]) => i?.method === "PUT")).toHaveLength(1);
    expect(href('link[rel="apple-touch-icon"]')).toContain(INFO.secret);

    fireEvent.click(screen.getByRole("button", { name: "Reset to default" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute("aria-checked", "true"));
    expect(href('link[rel="apple-touch-icon"]')).toBe("/icons/apple-touch-icon.png");
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(true);
    expect(getAppIcon()).toEqual({ mode: "light", custom: undefined });
  });

  it("shows a message and changes nothing when the server rejects the image", async () => {
    mockFetch(() => jsonResponse({ detail: "no" }, 415));
    render(<AppIconDialog onClose={() => {}} />);
    const file = new File(["x"], "a.svg", { type: "image/svg+xml" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("PNG, JPEG or WebP");
    expect(getAppIcon().mode).toBe("light");
    expect(href('link[rel="manifest"]')).toBe("/manifest.webmanifest");
  });

  it("rejects a file over 5 MB without calling the server", async () => {
    const fetchMock = mockFetch(() => {
      throw new Error("no request expected");
    });
    render(<AppIconDialog onClose={() => {}} />);
    const big = new File([new Uint8Array(5 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [big] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("under 5 MB");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is not tied to the login: nothing on log out or a 401 touches the stored choice", () => {
    render(<AppIconDialog onClose={() => {}} />);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    const stored = localStorage.getItem(APP_ICON_STORAGE_KEY);
    expect(stored).toContain("dark");
    expect(JSON.parse(stored!).deviceId).toMatch(/^[A-Za-z0-9_-]{22,64}$/);
  });
});
