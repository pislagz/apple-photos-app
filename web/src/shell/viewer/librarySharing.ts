import { useSyncExternalStore } from "react";

// #552: Copy Link makes an in-app link that only works for another signed-in
// user who can see the same library, so every Copy Link entry shows only while
// the server (/api/me, `shared`) says the library has such a user. AppShell
// publishes the ids; the menus read them. Unknown means not shared.
let sharedIds: ReadonlySet<number> = new Set();
const listeners = new Set<() => void>();

export function setSharedLibraries(ids: Iterable<number>): void {
  const next = new Set(ids);
  if (next.size === sharedIds.size && [...next].every((id) => sharedIds.has(id))) return;
  sharedIds = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useLibraryShared(libraryId: number): boolean {
  return useSyncExternalStore(
    subscribe,
    () => sharedIds.has(libraryId),
    () => false,
  );
}
