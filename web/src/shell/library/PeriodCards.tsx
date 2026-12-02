import SharpImage from "./SharpImage";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import { flushSync } from "react-dom";

// Shared Apple Photos-style period card (#307, reused by the Days cards in
// #301): a rounded, square-ish card with a sharp key photo and the period
// label in the top-left corner over a gradient. Used by Years and Months on
// desktop and iPhone.

export interface PeriodCardData {
  // Bucket key: "2007" or "2007-01".
  key: string;
  label: string;
  count: number;
  keyAssetIds: string[];
  // Days only: the iPhone card title ("Saturday").
  weekday?: string;
  // Months only: the iPhone card title ("January") and the year line under it.
  monthName?: string;
  year?: string;
}

type ThumbSize = "grid" | "grid2x" | "preview";

// Server thumbnail edges in px (media.SIZES): grid 300, grid2x 600, then preview.
// The smallest one that covers the card at the device pixel ratio, so a
// Retina card never shows an upscaled micro thumbnail (#301).
export function pickThumbSize(cssWidth: number, devicePixelRatio: number): ThumbSize {
  const needed = cssWidth * devicePixelRatio;
  if (needed <= 300) return "grid";
  if (needed <= 600) return "grid2x";
  return "preview";
}

// Days (#301) caption sits bottom-left and shows a count pill instead of a
// count line; the pill only appears when the day has more than 3 photos.
const PILL_MIN_COUNT = 4;

const thumbUrl = (libraryId: number, assetId: string, size: ThumbSize) => `/api/libraries/${libraryId}/thumb/${assetId}?size=${size}`;

export const PeriodCard = memo(function PeriodCard({
  libraryId,
  card,
  view,
  size,
  phone = false,
  onOpen,
}: {
  libraryId: number;
  card: PeriodCardData;
  view: "years" | "months" | "days";
  size: ThumbSize;
  // iPhone (#219): bold title + subtitle, and a two-photo column on Days.
  phone?: boolean;
  onOpen: (key: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const assetId = card.keyAssetIds[0];
  const countText = `${card.count.toLocaleString("en-US")} ${card.count === 1 ? "Item" : "Items"}`;
  // The key photo spans the card unless the day has 3+ photos to show.
  const mosaic = phone && view === "days" && card.count >= 3 ? card.keyAssetIds.slice(1, 3) : [];
  const hasMosaic = mosaic.length === 2;
  // #531: a full-width iPhone card needs the 1600px preview, which a small
  // server renders in seconds. The card shows grid2x at once (pre-warmed with
  // the grids) and lays the preview over it only once it has settled near the
  // screen, so a flick through Days never asks for a preview per card passed.
  const sharp = phone && size === "preview" && !hasMosaic;
  const baseSize = phone && size === "preview" ? "grid2x" : size;
  return (
    <button
      type="button"
      className={`period-card period-card--${view}${phone ? " period-card--phone" : ""}${hasMosaic ? " period-card--mosaic" : ""}`}
      data-testid="period-card"
      data-period-key={card.key}
      aria-label={`${card.label}, ${countText}`}
      onClick={() => onOpen(card.key)}
    >
      {assetId && (
        <img
          src={thumbUrl(libraryId, assetId, baseSize)}
          alt={card.label}
          loading="lazy"
          draggable={false}
          className={`period-card__image${loaded ? " is-loaded" : ""}`}
          onLoad={() => setLoaded(true)}
        />
      )}
      {assetId && sharp && <SharpImage src={thumbUrl(libraryId, assetId, "preview")} fit="cover" />}
      {hasMosaic && (
        <span className="period-card__mosaic" aria-hidden="true">
          {mosaic.map((id) => (
            <img
              key={id}
              src={thumbUrl(libraryId, id, "grid2x")}
              alt=""
              loading="lazy"
              draggable={false}
              className="period-card__mosaic-image"
            />
          ))}
        </span>
      )}
      <span className="period-card__scrim" aria-hidden="true" />
      <span className="period-card__caption">
        {phone && view === "days" ? (
          <>
            <span className="period-card__label">{card.weekday ?? card.label}</span>
            <span className="period-card__count">{`${card.label} · ${countText}`}</span>
          </>
        ) : phone && view === "months" ? (
          <>
            <span className="period-card__label">{card.monthName ?? card.label}</span>
            <span className="period-card__count">{card.year ?? countText}</span>
          </>
        ) : (
          <>
            <span className="period-card__label">{card.label}</span>
            {view !== "days" && !(phone && view === "years") && <span className="period-card__count">{countText}</span>}
          </>
        )}
      </span>
      {view === "days" && card.count >= PILL_MIN_COUNT && (
        <span className="period-card__pill" data-testid="period-card-pill" aria-hidden="true">
          {card.count.toLocaleString("en-US")}
        </span>
      )}
    </button>
  );
});

// Re-pick the thumbnail size from the real card width as the container resizes.
// `cardSelector` names an element as wide as a card: a card itself, or on
// iPhone the list, which cards span (and which exists before any card mounts).
function useThumbSize(gridRef: RefObject<HTMLElement | null>, cards: PeriodCardData[], cardSelector = ".period-card"): ThumbSize {
  const [size, setSize] = useState<ThumbSize>("grid2x");
  useLayoutEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;
    const measure = () => {
      const width = grid.querySelector<HTMLElement>(cardSelector)?.getBoundingClientRect().width ?? 0;
      if (width > 0) setSize(pickThumbSize(width, window.devicePixelRatio || 1));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [gridRef, cards, cardSelector]);
  return size;
}

interface PeriodCardGridProps {
  libraryId: number;
  view: "years" | "months" | "days";
  // iPhone cards (#219): one column; Months is one large card per month (#579).
  phone?: boolean;
  cards: PeriodCardData[];
  scrollRef: RefObject<HTMLElement | null>;
  landOnKey?: string | null;
  onLanded?: () => void;
  onOpen: (key: string) => void;
}

// Multi-column card grid, oldest first. It lives inside the caller's scroll
// container (`scrollRef`) and opens scrolled to the newest card at the bottom;
// `landOnKey` instead scrolls to the first card of that year ("2022" ->
// "2022-01") when drilling Years -> Months.
export default function PeriodCardGrid({ phone = false, ...props }: PeriodCardGridProps) {
  return phone ? <PhonePeriodList {...props} /> : <DesktopPeriodGrid {...props} />;
}

function DesktopPeriodGrid({ libraryId, view, cards, scrollRef, landOnKey, onLanded, onOpen }: Omit<PeriodCardGridProps, "phone">) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  // Read inside the effect without re-running it when `onLanded` clears it.
  const landOnKeyRef = useRef(landOnKey);
  landOnKeyRef.current = landOnKey;
  const onLandedRef = useRef(onLanded);
  onLandedRef.current = onLanded;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || cards.length === 0) return;
    const landOnKey = landOnKeyRef.current;
    const target = landOnKey ? gridRef.current?.querySelector<HTMLElement>(`[data-period-key^="${landOnKey}"]`) : null;
    if (target) {
      target.scrollIntoView?.({ block: "start" });
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
    if (landOnKey) onLandedRef.current?.();
    // Once per set of cards, not on every re-render.
  }, [scrollRef, cards]);

  const size = useThumbSize(gridRef, cards);
  const totalCount = useMemo(() => cards.reduce((sum, card) => sum + card.count, 0), [cards]);

  return (
    <div ref={gridRef} className={`period-grid period-grid--${view}`} data-testid="period-grid">
      {view === "days" && <PeriodGridHeader view={view} totalCount={totalCount} />}
      {cards.map((card) => (
        <PeriodCard key={card.key} libraryId={libraryId} card={card} view={view} size={size} onOpen={onOpen} />
      ))}
    </div>
  );
}

function PeriodGridHeader({ view, totalCount }: { view: "years" | "months" | "days"; totalCount: number }) {
  return (
    <header className="period-grid__header" data-testid="period-grid-header">
      <h1 className="period-grid__title">{view === "days" ? "Days" : view === "months" ? "Months" : "Years"}</h1>
      <p className="period-grid__subtitle">
        {totalCount.toLocaleString("en-US")} {totalCount === 1 ? "Item" : "Items"}
      </p>
    </header>
  );
}

// #531: the iPhone list mounts only the rows near the screen. Days and Months
// show one card per day, which is thousands for a real library; mounting them
// all made opening slow and scrolling heavy. Every row has a fixed height
// (pinned in shell.css, checked by periodCardPhoneCss.test.ts), so the visible
// rows follow from scrollTop alone: nothing is measured, and nothing but the
// one opening placement ever writes scrollTop. (A second TanStack virtualizer
// on this scroller, next to All Photos' one, made iOS swallow a card tap made
// right after switching views, about half the time in the Simulator: the page
// got no touch events at all. This list only adds a passive scroll listener.)
export const PHONE_CARD_HEIGHT = 230;
export const PHONE_YEAR_CARD_HEIGHT = 300;
export const PHONE_MONTH_CARD_HEIGHT = 300;
export const PHONE_GAP = 8;
export const PHONE_YEARS_GAP = 16;
// Years and Months are big cards with the wider gap; Days is dense.
const isBigCardView = (view: "years" | "months" | "days") => view !== "days";
const PHONE_OVERSCAN = 3;

function phoneRowHeight(view: "years" | "months" | "days"): number {
  return view === "years" ? PHONE_YEAR_CARD_HEIGHT : view === "months" ? PHONE_MONTH_CARD_HEIGHT : PHONE_CARD_HEIGHT;
}

// Rows to mount, as [first, last]: those overlapping the viewport plus
// PHONE_OVERSCAN on each side. `starts` are row offsets within the list,
// `scrollTop` and `viewport` the scroller's, `margin` where the list starts in
// the scroller's content.
export function visibleRows(starts: number[], scrollTop: number, viewport: number, margin: number): [number, number] {
  if (starts.length === 0) return [0, -1];
  const from = scrollTop - margin;
  const to = from + viewport;
  // The last row starting at or above `from`.
  let first = 0;
  let high = starts.length - 1;
  while (first < high) {
    const mid = (first + high + 1) >> 1;
    if (starts[mid] <= from) first = mid;
    else high = mid - 1;
  }
  let last = first;
  while (last < starts.length - 1 && starts[last + 1] < to) last++;
  return [Math.max(0, first - PHONE_OVERSCAN), Math.min(starts.length - 1, last + PHONE_OVERSCAN)];
}

function PhonePeriodList({ libraryId, view, cards, scrollRef, landOnKey, onLanded, onOpen }: Omit<PeriodCardGridProps, "phone">) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const landOnKeyRef = useRef(landOnKey);
  landOnKeyRef.current = landOnKey;
  const onLandedRef = useRef(onLanded);
  onLandedRef.current = onLanded;

  const rowHeight = phoneRowHeight(view);
  const gap = isBigCardView(view) ? PHONE_YEARS_GAP : PHONE_GAP;
  const starts = useMemo(() => {
    let at = 0;
    return cards.map(() => {
      const start = at;
      at += rowHeight + gap;
      return start;
    });
  }, [cards, rowHeight, gap]);
  const listHeight = cards.length > 0 ? starts[cards.length - 1] + rowHeight : 0;
  // Card to land on for `landOnKey` ("2022" or "2022-06"): the first one under it.
  const landingRow = (key: string | null | undefined) => (key ? cards.findIndex((card) => card.key.startsWith(key)) : -1);

  // Where the list starts in the scroller's content: the scroller's top inset
  // (its padding, under the floating title), the large title, then one gap.
  const marginRef = useRef(0);
  const topInset = (scroller: HTMLElement) => Number.parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  const measureMargin = () => {
    const scroller = scrollRef.current;
    if (!scroller) return 0;
    const title = gridRef.current?.querySelector<HTMLElement>(".period-grid__header");
    marginRef.current = topInset(scroller) + (title?.offsetHeight ?? 0) + gap;
    return marginRef.current;
  };

  const [range, setRange] = useState<[number, number]>([0, -1]);
  const startsRef = useRef(starts);
  startsRef.current = starts;
  const updateRange = (sync: boolean) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const next = visibleRows(startsRef.current, scroller.scrollTop, scroller.clientHeight, marginRef.current);
    const apply = () => setRange((prev) => (prev[0] === next[0] && prev[1] === next[1] ? prev : next));
    // In a scroll event, render before the frame is painted, so a fast flick
    // never shows rows that are not there yet.
    if (sync) flushSync(apply);
    else apply();
  };
  const updateRangeRef = useRef(updateRange);
  updateRangeRef.current = updateRange;

  // Open at the newest card, or land on `landOnKey`, then mount the rows there:
  // the first frame shows the right cards, and the oldest never mount.
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || cards.length === 0) return;
    const margin = measureMargin();
    const landOnKey = landOnKeyRef.current;
    const target = landingRow(landOnKey);
    if (target >= 0) {
      // Just below the floating title, which overlays the scroller's top padding.
      scroller.scrollTop = Math.max(0, margin + starts[target] - topInset(scroller));
    } else {
      scroller.scrollTop = scroller.scrollHeight;
    }
    updateRange(false);
    if (landOnKey) onLandedRef.current?.();
    // Once per set of cards, not on every re-render.
  }, [scrollRef, cards]);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onScroll = () => updateRangeRef.current(true);
    // Rotation changes the viewport and may change the title's height.
    const onResize = () => {
      measureMargin();
      updateRangeRef.current(false);
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [scrollRef]);

  const size = useThumbSize(gridRef, cards, ".period-grid__list");
  const totalCount = useMemo(() => cards.reduce((sum, card) => sum + card.count, 0), [cards]);
  const mounted: number[] = [];
  for (let index = range[0]; index <= range[1] && index < cards.length; index++) mounted.push(index);

  return (
    <div ref={gridRef} className={`period-grid period-grid--${view} period-grid--phone`} data-testid="period-grid">
      <PeriodGridHeader view={view} totalCount={totalCount} />
      <div className="period-grid__list" style={{ position: "relative", height: listHeight }}>
        {mounted.map((index) => {
          const card = cards[index];
          const style: CSSProperties = {
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: rowHeight,
            transform: `translateY(${starts[index]}px)`,
          };
          return (
            <div key={card.key} className="period-grid__slot" style={style}>
              <PeriodCard libraryId={libraryId} card={card} view={view} size={size} phone onOpen={onOpen} />
            </div>
          );
        })}
      </div>
    </div>
  );
}
