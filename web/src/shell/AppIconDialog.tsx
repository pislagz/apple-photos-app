import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  type AppIconMode,
  chooseAppIcon,
  describeUploadError,
  getAppIcon,
  iconHrefs,
  resetAppIcon,
  uploadCustomIcon,
  selectCustomIcon,
} from "../deviceIcon";

const CHOICES: { mode: AppIconMode; label: string }[] = [
  { mode: "light", label: "Light" },
  { mode: "dark", label: "Dark" },
  { mode: "custom", label: "Custom image" },
];

// #590: per-device app icon. Saved in this browser, not on the account.
export default function AppIconDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState(getAppIcon);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const refresh = () => setState(getAppIcon());

  function pick(mode: AppIconMode) {
    setError(null);
    if (mode === "custom") {
      if (state.custom) {
        selectCustomIcon();
        refresh();
      } else fileRef.current?.click();
    } else {
      chooseAppIcon(mode);
      refresh();
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      await uploadCustomIcon(file);
      refresh();
    } catch (err) {
      setError(describeUploadError(err));
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function reset() {
    setBusy(true);
    setError(null);
    await resetAppIcon();
    refresh();
    setBusy(false);
  }

  const preview = iconHrefs(state.mode, state.custom).png["96"];
  // Portalled: the sidebar (a backdrop-filter ancestor) would otherwise become
  // the containing block of this fixed overlay and squeeze it into one column.
  return createPortal(
    <div className="change-password" role="dialog" aria-modal="true" aria-labelledby="app-icon-title">
      <div className="change-password__card app-icon">
        <h2 id="app-icon-title">App icon (this device)</h2>
        <img className="app-icon__preview" src={preview} alt="Current app icon" width={72} height={72} />
        <div role="radiogroup" aria-label="App icon" className="app-icon__choices">
          {CHOICES.map((choice) => (
            <button
              key={choice.mode}
              type="button"
              role="radio"
              aria-checked={state.mode === choice.mode}
              className="app-icon__choice"
              disabled={busy}
              onClick={() => pick(choice.mode)}
            >
              <span>{choice.label}</span>
              {state.mode === choice.mode && (
                <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true">
                  <path d="M4.5 10.5 8.5 14.5 15.5 6" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          ))}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          aria-label="Choose an image"
          hidden
          onChange={(event) => void onFile(event.target.files?.[0])}
        />
        {state.mode === "custom" && (
          <button type="button" className="app-icon__link" disabled={busy} onClick={() => fileRef.current?.click()}>
            Choose a different image…
          </button>
        )}
        {error && (
          <p role="alert" className="change-password__error">
            {error}
          </p>
        )}
        <p className="app-icon__note">
          A custom image gets a web address that anyone who has the link can open without signing in. Don’t use a private photo.
        </p>
        <p className="app-icon__note">
          The browser tab changes right away. Installed apps on Android and desktop Chrome update on their own, usually within a day. On iPhone, remove the app from your Home Screen and add it again. Safari and the Home Screen app keep separate settings.
        </p>
        <div className="change-password__actions">
          <button type="button" disabled={busy || state.mode === "light"} onClick={() => void reset()}>
            Reset to default
          </button>
          <button type="button" onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
