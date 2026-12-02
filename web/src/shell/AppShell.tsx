import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  getMe,
  getProfiles,
  type Profile,
  getSetupStatus,
  type KeepSignedInMode,
  login as apiLogin,
  logout as apiLogout,
  type SetupChoices,
  setupAdmin as apiSetupAdmin,
  type MeResponse,
} from "../api";
import AccessRefused from "./AccessRefused";
import { useActiveLibrary } from "./activeLibrary";
import DesktopShell from "./DesktopShell";
import { isCancelled, loginWithPasskey } from "../passkeys";
import LoginScreen, { type LoginError } from "./LoginScreen";
import ProfilePicker from "./ProfilePicker";
import MobileShell from "./MobileShell";
import { parsePhotoPath } from "./route";
import { setSharedLibraries } from "./viewer/librarySharing";
import { PlaceInfoContext } from "./PlaceInfoContext";
import SetupScreen from "./SetupScreen";
import { isStandalone, useLayout } from "./useLayout";

type Status = "loading" | "needs-setup" | "anonymous" | "authenticated";

export default function AppShell() {
  const { layout } = useLayout();
  const [keepSignedIn, setKeepSignedIn] = useState<KeepSignedInMode>("default_on");
  const [status, setStatus] = useState<Status>("loading");
  const [me, setMe] = useState<MeResponse | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [loginError, setLoginError] = useState<LoginError | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);
  // #519: undefined until loaded, null while Family login is off: the normal sign-in screen.
  const [profiles, setProfiles] = useState<Profile[] | null | undefined>(undefined);
  const [otherUser, setOtherUser] = useState(false);
  // Captured once at mount, so a "Copy Link" URL survives a sign-in
  // round-trip (the login screen renders from this same component) and
  // still opens the photo once `me` resolves.
  const [deepLink, setDeepLink] = useState(() => parsePhotoPath(window.location.pathname));
  const { activeLibraryId, setActiveLibraryId } = useActiveLibrary(me);

  function consumeDeepLink() {
    setDeepLink(null);
    window.history.replaceState(null, "", "/");
  }

  // A link to a library this account isn't assigned to must 404 the same
  // way the asset routes do -- silently drop it rather than ever fetching
  // the asset to find out. One assigned to the account switches the shared
  // active library (#90) so the Viewer opens against the right one.
  useEffect(() => {
    if (!deepLink || !me) return;
    if (!me.libraries.some((library) => library.id === deepLink.libraryId)) {
      consumeDeepLink();
      return;
    }
    if (activeLibraryId !== deepLink.libraryId) setActiveLibraryId(deepLink.libraryId);
  }, [deepLink, me, activeLibraryId, setActiveLibraryId]);

  // #552: Copy Link follows which libraries are shared with someone else.
  useEffect(() => {
    setSharedLibraries(me ? me.libraries.filter((library) => library.shared).map((library) => library.id) : []);
  }, [me]);

  // Sharing changes in Admin > Libraries; pick them up when the user returns to
  // the tab. A failed fetch keeps what is shown (it must not sign anyone out).
  useEffect(() => {
    if (status !== "authenticated") return;
    const refreshQuietly = () => {
      if (document.visibilityState === "hidden") return;
      getMe().then(setMe, () => {});
    };
    document.addEventListener("visibilitychange", refreshQuietly);
    window.addEventListener("focus", refreshQuietly);
    return () => {
      document.removeEventListener("visibilitychange", refreshQuietly);
      window.removeEventListener("focus", refreshQuietly);
    };
  }, [status]);

  const refreshMe = useCallback(async () => {
    try {
      const response = await getMe();
      setMe(response);
      setStatus("authenticated");
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 403 && error.code === "tailnet_identity_not_allowed") {
        setBlocked(true);
        return false;
      }
      setMe(null);
      setStatus("anonymous");
      return false;
    }
  }, []);

  // #522: sign-in is a fetch, so the page never navigates and Safari only
  // treats the password form as "submitted" at the next history change (a tab
  // switch). Push one entry right after a successful sign-in so the Save
  // Password prompt shows now. Same URL, so a deep link survives; the entry
  // behind it renders the signed-in app, so Back never shows the sign-in screen.
  function markSignedIn() {
    const { pathname, search } = window.location;
    window.history.pushState({ signedIn: true }, "", pathname + search);
  }

  useEffect(() => {
    if (status !== "anonymous") return;
    getProfiles()
      .then((list) => setProfiles(list && list.length > 0 ? list : null))
      .catch(() => setProfiles(null));
  }, [status]);

  useEffect(() => {
    (async () => {
      // Checked once up front, before `/api/me`: a fresh install has no
      // admin yet, so "Sign in" would have nothing to sign in to.
      try {
        const { needs_setup, keep_signed_in } = await getSetupStatus();
        if (keep_signed_in) setKeepSignedIn(keep_signed_in);
        if (needs_setup) {
          setStatus("needs-setup");
          return;
        }
      } catch {
        // Fall through to the normal sign-in flow if the status check
        // itself fails (e.g. blocked by the tailnet allow-list).
      }
      refreshMe();
    })();
  }, [refreshMe]);

  async function handleSetup(username: string, password: string, choices: SetupChoices) {
    setSetupError(null);
    try {
      await apiSetupAdmin(username, password, choices);
      await apiLogin(username, password, false, isStandalone() ? "pwa" : "desktop");
      if (await refreshMe()) markSignedIn();
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        // Someone else's first-run request won the race; this is now a
        // normal sign-in.
        setStatus("anonymous");
        return;
      }
      setSetupError(error instanceof ApiError ? error.message : "Could not create the admin account. Try again.");
    }
  }

  function reportLoginError(error: unknown) {
    if (!(error instanceof ApiError)) {
      setLoginError({ kind: "generic", message: "Sign in failed. Try again." });
      return;
    }
    if (error.status === 403 && error.code === "tailnet_identity_not_allowed") {
      setBlocked(true);
      return;
    }
    if (error.status === 429) {
      setLoginError({ kind: "lockout", message: error.message });
      return;
    }
    if (error.status === 401) {
      setLoginError({ kind: "invalid", message: error.message });
      return;
    }
    setLoginError({ kind: "generic", message: error.message });
  }

  async function handleLogin(username: string, password: string, rememberMe: boolean) {
    setLoginError(null);
    try {
      await apiLogin(username, password, rememberMe, isStandalone() ? "pwa" : "desktop");
      if (await refreshMe()) markSignedIn();
    } catch (error) {
      reportLoginError(error);
    }
  }

  async function handlePasskeyLogin(rememberMe: boolean) {
    setLoginError(null);
    try {
      await loginWithPasskey(rememberMe, isStandalone() ? "pwa" : "desktop");
      if (await refreshMe()) markSignedIn();
    } catch (error) {
      if (!isCancelled(error)) reportLoginError(error);
    }
  }

  async function handleLogout() {
    await apiLogout();
    // A shared device's next sign-in (possibly a different user) must never
    // see a cached navigation from before this logout.
    navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_CACHE" });
    setMe(null);
    setOtherUser(false);
    setProfiles(undefined);
    setStatus("anonymous");
  }

  if (blocked) {
    return <AccessRefused />;
  }

  if (status === "loading") {
    return null;
  }

  if (status === "needs-setup") {
    return <SetupScreen layout={layout} error={setupError} onSubmit={handleSetup} />;
  }

  if ((status === "anonymous" || me === null) && profiles === undefined) {
    return null;
  }

  if ((status === "anonymous" || me === null) && profiles && !otherUser) {
    return (
      <ProfilePicker
        layout={layout}
        profiles={profiles}
        keepSignedIn={keepSignedIn}
        onSignedIn={refreshMe}
        onOtherUser={() => setOtherUser(true)}
      />
    );
  }

  if (status === "anonymous" || me === null) {
    return (
      <LoginScreen
        layout={layout}
        keepSignedIn={keepSignedIn}
        error={loginError}
        onSubmit={handleLogin}
        onPasskey={handlePasskeyLogin}
        onBackToProfiles={profiles ? () => setOtherUser(false) : undefined}
      />
    );
  }

  const deepLinkAssetId = deepLink && activeLibraryId === deepLink.libraryId ? deepLink.assetId : undefined;

  const placeInfo = { consent: me.osm_consent === true, canChangeSettings: me.role === "admin" };

  if (layout === "mobile") {
    return (
      <PlaceInfoContext.Provider value={placeInfo}>
        <MobileShell
          me={me}
          activeLibraryId={activeLibraryId}
          onActiveLibraryChange={setActiveLibraryId}
          onLogout={handleLogout}
          deepLinkAssetId={deepLinkAssetId}
          onDeepLinkConsumed={consumeDeepLink}
          onNoteDismissed={refreshMe}
          onAvatarChanged={refreshMe}
        />
      </PlaceInfoContext.Provider>
    );
  }

  return (
    <PlaceInfoContext.Provider value={placeInfo}>
      <DesktopShell
        me={me}
        activeLibraryId={activeLibraryId}
        onActiveLibraryChange={setActiveLibraryId}
        onLogout={handleLogout}
        deepLinkAssetId={deepLinkAssetId}
        onDeepLinkConsumed={consumeDeepLink}
        onNoteDismissed={refreshMe}
          onAvatarChanged={refreshMe}
      />
    </PlaceInfoContext.Provider>
  );
}
