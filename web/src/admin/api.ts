// Admin-only endpoints (`admin_panel.py`, `session_auth.py`,
// `library_admin.py`). The fetch wrapper, session/login calls, and shared
// types live in `../api`, since the P1.11 shell needs them too; re-exported
// here so the existing admin screen imports (`from "./api"`) don't change.

export { ApiError, type Role, type MeResponse, type AuthUserResponse, getMe, login, logout } from "../api";
import { mutate, request, type Role } from "../api";

// -- Libraries -------------------------------------------------------------

export interface LibraryResponse {
  id: number;
  display_name: string;
  path: string;
  created_at: string;
  // #518: which Utilities items people see in this library. All off by default.
  utilities?: UtilitiesSettings;
}

export interface UtilitiesSettings {
  enabled: boolean;
  imports: boolean;
  hidden: boolean;
}

export interface LibraryWarning {
  code: string;
  message: string;
}

export interface LibraryStatusResponse {
  id: number;
  display_name: string;
  path: string;
  asset_count: number | null;
  video_count: number | null;
  people_count: number | null;
  total_size_bytes: number | null;
  // Size of this library's thumbnail cache, when the server reports it.
  thumb_cache_bytes?: number | null;
  last_indexed_at: string | null;
  index_state?: string | null;
  index_error?: string | null;
  // #252: while a walk runs, assets walked so far and the library's total.
  index_progress?: { done: number; total: number } | null;
  prewarm_progress: number | null;
  prewarm?: PrewarmStatus | null;
  warnings: LibraryWarning[];
  updating?: boolean;
  updating_reason?: string | null;
  last_update?: RunSummary | null;
  runs?: RunSummary[];
  suggestion?: ReplaceSuggestion | null;
  // The other unregistered packages next to a missing one, best match first.
  alternatives?: ReplaceSuggestion[];
}

export interface PrewarmStatus {
  state: "idle" | "running" | "paused" | "done";
  total: number;
  done: number;
  failed: number;
  note: string | null;
}

export interface RunSummary {
  id: number;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  outcome: string;
  asset_count: number | null;
  added: number | null;
  removed: number | null;
  changed: number | null;
  hidden_changed: number | null;
  originals_missing: number;
  originals_missing_pct: number;
  error: string | null;
  summary: string;
}

export interface ReplaceSuggestion {
  path: string;
  name: string;
  message: string;
}

export interface ReplacePreview {
  path: string;
  confirmed: boolean;
  new_asset_count: number;
  would_add: number;
  would_remove: number;
  overlap: number;
  store_uuid_match: boolean | null;
  originals_missing: number;
  originals_missing_pct: number;
  warnings: LibraryWarning[];
  status: LibraryStatusResponse | null;
}

// Without `confirm` this is a read-only preview. `replaceAnyway` is only
// needed when the preview carries warnings other than originals_missing.
export function replaceLibrary(
  id: number,
  path: string,
  options: { confirm?: boolean; replaceAnyway?: boolean } = {},
): Promise<ReplacePreview> {
  return mutate<ReplacePreview>("POST", `/api/admin/libraries/${id}/replace`, {
    path,
    confirm: options.confirm ?? false,
    replace_anyway: options.replaceAnyway ?? false,
  });
}

export function listLibraries(): Promise<LibraryResponse[]> {
  return request<LibraryResponse[]>("/api/admin/libraries");
}

// Picker: the server only accepts a path that is in its current folder scan.
export function addScannedLibrary(candidatePath: string, displayName?: string): Promise<LibraryResponse> {
  return mutate<LibraryResponse>("POST", "/api/admin/libraries/from-scan", {
    candidate_path: candidatePath,
    display_name: displayName ?? null,
  });
}

export function addLibrary(path: string, displayName?: string): Promise<LibraryResponse> {
  return mutate<LibraryResponse>("POST", "/api/admin/libraries", { path, display_name: displayName ?? null });
}

export function setLibraryUtilities(id: number, change: Partial<UtilitiesSettings>): Promise<LibraryResponse> {
  return mutate<LibraryResponse>("PUT", `/api/admin/libraries/${id}/utilities`, change);
}

export function renameLibrary(id: number, displayName: string): Promise<LibraryResponse> {
  return mutate<LibraryResponse>("PATCH", `/api/admin/libraries/${id}`, { display_name: displayName });
}

export function removeLibrary(id: number): Promise<void> {
  return mutate<void>("DELETE", `/api/admin/libraries/${id}`);
}

export function libraryStatus(id: number): Promise<LibraryStatusResponse> {
  return request<LibraryStatusResponse>(`/api/admin/libraries/${id}/status`);
}

export function reindexLibrary(id: number): Promise<LibraryStatusResponse> {
  return mutate<LibraryStatusResponse>("POST", `/api/admin/libraries/${id}/reindex`);
}

export function startPrewarm(id: number): Promise<PrewarmStatus> {
  return mutate<PrewarmStatus>("POST", `/api/admin/libraries/${id}/prewarm/start`, {});
}

export function pausePrewarm(id: number): Promise<PrewarmStatus> {
  return mutate<PrewarmStatus>("POST", `/api/admin/libraries/${id}/prewarm/pause`, {});
}

export function clearThumbnailCache(id: number): Promise<{ freed_bytes: number; status: PrewarmStatus }> {
  return mutate("POST", `/api/admin/libraries/${id}/thumbnail-cache/clear`, {});
}

// -- Users ------------------------------------------------------------------

export interface UserResponse {
  id: number;
  username: string;
  role: Role;
  disabled: boolean;
  created_at: string;
  // True while too many wrong passwords have locked the account for a while.
  locked?: boolean;
  // #519 Family login.
  has_password?: boolean;
  show_on_profiles?: boolean;
  // #553: the library the app opens for this person (effective, never one they can't see).
  default_library_id?: number | null;
}

export interface FamilyLoginSettings {
  enabled: boolean;
  passwordless_signin: "private" | "anywhere";
}

export function getFamilyLogin(): Promise<FamilyLoginSettings> {
  return request<FamilyLoginSettings>("/api/admin/settings/family-login");
}

export function putFamilyLogin(settings: FamilyLoginSettings): Promise<FamilyLoginSettings> {
  return mutate<FamilyLoginSettings>("PUT", "/api/admin/settings/family-login", settings);
}

export function listUsers(): Promise<UserResponse[]> {
  return request<UserResponse[]>("/api/admin/users");
}

export function createUser(username: string, password: string | null, role: Role): Promise<UserResponse> {
  return mutate<UserResponse>("POST", "/api/admin/users", { username, password, role });
}

export interface UserUpdate {
  role?: Role;
  disabled?: boolean;
  password?: string;
  remove_password?: boolean;
  show_on_profiles?: boolean;
  default_library_id?: number;
}

export function updateUser(username: string, update: UserUpdate): Promise<UserResponse> {
  return mutate<UserResponse>("PATCH", `/api/admin/users/${encodeURIComponent(username)}`, update);
}

export function deleteUser(username: string): Promise<void> {
  return mutate<void>("DELETE", `/api/admin/users/${encodeURIComponent(username)}`);
}

export function unlockUser(username: string): Promise<{ username: string }> {
  return mutate<{ username: string }>("POST", `/api/admin/users/${encodeURIComponent(username)}/unlock`);
}

// -- Invites ------------------------------------------------------------------

export interface InviteResponse {
  id: string;
  role: Role;
  created_by: string;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

export interface InviteCreateResponse {
  code: string;
  role: Role;
  expires_at: string;
}

export function listInvites(): Promise<InviteResponse[]> {
  return request<InviteResponse[]>("/api/admin/invites");
}

export function createInvite(role: Role): Promise<InviteCreateResponse> {
  return mutate<InviteCreateResponse>("POST", "/api/admin/invites", { role });
}

export function cancelInvite(id: string): Promise<void> {
  return mutate<void>("DELETE", `/api/admin/invites/${encodeURIComponent(id)}`);
}

// -- Access matrix ------------------------------------------------------------------

export interface AccessMatrixResponse {
  users: UserResponse[];
  libraries: LibraryResponse[];
  assignments: Record<string, number[]>;
}

export function readAccessMatrix(): Promise<AccessMatrixResponse> {
  return request<AccessMatrixResponse>("/api/admin/access-matrix");
}

export function assignLibrary(userId: number, libraryId: number): Promise<void> {
  return mutate<void>("PUT", `/api/admin/users/${userId}/libraries/${libraryId}`);
}

export function unassignLibrary(userId: number, libraryId: number): Promise<void> {
  return mutate<void>("DELETE", `/api/admin/users/${userId}/libraries/${libraryId}`);
}

// -- Sessions ------------------------------------------------------------------

export interface SessionResponse {
  id: string;
  username: string;
  device: string | null;
  created_at: string;
  last_seen_at: string;
  expires_at: string;
  remember_me: boolean;
  /** The session making this request. Optional for older servers. */
  is_current?: boolean;
}

export function listSessions(): Promise<SessionResponse[]> {
  return request<SessionResponse[]>("/api/admin/sessions");
}

export function revokeSession(id: string): Promise<void> {
  return mutate<void>("DELETE", `/api/admin/sessions/${encodeURIComponent(id)}`);
}

// -- Audit log ------------------------------------------------------------------

export interface AuditLogEntry {
  id: number;
  occurred_at: string;
  action: string;
  actor: string | null;
  user_id: number | null;
  username: string | null;
  library_id: number | null;
  library_display_name: string | null;
  asset_id: number | null;
  detail: string | null;
}

export interface AuditLogFilters {
  userId?: number;
  libraryId?: number;
  dateFrom?: string;
  dateTo?: string;
  /** How many newest entries to skip, for "Load more". */
  offset?: number;
  /** Only entries older than this id: the cursor for "Load more". */
  beforeId?: number;
  limit?: number;
}

function auditLogQuery(filters: AuditLogFilters): string {
  const params = new URLSearchParams();
  if (filters.userId !== undefined) params.set("user_id", String(filters.userId));
  if (filters.libraryId !== undefined) params.set("library_id", String(filters.libraryId));
  if (filters.dateFrom) params.set("date_from", filters.dateFrom);
  if (filters.dateTo) params.set("date_to", filters.dateTo);
  if (filters.limit !== undefined) params.set("limit", String(filters.limit));
  if (filters.offset) params.set("offset", String(filters.offset));
  if (filters.beforeId !== undefined) params.set("before_id", String(filters.beforeId));
  const query = params.toString();
  return query ? `?${query}` : "";
}

export async function readAuditLog(filters: AuditLogFilters = {}): Promise<AuditLogEntry[]> {
  const result = await request<{ entries: AuditLogEntry[] }>(`/api/admin/audit-log${auditLogQuery(filters)}`);
  return result.entries;
}

export function auditLogCsvUrl(filters: AuditLogFilters = {}): string {
  // The export always covers the whole filtered list, not just the pages shown.
  return `/api/admin/audit-log.csv${auditLogQuery({ ...filters, offset: undefined, beforeId: undefined, limit: undefined })}`;
}

// -- Settings ------------------------------------------------------------------

export type MapTilesMode = "online" | "local_file" | "off";

export interface SettingsResponse {
  session_lifetime_desktop_seconds: number;
  session_lifetime_pwa_seconds: number;
  session_lifetime_remember_me_seconds: number;
  keep_signed_in_mode: "default_on" | "default_off" | "disabled";
  thumb_size_grid: number;
  thumb_size_grid2x: number;
  thumb_size_preview: number;
  thumb_quality: number;
  media_cache_size_limit_bytes: number;
  zip_size_limit_bytes: number;
  map_tiles_mode: MapTilesMode;
  map_tiles_pmtiles_path: string | null;
  osm_consent: boolean;
  library_check_interval_minutes: number;
  library_stable_minutes: number;
  show_library_updated_note: boolean;
}

export function readSettings(): Promise<SettingsResponse> {
  return request<SettingsResponse>("/api/admin/settings");
}

// Each Settings control saves on its own: only the changed field is sent.
export function patchSettings(changes: Partial<SettingsResponse>): Promise<SettingsResponse> {
  return mutate<SettingsResponse>("PATCH", "/api/admin/settings", changes);
}

// Offline place names (GeoNames), gated by the "Map & place names" consent.
export interface PlaceNamesStatus {
  dataset: string;
  downloaded: boolean;
  size_bytes: number;
  source_url: string;
  attribution: string;
  license_url: string;
  // False until an admin answered the "Map & place names" question.
  consent_decided: boolean;
  consent: boolean;
}

export function readPlaceNames(): Promise<PlaceNamesStatus> {
  return request<PlaceNamesStatus>("/api/admin/place-names");
}

// The notice's "Allow" / "Not now". Saving Settings does not answer it.
export function answerPlaceNamesNotice(agree: boolean): Promise<PlaceNamesStatus> {
  return mutate<PlaceNamesStatus>("PUT", "/api/admin/place-names/consent", { agree });
}

export function downloadPlaceNames(): Promise<PlaceNamesStatus> {
  return mutate<PlaceNamesStatus>("POST", "/api/admin/place-names/download", {});
}

export function checkLibrariesNow(): Promise<{ started: boolean }> {
  return mutate<{ started: boolean }>("POST", "/api/admin/libraries/check-now", {});
}

export interface TailnetAllowlistResponse {
  identities: string[];
}

export function readTailnetAllowlist(): Promise<TailnetAllowlistResponse> {
  return request<TailnetAllowlistResponse>("/api/admin/settings/tailnet-allowlist");
}

export function writeTailnetAllowlist(identities: string[]): Promise<TailnetAllowlistResponse> {
  return mutate<TailnetAllowlistResponse>("PUT", "/api/admin/settings/tailnet-allowlist", { identities });
}

// -- Library folders and the picker -----------------------------------------

export interface LibraryFolder {
  path: string;
  reachable: boolean;
}

export interface LibraryCandidate {
  name: string;
  path: string;
  folder: string;
  registered: boolean;
  library_id: number | null;
  library_name: string | null;
  status: "ready" | "not_added" | "cannot_open";
  asset_count: number | null;
  size_bytes: number | null;
}

export interface LibraryCandidates {
  folders: LibraryFolder[];
  candidates: LibraryCandidate[];
}

export function listLibraryCandidates(): Promise<LibraryCandidates> {
  return request<LibraryCandidates>("/api/admin/library-candidates");
}

export function candidateSize(path: string): Promise<{ path: string; size_bytes: number | null }> {
  return request(`/api/admin/library-candidates/size?path=${encodeURIComponent(path)}`);
}

export function addLibraryFolder(path: string): Promise<LibraryFolder[]> {
  return mutate<LibraryFolder[]>("POST", "/api/admin/library-folders", { path });
}

export function removeLibraryFolder(path: string): Promise<LibraryFolder[]> {
  return mutate<LibraryFolder[]>("DELETE", `/api/admin/library-folders?path=${encodeURIComponent(path)}`);
}
