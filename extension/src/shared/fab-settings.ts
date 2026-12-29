// The button's settings live in storage.sync because its content script reads them.
// storage.local holds the session and is closed to content scripts (protectSessionStorage).
export const FAB_SETTINGS_AREA = 'sync';
export const FAB_VISIBLE_KEY = 'soft-bee-fab-visible';
export const FAB_POSITION_KEY = 'soft-bee-fab-position';

export function fabSettings(): chrome.storage.StorageArea {
  return chrome.storage[FAB_SETTINGS_AREA];
}
