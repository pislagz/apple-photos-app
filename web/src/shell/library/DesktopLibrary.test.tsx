import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssetDetailResponse, AssetListItem } from "../../api";
import { jsonResponse, mockFetch } from "../../testHelpers";
import DesktopLibrary from "./DesktopLibrary";
import { setTransferFormat } from "../export/transferFormat";
import { useFakeLayout } from "../../testLayout";
import { setSharedLibraries } from "../viewer/librarySharing";

// Virtualized grids need a sized viewport; jsdom has none (#88).
// 912 px at the default 150 px edge (2 px gap) is exactly 6 columns, which these key-move tests assume.
useFakeLayout({ width: 912 });

function makeItem(id: string, date: string, overrides: Partial<AssetListItem> = {}): AssetListItem {
  return {
    id,
    filename: `${id}.jpg`,
    date,
    is_video: false,
    is_live_photo: false,
    favorite: false,
    width: 100,
    height: 100,
    duration: null,
    ...overrides,
  };
}

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
  localStorage.clear();
});

// Mirrors the server's `/summary` buckets (oldest first, up to 5 key photos).
function computeSummary(items: AssetListItem[]) {
  const bucket = (length: number) => {
    const byKey = new Map<string, { count: number; ids: string[] }>();
    for (const item of items) {
      if (!item.date) continue;
      const key = item.date.slice(0, length);
      const entry = byKey.get(key) ?? { count: 0, ids: [] };
      entry.count += 1;
      if (entry.ids.length < 5) entry.ids.push(item.id);
      byKey.set(key, entry);
    }
    return [...byKey.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  };
  return {
    years: bucket(4).map(([key, { count, ids }]) => ({ key, count, key_asset_ids: ids })),
    months: bucket(7).map(([key, { count, ids }]) => ({ key, count, key_asset_ids: ids })),
    days: bucket(10).map(([key, { count, ids }]) => ({ key, count, key_asset_ids: ids })),
  };
}

function periodCards(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('[data-testid="period-card"]'));
}

function mockAssets(items: AssetListItem[], maxPage = Infinity) {
  return mockFetch((url) => {
    if (url === "/api/libraries/1/summary") return computeSummary(items);
    const match = url.match(/^\/api\/libraries\/1\/assets\?(.*)$/);
    if (match) {
      const params = new URLSearchParams(match[1]);
      const limit = Math.min(Number(params.get("limit")), maxPage);
      const cursor = params.get("cursor");
      const startIndex = cursor ? items.findIndex((item) => item.id === cursor) + 1 : 0;
      const page = items.slice(startIndex, startIndex + limit);
      const nextIndex = startIndex + limit;
      return { items: page, next_cursor: nextIndex < items.length ? items[nextIndex - 1].id : null };
    }
    throw new Error(`unexpected request: ${url}`);
  });
}

function cells(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll('[data-testid="library-cell"]'));
}

// Explicit timeout for the few waits that outlast the 1 s default under CPU load (#201).
const SLOW_WAIT = { timeout: 12000 };
// Per-test limit for the 300-cell tests. Their waits (SLOW_WAIT, 8 s) must be
// able to finish inside it, so the 5 s vitest default would cut them off on a
// starved CPU (#465). Last resort: the work is a real 300-cell render, not a sleep.
const SLOW_TEST = 30000;

// #552: Copy Link shows only for a shared library; most tests want it on.
beforeEach(() => setSharedLibraries([1]));

describe("DesktopLibrary", () => {
  it("renders thumbnails from the thumb endpoint and never requests an original or /hidden", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    const fetchMock = mockAssets(items);

    render(<DesktopLibrary libraryId={1} />);

    const images = await screen.findAllByRole("img");
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img.getAttribute("src")).toContain("/thumb/");
      expect(img.getAttribute("src")).not.toContain("/original/");
    }
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("/hidden");
    }
  });

  it("switches between Years, Months, and All Photos (no Days tab); Years and Months are card grids, not photo grids", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2023-02-02T10:00:00")];
    mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    // Opens on All Photos so a double-click on a tile opens the photo (#265).
    expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("tab", { name: "Days" })).toBeNull();
    expect(periodCards(container)).toHaveLength(0);

    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    await waitFor(() => expect(periodCards(container)).toHaveLength(2));
    // Oldest on top; no photo cells in this view.
    expect(periodCards(container).map((c) => c.getAttribute("data-period-key"))).toEqual(["2023", "2024"]);
    expect(cells(container)).toHaveLength(0);

    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await waitFor(() => expect(periodCards(container)).toHaveLength(0));
    expect(cells(container).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    await waitFor(() => expect(periodCards(container).map((c) => c.getAttribute("data-period-key"))).toEqual(["2023-02", "2024-05"]));
    expect(screen.getByText("Feb 2023")).toBeInTheDocument();
  });

  it("Years and Months open scrolled to the newest card, also when switching in (#307)", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2023-02-02T10:00:00")];
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");

    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    await waitFor(() => expect(periodCards(container)).toHaveLength(2));
    expect(grid.scrollTop).toBe(1_000_000);

    grid.scrollTop = 0;
    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    await waitFor(() => expect(screen.getByText("Feb 2023")).toBeInTheDocument());
    expect(grid.scrollTop).toBe(1_000_000);
  });

  it("requests only the summary and key-photo thumbnails for Years, never the full photo list again", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2023-02-02T10:00:00")];
    const fetchMock = mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} initialView="years" />);
    await waitFor(() => expect(periodCards(container)).toHaveLength(2));
    const urls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(urls.filter((u) => u.includes("/summary"))).toHaveLength(1);
    expect(urls.some((u) => u.includes("/original/"))).toBe(false);
  });

  it("shows a favorite heart and video duration from asset data", async () => {
    const items = [
      makeItem("fav", "2024-05-10T10:00:00", { favorite: true }),
      makeItem("vid", "2024-05-09T10:00:00", { is_video: true, duration: 125 }),
    ];
    mockAssets(items);

    render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    expect(screen.getByLabelText("Favorite")).toBeInTheDocument();
    expect(screen.getByText("2:05")).toBeInTheDocument();
  });

  it("selected tile has no check badge, exposes aria-selected, and never flashes on click (F2)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mockAssets([makeItem("a1", "2024-05-10T10:00:00", { favorite: true }), makeItem("a2", "2024-05-09T10:00:00")]);
      const { container } = render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      const [first, second] = cells(container);
      expect(first.querySelector(".desktop-library__check")).toBeNull();
      expect(first).toHaveAttribute("aria-selected", "false");

      fireEvent.click(first);
      expect(first).toHaveAttribute("data-selected", "true");
      expect(first).not.toHaveAttribute("data-flash");
      expect(first).toHaveAttribute("aria-selected", "true");
      expect(second).toHaveAttribute("aria-selected", "false");
      expect(container.querySelector(".desktop-library__check")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(160);
      });
      expect(first).toHaveAttribute("data-selected", "true");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the keyboard-focused cell selected and focusable (#208)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const [cell] = cells(container);
    fireEvent.click(cell);
    cell.focus();
    expect(document.activeElement).toBe(cell);
    expect(cell).toHaveAttribute("data-selected", "true");
  });

  it("zoom slider changes the requested thumb size between grid and grid2x", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockAssets(items);

    render(<DesktopLibrary libraryId={1} />);
    const [img] = await screen.findAllByRole("img");
    expect(img.getAttribute("src")).toContain("size=grid");
    expect(img.getAttribute("src")).not.toContain("size=grid2x");

    fireEvent.change(screen.getByLabelText("Zoom"), { target: { value: "4" } });
    await waitFor(() => expect(img.getAttribute("src")).toContain("size=grid2x"));
  });

  it("supports click, cmd-click, shift-range, cmd-A, and Escape selection", async () => {
    const items = Array.from({ length: 5 }, (_, i) =>
      makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`),
    );
    mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");

    fireEvent.click(cells(container)[0]);
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^1 of [0-9]+\+? selected/);
    expect(cells(container)[0]).toHaveAttribute("data-selected", "true");

    fireEvent.click(cells(container)[2], { metaKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^2 of [0-9]+\+? selected/);

    fireEvent.click(cells(container)[4], { shiftKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^3 of [0-9]+\+? selected/);

    fireEvent.keyDown(grid, { key: "a", metaKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^3 of [0-9]+\+? selected/);

    fireEvent.keyDown(grid, { key: "Escape" });
    expect(screen.getByTestId("selection-count")).not.toHaveTextContent("selected");
  });

  it("clicking empty grid space deselects; clicking a tile or a modifier-click does not", async () => {
    const items = Array.from({ length: 3 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");

    fireEvent.click(cells(container)[0]);
    fireEvent.click(cells(container)[1], { metaKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^2 of [0-9]+\+? selected/);
    fireEvent.click(grid, { metaKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^2 of [0-9]+\+? selected/);
    fireEvent.click(grid);
    expect(screen.getByTestId("selection-count")).not.toHaveTextContent("selected");
    expect(cells(container)[0]).toHaveAttribute("data-selected", "false");
  });

  it("Escape anywhere deselects, but not while the context menu is open", async () => {
    const items = Array.from({ length: 3 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    fireEvent.click(cells(container)[0]);
    fireEvent.contextMenu(cells(container)[0]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^1 of [0-9]+\+? selected/);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByTestId("selection-count")).not.toHaveTextContent("selected");
  });

  it("the Deselect button clears the selection and disappears", async () => {
    const items = Array.from({ length: 3 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();

    fireEvent.click(cells(container)[0]);
    fireEvent.click(cells(container)[1], { metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Deselect all" }));
    expect(screen.getByTestId("selection-count")).not.toHaveTextContent("selected");
    expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();
  });

  it("moves focus/selection with arrow keys and zooms with +", async () => {
    const items = Array.from({ length: 4 }, (_, i) =>
      makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`),
    );
    mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");
    // Oldest first (#224): the first press picks the newest photo, the last cell;
    // Left goes toward older photos, Right back toward newer.
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(cells(container)[3]).toHaveAttribute("data-selected", "true");

    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    expect(cells(container)[2]).toHaveAttribute("data-selected", "true");

    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(cells(container)[3]).toHaveAttribute("data-selected", "true");

    const firstImage = screen.getAllByRole("img")[0];
    expect(firstImage.getAttribute("src")).toContain("size=grid");
    expect(firstImage.getAttribute("src")).not.toContain("size=grid2x");

    fireEvent.keyDown(grid, { key: "+" });
    fireEvent.keyDown(grid, { key: "+" });
    await waitFor(() => expect(screen.getAllByRole("img")[0].getAttribute("src")).toContain("size=grid2x"));
  });

  it("never requests /original from browsing or selecting in the grid", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    const fetchMock = mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(cells(container)[0]);

    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).not.toContain("/original");
    }
  });

  it("scrolls the focused cell into view as arrow keys move focus far past the visible rows", async () => {
    const items = Array.from({ length: 300 }, (_, i) =>
      makeItem(`p${i}`, `2024-05-10T10:00:00`),
    );
    // Pages of 198 (33 rows of 6), not the app's 200. Rows are chunked from the
    // oldest loaded photo, so a page that is not a whole number of rows moves
    // every photo to another column once the older page is prepended (200 % 6
    // = 2). Then the column ArrowUp is holding, and the photo it lands on
    // (p244 instead of p240), depends on whether the older page arrived before
    // the first key press: a race that failed on slow runners (#533). With
    // whole-row pages the layout, and so the landing cell, is the same either way.
    const fetchMock = mockAssets(items, 198);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img", undefined, SLOW_WAIT);
    const grid = screen.getByTestId("desktop-library-grid");

    // Do not wait for the older page by scrolling to the top. That load is
    // gated on the virtualizer's offset matching scrollTop, and jsdom sends no
    // scroll event when the grid opens at its end, so on some runners the
    // scroll route never fires (CI run 46614965292, #533). The keyboard route
    // does not depend on layout: ArrowUp past the last loaded row records the
    // remaining presses (pendingDownRef), requests the older page, and
    // finishes them once it is in. Press synchronously so that is exercised.

    // Oldest first (#224): the Library opens at the newest photos, so each
    // ArrowUp moves focus a full row toward older photos (6 columns at the
    // default zoom), through the page that has to be loaded on the way. 40
    // presses land far outside the virtualizer's overscan window, so this
    // only passes if the focused row gets scrolled into view rather than just
    // updated in state. The first press only selects the newest photo (D13),
    // so 41 presses land on row 40.
    for (let i = 0; i < 41; i++) {
      fireEvent.keyDown(grid, { key: "ArrowUp" });
    }

    // 300 cells plus 40 re-renders: the one wait that outlasts the 1 s default
    // when the CPU is starved (#201), so it alone gets a longer timeout.
    await waitFor(
      () => {
        // jsdom sends no scroll event after the grid scrolls the focused row
        // into view, so the virtualizer's offset can stay behind scrollTop and
        // leave the focused cell unmounted. Send the event a browser would
        // (full-suite CI-like load, where this failed once with the page loaded).
        fireEvent.scroll(grid);
        expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("cursor="))).toBe(true);
        const focused = container.querySelector('[data-asset-id="p240"][data-selected="true"]');
        expect(focused).not.toBeNull();
      },
      { timeout: 20000, interval: 100 },
    );
  }, SLOW_TEST);

  it("keeps the item at the viewport centre at the centre after a zoom change (#207)", async () => {
    const items = Array.from({ length: 300 }, (_, i) => makeItem(`p${i}`, "2024-05-10T10:00:00"));
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByRole("img", undefined, SLOW_WAIT);
    const grid = screen.getByTestId("desktop-library-grid");
    // The Library opens scrolled to its end; jsdom fires no scroll event for that.
    fireEvent.scroll(grid);
    // p20 sits in the last rows; it is only mounted once the open-at-the-end
    // effect has run, which a starved CPU can delay past the first paint.
    await waitFor(() => expect(container.querySelector('[data-asset-id="p20"]')).not.toBeNull(), SLOW_WAIT);

    // Fake layout: 600 px viewport, so centre = scrollTop + 300. Put the
    // centre inside the row holding p20 (6 columns, ~152 px rows).
    const rowOf = (id: string) => {
      const row = (container.querySelector(`[data-asset-id="${id}"]`) as HTMLElement).parentElement as HTMLElement;
      const top = Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)![1]);
      return { top, bottom: top + parseFloat(row.style.height) };
    };
    const before = rowOf("p20");
    grid.scrollTop = (before.top + before.bottom) / 2 - 300;
    fireEvent.scroll(grid);
    await waitFor(() => expect(container.querySelector('[data-asset-id="p20"]')).not.toBeNull(), SLOW_WAIT);

    fireEvent.change(screen.getByLabelText("Zoom"), { target: { value: "3" } });
    await waitFor(() => {
      const row = rowOf("p20");
      const centre = grid.scrollTop + 300;
      expect(row.top).toBeLessThanOrEqual(centre);
      expect(row.bottom).toBeGreaterThan(centre);
    }, SLOW_WAIT);
  }, SLOW_TEST);

  it("keeps a hidden asset out of the grid and the count", async () => {
    const visible = [makeItem("v1", "2024-05-10T10:00:00"), makeItem("v2", "2024-05-09T10:00:00")];
    const hidden = makeItem("hidden-1", "2024-05-08T10:00:00");
    mockFetch((url) => {
      if (url.startsWith("/api/libraries/1/assets")) return { items: visible, next_cursor: null };
      if (url.startsWith("/api/libraries/1/hidden")) return { items: [hidden], next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    expect(container.innerHTML).not.toContain("hidden-1");

    fireEvent.click(cells(container)[0]);
    fireEvent.click(cells(container)[1], { shiftKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^2 of [0-9]+\+? selected/);
    expect(container.innerHTML).not.toContain("hidden-1");
  });

  function mockDetail(id: string, overrides: Partial<AssetDetailResponse> = {}): AssetDetailResponse {
    return {
      id,
      filename: `${id}.jpg`,
      original_filename: `${id}.jpg`,
      title: null,
      description: null,
      date_created: "2024-05-10T10:00:00",
      date_added: "2024-05-10T10:00:00",
      date_modified: "2024-05-10T10:00:00",
      favorite: false,
      hidden: false,
      is_video: false,
      is_live_photo: false,
      is_screenshot: false,
      is_selfie: false,
      is_portrait: false,
      is_panorama: false,
      is_hdr: false,
      is_slow_mo: false,
      is_burst: false,
      width: 100,
      height: 100,
      original_filesize: null,
      latitude: null,
      longitude: null,
      place: null,
      place_country_code: null,
      place_address: null,
      camera_make: null,
      camera_model: null,
      has_edited: false,
      has_live_photo_video: false,
      people: [],
      albums: [],
      ...overrides,
    };
  }

  describe("double-click reliability (#265)", () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00"), makeItem("a3", "2024-05-08T10:00:00")];
    function mockWithDetail() {
      mockFetch((url) => {
        // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
        if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
        const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
        if (match) return mockDetail(match[1]);
        throw new Error(`unexpected request: ${url}`);
      });
    }

    async function renderAllPhotos() {
      mockWithDetail();
      const view = render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
      await screen.findAllByRole("img");
      return view;
    }

    it("opens an unselected photo on the first double-click, even before the browser's dblclick", async () => {
      const { container } = await renderAllPhotos();
      const target = cells(container)[2];
      fireEvent.click(target, { detail: 1 });
      fireEvent.click(target, { detail: 2 });
      const viewer = await screen.findByTestId("desktop-viewer");
      expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a3");
    });

    it("opens the first photo when a re-layout moved another tile under the same spot", async () => {
      const { container } = await renderAllPhotos();
      fireEvent.click(cells(container)[0], { clientX: 40, clientY: 40 });
      fireEvent.click(cells(container)[1], { clientX: 42, clientY: 41 });
      const viewer = await screen.findByTestId("desktop-viewer");
      expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a1");
    });

    it("two clicks on different tiles far apart only select", async () => {
      const { container } = await renderAllPhotos();
      fireEvent.click(cells(container)[0], { clientX: 10, clientY: 10 });
      fireEvent.click(cells(container)[2], { clientX: 300, clientY: 10 });
      expect(screen.queryByTestId("desktop-viewer")).toBeNull();
      expect(cells(container)[2]).toHaveAttribute("data-selected", "true");
    });

    it("the browser's dblclick after our own detection does not open twice", async () => {
      const { container } = await renderAllPhotos();
      const target = cells(container)[1];
      // The component swallows a dblclick for DOUBLE_CLICK_MS (500) after its own
      // detection opened the Viewer. Freeze the clock so a starved CPU cannot
      // stretch the gap past that window (flaky on slow runners, #533).
      const now = vi.spyOn(performance, "now").mockReturnValue(1000);
      try {
        fireEvent.click(target);
        fireEvent.click(target);
        await screen.findByTestId("desktop-viewer");
        fireEvent.click(screen.getByLabelText("Back"));
        fireEvent.doubleClick(target);
        expect(screen.queryByTestId("desktop-viewer")).toBeNull();
      } finally {
        now.mockRestore();
      }
    });

    it("selecting a tile keeps every tile and image element (no remount, no re-decode)", async () => {
      const { container } = await renderAllPhotos();
      const before = cells(container).map((cell) => [cell, cell.querySelector("img")]);
      fireEvent.click(cells(container)[1]);
      expect(cells(container)[1]).toHaveAttribute("data-selected", "true");
      const after = cells(container).map((cell) => [cell, cell.querySelector("img")]);
      after.forEach(([cell, img], i) => {
        expect(cell).toBe(before[i][0]);
        expect(img).toBe(before[i][1]);
      });
    });

    it("a click doesn't scroll the grid to the clicked tile", async () => {
      const { container } = await renderAllPhotos();
      const grid = screen.getByTestId("desktop-library-grid");
      const scrollTo = vi.fn();
      grid.scrollTo = scrollTo as unknown as typeof grid.scrollTo;
      const before = grid.scrollTop;
      fireEvent.click(cells(container)[2]);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(grid.scrollTop).toBe(before);
    });
  });

  it("opens the Viewer on a double-click in All Photos, at the clicked item's position, and closing it restores the grid", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1]);
      throw new Error(`unexpected request: ${url}`);
    });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Only All Photos opens the Viewer on double-click; Years and Months
    // drill in instead (#126).
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await screen.findAllByRole("img");
    fireEvent.doubleClick(cells(container)[1]);

    const viewer = await screen.findByTestId("desktop-viewer");
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a2");

    fireEvent.click(screen.getByLabelText("Back"));
    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
    expect(screen.getByTestId("desktop-library-grid")).toBeInTheDocument();
  });

  it("opens the photo on a double-click right after a fresh single-click selection change (#265)", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1]);
      throw new Error(`unexpected request: ${url}`);
    });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const first = cells(container)[0];
    const second = cells(container)[1];
    // Select a1, then immediately click+dblclick a2 with no await between,
    // as a real fast double-click on a different tile does.
    fireEvent.click(first, { clientX: 10, clientY: 10 });
    fireEvent.click(second, { clientX: 300, clientY: 10 });
    fireEvent.click(second, { clientX: 300, clientY: 10 });
    fireEvent.doubleClick(second, { clientX: 300, clientY: 10 });

    const viewer = await screen.findByTestId("desktop-viewer");
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a2");
  });

  it("clicking a Year card drills into Months, landing on that year's first month, without opening the Viewer", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    const { container } = render(<DesktopLibrary libraryId={1} initialView="years" />);
    await waitFor(() => expect(periodCards(container)).toHaveLength(2));
    expect(screen.getByRole("tab", { name: "Years" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(periodCards(container)[0]);

    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Months" })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
    expect(scrollIntoView.mock.contexts[0]).toHaveAttribute("data-period-key", "2022-01");
  });

  it("clicking a Month card drills into All Photos at that month's newest photo, without opening the Viewer", async () => {
    const items = [
      ...Array.from({ length: 60 }, (_, i) => makeItem(`recent-${i}`, "2024-05-10T10:00:00")),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
      ...Array.from({ length: 30 }, (_, i) => makeItem(`dec21-${i}`, "2021-12-10T10:00:00")),
    ];
    mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    await waitFor(() => expect(periodCards(container)).toHaveLength(3));
    const grid = screen.getByTestId("desktop-library-grid");
    grid.scrollTop = 0;

    // Oldest first (#224): Dec 2021, then Jan 2022, then the recent photos.
    fireEvent.click(periodCards(container)[1]);

    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
    await waitFor(() => expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true"));
    // The landing scrolls past the older "dec21" rows to the month's oldest
    // photo. `scrollTop` is the real signal in jsdom.
    await waitFor(() => expect(grid.scrollTop).toBeGreaterThan(0));
    fireEvent.scroll(grid);
    await waitFor(() => expect(container.querySelector('[data-asset-id="jan22-19"]')).not.toBeNull());
    // The month's first photo sits at the very top of the viewport.
    const row = (container.querySelector('[data-asset-id="jan22-19"]') as HTMLElement).parentElement as HTMLElement;
    expect(Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)![1])).toBe(grid.scrollTop);
  });

  it("in the Days view a day card hands its day key to onOpenDay instead of opening the Viewer (#301)", async () => {
    const items = [makeItem("recent", "2024-05-10T10:00:00"), makeItem("old", "2022-01-08T10:00:00")];
    mockAssets(items);
    const onOpenDay = vi.fn();

    const { container } = render(<DesktopLibrary libraryId={1} fixedView="days" onOpenDay={onOpenDay} />);
    await screen.findAllByRole("img");
    expect(screen.queryByRole("tab")).toBeNull();

    const card = periodCards(container).find((c) => c.getAttribute("data-period-key") === "2022-01-08") as HTMLElement;
    fireEvent.click(card);
    expect(onOpenDay).toHaveBeenCalledWith("2022-01-08");
    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
  });

  it("in the Days view every day is one card with its own date label, oldest first, under a Days header (#301)", async () => {
    const items = [
      makeItem("d1a", "2025-09-19T10:00:00"),
      makeItem("d1b", "2025-09-19T09:00:00"),
      makeItem("d2", "2024-01-02T10:00:00"),
      makeItem("d3", "2023-09-05T10:00:00"),
    ];
    mockAssets(items);

    const { container } = render(<DesktopLibrary libraryId={1} fixedView="days" />);
    await screen.findAllByRole("img");

    expect(container.querySelector(".desktop-library__date-range")).toBeNull();
    const cards = periodCards(container);
    expect(cards.map((c) => c.getAttribute("data-period-key"))).toEqual(["2023-09-05", "2024-01-02", "2025-09-19"]);
    expect(cards[0].textContent).toContain("Sep 5, 2023");
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("Days");
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("4 Items");
    // Each card uses the key photo thumbnail, never a full-size request per asset.
    expect(container.querySelector('img[src*="/thumb/"]')).not.toBeNull();
  });

  it("keeps the date-range title in All Photos", async () => {
    mockAssets([makeItem("a", "2025-09-19T10:00:00"), makeItem("b", "2023-09-05T10:00:00")]);
    const { container } = render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByRole("img", undefined, SLOW_WAIT);
    await waitFor(
      () => expect(container.querySelector(".desktop-library__date-range")?.textContent).toContain("–"),
      SLOW_WAIT,
    );
  }, SLOW_TEST);

  it("starts on initialView and scrolls to initialScrollDayKey (#152, #301)", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 8 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(8 - i).padStart(2, "0")}T10:00:00`)),
      ...Array.from({ length: 30 }, (_, i) => makeItem(`dec21-${i}`, "2021-12-10T10:00:00")),
    ];
    mockAssets(items);

    render(<DesktopLibrary libraryId={1} initialView="all" initialScrollDayKey="2022-01-01" />);
    await screen.findAllByRole("img");

    expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(screen.getByTestId("desktop-library-grid").scrollTop).toBeGreaterThan(0));
    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
  });

  it("opens the Viewer on initialAssetId (Copy Link's deep link) and reports it consumed", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1]);
      throw new Error(`unexpected request: ${url}`);
    });
    const onInitialAssetOpened = vi.fn();

    render(<DesktopLibrary libraryId={1} initialAssetId="a2" onInitialAssetOpened={onInitialAssetOpened} />);

    const viewer = await screen.findByTestId("desktop-viewer");
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a2");
    expect(onInitialAssetOpened).toHaveBeenCalledTimes(1);
  });

  it("silently ignores an initialAssetId that never shows up in this grid (hidden or foreign)", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    const onInitialAssetOpened = vi.fn();

    render(<DesktopLibrary libraryId={1} initialAssetId="does-not-exist" onInitialAssetOpened={onInitialAssetOpened} />);
    await screen.findAllByRole("img");

    await waitFor(() => expect(onInitialAssetOpened).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("desktop-viewer")).toBeNull();
  });

  it("opens the Viewer on the focused cell with Space or Enter", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1]);
      throw new Error(`unexpected request: ${url}`);
    });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Only All Photos opens the Viewer on Enter/Space; Years and Months
    // drill in instead (#126).
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");

    fireEvent.click(cells(container)[0]);
    fireEvent.keyDown(grid, { key: "Enter" });
    let viewer = await screen.findByTestId("desktop-viewer");
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a1");
    fireEvent.keyDown(viewer, { key: "Escape" });
    expect(screen.queryByTestId("desktop-viewer")).toBeNull();

    fireEvent.keyDown(grid, { key: " " });
    viewer = await screen.findByTestId("desktop-viewer");
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("a1");
  });

  it("right-click opens a context menu to download the asset, independent of the multi-selection", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1]);
      throw new Error(`unexpected request: ${url}`);
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Right-clicking a cell that isn't part of the current selection still
    // shows its own Download/Copy Link menu.
    fireEvent.click(cells(container)[0]);
    fireEvent.contextMenu(cells(container)[1]);

    const menu = await screen.findByTestId("context-menu");
    expect(clickSpy).not.toHaveBeenCalled();

    fireEvent.click(within(menu).getByText("Download"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("context-menu")).toBeNull();
    expect(menu).not.toBeInTheDocument();
    clickSpy.mockRestore();
  });

  it("right-click's Download Unmodified Original always requests version=original, no JPEG and not the edited default", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1], { has_edited: true });
      throw new Error(`unexpected request: ${url}`);
    });
    let href = "";
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      href = this.href;
    });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    const menu = await screen.findByTestId("context-menu");

    fireEvent.click(await within(menu).findByText("Download Unmodified Original"));
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    expect(href).toContain("/original/a1");
    expect(href).not.toContain("version=edited");
    expect(href).not.toContain("format=jpeg");
    clickSpy.mockRestore();
  });

  it("right-click's menu offers the same set as the viewer: Share…, Download, Download Unmodified Original, Copy Link (#507)", async () => {
    vi.stubGlobal("navigator", { ...navigator, canShare: () => true, share: vi.fn() });
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      if (url === "/api/libraries/1/assets/a1") return mockDetail("a1", { has_edited: true });
      throw new Error(`unexpected request: ${url}`);
    });
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    const menu = await screen.findByTestId("context-menu");
    await within(menu).findByText("Download Unmodified Original");
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
      "Share…",
      "Download",
      "Download Unmodified Original",
      "Copy Link",
    ]);
    vi.unstubAllGlobals();
  });

  it("right-click's menu has no Copy Link when the library is not shared (#552)", async () => {
    setSharedLibraries([]);
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    const menu = await screen.findByTestId("context-menu");
    expect(within(menu).queryByText("Copy Link")).toBeNull();
    expect(within(menu).getByText("Download")).toBeInTheDocument();
  });

  it("right-click hides Download Unmodified Original for an unedited photo and shows it for an edited one (#535)", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-11T10:00:00")];
    mockFetch((url) => {
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return mockDetail(match[1], { has_edited: match[1] === "a2" });
      throw new Error(`unexpected request: ${url}`);
    });
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    let menu = await screen.findByTestId("context-menu");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).not.toContain("Download Unmodified Original");
    expect(within(menu).getByText("Download")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.contextMenu(cells(container)[1]);
    menu = await screen.findByTestId("context-menu");
    expect(await within(menu).findByText("Download Unmodified Original")).toBeInTheDocument();
  });

  it("right-click adds Export to Folder… only where showDirectoryPicker exists, and hides Share… without file sharing", async () => {
    vi.stubGlobal("navigator", { ...navigator, canShare: undefined, share: undefined });
    vi.stubGlobal("showDirectoryPicker", vi.fn());
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      if (url === "/api/libraries/1/assets/a1") return mockDetail("a1", { has_edited: true });
      throw new Error(`unexpected request: ${url}`);
    });
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    const menu = await screen.findByTestId("context-menu");
    await within(menu).findByText("Download Unmodified Original");
    expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
      "Download",
      "Download Unmodified Original",
      "Export to Folder…",
      "Copy Link",
    ]);
    vi.unstubAllGlobals();
  });

  it("right-click's Copy Link copies an in-app URL, and Escape dismisses the menu", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });

    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.contextMenu(cells(container)[0]);
    const menu = await screen.findByTestId("context-menu");

    fireEvent.click(within(menu).getByText("Copy Link"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("/library/1/photo/a1")));
    expect(screen.queryByTestId("context-menu")).toBeNull();

    fireEvent.contextMenu(cells(container)[0]);
    await screen.findByTestId("context-menu");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("context-menu")).toBeNull();
  });

  describe("toolbar icons and placement (#264)", () => {
    it("puts the whole-photos toggle right next to the size slider, with a tooltip and label", async () => {
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");

      const slider = screen.getByRole("slider", { name: "Zoom" });
      const toggle = screen.getByRole("button", { name: "Show Whole Photos" });
      expect(slider.nextElementSibling?.nextElementSibling).toBe(toggle);
      expect(toggle).toHaveAttribute("aria-pressed", "false");
      expect(toggle).toHaveAttribute("title", "Show Whole Photos");

      fireEvent.click(toggle);
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      expect(toggle).toHaveAttribute("title", "Show Square Tiles");
    });

    it("steps zoom with the minus and plus buttons next to the slider", async () => {
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      const slider = screen.getByRole("slider", { name: "Zoom" }) as HTMLInputElement;
      const start = Number(slider.value);
      fireEvent.click(screen.getByRole("button", { name: "Zoom In" }));
      expect(Number(slider.value)).toBe(start + 1);
      fireEvent.click(screen.getByRole("button", { name: "Zoom Out" }));
      fireEvent.click(screen.getByRole("button", { name: "Zoom Out" }));
      expect(Number(slider.value)).toBe(start - 1);
    });

    it("hides Share when the browser can't share files (e.g. plain http)", async () => {
      vi.stubGlobal("navigator", { ...navigator, canShare: undefined, share: undefined });
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
      vi.unstubAllGlobals();
    });

    it("enables Share only with a selection when file sharing is supported", async () => {
      vi.stubGlobal("navigator", { ...navigator, canShare: () => true, share: vi.fn() });
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      const cell = (await screen.findAllByRole("img"))[0];
      expect(screen.getByRole("button", { name: "Share" })).toBeDisabled();
      fireEvent.click(cell);
      expect(screen.getByRole("button", { name: "Share" })).toBeEnabled();
      vi.unstubAllGlobals();
    });

    describe("multi-download (#487)", () => {
      async function selectTwo(extra?: (url: string) => unknown, edited = 1) {
        const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
        const fetchMock = mockFetch((url) => {
          if (url === "/api/libraries/1/summary") return computeSummary(items);
          if (url.startsWith("/api/libraries/1/assets?")) return { items, next_cursor: null };
          if (url.endsWith("/selection-summary")) return { total_bytes: 2048, edited };
          const result = extra?.(url);
          if (result !== undefined) return result;
          throw new Error(`unexpected request: ${url}`);
        });
        const { container } = render(<DesktopLibrary libraryId={1} />);
        await screen.findAllByRole("img");
        fireEvent.click(cells(container)[0]);
        fireEvent.click(cells(container)[1], { metaKey: true });
        return fetchMock;
      }

      const ticket = (url: string) => (url.endsWith("/zip/ticket") ? { ticket: "t", total_bytes: 10, expires_in: 60, job: null } : undefined);

      it("Download is one click and 2+ items are always one ZIP, with no dialog and no setting (#507)", async () => {
        const fetchMock = await selectTwo(ticket);
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
        fireEvent.click(screen.getByTitle("Download"));
        await waitFor(() => expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith("/zip/ticket"))).toBe(true));
        expect(screen.queryByRole("dialog")).toBeNull();
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });

      it("the ZIP follows Photo Format: Most Compatible is JPEG, Unmodified Original is native", async () => {
        setTransferFormat("automatic");
        const fetchMock = await selectTwo(ticket);
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
        const formats = () =>
          fetchMock.mock.calls.filter((call) => String(call[0]).endsWith("/zip/ticket")).map((call) => JSON.parse(String((call[1] as RequestInit).body)).format);
        fireEvent.click(screen.getByTitle("Download"));
        await waitFor(() => expect(formats()).toEqual(["jpeg"]));
        fireEvent.click(await screen.findByRole("button", { name: "More Download Options" }));
        fireEvent.click(screen.getByRole("menuitem", { name: "Download Unmodified Original" }));
        await waitFor(() => expect(formats()).toEqual(["jpeg", "native"]));
      });

      it("the ▾ menu holds Download Unmodified Original, and Export to Folder… only with showDirectoryPicker", async () => {
        await selectTwo();
        fireEvent.click(await screen.findByRole("button", { name: "More Download Options" }));
        const menu = screen.getByRole("menu", { name: "Download options" });
        expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Download Unmodified Original"]);
        fireEvent.keyDown(window, { key: "Escape" });
        expect(screen.queryByRole("menu", { name: "Download options" })).toBeNull();
      });

      it("the ▾ is absent when nothing selected is edited: plain Download (#509)", async () => {
        await selectTwo(undefined, 0);
        await screen.findByTitle("Download");
        await act(async () => {});
        expect(screen.queryByRole("button", { name: "More Download Options" })).toBeNull();
        expect(screen.getByTestId("download-menu")).toHaveClass("download-menu--plain");
      });

      it("the ▾ shows once the selection contains an edited photo (#509)", async () => {
        await selectTwo(undefined, 1);
        expect(await screen.findByRole("button", { name: "More Download Options" })).toBeEnabled();
      });

      it("where folders can be picked and nothing is edited, the ▾ holds only Export to Folder… (#509)", async () => {
        vi.stubGlobal("showDirectoryPicker", vi.fn());
        await selectTwo(undefined, 0);
        fireEvent.click(await screen.findByRole("button", { name: "More Download Options" }));
        const menu = screen.getByRole("menu", { name: "Download options" });
        expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Export to Folder…"]);
        vi.unstubAllGlobals();
      });

      it("shows Export to Folder… in the ▾ menu where the browser can write to a folder", async () => {
        vi.stubGlobal("showDirectoryPicker", vi.fn(async () => Promise.reject(new DOMException("x", "AbortError"))));
        await selectTwo();
        fireEvent.click(await screen.findByRole("button", { name: "More Download Options" }));
        const menu = screen.getByRole("menu", { name: "Download options" });
        await waitFor(() =>
          expect(within(menu).getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual(["Download Unmodified Original", "Export to Folder…"]),
        );
        fireEvent.click(within(menu).getByRole("menuitem", { name: "Export to Folder…" }));
        expect(screen.queryByRole("menu", { name: "Download options" })).toBeNull();
        vi.unstubAllGlobals();
      });

      it("a failed ZIP shows one line in the toolbar with Try Again that runs it again", async () => {
        let fail = true;
        const fetchMock = await selectTwo((url) => {
          if (url.endsWith("/zip")) return new Response("zip");
          if (!url.endsWith("/zip/ticket")) return undefined;
          return fail ? new Response(JSON.stringify({ detail: "Disk full" }), { status: 500 }) : { ticket: "t", total_bytes: 10, expires_in: 60, job: null };
        });
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
        URL.createObjectURL = vi.fn(() => "blob:x");
        URL.revokeObjectURL = vi.fn();
        fireEvent.click(screen.getByTitle("Download"));
        expect(await screen.findByRole("alert")).toHaveTextContent("Disk full");
        fail = false;
        fireEvent.click(screen.getByRole("button", { name: "Try Again" }));
        await waitFor(() => expect(fetchMock.mock.calls.filter((call) => String(call[0]).endsWith("/zip/ticket"))).toHaveLength(2));
        await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      });

      it("one selected item downloads as a plain file (JPEG under Automatic), not a ZIP", async () => {
        const items = [makeItem("a1", "2024-05-10T10:00:00")];
        const fetchMock = mockFetch((url) => {
          if (url === "/api/libraries/1/summary") return computeSummary(items);
          if (url.startsWith("/api/libraries/1/assets?")) return { items, next_cursor: null };
          if (/\/assets\/[^/?]+$/.test(url)) return mockDetail("a1", { has_edited: false });
          throw new Error(`unexpected request: ${url}`);
        });
        const hrefs: string[] = [];
        vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
          hrefs.push(this.getAttribute("href") ?? "");
        });
        const { container } = render(<DesktopLibrary libraryId={1} />);
        await screen.findAllByRole("img");
        fireEvent.click(cells(container)[0]);
        fireEvent.click(screen.getByTitle("Download"));
        await waitFor(() => expect(hrefs).toHaveLength(1));
        expect(hrefs[0]).toContain("/original/a1");
        expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/zip"))).toBe(false);
      });
    });

    it("labels the Filter By button and gives it a tooltip", async () => {
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      const filter = screen.getByRole("button", { name: "Filter By" });
      expect(filter).toHaveAttribute("aria-label", "Filter By");
      expect(filter).toHaveAttribute("title", "Filter By");
    });
  });

  describe("Filter By menu", () => {
    function assetCalls(fetchMock: ReturnType<typeof vi.fn>): URLSearchParams[] {
      return fetchMock.mock.calls
        .map((call) => String(call[0]))
        .filter((url) => url.includes("/assets?"))
        .map((url) => new URLSearchParams(url.split("?")[1]));
    }

    it("offers every option and reloads the grid with the matching params", async () => {
      const fetchMock = mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");

      const button = screen.getByRole("button", { name: "Filter By" });
      expect(button).toHaveAttribute("data-active", "false");
      fireEvent.click(button);
      const menu = screen.getByRole("menu", { name: "Filter By" });
      expect(within(menu).getAllByRole("menuitemradio").map((el) => el.textContent?.replace("✓", ""))).toEqual([
        "All Items",
        "Favorites",
        "Edited",
        "Photos",
        "Videos",
        "Screenshots",
        "Shared with You",
        "Not in an Album",
      ]);

      fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Videos/ }));
      expect(screen.queryByRole("menu")).toBeNull();
      await waitFor(() => expect(assetCalls(fetchMock).at(-1)?.get("type")).toBe("video"));
      expect(screen.getByRole("button", { name: "Filter By" })).toHaveAttribute("data-active", "true");

      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Favorites/ }));
      await waitFor(() => expect(assetCalls(fetchMock).at(-1)?.get("favorite")).toBe("true"));
      expect(assetCalls(fetchMock).at(-1)?.get("type")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: /All Items/ }));
      await waitFor(() => expect(assetCalls(fetchMock).length).toBe(4));
      expect(assetCalls(fetchMock).at(-1)?.get("favorite")).toBeNull();
      expect(screen.getByRole("button", { name: "Filter By" })).toHaveAttribute("data-active", "false");
    });

    it("sends filter and hide params for the new options", async () => {
      const fetchMock = mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Not in an Album/ }));
      await waitFor(() => expect(assetCalls(fetchMock).at(-1)?.get("filter")).toBe("not-in-album"));
      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Screenshots/ }));
      await waitFor(() => expect(assetCalls(fetchMock).at(-1)?.get("hide")).toBe("screenshots"));
    });

    it("closes on Escape and on outside click", async () => {
      mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
      render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");

      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      expect(screen.getByRole("menu")).toBeInTheDocument();
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      expect(screen.queryByRole("menu")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.pointerDown(document.body);
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("the Viewer opened from a filtered grid steps through the filtered items only", async () => {
      const items = [
        makeItem("f1", "2024-05-10T10:00:00", { favorite: true }),
        makeItem("n1", "2024-05-09T10:00:00"),
        makeItem("f2", "2024-05-08T10:00:00", { favorite: true }),
        makeItem("n2", "2024-05-07T10:00:00"),
        makeItem("f3", "2024-05-06T10:00:00", { favorite: true }),
      ];
      mockFetch((url) => {
        if (url.startsWith("/api/libraries/1/assets?")) {
          const params = new URLSearchParams(url.split("?")[1]);
          const list = params.get("favorite") === "true" ? items.filter((item) => item.favorite) : items;
          return { items: list, next_cursor: null };
        }
        const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
        if (match) return mockDetail(match[1]);
        throw new Error(`unexpected request: ${url}`);
      });

      const { container } = render(<DesktopLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
      await waitFor(() => expect(cells(container)).toHaveLength(5));

      fireEvent.click(screen.getByRole("button", { name: "Filter By" }));
      fireEvent.click(screen.getByRole("menuitemradio", { name: /Favorites/ }));
      await waitFor(() => expect(cells(container)).toHaveLength(3));

      // Oldest first (#224): f3, f2, f1; Right steps toward newer photos.
      fireEvent.doubleClick(cells(container)[0]);
      const viewer = await screen.findByTestId("desktop-viewer");
      const src = () => viewer.querySelector(".desktop-viewer__media")?.getAttribute("src") ?? "";
      expect(src()).toContain("f3");

      fireEvent.keyDown(viewer, { key: "ArrowRight" });
      await waitFor(() => expect(src()).toContain("f2"));
      fireEvent.keyDown(viewer, { key: "ArrowRight" });
      await waitFor(() => expect(src()).toContain("f1"));
      fireEvent.keyDown(viewer, { key: "ArrowLeft" });
      await waitFor(() => expect(src()).toContain("f2"));
      expect(src()).not.toContain("n1");
    });
  });
});

describe("DesktopLibrary summary failure (#147)", () => {
  it.each(["Years", "Months"])("shows an error and Retry in %s instead of 'No Photos or Videos', then recovers", async (name) => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    let fail = true;
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return fail ? new Response("boom", { status: 500 }) : computeSummary(items);
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items, next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    const { container } = render(<DesktopLibrary libraryId={1} />);
    fireEvent.click(screen.getByRole("tab", { name }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your library.");
    expect(screen.queryByText("No photos yet.")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("No photos yet.")).toBeNull();
    await waitFor(() => expect(periodCards(container)).toHaveLength(1));
  });
});

describe("DesktopLibrary assets failure (#147)", () => {
  it("shows an error and Retry in All Photos instead of 'No photos yet.', then recovers", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    let fail = true;
    mockFetch((url) => {
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) {
        return fail ? new Response("boom", { status: 500 }) : { items, next_cursor: null };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    render(<DesktopLibrary libraryId={1} />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your library.");
    expect(screen.queryByText("No Photos or Videos")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("No Photos or Videos")).toBeNull();
    expect(await screen.findAllByRole("img")).not.toHaveLength(0);
  });
});

describe("DesktopLibrary oldest first (#224)", () => {
  it("lists the oldest photo first and the newest last", async () => {
    const items = [makeItem("new", "2024-05-10T10:00:00"), makeItem("mid", "2024-05-09T10:00:00"), makeItem("old", "2024-05-08T10:00:00")];
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    expect(cells(container).map((cell) => cell.getAttribute("data-asset-id"))).toEqual(["old", "mid", "new"]);
  });

  it("opens scrolled to the end and glides back there with End or Cmd-Down", async () => {
    mockAssets(Array.from({ length: 60 }, (_, i) => makeItem(`p${i}`, "2024-05-10T10:00:00")));
    render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");
    expect(grid.scrollTop).toBe(grid.scrollHeight);

    const scrollTo = vi.fn();
    grid.scrollTo = scrollTo as unknown as typeof grid.scrollTo;
    grid.scrollTop = 0;
    fireEvent.keyDown(window, { key: "End" });
    expect(scrollTo).toHaveBeenLastCalledWith({ top: grid.scrollHeight, behavior: "smooth" });
    fireEvent.keyDown(window, { key: "ArrowDown", metaKey: true });
    expect(scrollTo).toHaveBeenCalledTimes(2);
  });

  it("a deep link to an old photo on a later page loads back to it, opens the Viewer and scrolls the grid there", async () => {
    // 300 photos; p250 is on the second page (the Library loads the newest 200 first).
    const items = Array.from({ length: 300 }, (_, i) => makeItem(`p${i}`, "2024-05-10T10:00:00"));
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return computeSummary(items);
      const match = url.match(/^\/api\/libraries\/1\/assets\?(.*)$/);
      if (match) {
        const params = new URLSearchParams(match[1]);
        const cursor = params.get("cursor");
        const start = cursor ? items.findIndex((item) => item.id === cursor) + 1 : 0;
        const page = items.slice(start, start + 200);
        return { items: page, next_cursor: start + 200 < items.length ? page[page.length - 1].id : null };
      }
      const detail = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (detail) return { id: detail[1], filename: `${detail[1]}.jpg`, original_filename: `${detail[1]}.jpg`, date_created: "2024-05-10T10:00:00", people: [], albums: [] };
      throw new Error(`unexpected request: ${url}`);
    });
    const onOpened = vi.fn();
    const { container } = render(<DesktopLibrary libraryId={1} initialAssetId="p250" onInitialAssetOpened={onOpened} />);
    const viewer = await screen.findByTestId("desktop-viewer", undefined, SLOW_WAIT);
    expect(viewer.querySelector(".desktop-viewer__media")?.getAttribute("src")).toContain("p250");
    expect(onOpened).toHaveBeenCalled();
    // The grid behind the Viewer sits on p250's row, not at the newest end.
    const grid = screen.getByTestId("desktop-library-grid");
    fireEvent.scroll(grid);
    await waitFor(() => expect(container.querySelector('[data-asset-id="p250"]')).not.toBeNull(), SLOW_WAIT);
  });
});

describe("DesktopLibrary date-range title (#118)", () => {
  it("covers the visible rows only and follows scroll", async () => {
    // One photo per month, newest first: Dec 2025 back to Jan 2016.
    const items = Array.from({ length: 120 }, (_, i) => {
      const year = 2025 - Math.floor((i + 0) / 12);
      const month = 12 - (i % 12);
      return makeItem(`m${i}`, `${year}-${String(month).padStart(2, "0")}-15T10:00:00`);
    });
    mockAssets(items);
    const { container } = render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByRole("img");

    const label = () => container.querySelector(".desktop-library__date-range")?.textContent ?? "";
    // Opens scrolled to the newest end; jsdom does not clamp scrollTop or fire
    // a scroll event, so put it at the real end (20 rows of 152 px, 600 px viewport).
    const grid = screen.getByTestId("desktop-library-grid");
    grid.scrollTop = 20 * 152 - 600;
    fireEvent.scroll(grid);
    await waitFor(() => expect(label()).toContain("2025"));
    expect(label()).not.toContain("2016");

    grid.scrollTop = 1200;
    fireEvent.scroll(grid);
    await waitFor(() => expect(label()).not.toContain("2025"));
    expect(label()).toMatch(/20(1\d|2[0-3])/);
  });
});

describe("DesktopLibrary drag-select (#97)", () => {
  // Cells are laid out by hand: 100px squares, 4 per row, starting at (0, 0).
  function stubCellRects() {
    const original = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function rect(this: Element) {
      const id = this.getAttribute("data-asset-id");
      if (id === null) return original.call(this);
      const n = Number(id.slice(1));
      const left = (n % 4) * 100;
      const top = Math.floor(n / 4) * 100;
      return { left, top, width: 100, height: 100, right: left + 100, bottom: top + 100, x: left, y: top, toJSON() {} } as DOMRect;
    };
    return () => {
      Element.prototype.getBoundingClientRect = original;
    };
  }

  it("draws a marquee and selects live as the pointer moves, starting on a cell", async () => {
    const items = Array.from({ length: 8 }, (_, i) => makeItem(`c${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));
    mockAssets(items);
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByRole("img");
    const restore = stubCellRects();
    try {
      const grid = screen.getByTestId("desktop-library-grid");
      const first = grid.querySelector('[data-asset-id="c0"]') as HTMLElement;
      fireEvent.mouseDown(first, { button: 0, clientX: 10, clientY: 10 });
      // Below the threshold: no marquee, no selection yet.
      fireEvent.mouseMove(window, { clientX: 12, clientY: 11 });
      expect(screen.queryByTestId("marquee")).toBeNull();

      fireEvent.mouseMove(window, { clientX: 150, clientY: 50 });
      expect(screen.getByTestId("marquee")).toBeInTheDocument();
      expect(screen.getByTestId("selection-count")).toHaveTextContent(/^2 of [0-9]+\+? selected/);

      fireEvent.mouseMove(window, { clientX: 150, clientY: 150 });
      expect(screen.getByTestId("selection-count")).toHaveTextContent(/^4 of [0-9]+\+? selected/);

      fireEvent.mouseUp(window);
      expect(screen.queryByTestId("marquee")).toBeNull();
      // The click that follows a drag must not collapse the selection.
      fireEvent.click(first);
      expect(screen.getByTestId("selection-count")).toHaveTextContent(/^4 of [0-9]+\+? selected/);
    } finally {
      restore();
    }
  });

  it("a plain click on a cell still selects only that cell", async () => {
    mockAssets([makeItem("c0", "2024-05-10T10:00:00"), makeItem("c1", "2024-05-09T10:00:00")]);
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");
    const second = grid.querySelector('[data-asset-id="c1"]') as HTMLElement;
    fireEvent.mouseDown(second, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.mouseUp(window);
    fireEvent.click(second);
    expect(screen.getByTestId("selection-count")).toHaveTextContent(/^1 of [0-9]+\+? selected/);
  });
});

describe("DesktopLibrary Info panel (#98)", () => {
  it("opens an inspector for the focused cell with the asset's details", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      if (url === "/api/libraries/1/assets/a1")
        return {
          id: "a1", filename: "a1.jpg", original_filename: "a1.jpg", title: null, description: null,
          date_created: "2024-05-10T10:00:00", date_added: "2024-05-10T10:00:00", date_modified: "2024-05-10T10:00:00",
          favorite: false, hidden: false, is_video: false, is_live_photo: false, is_screenshot: false, is_selfie: false,
          is_portrait: false, is_panorama: false, is_hdr: false, is_slow_mo: false, is_burst: false, width: 100, height: 100,
          original_filesize: 2_400_000, latitude: null, longitude: null, place: null, place_country_code: null,
          place_address: null, camera_make: "Apple", camera_model: "iPhone 15 Pro", has_edited: false,
          has_live_photo_video: false, people: [], albums: [],
        } satisfies AssetDetailResponse;
      throw new Error(`unexpected request: ${url}`);
    });
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    const cell = (await screen.findAllByTestId("library-cell"))[0];

    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(screen.getByTestId("library-info-panel")).toHaveTextContent("No Selection");

    fireEvent.click(cell);
    await waitFor(() => expect(screen.getByTestId("library-info-panel")).toHaveTextContent("iPhone 15 Pro"));

    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    expect(screen.queryByTestId("library-info-panel")).toBeNull();
  });
});

describe("DesktopLibrary Info panel errors (#98)", () => {
  it("says the info could not be loaded instead of Loading forever", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockFetch((url) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      if (url === "/api/libraries/1/assets/a1") return jsonResponse({ detail: "boom" }, 500);
      throw new Error("unexpected request: " + url);
    });
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    const cell = (await screen.findAllByTestId("library-cell"))[0];
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    fireEvent.click(cell);
    await waitFor(() => expect(screen.getByTestId("library-info-panel")).toHaveTextContent("Couldn't load info."));
  });
});

describe("DesktopLibrary person grid text (#193)", () => {
  it("says 'person', not 'album', when a person has no photos", async () => {
    mockFetch((url) => {
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items: [], next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    render(<DesktopLibrary libraryId={1} album="person:p1" fixedView="all" />);
    expect(await screen.findByText("No photos of this person.")).toBeInTheDocument();
    expect(screen.queryByText("No photos in this album.")).toBeNull();
  });

  it("says 'person', not 'album', when a person's photos fail to load", async () => {
    mockFetch((url) => {
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return new Response("boom", { status: 500 });
      throw new Error(`unexpected request: ${url}`);
    });
    render(<DesktopLibrary libraryId={1} album="person:p1" fixedView="all" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load this person's photos.");
  });
});

describe("DesktopLibrary Info panel multi-selection (D21)", () => {
  const items = [
    makeItem("a1", "2024-03-09T10:00:00"),
    makeItem("a2", "2024-03-05T10:00:00", { is_video: true }),
    makeItem("a3", "2024-03-03T10:00:00"),
  ];

  function mockWithSummary(summary: object | null) {
    return mockFetch((url, init) => {
      // The API is newest first and the Library shows oldest first (#224); reverse so cells()[i] is items[i].
      if (url.startsWith("/api/libraries/1/assets?")) return { items: [...items].reverse(), next_cursor: null };
      if (url === "/api/libraries/1/selection-summary") {
        if (!summary) return jsonResponse({ detail: "boom" }, 500);
        return summary;
      }
      if (url.startsWith("/api/libraries/1/assets/")) return jsonResponse({ detail: "no" }, 500);
      throw new Error(`unexpected request: ${url} ${init?.method}`);
    });
  }

  it("shows count, photo/video split, date range, size and a shared place for 2+ selected", async () => {
    const fetchMock = mockWithSummary({
      count: 3, photos: 2, videos: 1, date_first: "2024-03-03T10:00:00", date_last: "2024-03-09T10:00:00",
      total_bytes: 3 * 1024 * 1024, place: "Zurich",
    });
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByTestId("library-cell");
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    const tiles = screen.getAllByTestId("library-cell");
    fireEvent.click(tiles[0]);
    fireEvent.click(tiles[2], { shiftKey: true });

    const panel = screen.getByTestId("library-info-panel");
    await waitFor(() => expect(panel).toHaveTextContent("3 items (2 photos, 1 video)"));
    expect(panel).toHaveTextContent(/3–9 Mar 2024/);
    expect(panel).toHaveTextContent("3.0 MB");
    expect(panel).toHaveTextContent("Zurich");
    const call = fetchMock.mock.calls.find((c) => c[0] === "/api/libraries/1/selection-summary");
    expect(JSON.parse(String((call?.[1] as RequestInit).body))).toEqual({ asset_ids: expect.arrayContaining(["a1", "a2", "a3"]) });
    // The first click shows that one photo's details; the rest of the range gets no per-photo request.
    expect(fetchMock.mock.calls.some((c) => /\/api\/libraries\/1\/assets\/a[23]/.test(String(c[0])))).toBe(false);
  });

  it("leaves out the place when the summary has none, and says so when loading fails", async () => {
    mockWithSummary({
      count: 3, photos: 3, videos: 0, date_first: "2024-03-03T10:00:00", date_last: "2024-03-03T12:00:00",
      total_bytes: 2048, place: null,
    });
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByTestId("library-cell");
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    {
      const tiles = screen.getAllByTestId("library-cell");
      fireEvent.click(tiles[0]);
      fireEvent.click(tiles[2], { shiftKey: true });
    }
    const panel = screen.getByTestId("library-info-panel");
    await waitFor(() => expect(panel).toHaveTextContent("3 photos"));
    expect(panel).toHaveTextContent("3 Mar 2024");
    expect(panel).not.toHaveTextContent("Location");
  });

  it("says it could not load the summary", async () => {
    mockWithSummary(null);
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    await screen.findAllByTestId("library-cell");
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    {
      const tiles = screen.getAllByTestId("library-cell");
      fireEvent.click(tiles[0]);
      fireEvent.click(tiles[2], { shiftKey: true });
    }
    await waitFor(() => expect(screen.getByTestId("library-info-panel")).toHaveTextContent("Couldn't load info."));
  });

  it("goes back to the single photo's details when the selection shrinks to one", async () => {
    mockWithSummary({
      count: 3, photos: 3, videos: 0, date_first: null, date_last: null, total_bytes: 0, place: null,
    });
    render(<DesktopLibrary libraryId={1} initialView="all" />);
    const cells = await screen.findAllByTestId("library-cell");
    fireEvent.click(screen.getByRole("button", { name: "Info" }));
    {
      const tiles = screen.getAllByTestId("library-cell");
      fireEvent.click(tiles[0]);
      fireEvent.click(tiles[2], { shiftKey: true });
    }
    await waitFor(() => expect(screen.getByTestId("library-info-panel")).toHaveTextContent("3 photos"));
    fireEvent.click(cells[0]);
    await waitFor(() => expect(screen.getByTestId("library-info-panel")).toHaveTextContent("Couldn't load info."));
    expect(screen.getByTestId("library-info-panel")).not.toHaveTextContent("3 photos");
  });
});

describe("DesktopLibrary Photos shortcuts (#217)", () => {
  const photos = () =>
    Array.from({ length: 5 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));

  it("Shift+arrows extend the selection, and the subtitle reads 'K of N selected'", async () => {
    mockAssets(photos());
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const grid = screen.getByTestId("desktop-library-grid");
    fireEvent.click(cells(container)[0]);
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(grid, { key: "ArrowRight", shiftKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent("3 of 5 selected");
    fireEvent.keyDown(grid, { key: "ArrowLeft", shiftKey: true });
    expect(screen.getByTestId("selection-count")).toHaveTextContent("2 of 5 selected");
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(screen.getByTestId("selection-count")).toHaveTextContent("1 of 5 selected");
  });

  it("Space opens the viewer for the selected tile and a second Space closes it", async () => {
    mockAssets(photos());
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(cells(container)[1]);
    fireEvent.keyDown(screen.getByTestId("desktop-library-grid"), { key: " " });
    const viewer = await screen.findByTestId("desktop-viewer");
    fireEvent.keyDown(viewer, { key: " " });
    await waitFor(() => expect(screen.queryByTestId("desktop-viewer")).toBeNull());
  });

  it("Cmd Up closes the viewer; Cmd I toggles Info in the grid", async () => {
    mockAssets(photos());
    const { container } = render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const info = screen.getByRole("button", { name: "Info" });
    expect(info).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(window, { key: "i", metaKey: true });
    expect(info).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "i", metaKey: true });
    expect(info).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(cells(container)[0]);
    fireEvent.keyDown(screen.getByTestId("desktop-library-grid"), { key: "Enter" });
    const viewer = await screen.findByTestId("desktop-viewer");
    fireEvent.keyDown(viewer, { key: "ArrowUp", metaKey: true });
    await waitFor(() => expect(screen.queryByTestId("desktop-viewer")).toBeNull());
  });

  it("Cmd + / Cmd - step the zoom slider", async () => {
    mockAssets(photos());
    render(<DesktopLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const slider = screen.getByLabelText("Zoom") as HTMLInputElement;
    const start = Number(slider.value);
    fireEvent.keyDown(window, { key: "=", metaKey: true });
    await waitFor(() => expect(Number(slider.value)).toBe(start + 1));
    fireEvent.keyDown(window, { key: "-", metaKey: true });
    await waitFor(() => expect(Number(slider.value)).toBe(start));
  });

  it("does nothing while typing in a field", async () => {
    mockAssets(photos());
    render(
      <>
        <input aria-label="Search" />
        <DesktopLibrary libraryId={1} />
      </>,
    );
    await screen.findAllByRole("img");
    const field = screen.getByLabelText("Search");
    field.focus();
    fireEvent.keyDown(field, { key: "a", metaKey: true });
    fireEvent.keyDown(field, { key: "i", metaKey: true });
    fireEvent.keyDown(field, { key: "=", metaKey: true });
    expect(screen.getByTestId("selection-count")).not.toHaveTextContent("selected");
    expect(screen.getByRole("button", { name: "Info" })).toHaveAttribute("aria-pressed", "false");
  });
});
