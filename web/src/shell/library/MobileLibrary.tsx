import { CheckBadge, TileOverlays } from "./TileOverlays";
import MobileGridHeader, { type MobileGridNav } from "./MobileGridHeader";
import { Icon } from "../icons";
import { selectionCountLabel } from "./selectionText";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AssetListItem } from "../../api";
import { assetAlt } from "../assetAlt";
import { albumMessages, filterEmptyMessages, isWholeLibraryEmpty, LIBRARY_EMPTY_TEXT } from "./albumText";
import LibraryEmptyState from "./LibraryEmptyState";
import TransferHud from "../export/TransferHud";
import { useExport } from "../export/useExport";
import MobileViewer from "../viewer/MobileViewer";
import { VIEWS, type ViewKey } from "./grouping";
import PeriodCardGrid from "./PeriodCards";
import { buildPeriodCards, buildRows, type LibraryRow } from "./rows";
import FilterMenu from "./FilterMenu";
import { useLibraryFilter } from "./useLibraryFilter";
import { useDeepLinkOpen } from "./useDeepLinkOpen";
import { useLibraryAssets } from "./useLibraryAssets";
import { useLandOnPeriod, useOldestFirstScroll, useViewerIndex } from "./useOldestFirstScroll";
import { useLibrarySummary } from "./useLibrarySummary";
import { anchoredScrollTop, assetIdAtPoint, findRowIndexByAsset, type PinchAnchor } from "./pinchAnchor";
import DateTitle from "./DateTitle";
import { phoneTitle, titleScrimProgress } from "./libraryTitle";
import { type PinchPoint, usePinchZoom } from "./usePinchZoom";
import { fadeGhost, reducedMotion, resetLayer, scaleLayer, snapBack, tokenMs } from "./pinchLayer";
import { DEFAULT_COLUMNS, type GridColumns, levelAfter, levelIndex, ZOOM_LEVELS, stepsForScale } from "./zoomLevels";
import { shouldKeepEndAboveBar } from "./selectBarShift";
import { useSwipeSelect } from "./useSwipeSelect";
import { useTouchTap } from "./useTouchTap";
import FadeImage from "./FadeImage";
import SharpImage from "./SharpImage";
import { sharpSizeFor } from "./gridMetrics";
import { useSlidingPill } from "./useSlidingPill";

const HEADER_ROW_HEIGHT = 32;
// Must equal --grid-gap in tokens.css.
const MOBILE_GRID_GAP = 2;
// One column shows whole photos; keep very tall or wide ones on screen.
const MIN_SINGLE_ASPECT = 0.5;
const MAX_SINGLE_ASPECT = 1.5;
// Keep fetching the next page well before the user reaches the physical
// bottom of what's loaded, since a page covers many virtual rows.
const LOAD_MORE_ROW_MARGIN = 3;

// P1.14: the mobile Library tab. Years/Months/Days/All Photos over
// `/api/libraries/{id}/assets`, never `/hidden` (P1.13) -- a hidden asset
// must not reach any of these views. Thumbnails only; the grid never
// requests an original.
export default function MobileLibrary({
  libraryId,
  initialAssetId,
  onInitialAssetOpened,
  showAssetId,
  onShowAssetDone,
  resetSignal = 0,
  active = true,
  album,
  isAdmin = false,
  nav,
}: {
  libraryId: number;
  isAdmin?: boolean;
  initialAssetId?: string;
  onInitialAssetOpened?: () => void;
  // #514 Show in All Photos: scroll to this photo and flash its tile, no Viewer.
  showAssetId?: string;
  onShowAssetDone?: () => void;
  // Bumped by the shell when the already-active Library tab is tapped again.
  resetSignal?: number;
  // False while the shell keeps this grid mounted but hidden behind another tab (#550).
  active?: boolean;
  // P2.1: an album's id (or `smart:<slug>`). Lists only that album, as one
  // All Photos grid -- no Years/Months/Days switch, no summary.
  album?: string;
  // A pushed grid (an album, a media type, a person, a place): back button
  // and title in the grid's own top bar instead of a header above it.
  nav?: MobileGridNav;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // Opens on All Photos like iOS Photos (#304); Years/Months/Days stay in the switch.
  const [view, setView] = useState<ViewKey>("all");
  const viewRef = useRef(view);
  viewRef.current = view;
  const lastTop = useRef<number | null>(null);
  // Set when a Day card is tapped: All Photos scrolls to that day once the
  // pages back to it are loaded.
  const [pendingDayKey, setPendingDayKey] = useState<string | null>(null);
  // The first page loads around the tapped day, so All Photos opens there at
  // once; `pendingOpen` keeps the Days view up until that page is in.
  const [anchorDay, setAnchorDay] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState(false);
  // #224: the Library (no album) lists oldest first and opens at the newest
  // photos; albums, search, people and places keep newest first.
  const oldestFirst = !album;
  const filterState = useLibraryFilter();
  // View Options > Aspect Ratio Grid: whole photos instead of cropped squares.
  const [wholePhotos, setWholePhotos] = useState(false);
  const { items, total, loading, done, error: assetsError, retry: retryAssets, loadMore, hasNewer, newerLeft, loadNewer, loadedAnchor } =
    useLibraryAssets(
    libraryId,
    anchorDay,
    filterState.filter,
    album ?? null,
    filterState.hide,
    oldestFirst,
  );
  const { summary, error: summaryError, retry: retrySummary } = useLibrarySummary(libraryId, !album);
  const libraryEmpty = summary !== null && summary.years.length === 0;
  const pinchAnchor = useRef<PinchAnchor | null>(null);
  const [columns, setColumns] = useState<GridColumns>(DEFAULT_COLUMNS);
  const layerRef = useRef<HTMLDivElement | null>(null);
  const origin = useRef({ x: 0, y: 0 });

  // #93: remember the asset under the point being zoomed; the layout effect
  // below scrolls it back into place once the new level has laid out.
  function rememberAnchor(point: PinchPoint) {
    const element = scrollRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const viewportY = point.clientY - rect.top;
    const y = element.scrollTop + viewportY;
    const row = rowVirtualizer.getVirtualItems().find((r) => r.start <= y && y < r.start + r.size);
    const assetId = assetIdAtPoint(row ? rows[row.index] : undefined, point.clientX - rect.left, cellSize + MOBILE_GRID_GAP);
    if (row && assetId) pinchAnchor.current = { assetId, rowFraction: (y - row.start) / row.size, viewportY };
  }

  // Pinch and the zoom buttons share this: move `steps` levels along
  // Years / Months / 5 / 3 / 1 columns, keeping `point` where it was.
  function zoomLevels(steps: number, point: PinchPoint) {
    const next = levelAfter(view, columns, steps);
    if (next.view === view && next.columns === columns) return false;
    rememberAnchor(point);
    if (!isTileView && next.view !== "all") {
      // Zooming out to Months: land on the month of the photo under the point.
      const date = items.find((item) => item.id === pinchAnchor.current?.assetId)?.date;
      setPendingScrollKey(date ? date.slice(0, 7) : null);
    } else if (isTileView) {
      // Out of Years/Months/Days: no photo under the fingers, so start at the newest.
      setPendingScrollKey(null);
      if (next.view === "all") backToNewest("all");
    }
    setColumns(next.columns);
    setView(next.view);
    return true;
  }

  const pinchRef = useRef<{ tapBlocked: () => boolean } | null>(null);
  const pinch = usePinchZoom({
    onStart: (point) => {
      const element = scrollRef.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      origin.current = { x: point.clientX - rect.left, y: element.scrollTop + point.clientY - rect.top };
    },
    onScale: (scale) => {
      if (layerRef.current) scaleLayer(layerRef.current, scale, origin.current);
    },
    onEnd: (scale, point) => {
      const layer = layerRef.current;
      const scroller = scrollRef.current;
      const steps = stepsForScale(scale);
      if (!layer || !scroller) return;
      const next = levelAfter(view, columns, steps);
      if (steps === 0 || (next.view === view && next.columns === columns)) {
        snapBack(layer);
        return;
      }
      fadeGhost(layer, scroller, scale, steps > 0);
      resetLayer(layer);
      zoomLevels(steps, point);
      if (!reducedMotion()) {
        setFadeIn(true);
        window.setTimeout(() => setFadeIn(false), tokenMs("--dur-zoom", 280));
      }
    },
  });
  pinchRef.current = pinch;
  const [fadeIn, setFadeIn] = useState(false);
  const canZoomIn = levelIndex(view, columns) < ZOOM_LEVELS.length - 1;
  const canZoomOut = levelIndex(view, columns) > 0;
  const zoomBy = (steps: number) => {
    const rect = scrollRef.current?.getBoundingClientRect();
    zoomLevels(steps, { clientX: (rect?.left ?? 0) + (rect?.width ?? 0) / 2, clientY: (rect?.top ?? 0) + (rect?.height ?? 0) / 2 });
  };
  // #146: back to the newest photos. Re-selecting a zoom tab or the Library
  // tab does this. The Library, Years and Months are oldest first (#224, #307),
  // so their newest end is the bottom; newest-first lists start at the top.
  const backToNewest = useCallback(
    (target: ViewKey) => {
      setPendingDayKey(null);
      setPendingScrollKey(null);
      setAnchorDay(null);
      lastTop.current = null;
      const element = scrollRef.current;
      if (element) element.scrollTop = target !== "all" || oldestFirst ? element.scrollHeight : 0;
    },
    [oldestFirst],
  );
  // A new filter lists different photos: start at the top, not mid-library.
  const filterKey = `${filterState.filter}|${filterState.hide.join(",")}`;
  const lastFilterKey = useRef(filterKey);
  useEffect(() => {
    if (lastFilterKey.current === filterKey) return;
    lastFilterKey.current = filterKey;
    backToNewest(view);
  }, [filterKey, backToNewest, view]);
  const lastResetSignal = useRef(resetSignal);

  // Set right before drilling Years -> Months, so Months can land on the
  // tapped year's first card.
  const [pendingScrollKey, setPendingScrollKey] = useState<string | null>(null);
  const isTileView = view === "years" || view === "months" || view === "days";

  const [openIndex, setOpenIndex] = useViewerIndex(items);
  // A pasted link opens the Viewer and also scrolls the grid behind it to the photo.
  const [revealId, setRevealId] = useState<string | null>(null);
  const openFromLink = useCallback(
    (index: number) => {
      setOpenIndex(index);
      setRevealId(items[index]?.id ?? null);
    },
    [items, setOpenIndex],
  );
  useDeepLinkOpen(initialAssetId, items, loading, done, loadMore, openFromLink, onInitialAssetOpened);
  const [flashId, setFlashId] = useState<string | null>(null);
  const showFromViewer = useCallback(
    (index: number) => {
      setView("all");
      setRevealId(items[index]?.id ?? null);
      setFlashId(items[index]?.id ?? null);
    },
    [items],
  );
  useDeepLinkOpen(showAssetId, items, loading, done, loadMore, showFromViewer, onShowAssetDone);
  useEffect(() => {
    if (!flashId) return;
    const timer = window.setTimeout(() => setFlashId(null), 1800);
    return () => window.clearTimeout(timer);
  }, [flashId]);
  const [selectMode, setSelectMode] = useState(false);
  const segmentRef = useSlidingPill<HTMLDivElement>(view, !selectMode && !album);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectBarRef = useRef<HTMLDivElement | null>(null);
  const [selectBarHeight, setSelectBarHeight] = useState(0);

  const itemOrder = useMemo(() => items.map((item) => item.id), [items]);
  useSwipeSelect(selectMode && !isTileView, scrollRef, itemOrder, selectedIds, setSelectedIds);

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  function exitSelectMode() {
    setSelectMode(false);
    setSelectedIds(new Set());
  }

  // P1.17 iPhone multi-select: tapping a cell in select mode toggles it
  // instead of navigating. Outside select mode, a tap opens the Viewer --
  // Years/Months tiles drill down instead, via `openTile` below (R3, #126).
  const openItem = useCallback(
    (item: AssetListItem) => {
      if (pinchRef.current?.tapBlocked()) return;
      if (selectMode) {
        toggleSelected(item.id);
        return;
      }
      const index = items.indexOf(item);
      if (index !== -1) setOpenIndex(index);
    },
    [items, selectMode, toggleSelected],
  );

  // iPhone: a tile opens when the finger lifts (useTouchTap.ts), because iOS
  // can deliver a tap's touches without ever sending its click. If the click
  // does come for the same tile, it is ignored for a moment so a tap never
  // acts twice (it would toggle a selection back off in Select mode).
  const lastTouchTap = useRef<{ id: string; at: number } | null>(null);
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  useTouchTap(scrollRef, (id) => {
    const item = itemsById.get(id);
    if (!item) return;
    lastTouchTap.current = { id, at: performance.now() };
    openItem(item);
  });
  const clickItem = useCallback(
    (item: AssetListItem) => {
      const last = lastTouchTap.current;
      if (last && last.id === item.id && performance.now() - last.at < 800) return;
      openItem(item);
    },
    [openItem],
  );

  // A Year tile scrolls Months to that year; a Month tile anchors Days to
  // that month (#126). Neither ever opens the Viewer.
  const openTile = useCallback(
    (bucketKey: string) => {
      if (pinchRef.current?.tapBlocked()) return;
      if (view === "years") {
        setPendingScrollKey(bucketKey);
        setView("months");
        return;
      }
      if (view === "months") {
        // Month -> Days lands on that month's first day card (#301).
        setPendingScrollKey(bucketKey);
        setView("days");
        return;
      }
      // Day -> All Photos at that day (#224: loads back to it, then scrolls there).
      setPendingDayKey(bucketKey);
      if (oldestFirst) {
        setAnchorDay(bucketKey);
        setPendingOpen(true);
      } else {
        setView("all");
      }
    },
    [view, oldestFirst],
  );

  const exportFlow = useExport(libraryId);
  // iPhone is Share only (#507): the system share sheet saves to Photos or
  // Files, AirDrops, messages. The HUD covers the wait; one item that is
  // ready fast goes straight to the sheet.
  function handleShareSelection() {
    void exportFlow.share(items.filter((item) => selectedIds.has(item.id)));
  }

  // The bar's height changes with its caption, progress line and HEIC row, so
  // the grid's bottom padding follows the measured height (#281 F12).
  useLayoutEffect(() => {
    const bar = selectBarRef.current;
    if (!selectMode || !bar) {
      setSelectBarHeight(0);
      return;
    }
    const measure = () => setSelectBarHeight(Math.ceil(bar.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [selectMode]);

  // The Library opens at its end (#224): when the Select bar appears (more
  // bottom padding), keep the newest row above it instead of underneath.
  const lastBarHeight = useRef(0);
  useLayoutEffect(() => {
    const previous = lastBarHeight.current;
    lastBarHeight.current = selectBarHeight;
    const element = scrollRef.current;
    if (!element) return;
    if (shouldKeepEndAboveBar(previous, selectBarHeight, oldestFirst, element.scrollHeight - element.clientHeight - element.scrollTop)) {
      element.scrollTop = element.scrollHeight;
    }
  }, [selectBarHeight, oldestFirst]);

  const [containerWidth, setContainerWidth] = useState(0);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const measure = () => setContainerWidth(element.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  // #307: Years/Months are cards built straight from `/summary`, not rows
  // over the cursor-paged `items`; Days and All Photos use the virtualized rows.
  const periodCards = useMemo(() => {
    if (!isTileView) return [];
    return summary ? buildPeriodCards(view === "years" ? summary.years : summary.days, view === "months" ? "days" : view) : [];
  }, [view, summary]);
  const rows = useMemo<LibraryRow[]>(() => (isTileView ? [] : buildRows(items, view, columns, oldestFirst, total === null ? null : total - newerLeft)), [isTileView, view, items, columns, oldestFirst, total, newerLeft]);
  // The row's flex gap (--grid-gap-dense) sits between cells, so cells share
  // what is left of the width; dividing the full width overflowed the
  // scroller by (columns - 1)px and let the grid pan sideways (#281 F16).
  const cellSize = containerWidth > 0 ? (containerWidth - (columns - 1) * MOBILE_GRID_GAP) / columns : 0;

  const sharpSize = sharpSizeFor(cellSize, typeof window === "undefined" ? 1 : window.devicePixelRatio || 1);

  // One column shows whole photos at their aspect ratio; otherwise squares.
  const cellHeight = (item: AssetListItem) =>
    columns === 1 && item.width && item.height
      ? cellSize * Math.min(MAX_SINGLE_ASPECT, Math.max(MIN_SINGLE_ASPECT, item.height / item.width))
      : cellSize;

  const rowSize = (row: LibraryRow) => {
    if (row.type === "header") return HEADER_ROW_HEIGHT;
    // Each photo row's slot ends in one gap, so the space between rows equals
    // the space between columns at every zoom level (#489).
    return (row.type === "feature" ? cellSize * 2 + MOBILE_GRID_GAP : cellHeight(row.items[0])) + MOBILE_GRID_GAP;
  };
  // #415: the All Photos rows start below the floating header; the CSS inset
  // is measured through a probe box because env() is not readable from JS.
  const insetProbeRef = useRef<HTMLDivElement | null>(null);
  const [topInset, setTopInset] = useState(0);
  useLayoutEffect(() => {
    // Computed height (resolved px in browsers) rather than offsetHeight.
    const measure = () => setTopInset(Number.parseFloat(getComputedStyle(insetProbeRef.current ?? document.body).height) || 0);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const rowVirtualizer = useVirtualizer({
    paddingStart: isTileView ? 0 : topInset,
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => rowSize(rows[index]),
    overscan: 6,
  });
  const { scrollToEnd: scrollToLoadedEnd, glideOnNextEnd } = useOldestFirstScroll({
    scrollRef,
    rows,
    rowSize,
    ready: oldestFirst && !isTileView && containerWidth > 0,
    holdEnd: pendingDayKey !== null,
    savedTop: lastTop,
  });
  // The newest photos are past an anchored window: reload from the newest.
  const scrollToEnd = useCallback(
    (smooth?: boolean) => {
      if (hasNewer) {
        if (smooth) glideOnNextEnd();
        setAnchorDay(null);
      } else scrollToLoadedEnd(smooth);
    },
    [hasNewer, scrollToLoadedEnd, glideOnNextEnd],
  );
  // Library tab re-tap: glide to the newest photos (#146, #550).
  useEffect(() => {
    if (lastResetSignal.current === resetSignal) return;
    lastResetSignal.current = resetSignal;
    lastTop.current = null;
    if (oldestFirst && viewRef.current === "all") {
      setPendingDayKey(null);
      setPendingScrollKey(null);
      scrollToEnd(true);
    } else backToNewest(viewRef.current);
  }, [resetSignal, backToNewest, scrollToEnd, oldestFirst]);
  // #550: the grid stays mounted while another tab shows, and a hidden element
  // loses its scroll offset. Remember where the user last scrolled to (never a
  // position from before a jump to the newest, which clears it) and put the
  // grid back exactly there when the tab returns.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const remember = () => {
      if (activeRef.current && !restorePending.current && element.getBoundingClientRect().width > 0) lastTop.current = Math.min(element.scrollTop, Math.max(0, element.scrollHeight - element.clientHeight));
    };
    element.addEventListener("scroll", remember, { passive: true });
    return () => element.removeEventListener("scroll", remember);
  }, []);
  // Set on the render that shows the tab again; cleared once the grid has a
  // width again (the resize observer reports it a render later) and is placed.
  const restorePending = useRef(false);
  const wasActive = useRef(active);
  if (active && !wasActive.current) restorePending.current = true;
  wasActive.current = active;
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!active || !restorePending.current || !element || containerWidth === 0) return;
    const place = () => {
      restorePending.current = false;
      element.scrollTop = lastTop.current ?? (oldestFirst && !isTileView ? element.scrollHeight : 0);
      // The virtualizer follows the scroll event; send it now, as the landing scroll does.
      element.dispatchEvent(new Event("scroll"));
    };
    const target = lastTop.current;
    // The rows lay out a few frames after the width is back; a shorter scroller
    // would clamp the offset to the top. Wait for it (briefly), then place.
    if (target === null || element.scrollHeight - element.clientHeight >= target) {
      place();
      return;
    }
    let frames = 0;
    let frame = requestAnimationFrame(function check() {
      if (element.scrollHeight - element.clientHeight >= target || ++frames > 90) place();
      else frame = requestAnimationFrame(check);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, containerWidth, oldestFirst, isTileView]);
  useEffect(() => {
    if (isTileView && !pendingOpen) setAnchorDay(null);
  }, [isTileView, pendingOpen]);
  useEffect(() => {
    if (!pendingOpen || loadedAnchor !== anchorDay) return;
    setPendingOpen(false);
    setView("all");
  }, [pendingOpen, loadedAnchor, anchorDay]);
  const clearPendingDay = useCallback(() => setPendingDayKey(null), []);
  const scrollToRowStart = useCallback(
    (rowIndex: number) => {
      const element = scrollRef.current;
      if (!element) return;
      // Row sizes are known, so set the offset directly rather than letting the
      // virtualizer converge on it over several frames; its offset follows from
      // the scroll event, sent now because it would come after the next paint
      // and the title would show the old position for a frame.
      let top = topInset;
      for (let i = 0; i < rowIndex; i++) top += rowSize(rows[i]);
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, topInset, cellSize],
  );
  useLandOnPeriod({
    key: pendingDayKey,
    active: oldestFirst && view === "all" && containerWidth > 0,
    items,
    rows,
    loading,
    done,
    loadMore,
    scrollToRow: scrollToRowStart,
    onLanded: clearPendingDay,
  });
  useLayoutEffect(() => {
    if (!revealId) return;
    const row = findRowIndexByAsset(rows, revealId);
    if (row !== -1) {
      rowVirtualizer.scrollToIndex(row, { align: "center" });
      setRevealId(null);
    }
  }, [revealId, rows, rowVirtualizer]);

  // The virtualizer caches row sizes per index and `estimateSize` is not part
  // of its memo key, so a resize left the old heights (black gaps between
  // rows) until a reload. Drop the cache when the width or columns change and
  // keep the row at the top of the viewport (and the fraction scrolled into
  // it) anchored. Runs before measure(), so the cache is still the old one.
  const lastLayout = useRef({ cellSize, columns });
  useLayoutEffect(() => {
    const prev = lastLayout.current;
    if (prev.cellSize === cellSize && prev.columns === columns) return;
    lastLayout.current = { cellSize, columns };
    const element = scrollRef.current;
    const top = element?.scrollTop ?? 0;
    const old = rowVirtualizer.measurementsCache.find((m) => m.start + m.size > top);
    const fraction = old && old.size > 0 ? (top - old.start) / old.size : 0;
    rowVirtualizer.measure();
    // A column change is re-anchored by the pinch effect below.
    if (!old || !element || prev.columns !== columns) return;
    const next = rowVirtualizer.measurementsCache[old.index];
    if (next) rowVirtualizer.scrollToOffset(next.start + fraction * next.size);
  }, [rowVirtualizer, cellSize, columns]);

  const virtualRows = rowVirtualizer.getVirtualItems();
  // `virtualRows[0]` is the first row in the *overscanned* range, which
  // sits above the viewport while scrolling -- the pinned header needs the
  // topmost row actually scrolled to, found by scroll offset instead.
  const scrollOffset = rowVirtualizer.scrollOffset ?? 0;
  const topmostRow = virtualRows.find((row) => row.start + row.size > scrollOffset) ?? virtualRows[0];
  const topRow = topmostRow ? rows[topmostRow.index] : undefined;
  const topDate = topRow && (topRow.type === "grid" || topRow.type === "feature") ? topRow.items[0]?.date : undefined;
  const { subtitle: pinnedSubtitle, pill: pinnedPill } = phoneTitle(columns, topDate || undefined);

  useEffect(() => {
    // Years/Months never page -- `/summary` already carries every bucket.
    if (isTileView || !active) return;
    const last = virtualRows[virtualRows.length - 1];
    if (!last || loading || done) return;
    // Landing on a day: the landing loads the older pages it needs itself.
    if (oldestFirst && pendingDayKey !== null) return;
    // A scroll that has not reached the virtualizer yet (the landing scroll)
    // would read the old top rows as "near the top".
    const top = scrollRef.current?.scrollTop;
    if (oldestFirst && top !== undefined && Math.abs((rowVirtualizer.scrollOffset ?? 0) - top) > 1) return;
    // Oldest first: the unloaded pages are above the first row.
    if (oldestFirst ? virtualRows[0].index <= LOAD_MORE_ROW_MARGIN : last.index >= rows.length - 1 - LOAD_MORE_ROW_MARGIN) loadMore();
  }, [isTileView, active, virtualRows, rows.length, loading, done, loadMore, oldestFirst, pendingDayKey, rowVirtualizer]);

  // An anchored window ends before the newest photos: load them on the way down.
  useEffect(() => {
    const last = virtualRows[virtualRows.length - 1];
    if (isTileView || !hasNewer || !last || pendingDayKey !== null) return;
    if (last.index >= rows.length - 1 - LOAD_MORE_ROW_MARGIN) loadNewer();
  }, [isTileView, virtualRows, rows.length, hasNewer, loadNewer, pendingDayKey]);

  useLayoutEffect(() => {
    const anchor = pinchAnchor.current;
    pinchAnchor.current = null;
    const element = scrollRef.current;
    if (!anchor || !element) return;
    const index = findRowIndexByAsset(rows, anchor.assetId);
    const measured = rowVirtualizer.measurementsCache[index];
    if (index === -1 || !measured) return;
    const top = anchoredScrollTop(anchor, measured.start, measured.size, rowVirtualizer.getTotalSize(), element.clientHeight);
    rowVirtualizer.scrollToOffset(top);
    // Only columns changing should re-anchor.
  }, [columns]);

  const showSummaryError = isTileView && summaryError;
  // #147: Days / All Photos page `/assets`; a failed first page is an error, not an empty library.
  const showAssetsError = !isTileView && assetsError && items.length === 0;
  const isEmpty = isTileView ? summary !== null && periodCards.length === 0 : items.length === 0 && done;

  return (
    <div className="mobile-library">
      <div ref={insetProbeRef} className="mobile-library__inset-probe" aria-hidden="true" />
      {(nav || view === "all" || !isTileView) && (
        // One flex row so the title can never sit under Select: the title
        // shrinks and ellipsizes, Select keeps its natural width. The scrim is
        // always on: Days has the white Select over a bright hero photo too (#176).
        <MobileGridHeader
          nav={nav}
          scrim={view === "all" ? titleScrimProgress(scrollOffset) : 1}
          showSelect={!isTileView}
          actions={
            !isTileView && !selectMode ? (
              <FilterMenu
                state={filterState}
                variant="mobile"
                viewOptions={{
                  canZoomIn,
                  canZoomOut,
                  onZoomIn: () => zoomBy(1),
                  onZoomOut: () => zoomBy(-1),
                  wholePhotos,
                  onToggleWholePhotos: () => setWholePhotos((value) => !value),
                }}
              />
            ) : undefined
          }
          selectMode={selectMode}
          onToggleSelect={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
        >
          {(view === "all" || selectMode) && (
            <div className="mobile-library__title-block">
              {selectMode ? (
                <>
                  <div key="select" className="mobile-library__large-title" data-testid="header-title">
                    Select Items
                  </div>
                  <div className="mobile-library__subtitle" data-testid="header-subtitle" aria-live="polite">
                    {/* #510: no key and no fade class -- the count updates in place. */}
                    <span data-testid="selected-count">
                      {selectedIds.size > 0 ? `${selectedIds.size} Selected` : "None Selected"}
                    </span>
                  </div>
                </>
              ) : pinnedPill ? (
                <DateTitle text={pinnedPill} className="mobile-library__pill" testId="header-subtitle" />
              ) : (
                <>
                  <div className="mobile-library__large-title" data-testid="header-title">
                    Library
                  </div>
                  <DateTitle text={pinnedSubtitle} className="mobile-library__subtitle" testId="header-subtitle" />
                </>
              )}
            </div>
          )}
        </MobileGridHeader>
      )}
      {!selectMode && !album && (
        <div ref={segmentRef} className="mobile-library__view-switch" role="tablist" aria-label="Library zoom">
          {VIEWS.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={view === item.key}
              // #263: nothing to group into years or months yet.
              disabled={libraryEmpty && (item.key === "years" || item.key === "months")}
              className="mobile-library__view-switch-item"
              onClick={() => {
                // A direct tab tap is not a drill-down (`openTile` below) --
                // clear any stale Month -> Days anchor so tapping Days here
                // starts at the top of the library, not back at the last
                // drilled-into month.
                // Re-tapping "All" glides to the newest photo (instant when
                // the user asked for reduced motion).
                if (item.key === "all" && view === "all" && scrollRef.current) {
                  setPendingDayKey(null);
                  setPendingScrollKey(null);
                  lastTop.current = null;
                  if (oldestFirst) {
                    scrollToEnd(true);
                  } else {
                    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
                    scrollRef.current.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
                  }
                  return;
                }
                backToNewest(item.key);
                setView(item.key);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
      <div
        ref={scrollRef}
        className="mobile-library__scroll"
        data-testid="library-scroll"
        data-virtual-inset={!isTileView ? "" : undefined}
        data-view={view}
        style={{
          touchAction: "pan-y",
          ...(selectBarHeight > 0 ? { paddingBottom: selectBarHeight } : {}),
        }}
        {...pinch.touchHandlers}
      >
        <div ref={layerRef} className={`mobile-library__zoom-layer${fadeIn ? " is-fading-in" : ""}`}>
        {showSummaryError || showAssetsError ? (
          <div className="mobile-library__empty" role="alert">
            <p>{albumMessages(album).error}</p>
            <button
              type="button"
              className="mobile-library__retry"
              onClick={showSummaryError ? retrySummary : retryAssets}
            >
              Retry
            </button>
          </div>
        ) : isEmpty ? (
          filterState.active ? (
            <LibraryEmptyState
              title={filterEmptyMessages(filterState.filter).title}
              text={filterEmptyMessages(filterState.filter).text}
              onClearFilter={filterState.clear}
            />
          ) : (
            <LibraryEmptyState
              title={albumMessages(album).empty}
              text={isWholeLibraryEmpty(album) ? LIBRARY_EMPTY_TEXT : undefined}
              adminLink={isWholeLibraryEmpty(album) && isAdmin}
            />
          )
        ) : isTileView ? (
          <PeriodCardGrid
            key={view}
            libraryId={libraryId}
            view={view}
            phone
            cards={periodCards}
            scrollRef={scrollRef}
            landOnKey={view !== "years" ? pendingScrollKey : null}
            onLanded={() => setPendingScrollKey(null)}
            onOpen={openTile}
          />
        ) : (
          <div style={{ position: "relative", height: rowVirtualizer.getTotalSize(), width: "100%" }}>
            {virtualRows.map((virtualRow) => {
              const row = rows[virtualRow.index];
              const style: CSSProperties = {
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                height: row.type === "header" ? virtualRow.size : virtualRow.size - MOBILE_GRID_GAP,
                transform: `translateY(${virtualRow.start}px)`,
              };
              if (row.type === "header") {
                // The pinned overlay above already shows the topmost
                // group's label; rendering it again here would duplicate
                // the date line right under the overlay.
                const isPinnedRow = topmostRow !== undefined && virtualRow.index === topmostRow.index;
                return (
                  <div key={row.key} style={style} className="mobile-library__row-header">
                    {isPinnedRow ? null : row.label}
                  </div>
                );
              }
              if (row.type === "feature") {
                const hero = row.items[0];
                return (
                  <div key={row.key} style={style} className="mobile-library__row-feature" data-selected={selectMode ? selectedIds.has(hero.id) : undefined}>
                    <FadeImage
                      src={`/api/libraries/${libraryId}/thumb/${hero.id}?size=grid2x`}
                      alt={assetAlt(hero)}
                      data-asset-id={hero.id}
                      loading="lazy"
                      className="mobile-library__feature-image"
                      onClick={() => clickItem(hero)}
                    />
                    <div className="mobile-library__feature-caption">{row.label}</div>
                    {selectMode && <CheckBadge prefix="mobile-library" selected={selectedIds.has(hero.id)} />}
                  </div>
                );
              }
              return (
                <div key={row.key} style={{ ...style, display: "flex" }} className="mobile-library__row-grid">
                  {row.items.map((item) => (
                    <div
                      key={item.id}
                      className="mobile-library__cell-wrap"
                      data-selected={selectedIds.has(item.id)}
                      data-located={flashId === item.id ? "true" : undefined}
                      style={{ width: cellSize, height: cellHeight(item) }}
                    >
                      <FadeImage
                        src={`/api/libraries/${libraryId}/thumb/${item.id}?size=grid`}
                        alt={assetAlt(item)}
                        data-asset-id={item.id}
                        tabIndex={-1}
                        loading="lazy"
                        className="mobile-library__cell"
                        style={{ width: cellSize, height: cellHeight(item), objectFit: wholePhotos ? "contain" : "cover" }}
                        onClick={() => clickItem(item)}
                      />
                      {sharpSize !== "grid" && (
                        <SharpImage src={`/api/libraries/${libraryId}/thumb/${item.id}?size=${sharpSize}`} fit={wholePhotos ? "contain" : "cover"} />
                      )}
                      <TileOverlays item={item} tileWidth={cellSize} prefix="mobile-library" />
                      {selectMode && <CheckBadge prefix="mobile-library" selected={selectedIds.has(item.id)} />}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        )}
        {!isTileView && items.length > 0 && assetsError && (
          <div className="mobile-library__load-error" role="alert">
            <span>Couldn't load more photos.</span>
            <button type="button" className="mobile-library__retry" onClick={retryAssets}>
              Retry
            </button>
          </div>
        )}
        </div>
      </div>
      {selectMode && (
        // Laid out like Photos' select toolbar (#259): Share at the left, the
        // count in the middle, the action at the right, 44pt targets.
        <div ref={selectBarRef} className="mobile-library__select-bar" data-testid="select-bar">
          <div className="mobile-library__select-bar-bg" aria-hidden="true" />
          <div className="mobile-library__select-row">
            <button
              type="button"
              className="mobile-library__glass-button mobile-library__bar-button"
              aria-label="Share"
              onClick={handleShareSelection}
              disabled={selectedIds.size === 0 || exportFlow.state.phase !== "idle"}
            >
              <Icon name="share" />
            </button>
            <span className="mobile-library__select-count" aria-live="polite">
              {selectionCountLabel(items, selectedIds)}
            </span>
          </div>
        </div>
      )}
      <TransferHud flow={exportFlow} layout="phone" />
      {openIndex !== null && (
        <MobileViewer
          libraryId={libraryId}
          items={items}
          index={openIndex}
          onIndexChange={setOpenIndex}
          onClose={() => setOpenIndex(null)}
          fromOtherView={!!album}
          revealItem={(id) => {
            const row = findRowIndexByAsset(rows, id);
            if (row !== -1) rowVirtualizer.scrollToIndex(row, { align: "auto" });
          }}
        />
      )}
    </div>
  );
}
