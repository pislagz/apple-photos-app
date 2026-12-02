import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssetListItem } from "../../api";
import { getThumb, mockFetch, queryThumb } from "../../testHelpers";
import MobileLibrary from "./MobileLibrary";
import { setTransferFormat } from "../export/transferFormat";
import { useFakeLayout } from "../../testLayout";

// Virtualized grids need a sized viewport; jsdom has none (#88).
useFakeLayout();

function makeItem(id: string, date: string): AssetListItem {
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
  };
}

afterEach(() => {
  localStorage.clear();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  vi.unstubAllGlobals();
});

// #91: mirrors the server's `/summary` grouping (year/month/day prefixes of
// `date_created`, `hidden`-filtered already by whatever `items` the caller
// passes in) closely enough for these component tests -- `favorite`/`score`
// ordering of `key_asset_ids` is exercised server-side, not here.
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
    days: bucket(10).map(([key, { count, ids }]) => ({ key, count, key_asset_ids: ids.slice(0, 1) })),
  };
}

// Serves `/summary` and `/assets` (including the `to` anchor #91 added for
// the Month -> Days drill-down) from one in-memory `items` list, and defers
// anything else to `extra` -- so each test only has to describe the routes
// beyond those two shared ones.
function mockLibraryFetch(items: AssetListItem[], extra?: (url: string) => unknown) {
  return mockFetch((url) => {
    if (url === "/api/libraries/1/summary") return computeSummary(items);
    const match = url.match(/^\/api\/libraries\/1\/assets\?(.*)$/);
    if (match) {
      const params = new URLSearchParams(match[1]);
      const limit = Number(params.get("limit"));
      const cursor = params.get("cursor");
      const to = params.get("to");
      const pool = to ? items.filter((item) => (item.date ?? "").slice(0, 10) <= to) : items;
      const startIndex = cursor ? pool.findIndex((item) => item.id === cursor) + 1 : 0;
      const page = pool.slice(startIndex, startIndex + limit);
      const nextIndex = startIndex + limit;
      return { items: page, next_cursor: nextIndex < pool.length ? pool[nextIndex - 1].id : null };
    }
    if (extra) {
      const result = extra(url);
      if (result !== undefined) return result;
    }
    throw new Error(`unexpected request: ${url}`);
  });
}

function mockAssets(items: AssetListItem[]) {
  return mockLibraryFetch(items);
}

describe("MobileLibrary", () => {
  it("opens on All Photos by default, with Years, Months and Days one tap away (#304)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    for (const name of ["All Photos", "Years", "Months", "Days"]) {
      expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", String(name === "All Photos"));
    }
  });

  it("renders thumbnails from the thumb endpoint and never requests an original or /hidden", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    const fetchMock = mockAssets(items);

    render(<MobileLibrary libraryId={1} />);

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

  it("switches between Years, Months, Days, and All Photos, with All Photos as a uniform grid", async () => {
    const items = [
      makeItem("a1", "2024-05-10T10:00:00"),
      makeItem("a2", "2023-02-02T10:00:00"),
    ];
    mockAssets(items);

    const { container } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true");
    expect(container.querySelectorAll(".mobile-library__tile").length).toBe(0);

    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    expect(screen.getByRole("tab", { name: "Years" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(container.querySelectorAll(".period-card").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true");
    await waitFor(() => expect(container.querySelectorAll(".period-card").length).toBe(0));
    expect(container.querySelectorAll(".mobile-library__row-grid").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    await waitFor(() => expect(container.querySelectorAll(".period-card").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    await waitFor(() => expect(container.querySelectorAll(".period-card").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("tab", { name: "Days" }));
    await waitFor(() => expect(container.querySelectorAll(".period-card--days").length).toBeGreaterThan(0));
  });

  it("updates the header subtitle to the topmost visible date while scrolling All Photos", async () => {
    const items = [
      makeItem("may-1", "2024-05-10T10:00:00"),
      makeItem("may-2", "2024-05-09T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`apr-${i}`, `2024-04-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Years/Months no longer have a pinned header (each tile already shows
    // its own label); only All Photos' uniform grid still needs one.
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    // Oldest first (#224): the grid starts with the oldest photo, 1 Apr.
    const scrollEl = screen.getByTestId("library-scroll");
    scrollEl.scrollTop = 0;
    fireEvent.scroll(scrollEl);
    await waitFor(() => expect(screen.getByTestId("header-subtitle")).toHaveTextContent("1 Apr 2024"));

    // Eight rows of 3 (#365: the last one holds the odd photo, 10 May), ~267 px
    // each (cellSize 265px with the mocked 800px-wide container, 2 px gap):
    // scrolled to the last row, the title names the newest photo's day.
    scrollEl.scrollTop = 1900;
    fireEvent.scroll(scrollEl);

    await waitFor(() => expect(screen.getByTestId("header-subtitle")).toHaveTextContent("10 May 2024"));
  });

  it("puts the pinned title and Select in one flex top bar (#159)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const title = await screen.findByTestId("header-title");
    const select = screen.getByRole("button", { name: "Select" });
    const bar = screen.getByTestId("top-bar");
    expect(title).toHaveTextContent("Library");
    // The title block (large title + subtitle) and Select share the bar.
    expect(title.closest(".mobile-library__title-block")?.parentElement).toBe(bar);
    expect(bar.contains(select)).toBe(true);
    // Select follows the title in flow, so the two cannot overlap.
    expect(title.closest(".mobile-library__title-block")!.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(select);
    expect(bar.contains(screen.getByRole("button", { name: "Cancel" }))).toBe(true);
  });

  it("uses the same glass Select button in a pushed grid as in the Library (#417)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    const { unmount } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const main = screen.getByRole("button", { name: "Select" }).className;
    unmount();
    render(<MobileLibrary libraryId={1} album="smart:videos" nav={{ title: "Videos", backLabel: "More", onBack: vi.fn() }} />);
    await screen.findAllByRole("img");
    expect(screen.getByRole("button", { name: "Select" }).className).toBe(main);
    expect(main).toContain("mobile-library__glass-button");
  });

  it("puts a pushed grid's back button, Select and title in the same one top bar (#260)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    const onBack = vi.fn();
    const { container } = render(
      <MobileLibrary libraryId={1} album="smart:videos" nav={{ title: "Videos", backLabel: "More", onBack }} />,
    );
    await screen.findAllByRole("img");
    const bars = screen.getAllByTestId("top-bar");
    expect(bars).toHaveLength(1);
    const [bar] = bars;
    const back = screen.getByRole("button", { name: "More" });
    const select = screen.getByRole("button", { name: "Select" });
    const title = screen.getByRole("heading", { name: "Videos" });
    for (const element of [back, select]) expect(bar.contains(element)).toBe(true);
    expect(title.parentElement).toBe(bar);
    // Back and Select share the first row; the title wraps below them.
    expect(back.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(select.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar).toHaveClass("mobile-library__top-bar--nav");
    expect(bar).not.toHaveAttribute("data-scrim");
    expect(screen.queryByTestId("header-subtitle")).toBeNull();
    expect(container.querySelector(".mobile-library__view-switch")).toBeNull();
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("Days is a card grid under a Days header with the item count, oldest first, opening at the newest (#301)", async () => {
    mockAssets([
      makeItem("a1", "2024-05-10T10:00:00"),
      makeItem("a2", "2024-05-10T09:00:00"),
      makeItem("a3", "2024-05-10T08:00:00"),
      makeItem("a4", "2024-05-10T07:00:00"),
      makeItem("b1", "2023-02-02T10:00:00"),
    ]);
    const { container } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Days" }));
    await waitFor(() => expect(container.querySelectorAll(".period-card--days")).toHaveLength(2));

    const cards = Array.from(container.querySelectorAll(".period-card--days"));
    expect(cards.map((c) => c.getAttribute("data-period-key"))).toEqual(["2023-02-02", "2024-05-10"]);
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("Days");
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("5 Items");
    // Count pill only on the day with more than 3 photos.
    expect(cards[0].querySelector(".period-card__pill")).toBeNull();
    expect(cards[1].querySelector(".period-card__pill")).toHaveTextContent("4");
    expect(screen.getByTestId("library-scroll").scrollTop).toBe(1_000_000);
    // One key-photo thumbnail per card, no per-asset requests.
    expect(container.querySelectorAll(".period-card__image")).toHaveLength(2);
  });

  it("fades the title scrim in over the first 48 px of All Photos scroll (#261)", async () => {
    mockAssets(Array.from({ length: 40 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(28 - (i % 28)).padStart(2, "0")}T10:00:00`)));
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const bar = await screen.findByTestId("top-bar");
    const scrollEl = screen.getByTestId("library-scroll");
    // The Library opens scrolled to its end (#224); go to the very top first.
    scrollEl.scrollTop = 0;
    fireEvent.scroll(scrollEl);
    await waitFor(() => expect(bar.style.getPropertyValue("--title-scrim")).toBe("0"));
    scrollEl.scrollTop = 24;
    fireEvent.scroll(scrollEl);
    await waitFor(() => expect(bar.style.getPropertyValue("--title-scrim")).toBe("0.5"));
    scrollEl.scrollTop = 400;
    fireEvent.scroll(scrollEl);
    await waitFor(() => expect(bar.style.getPropertyValue("--title-scrim")).toBe("1"));
  });

  describe("pinch zoom levels (#213)", () => {
    const pinchTo = (scrollEl: HTMLElement, endX: number) => {
      const a = { clientX: 0, clientY: 0 };
      fireEvent.touchStart(scrollEl, { touches: [a, { clientX: 100, clientY: 0 }] });
      fireEvent.touchMove(scrollEl, { touches: [a, { clientX: endX, clientY: 0 }] });
      fireEvent.touchEnd(scrollEl, { touches: [] });
    };
    const cellWidth = (container: HTMLElement) => (container.querySelector(".mobile-library__cell") as HTMLImageElement).style.width;
    async function setup() {
      const items = Array.from({ length: 12 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(20 - i).padStart(2, "0")}T10:00:00`));
      mockAssets(items);
      const view = render(<MobileLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
      await screen.findAllByRole("img");
      return { ...view, scrollEl: screen.getByTestId("library-scroll") };
    }

    it("starts at 3 columns with a 2px gap", async () => {
      const { container } = await setup();
      expect(parseFloat(cellWidth(container))).toBeCloseTo(265.3333, 3); // (800 - 2 * 2) / 3
    });

    it("changes level only on release, using the issue thresholds", async () => {
      const { container, scrollEl } = await setup();
      const before = cellWidth(container);
      const a = { clientX: 0, clientY: 0 };
      fireEvent.touchStart(scrollEl, { touches: [a, { clientX: 100, clientY: 0 }] });
      fireEvent.touchMove(scrollEl, { touches: [a, { clientX: 300, clientY: 0 }] });
      // Scaled in place while the fingers are down; no re-layout yet.
      expect(container.querySelector<HTMLElement>(".mobile-library__zoom-layer")!.style.transform).toBe("scale(3)");
      expect(cellWidth(container)).toBe(before);
      fireEvent.touchEnd(scrollEl, { touches: [] });
      await waitFor(() => expect(cellWidth(container)).not.toBe(before));
      expect(parseFloat(cellWidth(container))).toBe(800);
      expect(container.querySelector<HTMLElement>(".mobile-library__zoom-layer")!.style.transform).toBe("");
    });

    it("pinching in goes to 4 columns, then 5, then Months (#433)", async () => {
      const { container, scrollEl } = await setup();
      pinchTo(scrollEl, 70); // scale 0.7: one level out
      await waitFor(() => expect(parseFloat(cellWidth(container))).toBeCloseTo(198.5, 1)); // (800 - 3 * 2) / 4
      pinchTo(scrollEl, 70);
      await waitFor(() => expect(parseFloat(cellWidth(container))).toBeCloseTo(158.4, 1));
      pinchTo(scrollEl, 70);
      await screen.findByTestId("period-grid");
      expect(screen.getByRole("tab", { name: "Months" })).toHaveAttribute("aria-selected", "true");
    });

    it("snaps back when the pinch is too small", async () => {
      const { container, scrollEl } = await setup();
      const before = cellWidth(container);
      pinchTo(scrollEl, 105);
      expect(cellWidth(container)).toBe(before);
    });

    it("ignores a tap right after a pinch, then opens the viewer again", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { container, scrollEl } = await setup();
        pinchTo(scrollEl, 105); // too small to change level, still a pinch
        fireEvent.click(container.querySelector(".mobile-library__cell") as HTMLElement);
        expect(screen.queryByTestId("mobile-viewer")).toBeNull();
        vi.setSystemTime(Date.now() + 700);
        fireEvent.click(container.querySelector(".mobile-library__cell") as HTMLElement);
        await screen.findByTestId("mobile-viewer");
      } finally {
        vi.useRealTimers();
      }
    });

    it("zooms in without animation under prefers-reduced-motion", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), addEventListener: () => {}, removeEventListener: () => {}, media: query }));
      const { container, scrollEl } = await setup();
      pinchTo(scrollEl, 300);
      await waitFor(() => expect(parseFloat(cellWidth(container))).toBe(800));
      expect(document.querySelector(".mobile-library__zoom-ghost")).toBeNull();
      expect(container.querySelector(".is-fading-in")).toBeNull();
    });

    it("leaves a ghost copy that fades out when animations are on", async () => {
      const { container, scrollEl } = await setup();
      pinchTo(scrollEl, 300);
      await waitFor(() => expect(parseFloat(cellWidth(container))).toBe(800));
      expect(container.querySelector(".mobile-library__zoom-ghost")).not.toBeNull();
    });
  });

  it("allows one-finger swipe scrolling instead of blocking all touch panning", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    const scrollEl = screen.getByTestId("library-scroll");
    // `touch-action: none` would also block one-finger swipe scrolling on a
    // real phone; `pan-y` keeps vertical swipe-scroll working while still
    // letting the pinch handlers see two-finger gestures.
    expect(scrollEl.style.touchAction).toBe("pan-y");
  });

  it("opens the Viewer on tap in All Photos, at the tapped item's position, and closing it restores the grid", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockLibraryFetch(items, (url) => {
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) {
        return {
          id: match[1],
          filename: `${match[1]}.jpg`,
          original_filename: `${match[1]}.jpg`,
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
        };
      }
      return undefined;
    });

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Only the terminal zoom level (All Photos, or Days -- covered below)
    // opens the Viewer on tap; Years and Months drill in instead (#126).
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    const a2Image = images.find((img) => img.getAttribute("src")?.includes("/thumb/a2?"));
    fireEvent.click(a2Image as HTMLImageElement);

    const viewer = await screen.findByTestId("mobile-viewer");
    expect(viewer.querySelector("img")?.getAttribute("src")).toContain("a2");

    fireEvent.click(screen.getByLabelText("Close"));
    expect(screen.queryByTestId("mobile-viewer")).toBeNull();
  });

  it("the library behind the Viewer is inert, and closing restores focus to the thumbnail (D59)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await waitFor(() => expect(document.querySelector('[data-asset-id="a2"]')).not.toBeNull());
    fireEvent.click(document.querySelector('[data-asset-id="a2"]') as HTMLElement);
    const viewer = await screen.findByTestId("mobile-viewer");
    expect(viewer.closest("[inert]")).toBeNull();
    expect(screen.getByRole("tablist", { name: "Library zoom" }).closest("[inert]")).not.toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("mobile-viewer")).toBeNull());
    expect(document.querySelector("[inert]")).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('[data-asset-id="a2"]'));
  });

  it("opens Years as a multi-card grid, oldest first, scrolled to the newest (#307)", async () => {
    mockAssets([
      makeItem("a1", "2024-05-10T10:00:00"),
      makeItem("a2", "2023-02-02T10:00:00"),
      makeItem("a3", "2021-02-02T10:00:00"),
    ]);
    const { container } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    await waitFor(() => expect(container.querySelectorAll(".period-card").length).toBe(3));
    const cards = Array.from(container.querySelectorAll(".period-card"));
    expect(cards.map((c) => c.getAttribute("data-period-key"))).toEqual(["2021", "2023", "2024"]);
    expect(screen.getByTestId("library-scroll").scrollTop).toBe(1_000_000);
    expect(container.querySelector(".period-grid--years")).not.toBeNull();
  });

  it("tapping a Year card drills into Months scrolled to that tile's year, without opening the Viewer", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Years" }));
    expect(screen.getByRole("tab", { name: "Years" })).toHaveAttribute("aria-selected", "true");

    // Tapping anywhere in the tile (its label text bubbles up to the
    // period card button) drills in -- not an individual photo, since Years
    // tiles no longer render a per-asset grid.
    fireEvent.click(screen.getByText("2022"));

    expect(screen.queryByTestId("mobile-viewer")).toBeNull();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Months" })).toHaveAttribute("aria-selected", "true"));
    // Oldest on top: the drill-down lands on 2022's own first month, header
    // and first day card, instead of the default newest-at-the-bottom position.
    // The iPhone list is virtualized (#531), so the newest card is not mounted.
    await waitFor(() => expect(screen.getByText("January 2022")).toBeInTheDocument());
    expect(document.querySelector('[data-period-key="2022-01-01"]')).not.toBeNull();
    expect(document.querySelector('[data-period-key="2024-05-10"]')).toBeNull();
  });

  it("tapping a Month card lands Days on that month's first day; a Day card opens All Photos at that day (#301)", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    const scrollEl = screen.getByTestId("library-scroll");
    // The iPhone card lists are virtualized (#531): scroll to a card to mount it.
    const scrollListTo = (top: number) => {
      scrollEl.scrollTop = top;
      fireEvent.scroll(scrollEl);
    };
    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    // Months opens at the newest day; the oldest month is at the top.
    await waitFor(() => expect(document.querySelector('[data-period-key="2024-05-10"]')).not.toBeNull());
    scrollListTo(0);
    await screen.findByText("January 2022");

    // Months lists Day cards under month headers; a Day card goes to Days at that day.
    fireEvent.click(screen.getByText(/Jan 1, 2022/));

    expect(screen.queryByTestId("mobile-viewer")).toBeNull();
    await waitFor(() => expect(screen.getByRole("tab", { name: "Days" })).toHaveAttribute("aria-selected", "true"));
    // Days lands on that day instead of the newest one.
    await waitFor(() => expect(document.querySelector('.period-grid--days [data-period-key="2022-01-01"]')).not.toBeNull());
    expect(document.querySelector('.period-grid--days [data-period-key="2024-05-10"]')).toBeNull();

    // All Photos (oldest first, #224) scrolls so that day's photo is at the top of the viewport.
    scrollListTo(scrollEl.scrollHeight);
    fireEvent.click(await screen.findByText(/Jan 20, 2022/));
    await waitFor(() => expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(getThumb("jan22-0")).toBeInTheDocument());
    // jsdom does not clamp scrollTop or fire a scroll event: put the offset where a browser would, then let the grid settle.
    await waitFor(() => {
      const row = getThumb("jan22-0").closest(".mobile-library__row-grid") as HTMLElement;
      expect(Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)![1])).toBe(scrollEl.scrollTop);
    });
  });

  it("re-tapping All Photos after landing on an older day glides to the newest photos (#146, #224)", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "Months" }));
    fireEvent.click(await screen.findByText(/Jan 20, 2022/));
    fireEvent.click(await screen.findByText(/Jan 20, 2022/));
    // All Photos opens once the page around the day is loaded (#481).
    await waitFor(() => expect(screen.getByRole("tab", { name: "All Photos" })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(getThumb("jan22-0")).toBeInTheDocument());

    const scrollEl = screen.getByTestId("library-scroll");
    const scrollTo = vi.fn();
    scrollEl.scrollTo = scrollTo as unknown as typeof scrollEl.scrollTo;
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    expect(scrollTo).toHaveBeenCalledWith({ top: scrollEl.scrollHeight, behavior: "smooth" });
  });

  it("bumping resetSignal (Library tab re-tap) returns to the newest photos at the bottom (#146, #224)", async () => {
    const items = [
      makeItem("recent", "2024-05-10T10:00:00"),
      ...Array.from({ length: 20 }, (_, i) => makeItem(`jan22-${i}`, `2022-01-${String(20 - i).padStart(2, "0")}T10:00:00`)),
    ];
    mockAssets(items);

    const { rerender } = render(<MobileLibrary libraryId={1} resetSignal={0} />);
    await screen.findAllByRole("img");
    const scrollEl = screen.getByTestId("library-scroll");
    scrollEl.scrollTop = 500;

    rerender(<MobileLibrary libraryId={1} resetSignal={1} />);

    await waitFor(() => expect(scrollEl.scrollTop).toBe(scrollEl.scrollHeight));
  });

  describe("returning to the Library tab and the newest-photos glide (#550)", () => {
    const manyItems = Array.from({ length: 60 }, (_, i) => makeItem(`p${i}`, `2024-05-${String(30 - (i % 30)).padStart(2, "0")}T10:00:00`));

    async function renderGrid() {
      mockAssets(manyItems);
      const view = render(<MobileLibrary libraryId={1} resetSignal={0} active />);
      await screen.findAllByRole("img");
      const scrollEl = screen.getByTestId("library-scroll");
      await waitFor(() => expect(scrollEl.scrollTop).toBe(scrollEl.scrollHeight));
      return { ...view, scrollEl };
    }
    const scrollTo = (el: HTMLElement, top: number) => {
      el.scrollTop = top;
      fireEvent.scroll(el);
    };

    it("comes back exactly where the user last was after another tab", async () => {
      const { rerender, scrollEl } = await renderGrid();
      scrollTo(scrollEl, 5000);
      rerender(<MobileLibrary libraryId={1} resetSignal={0} active={false} />);
      scrollEl.scrollTop = 0; // a hidden scroller loses its offset
      fireEvent.scroll(scrollEl);
      rerender(<MobileLibrary libraryId={1} resetSignal={0} active />);
      expect(scrollEl.scrollTop).toBe(5000);
    });

    it("never returns to a position from before a jump to the newest photos", async () => {
      const { rerender, scrollEl } = await renderGrid();
      scrollTo(scrollEl, 5000);
      rerender(<MobileLibrary libraryId={1} resetSignal={1} active />);
      await waitFor(() => expect(scrollEl.scrollTop).toBe(scrollEl.scrollHeight));
      rerender(<MobileLibrary libraryId={1} resetSignal={1} active={false} />);
      scrollEl.scrollTop = 0;
      fireEvent.scroll(scrollEl);
      rerender(<MobileLibrary libraryId={1} resetSignal={1} active />);
      expect(scrollEl.scrollTop).toBeGreaterThanOrEqual(scrollEl.scrollHeight - scrollEl.clientHeight);
    });

    it("glides the last screenful to the newest photos on a Library re-tap", async () => {
      const { rerender, scrollEl } = await renderGrid();
      const glide = vi.fn();
      scrollEl.scrollTo = glide as unknown as typeof scrollEl.scrollTo;
      scrollTo(scrollEl, 5000);
      rerender(<MobileLibrary libraryId={1} resetSignal={1} active />);
      expect(glide).toHaveBeenCalledWith({ top: scrollEl.scrollHeight, behavior: "smooth" });
      // A huge distance: start one screenful above the end, not 5000 px away.
      expect(scrollEl.scrollTop).toBe(scrollEl.scrollHeight - 2 * scrollEl.clientHeight);
    });

    it("jumps instantly under Reduce Motion", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {} }));
      const { rerender, scrollEl } = await renderGrid();
      const glide = vi.fn();
      scrollEl.scrollTo = glide as unknown as typeof scrollEl.scrollTo;
      scrollTo(scrollEl, 5000);
      rerender(<MobileLibrary libraryId={1} resetSignal={1} active />);
      expect(glide).not.toHaveBeenCalled();
      expect(scrollEl.scrollTop).toBe(scrollEl.scrollHeight);
    });
  });

  it("opens the Viewer on initialAssetId (Copy Link's deep link) and reports it consumed", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return computeSummary(items);
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items, next_cursor: null };
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) {
        return {
          id: match[1], filename: `${match[1]}.jpg`, original_filename: `${match[1]}.jpg`, title: null, description: null,
          date_created: "2024-05-10T10:00:00", date_added: "2024-05-10T10:00:00", date_modified: "2024-05-10T10:00:00",
          favorite: false, hidden: false, is_video: false, is_live_photo: false, is_screenshot: false, is_selfie: false,
          is_portrait: false, is_panorama: false, is_hdr: false, is_slow_mo: false, is_burst: false, width: 100, height: 100,
          original_filesize: null, latitude: null, longitude: null, place: null, place_country_code: null, place_address: null,
          camera_make: null, camera_model: null, has_edited: false, has_live_photo_video: false, people: [], albums: [],
        };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const onInitialAssetOpened = vi.fn();

    render(<MobileLibrary libraryId={1} initialAssetId="a2" onInitialAssetOpened={onInitialAssetOpened} />);

    const viewer = await screen.findByTestId("mobile-viewer");
    expect(viewer.querySelector("img")?.getAttribute("src")).toContain("a2");
    expect(onInitialAssetOpened).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("library-scroll")).toBeInTheDocument();
  });

  it("keeps a hidden asset out of Years, Months, Days, and All Photos", async () => {
    // The server already excludes hidden assets from `/assets`; this fixture
    // mirrors that by keeping "hidden-1" out of the `/assets` page while
    // still serving it from `/hidden`, so the test fails if the component
    // ever falls back to that endpoint or otherwise surfaces the id.
    const visible = [makeItem("v1", "2024-05-10T10:00:00"), makeItem("v2", "2024-05-09T10:00:00")];
    const hidden = makeItem("hidden-1", "2024-05-08T10:00:00");
    // `/summary`'s buckets are built from `visible` alone, mirroring the
    // server's own `hidden = 0` filter on `key_asset_ids` and `count`.
    mockLibraryFetch(visible, (url) => {
      if (url.startsWith("/api/libraries/1/hidden")) return { items: [hidden], next_cursor: null };
      return undefined;
    });

    const { container } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");

    for (const view of ["Years", "Months", "Days", "All Photos"]) {
      fireEvent.click(screen.getByRole("tab", { name: view }));
      await waitFor(() => expect(screen.getAllByRole("img").length).toBeGreaterThan(0));
      expect(container.innerHTML).not.toContain("hidden-1");
    }
  });

  it("Select mode lets you multi-select cells, and Share invokes the Web Share API with files", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    mockLibraryFetch(items, (url) => {
      if (url.startsWith("/api/libraries/1/original/")) {
        return new Response("fake-bytes", { status: 200, headers: { "Content-Type": "image/jpeg" } });
      }
      return undefined;
    });
    const share = vi.fn().mockResolvedValue(undefined);
    const canShare = vi.fn().mockReturnValue(true);
    vi.stubGlobal("navigator", { ...navigator, share, canShare });

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    // Select mode has nothing to select on Years/Months tiles -- only All
    // Photos and Days show the Select button.
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    fireEvent.click(screen.getByText("Select"));

    const a1Image = images.find((img) => img.getAttribute("src")?.includes("/thumb/a1?")) as HTMLImageElement;
    const a2Image = images.find((img) => img.getAttribute("src")?.includes("/thumb/a2?")) as HTMLImageElement;
    // Tapping cells in select mode toggles their selection instead of
    // opening the Viewer.
    fireEvent.click(a1Image);
    fireEvent.click(a2Image);
    expect(screen.queryByTestId("mobile-viewer")).toBeNull();
    expect(screen.getByText("2 Photos Selected")).toBeInTheDocument();

    // One tap on Share: no dialog, the files go straight to the share sheet.
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(canShare).toHaveBeenCalled();
    expect(share.mock.calls[0][0].files).toHaveLength(2);
  });

  describe("opening on finger lift (iOS can send a tap's touches without its click)", () => {
    const tapItems = () => [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    const detail = (url: string) => {
      const match = url.match(/^\/api\/libraries\/1\/assets\/([^/?]+)$/);
      if (match) return { id: match[1], filename: `${match[1]}.jpg`, original_filename: `${match[1]}.jpg`, date_created: "2024-05-10T10:00:00", width: 100, height: 100, people: [], albums: [] };
      return undefined;
    };
    const tile = async (id: string) =>
      (await screen.findAllByRole("img")).find((img) => img.getAttribute("data-asset-id") === id) as HTMLImageElement;
    const lift = (img: HTMLElement, from: [number, number], to: [number, number] = from) => {
      fireEvent.touchStart(img, { touches: [{ clientX: from[0], clientY: from[1] }] });
      if (to !== from) fireEvent.touchMove(img, { touches: [{ clientX: to[0], clientY: to[1] }] });
      fireEvent.touchEnd(img, { touches: [], changedTouches: [{ clientX: to[0], clientY: to[1] }] });
    };

    it("opens the tapped photo when the finger lifts, with no click at all", async () => {
      mockLibraryFetch(tapItems(), detail);
      render(<MobileLibrary libraryId={1} />);
      lift(await tile("a2"), [40, 40], [41, 42]);
      expect((await screen.findByTestId("mobile-viewer")).querySelector("img")?.getAttribute("src")).toContain("a2");
    });

    it("does not open on a touch that moved: that was a scroll", async () => {
      mockLibraryFetch(tapItems(), detail);
      render(<MobileLibrary libraryId={1} />);
      lift(await tile("a2"), [40, 40], [40, 90]);
      expect(screen.queryByTestId("mobile-viewer")).toBeNull();
    });

    it("acts once in Select mode when the click still follows the lifted tap", async () => {
      mockLibraryFetch(tapItems(), detail);
      render(<MobileLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByText("Select"));
      const a1 = await tile("a1");
      // Swipe-to-select looks up the tile under the finger; jsdom has no hit testing.
      Object.defineProperty(document, "elementFromPoint", { value: () => a1, configurable: true });
      try {
        lift(a1, [40, 40]);
        fireEvent.click(a1);
      } finally {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      expect(screen.queryByTestId("mobile-viewer")).toBeNull();
      expect(screen.getByText(/^1 Photo Selected$/)).toBeInTheDocument();
    });

    it("leaves a short Select-mode swipe to swipe-select: the tile stays selected", async () => {
      mockLibraryFetch(tapItems(), detail);
      render(<MobileLibrary libraryId={1} />);
      await screen.findAllByRole("img");
      fireEvent.click(screen.getByText("Select"));
      const a1 = await tile("a1");
      Object.defineProperty(document, "elementFromPoint", { value: () => a1, configurable: true });
      try {
        // 8 px sideways: past swipe-select's start, still inside the tap slop.
        lift(a1, [40, 40], [48, 40]);
      } finally {
        delete (document as { elementFromPoint?: unknown }).elementFromPoint;
      }
      expect(screen.queryByTestId("mobile-viewer")).toBeNull();
      expect(screen.getByText(/^1 Photo Selected$/)).toBeInTheDocument();
    });
  });

  it("has no × deselect button next to the count on mobile; Cancel exits Select mode", async () => {
    mockLibraryFetch([makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    fireEvent.click(screen.getByText("Select"));
    fireEvent.click(images[0]);
    expect(screen.getByText("1 Photo Selected")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("select-bar")).toBeNull();
  });

  it("shows heart and duration always, and empty badges that fill when selected in Select mode (#208)", async () => {
    const items = [
      { ...makeItem("a1", "2024-05-10T10:00:00"), favorite: true },
      { ...makeItem("a2", "2024-05-09T10:00:00"), is_video: true, duration: 7 },
    ];
    mockLibraryFetch(items);
    const { container } = render(<MobileLibrary libraryId={1} />);
    fireEvent.click(await screen.findByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    expect(screen.getByLabelText("Favorite")).toBeInTheDocument();
    expect(screen.getByText("0:07")).toBeInTheDocument();
    expect(container.querySelector(".mobile-library__check")).toBeNull();

    fireEvent.click(screen.getByText("Select"));
    const badges = () => [...container.querySelectorAll(".mobile-library__check")].map((b) => b.getAttribute("data-selected"));
    expect(badges()).toEqual(["false", "false"]);
    fireEvent.click(images.find((img) => img.getAttribute("src")?.includes("/thumb/a1?")) as HTMLElement);
    // Oldest first (#224): a2 is listed before a1.
    expect(badges()).toEqual(["false", "true"]);
    expect(container.querySelector('.mobile-library__cell-wrap[data-selected="true"]')).not.toBeNull();
  });

  it("the select bar is Share only: Share left, count centred, no Download, no HEIC switch, no caption (#507)", async () => {
    localStorage.setItem("photos-viewer:download-as-zip", "1");
    const items = [
      { ...makeItem("a1", "2024-05-10T10:00:00"), is_heic: true },
      { ...makeItem("v1", "2024-05-09T10:00:00"), is_video: true },
    ];
    mockAssets(items);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    fireEvent.click(screen.getByText("Select"));
    const image = (id: string) => images.find((img) => img.getAttribute("src")?.includes(`/thumb/${id}?`)) as HTMLImageElement;

    const bar = screen.getByTestId("select-bar");
    const row = bar.querySelector(".mobile-library__select-row")!;
    const [share, count] = [...row.children];
    expect(row.children).toHaveLength(2);
    expect(share).toBe(screen.getByRole("button", { name: "Share" }));
    expect(count).toHaveTextContent("Select Items");
    expect(share).toBeDisabled();

    fireEvent.click(image("a1"));
    expect(count).toHaveTextContent("1 Photo Selected");
    fireEvent.click(image("v1"));
    expect(count).toHaveTextContent("2 Items Selected");
    expect(share).toBeEnabled();

    expect(within(bar).queryByRole("button", { name: /Download/ })).toBeNull();
    expect(screen.queryByRole("switch", { name: "HEIC as JPEG" })).toBeNull();
    expect(screen.queryByTestId("zip-status")).toBeNull();
    expect(bar).not.toHaveTextContent(/Downloads/);
  });

  it("Share of one item downloads nothing and makes no ZIP request; Share is the only way out (#507)", async () => {
    setTransferFormat("automatic");
    const items = [{ ...makeItem("a1", "2024-05-10T10:00:00"), is_heic: true }];
    const fetchMock = mockLibraryFetch(items, (url) => {
      if (url.startsWith("/api/libraries/1/original/")) return new Response("x", { headers: { "content-type": "image/jpeg" } });
      if (/\/assets\/[^/?]+$/.test(url)) return { has_edited: false };
      return undefined;
    });
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, share, canShare: () => true });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    fireEvent.click(screen.getByText("Select"));
    fireEvent.click(images[0]);
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    // Automatic: the HEIC goes out as JPEG.
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("format=jpeg"))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/zip"))).toBe(false);
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it("styles the select bar's Share as the shared glass button (#371)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    const bar = screen.getByTestId("select-bar");
    const share = within(bar).getByRole("button", { name: "Share" });
    expect(share.className).toContain("mobile-library__glass-button");
    const row = bar.querySelector(".mobile-library__select-row")!;
    expect(row.children[0]).toBe(share);
    expect(row.children[1].className).toContain("select-count");
  });

  it("gives every select bar control a 44pt target (#259)", () => {
    const css = readFileSync(join(__dirname, "..", "shell.css"), "utf-8");
    const rule = (selector: string) => {
      const match = css.match(new RegExp(`${selector.replace(/[.[\]"]/g, "\\$&")} \\{([^}]*)\\}`));
      return match?.[1] ?? "";
    };
    expect(rule(".mobile-library__select-row")).toMatch(/min-height: 49px/);
    expect(rule(".mobile-library__bar-button")).toMatch(/width: 44px/);
    expect(rule(".mobile-library__glass-button")).toMatch(/height: 44px/);
  });

  it("hides the Years/Months/Days/All Photos pill in Select mode and restores it on Cancel", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    mockAssets(items);

    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await screen.findAllByRole("img");
    expect(screen.getByRole("tablist", { name: "Library zoom" })).toBeInTheDocument();

    fireEvent.click(screen.getByText("Select"));
    expect(screen.queryByRole("tablist", { name: "Library zoom" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("tablist", { name: "Library zoom" })).toBeInTheDocument();
  });

  it("swaps the header to Select Items with a live count in selection mode (#212)", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")]);
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    const images = await screen.findAllByRole("img");
    expect(screen.getByTestId("header-title")).toHaveTextContent("Library");
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(screen.getByTestId("header-title")).toHaveTextContent("Select Items");
    expect(screen.getByTestId("header-subtitle")).toHaveTextContent("None Selected");
    expect(screen.queryByRole("button", { name: "Select" })).toBeNull();
    fireEvent.click(images[0]);
    expect(screen.getByTestId("header-subtitle")).toHaveTextContent("1 Selected");
    // #510: the count updates in place -- same node, no fade animation class.
    const countNode = screen.getByTestId("selected-count");
    expect(countNode).not.toHaveClass("date-title__text");
    fireEvent.click(images[1]);
    expect(screen.getByTestId("selected-count")).toBe(countNode);
    expect(countNode).toHaveTextContent("2 Selected");
    fireEvent.click(images[1]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("header-title")).toHaveTextContent("Library");
    // The title names the top row, the oldest photo (#224).
    expect(screen.getByTestId("header-subtitle")).toHaveTextContent("9 May 2024");
  });

  it("over the share limit the HUD offers Save as ZIP to Files, and no Download button appears anywhere (#507)", async () => {
    localStorage.setItem("photos-viewer:transfer-format", "original");
    const items = [makeItem("a1", "2024-05-10T10:00:00"), makeItem("a2", "2024-05-09T10:00:00")];
    const fetchMock = mockLibraryFetch(items, (url) => {
      if (url.endsWith("/selection-summary")) return { count: 2, photos: 2, videos: 0, total_bytes: 400 * 1024 * 1024 };
      if (url.includes("/zip/ticket")) return { ticket: "t1", total_bytes: 10, expires_in: 60, job: null };
      return undefined;
    });
    vi.stubGlobal("navigator", { ...navigator, share: vi.fn(), canShare: () => true });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByText("Select"));
    const images = await screen.findAllByRole("img");
    for (const img of images) fireEvent.click(img);
    expect(screen.queryByRole("button", { name: /^Download/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Share" }));
    fireEvent.click(await screen.findByRole("button", { name: "Save as ZIP to Files" }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/zip/ticket"))).toBe(true));
  });
});

describe("MobileLibrary summary failure (#147)", () => {
  it.each(["Years", "Months"])("shows an error and Retry in %s, then recovers", async (name) => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    let fail = true;
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") {
        return fail ? new Response("boom", { status: 500 }) : computeSummary(items);
      }
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items, next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} />);
    fireEvent.click(screen.getByRole("tab", { name }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your library.");
    expect(screen.queryByText("No Photos or Videos")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("No Photos or Videos")).toBeNull();
  });
});

describe("MobileLibrary assets failure (#147)", () => {
  it.each(["All Photos"])("shows an error and Retry in %s instead of 'No Photos or Videos', then recovers", async (name) => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    let fail = true;
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return computeSummary(items);
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) {
        return fail ? new Response("boom", { status: 500 }) : { items, next_cursor: null };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} />);
    fireEvent.click(screen.getByRole("tab", { name }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load your library.");
    expect(screen.queryByText("No Photos or Videos")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(screen.queryByText("No Photos or Videos")).toBeNull();
  });
});

describe("MobileLibrary later-page failure and empty library (#89)", () => {
  it("keeps loaded photos and shows Retry at the bottom when a later page fails", async () => {
    const items = [makeItem("a1", "2024-05-10T10:00:00")];
    let fail = true;
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return computeSummary(items);
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) {
        if (!url.includes("cursor=")) return { items, next_cursor: "c1" };
        return fail ? new Response("boom", { status: 500 }) : { items: [makeItem("a2", "2024-05-09T10:00:00")], next_cursor: null };
      }
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} />);
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load more photos.");
    expect(queryThumb("a1")).not.toBeNull();
    expect(screen.queryByText("No Photos or Videos")).toBeNull();

    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    await waitFor(() => expect(queryThumb("a2")).not.toBeNull());
  });

  it("still says 'No Photos or Videos' for an empty library", async () => {
    mockFetch((url) => {
      if (url === "/api/libraries/1/summary") return computeSummary([]);
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items: [], next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} />);
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    expect(await screen.findByText("No Photos or Videos")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    // #263: nothing to group into years or months yet.
    expect(screen.getByRole("tab", { name: "Years" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Months" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "Days" })).toBeEnabled();
  });
});

describe("MobileLibrary person grid text (#193)", () => {
  it("says 'person', not 'album', when a person has no photos", async () => {
    mockFetch((url) => {
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return { items: [], next_cursor: null };
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} album="person:p1" />);
    expect(await screen.findByText("No photos of this person.")).toBeInTheDocument();
    expect(screen.queryByText("No photos in this album.")).toBeNull();
  });

  it("says 'person', not 'album', when a person's photos fail to load", async () => {
    mockFetch((url) => {
      if (url.match(/^\/api\/libraries\/1\/assets\?/)) return new Response("boom", { status: 500 });
      throw new Error(`unexpected request: ${url}`);
    });
    render(<MobileLibrary libraryId={1} album="person:p1" />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load this person's photos.");
  });

  it("re-lays out rows live when the container width changes (no reload)", async () => {
    const items = Array.from({ length: 40 }, (_, n) => makeItem(`r${n}`, "2024-05-10T10:00:00"));
    mockAssets(items);
    const callbacks: ResizeObserverCallback[] = [];
    const Original = globalThis.ResizeObserver;
    class CapturingObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", CapturingObserver);
    try {
      const { container } = render(<MobileLibrary libraryId={1} />);
      fireEvent.click(await screen.findByRole("tab", { name: "All Photos" }));
      await waitFor(() => expect(container.querySelectorAll(".mobile-library__row-grid").length).toBeGreaterThan(1));
      const rowTops = () =>
        [...container.querySelectorAll<HTMLElement>(".mobile-library__row-grid")].map((r) => ({
          top: Number(/translateY\(([\d.]+)px\)/.exec(r.style.transform)?.[1]),
          height: parseFloat(r.style.height),
        }));
      // 800px wide, 3 columns -> square rows; each row slot ends in the 2px gap (#489).
      expect(rowTops()[0].height).toBeCloseTo(265.3333, 3);

      const narrow = () =>
        ({ width: 400, height: 600, top: 0, left: 0, right: 400, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;
      Element.prototype.getBoundingClientRect = narrow;
      act(() => callbacks.forEach((cb) => cb([], {} as ResizeObserver)));

      await waitFor(() => expect(rowTops()[0].height).toBeCloseTo(132, 3));
      const rows = rowTops();
      rows.slice(1).forEach((row, n) => expect(row.top).toBe(rows[n].top + rows[n].height + 2));
    } finally {
      vi.stubGlobal("ResizeObserver", Original);
    }
  });
});

describe("MobileLibrary date title follows the zoom level (#209)", () => {
  it("shows Library with a D Mon YYYY subtitle at 3 columns and no pill", async () => {
    mockAssets([makeItem("a1", "2024-05-10T10:00:00")]);
    const { container } = render(<MobileLibrary libraryId={1} />);
    await screen.findAllByRole("img");
    fireEvent.click(screen.getByRole("tab", { name: "All Photos" }));
    await waitFor(() => expect(screen.getByTestId("header-subtitle")).toHaveTextContent("10 May 2024"));
    expect(container.querySelector(".mobile-library__large-title")).toHaveTextContent("Library");
    expect(container.querySelector(".mobile-library__pill")).toBeNull();
  });
});
