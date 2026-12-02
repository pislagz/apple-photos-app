import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SummaryPeriodBucket } from "../../api";
import PeriodCardGrid, { PHONE_CARD_HEIGHT, PHONE_GAP, PHONE_MONTH_CARD_HEIGHT, PHONE_YEARS_GAP, pickThumbSize, visibleRows } from "./PeriodCards";
import { buildPeriodCards } from "./rows";

afterEach(() => {
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

const YEARS: SummaryPeriodBucket[] = [
  { key: "2005", count: 9, key_asset_ids: ["y05"] },
  { key: "2007", count: 1, key_asset_ids: ["y07"] },
  { key: "2024", count: 1200, key_asset_ids: ["y24"] },
];
const MONTHS: SummaryPeriodBucket[] = [
  { key: "2007-01", count: 3, key_asset_ids: ["m0701"] },
  { key: "2007-02", count: 2, key_asset_ids: [] },
];

describe("buildPeriodCards (#307)", () => {
  it("keeps the server's oldest-first order and labels years and months", () => {
    expect(buildPeriodCards(YEARS, "years").map((c) => c.label)).toEqual(["2005", "2007", "2024"]);
    expect(buildPeriodCards(MONTHS, "months").map((c) => c.label)).toEqual(["Jan 2007", "Feb 2007"]);
  });
});

function renderGrid(view: "years" | "months" | "days", buckets: SummaryPeriodBucket[], extra: Partial<Parameters<typeof PeriodCardGrid>[0]> = {}) {
  const scroller = document.createElement("div");
  document.body.appendChild(scroller);
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 5000 });
  // A sized viewport: the iPhone list is virtualized and renders nothing in a 0px one.
  Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 800 });
  scroller.getBoundingClientRect = () => ({ width: 390, height: 800, top: 0, left: 0, right: 390, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const scrollRef = createRef<HTMLElement>() as { current: HTMLElement | null };
  scrollRef.current = scroller;
  const onOpen = vi.fn();
  const result = render(
    <PeriodCardGrid libraryId={1} view={view} cards={buildPeriodCards(buckets, view)} scrollRef={scrollRef} onOpen={onOpen} {...extra} />,
    { container: scroller.appendChild(document.createElement("div")) },
  );
  return { ...result, scroller, onOpen };
}

describe("PeriodCardGrid (#307)", () => {
  it("renders one card per bucket, oldest first, with the label in the card", () => {
    renderGrid("years", YEARS);
    const cards = screen.getAllByTestId("period-card");
    expect(cards).toHaveLength(3);
    expect(cards.map((c) => c.getAttribute("data-period-key"))).toEqual(["2005", "2007", "2024"]);
    expect(cards[0]).toHaveTextContent("2005");
    expect(cards[2]).toHaveAccessibleName("2024, 1,200 Items");
    expect(cards[1]).toHaveAccessibleName("2007, 1 Item");
  });

  it("uses the sharp grid2x thumbnail of the key photo, and no request for cards without one", () => {
    renderGrid("months", MONTHS);
    const images = screen.getAllByRole("img");
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute("src")).toBe("/api/libraries/1/thumb/m0701?size=grid2x");
  });

  it("opens scrolled all the way down to the newest card", () => {
    const { scroller } = renderGrid("years", YEARS);
    expect(scroller.scrollTop).toBe(5000);
  });

  it("lands on the first card of a year when asked, instead of the bottom", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    const onLanded = vi.fn();
    const { scroller } = renderGrid("months", MONTHS, { landOnKey: "2007", onLanded });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView.mock.contexts[0]).toHaveAttribute("data-period-key", "2007-01");
    expect(scroller.scrollTop).toBe(0);
    expect(onLanded).toHaveBeenCalled();
  });

  it("clicking a card reports its key", () => {
    const { onOpen } = renderGrid("years", YEARS);
    fireEvent.click(screen.getByText("2007"));
    expect(onOpen).toHaveBeenCalledWith("2007");
  });
});

describe("pickThumbSize (#301)", () => {
  it("never upscales: picks the smallest size covering the card at the device pixel ratio", () => {
    expect(pickThumbSize(150, 1)).toBe("grid");
    expect(pickThumbSize(170, 2)).toBe("grid2x");
    expect(pickThumbSize(170, 3)).toBe("grid2x");
    expect(pickThumbSize(300, 2)).toBe("grid2x");
    expect(pickThumbSize(320, 3)).toBe("preview");
  });
});

describe("Day cards (#301)", () => {
  const DAYS: SummaryPeriodBucket[] = [
    { key: "2022-05-12", count: 9, key_asset_ids: ["d1"] },
    { key: "2024-03-01", count: 3, key_asset_ids: ["d2"] },
    { key: "2024-03-02", count: 1, key_asset_ids: [] },
  ];

  it("labels days 'May 12' in the current year and with the year otherwise", () => {
    const labels = buildPeriodCards(DAYS, "days", 2024).map((c) => c.label);
    expect(labels).toEqual(["May 12, 2022", "Mar 1", "Mar 2"]);
  });

  it("renders a header with the total, a pill only above 3 photos, and a placeholder card without a key photo", () => {
    const { container, onOpen } = renderGrid("days", DAYS);
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("Days");
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("13 Items");
    const pills = screen.getAllByTestId("period-card-pill");
    expect(pills).toHaveLength(1);
    expect(pills[0]).toHaveTextContent("9");
    expect(container.querySelectorAll(".period-card__image")).toHaveLength(2);
    expect(container.querySelectorAll(".period-card--days")).toHaveLength(3);
    fireEvent.click(container.querySelector('[data-period-key="2024-03-01"]') as HTMLElement);
    expect(onOpen).toHaveBeenCalledWith("2024-03-01");
  });

  it("requests the key photo, never the per-asset detail", () => {
    const { container } = renderGrid("days", DAYS);
    expect(container.querySelector("img")?.getAttribute("src")).toMatch(/\/thumb\/d1\?size=grid2x$/);
  });
});

describe("iPhone Years and Months titles (#446)", () => {
  it.each([
    ["years", "Years"],
    ["months", "Months"],
  ] as const)("%s carries a large title like Days", (view, title) => {
    renderGrid(view, [{ key: view === "years" ? "2024" : "2024-03-01", count: 4, key_asset_ids: ["a"] }], { phone: true });
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent(title);
  });
});

describe("iPhone cards (#219)", () => {
  const DAYS: SummaryPeriodBucket[] = [
    { key: "2024-04-30", count: 2, key_asset_ids: ["a", "b"] },
    { key: "2024-05-10", count: 5, key_asset_ids: ["c", "d", "e"] },
  ];

  it("Days: mosaic only with 3+ photos, weekday title, count pill above 3", () => {
    const { container } = renderGrid("days", DAYS, { phone: true });
    const cards = Array.from(container.querySelectorAll(".period-card--days"));
    expect(cards[0].querySelector(".period-card__mosaic")).toBeNull();
    expect(cards[1].querySelectorAll(".period-card__mosaic-image")).toHaveLength(2);
    expect(cards[1].querySelector(".period-card__label")).toHaveTextContent("Friday");
    expect(cards[1].querySelector(".period-card__count")).toHaveTextContent("5 Items");
    expect(cards[1].querySelector(".period-card__pill")).toHaveTextContent("5");
  });

  it("Months: one card per month with the month name and year; tapping reports the month key (#579)", () => {
    const months: SummaryPeriodBucket[] = [
      { key: "2024-04", count: 12, key_asset_ids: ["a"] },
      { key: "2024-05", count: 5, key_asset_ids: ["b"] },
    ];
    const { container, onOpen } = renderGrid("months", months, { phone: true });
    const cards = Array.from(container.querySelectorAll(".period-card--months"));
    expect(cards).toHaveLength(2);
    expect(container.querySelector("[data-testid='period-month-header']")).toBeNull();
    expect(cards[1].querySelector(".period-card__label")).toHaveTextContent("May");
    expect(cards[1].querySelector(".period-card__count")).toHaveTextContent("2024");
    fireEvent.click(cards[1]);
    expect(onOpen).toHaveBeenCalledWith("2024-05");
  });

  it("Years: title only, no count line", () => {
    const { container } = renderGrid("years", YEARS, { phone: true });
    expect(container.querySelector(".period-grid--phone")).not.toBeNull();
    expect(container.querySelector(".period-card__count")).toBeNull();
  });

  it("desktop (no phone flag) is unchanged: no mosaic, no month headers", () => {
    const { container } = renderGrid("days", DAYS);
    expect(container.querySelector(".period-card__mosaic")).toBeNull();
    expect(container.querySelector(".period-card--phone")).toBeNull();
  });
});

describe("iPhone list is virtualized (#531)", () => {
  // One card per day from 2015-01-01, two photos each.
  const manyDays = (n: number): SummaryPeriodBucket[] =>
    Array.from({ length: n }, (_, i) => ({
      key: new Date(Date.UTC(2015, 0, 1 + i)).toISOString().slice(0, 10),
      count: 2,
      key_asset_ids: [`d${i}`],
    }));

  // An 800px-tall scroller whose scrollHeight follows the list, as a browser's would.
  function renderPhoneList(view: "months" | "days", buckets: SummaryPeriodBucket[], extra: Partial<Parameters<typeof PeriodCardGrid>[0]> = {}) {
    const scroller = document.createElement("div");
    document.body.appendChild(scroller);
    // The library's top inset (padding under the floating title); jsdom computes no padding.
    const realStyle = globalThis.getComputedStyle.bind(globalThis);
    vi.spyOn(globalThis, "getComputedStyle").mockImplementation((el, pseudo) =>
      el === scroller ? ({ paddingTop: "100px" } as CSSStyleDeclaration) : realStyle(el, pseudo),
    );
    const listHeight = () => Number.parseFloat((scroller.querySelector(".period-grid__list") as HTMLElement | null)?.style.height ?? "0");
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: listHeight });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 800 });
    scroller.getBoundingClientRect = () => ({ width: 390, height: 800, top: 0, left: 0, right: 390, bottom: 800, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const scrollRef = { current: scroller as HTMLElement | null };
    const onOpen = vi.fn();
    const result = render(
      <PeriodCardGrid libraryId={1} view={view} phone cards={buildPeriodCards(buckets, view)} scrollRef={scrollRef} onOpen={onOpen} {...extra} />,
      { container: scroller.appendChild(document.createElement("div")) },
    );
    const keys = () => Array.from(result.container.querySelectorAll("[data-period-key]")).map((c) => c.getAttribute("data-period-key"));
    return { ...result, scroller, onOpen, keys };
  }

  const dpr = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  const setDevicePixelRatio = (value: number) => Object.defineProperty(window, "devicePixelRatio", { configurable: true, value });

  afterEach(() => {
    vi.restoreAllMocks();
    if (dpr) Object.defineProperty(window, "devicePixelRatio", dpr);
    else delete (window as { devicePixelRatio?: number }).devicePixelRatio;
  });

  it("visibleRows: the rows overlapping the viewport, plus three on each side", () => {
    // Rows of 100px: row i starts at i * 100.
    const starts = Array.from({ length: 50 }, (_, i) => i * 100);
    // The list starts 40px into the scroller; rows 10..15 overlap [1000, 1550).
    expect(visibleRows(starts, 1040, 550, 40)).toEqual([7, 18]);
    expect(visibleRows(starts, 0, 550, 40)).toEqual([0, 8]);
    expect(visibleRows(starts, 999_999, 550, 40)).toEqual([46, 49]);
    expect(visibleRows([], 0, 550, 40)).toEqual([0, -1]);
  });

  it("Days opens at the newest day with only the cards near the screen mounted", () => {
    const days = manyDays(2000);
    const { scroller, keys } = renderPhoneList("days", days);
    expect(scroller.scrollTop).toBe(2000 * (PHONE_CARD_HEIGHT + PHONE_GAP) - PHONE_GAP);
    expect(keys().length).toBeLessThan(15);
    expect(keys()).toContain(days[1999].key);
    expect(keys()).not.toContain(days[0].key);
    expect(screen.getByTestId("period-grid-header")).toHaveTextContent("4,000 Items");
  });

  it("Months lands on the month asked for, its card just below the top inset", () => {
    const onLanded = vi.fn();
    const months = Array.from({ length: 24 }, (_, i) => ({ key: `${2014 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`, count: 3, key_asset_ids: [`m${i}`] }));
    const { scroller, keys } = renderPhoneList("months", months, { landOnKey: "2015-06", onLanded });
    // 17 month cards above June 2015, each with the Years/Months gap.
    const juneStart = 17 * (PHONE_MONTH_CARD_HEIGHT + PHONE_YEARS_GAP);
    expect(scroller.scrollTop).toBe(100 + PHONE_YEARS_GAP + juneStart - 100);
    expect(onLanded).toHaveBeenCalled();
    expect(keys()).toContain("2015-06");
    expect(keys()).not.toContain("2014-01");
  });

  it("a full-width card shows grid2x at once and lays the preview over it once settled; a mosaic card never does", async () => {
    // A 390px card at 3x needs the 1600px preview.
    setDevicePixelRatio(3);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 230, top: 0, left: 0, right: 390, bottom: 230, x: 0, y: 0, toJSON() {} } as DOMRect);
    const { container } = renderPhoneList("days", [
      { key: "2024-05-10", count: 1, key_asset_ids: ["one"] },
      { key: "2024-05-11", count: 5, key_asset_ids: ["m1", "m2", "m3"] },
    ]);
    const bases = Array.from(container.querySelectorAll(".period-card__image")).map((img) => img.getAttribute("src"));
    expect(bases).toEqual(["/api/libraries/1/thumb/one?size=grid2x", "/api/libraries/1/thumb/m1?size=grid2x"]);
    expect(container.querySelector('img[src$="size=preview"]')).toBeNull();
    await waitFor(() => expect(container.querySelectorAll("img[data-sharp]")).toHaveLength(1));
    expect(container.querySelector("img[data-sharp]")?.getAttribute("src")).toBe("/api/libraries/1/thumb/one?size=preview");
  });

  it("desktop cards are unchanged: one image at the measured size, no overlay", () => {
    setDevicePixelRatio(3);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ width: 390, height: 390, top: 0, left: 0, right: 390, bottom: 390, x: 0, y: 0, toJSON() {} } as DOMRect);
    const { container } = renderGrid("days", [{ key: "2024-05-10", count: 1, key_asset_ids: ["one"] }]);
    expect(container.querySelector(".period-card__image")?.getAttribute("src")).toBe("/api/libraries/1/thumb/one?size=preview");
    expect(container.querySelector("[data-sharp]")).toBeNull();
  });
});
