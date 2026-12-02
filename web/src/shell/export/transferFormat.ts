import { useSyncExternalStore } from "react";

// "Photo Format" (#507, #512, #552): the file format of photos on Download and
// Share. Original (the default) is the photo as shown in Photos, in its own
// format (edited render if edited, HEIC stays HEIC, Live Photo video comes
// along). Most Compatible is always JPEG. Videos and JPEGs are never converted.
// Stored values stay "automatic" (= Most Compatible) / "original". Nothing
// stored means the user never chose, so they get the default, Original.
export type TransferFormat = "automatic" | "original";

const KEY = "photos-viewer:transfer-format";
// #487 stored a ZIP switch and a per-export choice; neither means anything now.
const OLD_KEYS = ["photos-viewer:download-as-zip"];
const listeners = new Set<() => void>();

function dropOldKeys(): void {
  try {
    for (const key of OLD_KEYS) localStorage.removeItem(key);
  } catch {
    // Storage blocked: nothing to clean.
  }
}

export function getTransferFormat(): TransferFormat {
  dropOldKeys();
  try {
    return localStorage.getItem(KEY) === "automatic" ? "automatic" : "original";
  } catch {
    return "original";
  }
}

export function setTransferFormat(value: TransferFormat): void {
  try {
    localStorage.setItem(KEY, value);
  } catch {
    // Storage blocked: the setting simply does not stick.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useTransferFormat(): [TransferFormat, (value: TransferFormat) => void] {
  const value = useSyncExternalStore(subscribe, getTransferFormat, () => "original" as const);
  return [value, setTransferFormat];
}

export const TRANSFER_FORMAT_OPTIONS: { value: TransferFormat; label: string; detail: string }[] = [
  { value: "original", label: "Original", detail: "The photo as you see it in Photos, in its own format." },
  { value: "automatic", label: "Most Compatible", detail: "Always JPEG." },
];

export const PHOTO_FORMAT_LABEL = "Photo Format";
// Only Mac has Download > Unmodified Original, so only its footer says so.
export const PHOTO_FORMAT_FOOTER_MAC =
  "Used when you download or share. Edits are included. On Mac, Download › Unmodified Original gets the photo without edits.";
export const PHOTO_FORMAT_FOOTER_IPHONE = "Used when you download or share. Edits are included.";
