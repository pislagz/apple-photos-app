import { type RefObject, useLayoutEffect } from "react";

// #538: the blur and tint layers are siblings of the bar, not children, so they
// cannot use `inset: 0` to match it. The bar's height goes on its parent as a CSS
// variable the layers read. The parent is never a stacking context of its own
// here, which keeps the layers' backdrop the real content behind the bar.
export function useBarHeightVar(bar: RefObject<HTMLElement | null>, name: string) {
  useLayoutEffect(() => {
    const el = bar.current;
    const host = el?.parentElement;
    if (!el || !host) return;
    const sync = () => host.style.setProperty(name, `${el.offsetHeight}px`);
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  });
}
