import { useSyncExternalStore } from "react";

function subscribeNoop() {
  return () => {};
}

/**
 * False during server render and the hydration pass, true once React has
 * hydrated on the client. Use it to keep server-rendered controls disabled so
 * an early tap is never silently dropped before click handlers are attached.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeNoop,
    () => true,
    () => false,
  );
}
