import { FAB_SETTINGS_AREA, FAB_VISIBLE_KEY, fabSettings } from './fab-settings';

/** Missing storage means visible, so existing installs keep the button. */
export async function loadFabVisible(): Promise<boolean> {
  try {
    const stored = await fabSettings().get(FAB_VISIBLE_KEY);
    return stored[FAB_VISIBLE_KEY] !== false;
  } catch {
    return true;
  }
}

export async function saveFabVisible(visible: boolean): Promise<void> {
  await fabSettings().set({ [FAB_VISIBLE_KEY]: visible });
}

/** Sync the preference when another tab, the popup, or this page updates it. */
export function subscribeFabVisible(onChange: (visible: boolean) => void): () => void {
  function handleChange(changes: Record<string, chrome.storage.StorageChange>, areaName: string) {
    if (areaName !== FAB_SETTINGS_AREA || !changes[FAB_VISIBLE_KEY]) {
      return;
    }

    onChange(changes[FAB_VISIBLE_KEY].newValue !== false);
  }

  chrome.storage.onChanged.addListener(handleChange);
  return () => chrome.storage.onChanged.removeListener(handleChange);
}
