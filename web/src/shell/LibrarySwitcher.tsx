import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { LibrarySummary } from "../api";
import { Icon } from "./icons";

// The phone's library switcher, at the bottom of the More tab (#90, R21:
// switching is rare, so it stays low-key). #553: an iOS 27 style grouped row
// that opens a glass menu -- a checkmark on the library you are in, "Default"
// on the one the app opens first, and "Make Default" for the current one. One
// library -- by far the common case -- is just a plain row.
function Check() {
  return (
    <svg className="library-switcher__check" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
      <path d="M4.5 10.5 8.5 14.5 15.5 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export default function LibrarySwitcher({
  libraries,
  activeLibraryId,
  defaultLibraryId,
  onChange,
  onMakeDefault,
  className,
}: {
  libraries: LibrarySummary[];
  activeLibraryId: number | undefined;
  defaultLibraryId?: number | null;
  onChange: (id: number) => void;
  onMakeDefault?: (id: number) => void;
  className: string;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // No library: nothing to name or switch, so no stray "Library" caption (#263).
  if (libraries.length === 0) return null;
  const active = libraries.find((library) => library.id === activeLibraryId) ?? libraries[0];

  if (libraries.length === 1) {
    return (
      <div className={className} aria-label="Library switcher">
        <div className="library-switcher__row library-switcher__row--static">
          <span className="library-switcher__title">Library</span>
          <span className="library-switcher__value">{active.display_name}</span>
        </div>
      </div>
    );
  }

  const activeIsDefault = active.id === defaultLibraryId;
  return (
    <div className={className}>
      <button
        type="button"
        className="library-switcher__row"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="Library switcher"
        onClick={() => setOpen(true)}
      >
        <span className="library-switcher__title">Library</span>
        <span className="library-switcher__value">{active.display_name}</span>
        <Icon name="chevron" className="library-switcher__chevron" />
      </button>
      {open &&
        // Portalled: the tab bar and the scrolling list make their own stacking
        // contexts, and the menu has to sit above the tab bar.
        createPortal(
        <div className="library-switcher__scrim" onClick={() => setOpen(false)}>
          <div
            role="menu"
            aria-label="Library"
            className="library-switcher__menu"
            onClick={(event) => event.stopPropagation()}
          >
            {libraries.map((library) => (
              <button
                key={library.id}
                type="button"
                role="menuitemradio"
                aria-checked={library.id === active.id}
                className="library-switcher__item"
                onClick={() => {
                  onChange(library.id);
                  setOpen(false);
                }}
              >
                <span className="library-switcher__lead">{library.id === active.id && <Check />}</span>
                <span className="library-switcher__name">{library.display_name}</span>
                {library.id === defaultLibraryId && <span className="library-switcher__badge">Default</span>}
              </button>
            ))}
            {onMakeDefault && (
              <>
                <div role="separator" className="library-switcher__separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="library-switcher__item library-switcher__item--action"
                  disabled={activeIsDefault}
                  onClick={() => {
                    onMakeDefault(active.id);
                    setOpen(false);
                  }}
                >
                  <span className="library-switcher__lead" />
                  <span className="library-switcher__name">
                    {activeIsDefault ? `${active.display_name} is the default` : `Make “${active.display_name}” Default`}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
