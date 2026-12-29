import { useSyncExternalStore } from 'react';

const CHECK_INTERVAL_MS = 1000;

/**
 * False once the extension is updated, reloaded or removed while this page stays open.
 * The page keeps the old content script, where most of chrome.runtime throws.
 */
export function isExtensionConnected(): boolean {
  return Boolean(chrome.runtime?.id);
}

/** Chrome sends no event when the connection is lost, so this checks on every render and every second. */
export function useExtensionConnected(): boolean {
  return useSyncExternalStore(watchConnection, isExtensionConnected);
}

function watchConnection(onCheck: () => void): () => void {
  const timer = window.setInterval(onCheck, CHECK_INTERVAL_MS);
  return () => window.clearInterval(timer);
}
