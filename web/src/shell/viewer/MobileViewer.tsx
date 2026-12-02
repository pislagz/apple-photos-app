import { type CSSProperties, type TouchEvent, useCallback, useEffect, useRef, useState } from "react";
import type { AssetListItem } from "../../api";
import { assetAlt } from "../assetAlt";
import { Icon, type IconName } from "../icons";
import TransferHud from "../export/TransferHud";
import { useExport } from "../export/useExport";
import { canCopyImage, copyAssetImage, copyAssetLink } from "./download";
import { useViewerActions } from "./ViewerActionsContext";
import { Filmstrip } from "./Filmstrip";
import MiniMap from "../map/MiniMap";
import { useOutsidePress } from "../useOutsidePress";
import { InfoRows, OriginalMissingNote, OriginalOutsideNote } from "./InfoRows";
import { useAssetDetailState } from "./useAssetDetail";
import { useViewerMedia } from "./useViewerMedia";
import { thumbnailFor, useFocusScope } from "./focusScope";
import { prefersReducedMotion, useDismiss } from "./useDismiss";
import { usePreloadNeighbours } from "./usePreloadNeighbours";
import { useZoomTransition } from "./useZoomTransition";
import { type ZoomFrame, dragFrame } from "./zoomTransition";
import { ViewerStill } from "./ViewerStill";
import { gridThumbUrl, previewThumbUrl } from "./mediaUrls";
import * as g from "./gestures";
import { viewerKeyAction } from "./viewerKeys";
import { buildInfoRows, formatShortPlaceName } from "./viewerInfo";
import { type ViewerTitle, formatViewerTitle } from "./viewerTitle";
import { useChromeVisibility } from "./useChromeVisibility";
import { useBarHeightVar } from "../useBarHeightVar";

export interface ViewerProps {
  libraryId: number;
  items: AssetListItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  // #220: scroll the grid behind so this item's tile is on screen; called as
  // paging moves on, so the close zoom has a tile to land on.
  revealItem?: (id: string) => void;
  // #514: opened from an album, search, person or place rather than All Photos.
  fromOtherView?: boolean;
  // #514: the library's "HEIC as JPEG" choice, applied to the menu's Download.
}

const LONG_PRESS_MS = 450;
// A tap is a touch that never locked an axis and moved less than this.
const TAP_SLOP_PX = 10;

// The backdrop unmounts on pointerdown, so the click that ends the same press
// would land on whatever is underneath. Eat it (#503).
function swallowNextClick() {
  const eat = (event: Event) => {
    event.stopPropagation();
    event.preventDefault();
    done();
  };
  const done = () => {
    window.clearTimeout(timer);
    window.removeEventListener("click", eat, true);
  };
  const timer = window.setTimeout(done, 700);
  window.addEventListener("click", eat, true);
}

interface TouchPoint {
  clientX: number;
  clientY: number;
}

function distance(a: TouchPoint, b: TouchPoint): number {
  return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

type Mode = "none" | "undecided" | "page" | "dismiss" | "swipeup" | "pan" | "pinch";

interface Gesture {
  mode: Mode;
  startX: number;
  startY: number;
  samples: g.Sample[];
  view0: g.View;
  pinchD0: number;
  pinchMid0: g.Point;
  lastTapTime: number;
  lastTapX: number;
  lastTapY: number;
  dx: number;
  dy: number;
  // The press-and-hold fired, so its release is not a tap.
  longPressed: boolean;
  // A second finger joined this touch, so its release is never a tap.
  multiTouch: boolean;
  startT: number;
}

// P1.16 mobile Viewer (ios17-viewer.png): full-bleed stage, swipe
// left/right between items (the order of whatever view opened it --
// `items` is that view's own array, so a hidden asset from Library (P1.13)
// can never appear here), swipe down to dismiss, pinch/double-tap zoom,
// bottom filmstrip, and an info sheet instead of a permanent panel.
export default function MobileViewer({ libraryId, items, index, onIndexChange, onClose: onCloseNow, revealItem, fromOtherView }: ViewerProps) {
  const actions = useViewerActions();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const topBarRef = useRef<HTMLDivElement | null>(null);
  const bottomBarRef = useRef<HTMLDivElement | null>(null);
  useBarHeightVar(topBarRef, "--viewer-top-h");
  useBarHeightVar(bottomBarRef, "--viewer-bottom-h");
  const stageRef = useRef<HTMLDivElement | null>(null);
  const item = items[index];
  // #220: zoom back into the current item's tile; a swipe-down hands over its
  // last frame so the close continues from where the finger left the photo.
  const { zoomOut } = useZoomTransition({ rootRef, stageRef, item });
  const { closing, dismiss } = useDismiss<ZoomFrame>(onCloseNow, zoomOut);
  const onClose = useCallback(() => dismiss(), [dismiss]);
  const { detail, failed: detailFailed } = useAssetDetailState(libraryId, item?.id ?? null);
  const lastTitle = useRef<ViewerTitle | null>(null);
  const [scrubbing, setScrubbing] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const media = useViewerMedia(libraryId, item, detail?.has_edited, detail?.original_outside_library === true, scrubbing);
  usePreloadNeighbours(libraryId, items, index, scrubbing);
  const scrubVideo = useCallback((fraction: number) => {
    const video = videoRef.current;
    if (video && Number.isFinite(video.duration)) video.currentTime = fraction * video.duration;
  }, []);

  const exportFlow = useExport(libraryId);
  const [infoOpen, setInfoOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  // Playing video hides the chrome after 2.5 s; pause (or a tap) brings it back.
  const [videoRunning, setVideoRunning] = useState(false);
  const chrome = useChromeVisibility(media.isVideo && media.videoPlaying && videoRunning);
  const chromeHidden = chrome.hidden && !infoOpen;
  const [view, setView] = useState<g.View>(g.FIT);
  // Finger offset of the three-page strip, and of a dismiss drag.
  const [pageDx, setPageDx] = useState(0);
  const [drag, setDrag] = useState<g.Point>({ x: 0, y: 0 });
  // True while a release (settle, spring-back, tap zoom) animates.
  const [animating, setAnimating] = useState(false);
  const scale = view.scale;
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const infoButtonRef = useRef<HTMLButtonElement | null>(null);
  useOutsidePress(infoOpen, [sheetRef, infoButtonRef], () => setInfoOpen(false));
  // D59: the library behind is inert while the Viewer is open; focus goes back
  // to the thumbnail it was opened from.
  const openedFromId = useRef(item?.id);
  const shownId = useRef(item?.id);
  shownId.current = item?.id;
  // The tile the close zoom lands on; the opener's if that one is gone.
  useFocusScope(rootRef, { restoreTo: () => thumbnailFor(shownId.current) ?? thumbnailFor(openedFromId.current) });
  // D23/D59: the Info sheet covers the toolbar and filmstrip, so while it is
  // open only the sheet is reachable; closing it puts focus back on Info.
  useFocusScope(sheetRef, {
    active: infoOpen,
    initialFocus: () => sheetRef.current?.querySelector<HTMLElement>("button") ?? null,
  });

  const gesture = useRef<Gesture>({
    mode: "none",
    startX: 0,
    startY: 0,
    samples: [],
    view0: g.FIT,
    pinchD0: 0,
    pinchMid0: { x: 0, y: 0 },
    lastTapTime: 0,
    lastTapX: 0,
    lastTapY: 0,
    dx: 0,
    dy: 0,
    longPressed: false,
    multiTouch: false,
    startT: 0,
  });
  // Single tap toggles the chrome, but only once no second tap can follow
  // (#214 double-tap zoom): the toggle waits DOUBLE_TAP_MS and a double tap,
  // a pinch or a new drag cancels it.
  const tapTimer = useRef<number | null>(null);
  const committing = useRef(false);
  const settleTimer = useRef<number | null>(null);
  const longPressTimer = useRef<number | null>(null);

  function clearTapTimer() {
    if (tapTimer.current !== null) {
      window.clearTimeout(tapTimer.current);
      tapTimer.current = null;
    }
  }

  function clearLongPress() {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  }

  const revealRef = useRef(revealItem);
  revealRef.current = revealItem;
  const firstItem = useRef(true);
  useEffect(() => {
    if (!item?.id) return;
    if (firstItem.current) firstItem.current = false;
    else revealRef.current?.(item.id);
  }, [item?.id]);

  useEffect(() => {
    if (moreOpen) moreMenuRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
  }, [moreOpen]);

  useEffect(() => {
    setView(g.FIT);
    setDrag({ x: 0, y: 0 });
    setPageDx(0);
    setAnimating(false);
    setInfoOpen(false);
    setMoreOpen(false);
    setVideoRunning(false);
    clearLongPress();
    clearTapTimer();
  }, [item?.id]);

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
      if (tapTimer.current !== null) window.clearTimeout(tapTimer.current);
    },
    [],
  );

  // External keyboards (iPad): Esc closes, like the desktop viewer.
  useEffect(() => {
    function onWindowKeyDown(event: KeyboardEvent) {
      if (viewerKeyAction(event, document.fullscreenElement) === "close") onClose();
    }
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (scale > 1.01) media.requestOriginal();
  }, [scale, media]);

  // Stage geometry, falling back to the window where layout is unavailable.
  function stageBox(): { box: g.Size; centre: g.Point } {
    const rect = stageRef.current?.getBoundingClientRect();
    const w = rect?.width || window.innerWidth;
    const h = rect?.height || window.innerHeight;
    return { box: { w, h }, centre: { x: (rect?.left ?? 0) + w / 2, y: (rect?.top ?? 0) + h / 2 } };
  }

  function fitOf(box: g.Size): g.Size {
    return g.fitSize({ w: item?.width ?? 0, h: item?.height ?? 0 }, box);
  }

  function rel(point: TouchPoint, centre: g.Point): g.Point {
    return { x: point.clientX - centre.x, y: point.clientY - centre.y };
  }

  function midpoint(a: TouchPoint, b: TouchPoint, centre: g.Point): g.Point {
    return rel({ clientX: (a.clientX + b.clientX) / 2, clientY: (a.clientY + b.clientY) / 2 }, centre);
  }

  function animate(next: () => void) {
    setAnimating(!prefersReducedMotion());
    next();
  }

  function onTouchStart(event: TouchEvent) {
    clearLongPress();
    if (committing.current) return;
    const state = gesture.current;
    const { centre } = stageBox();
    setAnimating(false);
    state.longPressed = false;
    if (event.touches.length === 2) {
      clearTapTimer();
      state.multiTouch = true;
      state.lastTapTime = 0;
      state.mode = "pinch";
      state.pinchD0 = distance(event.touches[0], event.touches[1]);
      state.pinchMid0 = midpoint(event.touches[0], event.touches[1], centre);
      state.view0 = view;
      return;
    }
    const touch = event.touches[0];
    state.startX = touch.clientX;
    state.startY = touch.clientY;
    state.dx = 0;
    state.dy = 0;
    state.multiTouch = false;
    state.startT = Date.now();
    state.samples = [{ x: touch.clientX, y: touch.clientY, t: Date.now() }];
    state.view0 = view;
    state.mode = view.scale > g.ZOOM_MIN + 0.01 ? "pan" : "undecided";
    const now = Date.now();
    const nearLastTap =
      Math.hypot(touch.clientX - state.lastTapX, touch.clientY - state.lastTapY) < g.DOUBLE_TAP_SLOP_PX;
    if (now - state.lastTapTime < g.DOUBLE_TAP_MS && nearLastTap) {
      const { box } = stageBox();
      animate(() => setView((value) => g.toggleZoom(value, rel(touch, centre), fitOf(box), box)));
      state.lastTapTime = 0;
      state.mode = "none";
      clearTapTimer();
    } else {
      // The tap is recorded in onTouchEnd, and only if this touch was one (#437).
      // A Live Photo plays on press-and-hold, as in iOS Photos. Same timer as
      // "Show Original" below, so a swipe, tap or double-tap across a Live
      // Photo pages/zooms instead of starting playback. A Live Photo takes
      // the hold even when it is also edited, as iOS Photos does.
      if (media.isLivePhoto) {
        longPressTimer.current = window.setTimeout(() => {
          state.longPressed = true;
          media.startLive();
        }, LONG_PRESS_MS);
      } else if (detail?.has_edited) {
        // Apple Photos' press-and-hold "Show Original" (P1.17b fix round):
        // only armed for an edited asset, and cleared by any subsequent
        // touchstart/move/end so a swipe or double-tap never triggers it.
        longPressTimer.current = window.setTimeout(() => {
          state.longPressed = true;
          media.startShowOriginal();
        }, LONG_PRESS_MS);
      }
    }
  }

  function onTouchMove(event: TouchEvent) {
    clearLongPress();
    const state = gesture.current;
    if (committing.current) return;
    const { box, centre } = stageBox();
    if (event.touches.length === 2 && state.mode === "pinch" && state.pinchD0 > 0) {
      const ratio = distance(event.touches[0], event.touches[1]) / state.pinchD0;
      const mid = midpoint(event.touches[0], event.touches[1], centre);
      // Zoom about the pinch midpoint, and follow the midpoint as it moves.
      const zoomed = g.zoomView(
        { ...state.view0, x: state.view0.x + (mid.x - state.pinchMid0.x), y: state.view0.y + (mid.y - state.pinchMid0.y) },
        state.view0.scale * ratio,
        mid,
        fitOf(box),
        box,
      );
      setView(zoomed);
      return;
    }
    if (event.touches.length !== 1) return;
    const touch = event.touches[0];
    const dx = touch.clientX - state.startX;
    const dy = touch.clientY - state.startY;
    state.dx = dx;
    state.dy = dy;
    state.samples.push({ x: touch.clientX, y: touch.clientY, t: Date.now() });
    if (state.samples.length > 12) state.samples.shift();
    if (state.mode === "undecided") {
      const axis = g.lockAxis(dx, dy);
      if (!axis) return;
      state.mode = axis === "horizontal" ? "page" : dy > 0 ? "dismiss" : "swipeup";
      clearTapTimer();
    }
    if (state.mode === "page") {
      setPageDx(g.pagingOffset(dx, index > 0, index < items.length - 1, box.w));
    } else if (state.mode === "dismiss") {
      setDrag({ x: dx, y: Math.max(0, dy) });
    } else if (state.mode === "pan") {
      const bounds = g.panBounds(state.view0.scale, fitOf(box), box);
      setView({ scale: state.view0.scale, ...g.clampPan({ x: state.view0.x + dx, y: state.view0.y + dy }, bounds) });
    }
  }

  function commitPage(decision: g.PageDecision, width: number) {
    const target = g.pageTarget(decision, width);
    const nextIndex = decision === "next" ? index + 1 : index - 1;
    if (prefersReducedMotion()) {
      setPageDx(0);
      onIndexChange(nextIndex);
      return;
    }
    committing.current = true;
    setAnimating(true);
    setPageDx(target);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      committing.current = false;
      // One batch: the strip jumps back to centre as the new item takes it.
      setAnimating(false);
      setPageDx(0);
      onIndexChange(nextIndex);
    }, g.PAGE_SETTLE_MS);
  }

  function onTouchEnd(event: TouchEvent) {
    clearLongPress();
    media.stopShowOriginal();
    media.stopLive();
    const state = gesture.current;
    if (event.touches.length > 0) {
      if (state.mode === "pinch") {
        // One finger left after a pinch: settle the zoom, then pan with it.
        const { box } = stageBox();
        const settled = g.settleView(view, fitOf(box), box);
        animate(() => setView(settled));
        const rest = event.touches[0];
        state.startX = rest.clientX;
        state.startY = rest.clientY;
        state.view0 = settled;
        state.mode = settled.scale > g.ZOOM_MIN + 0.01 ? "pan" : "none";
      }
      return;
    }
    if (committing.current) return;
    const { box } = stageBox();
    const mode = state.mode;
    state.mode = "none";
    // A tap: no axis lock (or a pan that barely moved), no press-and-hold,
    // not on a control. Buttons handle themselves; the video element is
    // fine (a tap there brings the chrome back).
    const target = event.target as HTMLElement | null;
    const onControl = target?.closest?.("button, a, input") != null;
    if (
      (mode === "undecided" || mode === "pan") &&
      Math.hypot(state.dx, state.dy) < TAP_SLOP_PX &&
      !state.longPressed &&
      !onControl
    ) {
      if (!state.multiTouch && Date.now() - state.startT < g.DOUBLE_TAP_MS) {
        state.lastTapTime = Date.now();
        state.lastTapX = state.startX;
        state.lastTapY = state.startY;
      }
      clearTapTimer();
      tapTimer.current = window.setTimeout(() => {
        tapTimer.current = null;
        chrome.toggle();
      }, g.DOUBLE_TAP_MS);
      return;
    }
    if (mode === "pinch") {
      animate(() => setView((value) => g.settleView(value, fitOf(box), box)));
      return;
    }
    const velocity = g.velocityOf(state.samples);
    if (mode === "page") {
      const decision = g.pageDecision(state.dx, velocity.x, box.w, index > 0, index < items.length - 1);
      if (decision === "stay") {
        animate(() => setPageDx(0));
      } else {
        commitPage(decision, box.w);
      }
    } else if (mode === "dismiss") {
      if (g.shouldDismiss(state.dy, velocity.y)) {
        dismiss(dragFrame(drag, g.dismissLook(drag.y).scale));
      } else {
        animate(() => setDrag({ x: 0, y: 0 }));
      }
    } else if (mode === "swipeup") {
      if (state.dy < -g.INFO_SWIPE_UP_PX) setInfoOpen(true);
    }
  }

  function handleShare() {
    if (detail?.original_outside_library) return;
    void exportFlow.share([item]);
  }

  if (!item) return null;
  // The ••• menu (iOS 27 Photos). Share lives in the bottom toolbar (#507).
  // No Slideshow row: the app has no slideshow yet. No Add to Album, Favorite or
  // Hide: the library is read-only.
  const lat = detail?.latitude;
  const lon = detail?.longitude;
  const moreRows: { label: string; icon: IconName; run: () => void }[] = [
    { label: "Info", icon: "info", run: () => setInfoOpen(true) },
  ];
  if (!item.is_video && canCopyImage()) {
    moreRows.push({ label: "Copy Photo", icon: "copy", run: () => void copyAssetImage(libraryId, item.id).catch(() => {}) });
  }
  moreRows.push({ label: "Copy Link", icon: "link", run: () => void copyAssetLink(libraryId, item.id).catch(() => {}) });
  if (!detail?.original_outside_library) {
    moreRows.push({
      label: "Download",
      icon: "download",
      run: () => void exportFlow.share([item]),
    });
  }
  if (fromOtherView && actions.showInLibrary) {
    const show = actions.showInLibrary;
    moreRows.push({ label: "Show in All Photos", icon: "library", run: () => show(item.id) });
  }
  if (typeof lat === "number" && typeof lon === "number" && actions.showOnMap) {
    const show = actions.showOnMap;
    moreRows.push({ label: "Show on Map", icon: "map", run: () => show(lat, lon) });
  }
  const stillSrc = media.showingOriginal ? media.showOriginalSrc : media.wantsOriginal ? media.originalSrc : media.previewSrc;
  const isFull = media.showingOriginal || media.wantsOriginal;
  const alt = assetAlt({ ...item, title: detail?.title });
  const zoomStyle: CSSProperties = {
    transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
    transition: animating ? `transform ${g.ZOOM_ANIM_MS}ms ease-out` : undefined,
  };
  // The strip holds previous / current / next (laid out by CSS `order`; the
  // current page comes first in the DOM). Neighbours only load previews.
  const neighbours = {
    prev: index > 0 ? previewThumbUrl(libraryId, items[index - 1].id) : null,
    next: index < items.length - 1 ? previewThumbUrl(libraryId, items[index + 1].id) : null,
  };
  const stripStyle: CSSProperties = {
    transform: `translateX(calc(-100% - ${g.PAGE_GAP_PX}px + ${pageDx}px))`,
    transition: animating ? `transform ${g.PAGE_SETTLE_MS}ms ${g.PAGE_SETTLE_EASE}` : undefined,
  };
  // Swipe-down dismiss: the photo follows the finger and shrinks, the
  // background and chrome fade out (to nothing at DISMISS_FADE_PX).
  const look = g.dismissLook(drag.y);
  const dismissing = drag.x !== 0 || drag.y !== 0;
  const springTransition = animating ? `${g.SPRING_BACK_MS}ms ease-out` : "0s";
  const stageStyle: CSSProperties | undefined = dismissing
    ? { transform: `translate(${drag.x}px, ${drag.y}px) scale(${look.scale})`, transition: animating ? `transform ${springTransition}` : undefined }
    : animating
      ? { transition: `transform ${springTransition}` }
      : undefined;
  const rootStyle = dismissing || animating
    ? ({
        backgroundColor: `color-mix(in srgb, var(--color-bg) ${look.background * 100}%, transparent)`,
        "--viewer-chrome-alpha": look.background,
        transition: animating ? `background-color ${springTransition}` : undefined,
      } as CSSProperties)
    : undefined;
  const stillOnError = media.showingOriginal || media.wantsOriginal ? media.onOriginalError : undefined;
  const infoRows = detail ? buildInfoRows(detail) : [];
  // #211: line 1 relative day, line 2 "time . place"; Info keeps the full date.
  // #416: never blank. Until this asset's detail lands keep the last title (or
  // derive one from the list item's date); never render an empty line 1.
  const loaded = detail !== null || detailFailed;
  const fresh = formatViewerTitle(detail?.date_created ?? item?.date ?? null, detail ? formatShortPlaceName(detail) : "");
  let title: ViewerTitle = fresh;
  if (!loaded && lastTitle.current) title = lastTitle.current;
  if (!title.primary.trim()) title = lastTitle.current ?? { primary: item?.is_video ? "Video" : "Photo", secondary: "" };
  if (loaded && title.primary.trim()) lastTitle.current = title;

  return (
    <div
      className={`mobile-viewer${closing ? " is-closing" : ""}${chromeHidden ? " is-chrome-hidden" : ""}`}
      data-testid="mobile-viewer"
      ref={rootRef}
      tabIndex={-1}
      style={rootStyle}>
      {moreOpen && (
        // Covers the whole viewer, not just the topbar: the topbar's backdrop-filter
        // makes it the containing block of any fixed child. Pointer events cover
        // mouse, touch and pen, and a sibling of the stage keeps the tap off it (#503).
        <div
          className="viewer-more__backdrop"
          data-testid="viewer-more-backdrop"
          onPointerDown={(event) => {
            event.preventDefault();
            event.stopPropagation();
            setMoreOpen(false);
            swallowNextClick();
          }}
        />
      )}
      {/* #538: bar material = sibling layers of the bars (not inside them: the bars fade with
          opacity, which would cut the blur off from the photo). */}
      <div className="mobile-viewer__bar-bg mobile-viewer__bar-bg--top" aria-hidden />
      <div className="mobile-viewer__bar-bg mobile-viewer__bar-bg--bottom" aria-hidden />
      <div ref={topBarRef} className={`mobile-viewer__topbar${moreOpen ? " has-more-open" : ""}`}>
        <button type="button" className="mobile-viewer__icon-button" onClick={onClose} aria-label="Close">
          <Icon name="chevron" size={19} className="mobile-viewer__back-chevron" />
        </button>
        <div className="mobile-viewer__title" data-testid="viewer-title">
          {title.primary && <div className="mobile-viewer__title-primary">{title.primary}</div>}
          {title.secondary && <div className="mobile-viewer__title-secondary">{title.secondary}</div>}
        </div>
        <div className="filter-menu filter-menu--mobile viewer-more">
          <button
            type="button"
            className="mobile-viewer__icon-button viewer-more__button"
            aria-label="More"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((value) => !value)}
          >
            <Icon name="more" size={18} />
          </button>
          {moreOpen && (
            <div
              role="menu"
              aria-label="More"
              className="filter-menu__popup"
              ref={moreMenuRef}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.stopPropagation();
                  setMoreOpen(false);
                }
              }}
            >
              {moreRows.map((row) => (
                <button
                  key={row.label}
                  type="button"
                  role="menuitem"
                  className="filter-menu__row filter-menu__row--parent"
                  onClick={() => {
                    setMoreOpen(false);
                    row.run();
                  }}
                >
                  <span className="filter-menu__text">{row.label}</span>
                  <Icon name={row.icon} size={22} />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <div
        className="mobile-viewer__stage"
        data-testid="mobile-viewer-stage"
        ref={stageRef}
        style={stageStyle}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
      >
        <div className="mobile-viewer__strip" style={stripStyle}>
        {/* #488: keyed per item so each photo gets a fresh <img>. A reused one keeps painting the previous photo until the new file decodes, which flashed it over the swiped-to page. */}
        <div className="mobile-viewer__page mobile-viewer__page--current" key={item.id}>
        {media.isVideo ? (
          media.videoPlaying ? (
            <video
              className="mobile-viewer__media"
              src={media.originalSrc}
              controls
              autoPlay
              onPlay={() => setVideoRunning(true)}
              onPause={() => setVideoRunning(false)}
              onEnded={() => setVideoRunning(false)}
              ref={videoRef}
                data-testid="viewer-video"
            />
          ) : (
            <button
              type="button"
              className="mobile-viewer__play-button"
              onClick={() => media.startVideo()}
              aria-label="Play video"
            >
              <img className="mobile-viewer__media" src={media.previewSrc} alt={alt} draggable={false} />
              <Icon name="play" size={48} className="mobile-viewer__play-icon" />
            </button>
          )
        ) : media.isLivePhoto ? (
          <div
            className="mobile-viewer__media-wrap"
            // Touch plays on press-and-hold from the stage's touch handlers;
            // only a mouse (the phone layout in a desktop browser) plays on press.
            onPointerDown={(event) => {
              if (event.pointerType === "mouse") media.startLive();
            }}
            onPointerUp={(event) => {
              if (event.pointerType === "mouse") media.stopLive();
            }}
            onPointerCancel={(event) => {
              if (event.pointerType === "mouse") media.stopLive();
            }}
          >
            {/* The still stays mounted under the playing video: swapping out the
                element a finger went down on stops iOS from delivering the rest
                of that touch to the stage, so the release and any drag were lost. */}
            <ViewerStill
              imgClassName="mobile-viewer__media"
              stillSrc={stillSrc}
              previewSrc={media.previewSrc}
              placeholderSrc={gridThumbUrl(libraryId, item.id)}
              isFull={isFull}
              alt={alt}
              transform={zoomStyle}
              onLoad={media.onPreviewLoaded}
              onError={stillOnError}
            />
            {media.livePlaying && (
              <video
                className="mobile-viewer__media mobile-viewer__live-video"
                src={media.liveVideoSrc}
                autoPlay
                muted
                loop
                playsInline
                data-testid="viewer-live-video"
              />
            )}
            <Icon name="livephoto" size={18} className="mobile-viewer__live-badge" />
          </div>
        ) : (
          <ViewerStill
            imgClassName="mobile-viewer__media"
            stillSrc={stillSrc}
            previewSrc={media.previewSrc}
            placeholderSrc={gridThumbUrl(libraryId, item.id)}
            isFull={isFull}
            alt={alt}
            transform={zoomStyle}
            onLoad={media.onPreviewLoaded}
            onError={stillOnError}
          />
        )}
        </div>
        <div className="mobile-viewer__page mobile-viewer__page--prev" aria-hidden>
          {neighbours.prev && <img className="mobile-viewer__media" src={neighbours.prev} alt="" draggable={false} />}
        </div>
        <div className="mobile-viewer__page mobile-viewer__page--next" aria-hidden>
          {neighbours.next && <img className="mobile-viewer__media" src={neighbours.next} alt="" draggable={false} />}
        </div>
        </div>
        {media.showingOriginal && (
          <span className="mobile-viewer__original-badge" data-testid="mobile-viewer-original-badge">
            Original
          </span>
        )}
        <OriginalOutsideNote outside={detail?.original_outside_library} className="viewer-outside-banner" />
      </div>
      <div ref={bottomBarRef} className="mobile-viewer__bottombar">
        <Filmstrip
          libraryId={libraryId}
          items={items}
          index={index}
          onSelect={onIndexChange}
          className="mobile-viewer__filmstrip"
          onScrubbingChange={setScrubbing}
          onVideoScrub={scrubVideo}
        />
        {/* Four fixed slots so a missing control never shifts the others. */}
        <div className="mobile-viewer__icon-row">
          <button type="button" className="mobile-library__glass-button mobile-viewer__bar-button" onClick={handleShare} aria-label="Share">
            <Icon name="share" size={20} />
          </button>
          {/* #131: read-only status (the library is view-only), not a button. */}
          {item.favorite ? (
            <span className="mobile-viewer__status" role="img" aria-label="Favorite">
              <Icon name="favorite" size={20} filled />
            </span>
          ) : (
            <span className="mobile-viewer__slot" aria-hidden />
          )}
          <span className="mobile-viewer__slot" aria-hidden />
          <button
            ref={infoButtonRef}
            type="button"
            className="mobile-library__glass-button mobile-viewer__bar-button"
            aria-pressed={infoOpen}
            onClick={() => setInfoOpen((value) => !value)}
            aria-label="Info"
          >
            <Icon name="info" size={20} filled={infoOpen} />
          </button>
        </div>
      </div>
      {infoOpen && (
        <div className="mobile-viewer__info-sheet" data-testid="viewer-info-sheet" ref={sheetRef}>
          <button
            type="button"
            className="mobile-viewer__info-sheet-close"
            onClick={() => setInfoOpen(false)}
            aria-label="Close info"
          >
            <Icon name="close" size={16} />
          </button>
          <OriginalMissingNote available={detail?.original_available} className="viewer-info-note mobile-viewer__info-note" />
          <InfoRows rows={infoRows} className="mobile-viewer__info-rows" />
          {detail?.latitude != null && detail.longitude != null && (
            <MiniMap latitude={detail.latitude} longitude={detail.longitude} />
          )}
        </div>
      )}
      <TransferHud flow={exportFlow} layout="phone" />
    </div>
  );
}
