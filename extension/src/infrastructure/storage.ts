import { FAB_POSITION_KEY, FAB_VISIBLE_KEY, fabSettings } from '../shared/fab-settings';
import { sharedWebsiteSessionKeys } from './session-keys';

function authStorage(): typeof chrome.storage.local {
  return chrome.storage.local;
}

export const extensionAuthStorage = {
  async getItem(key: string): Promise<string | null> {
    const items = await authStorage().get(key);
    const value = items[key];
    return typeof value === 'string' ? value : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await authStorage().set({ [key]: value });
  },
  async removeItem(key: string): Promise<void> {
    await authStorage().remove(key);
  }
};

/** Deletes a previously copied website refresh token without sending it to Auth. */
export async function forgetSharedWebsiteSession(): Promise<void> {
  const stored = await authStorage().get(null);
  const keys = sharedWebsiteSessionKeys(Object.keys(stored));

  if (keys.length === 0) {
    return;
  }

  await authStorage().remove(keys);
}

/** By default content scripts can read storage.local, and so can a website that takes over its tab process. */
export async function protectSessionStorage(): Promise<void> {
  await authStorage().setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
}

/** Older builds kept the button settings next to the session, where the button can no longer read them. */
export async function moveFabSettings(): Promise<void> {
  const keys = [FAB_VISIBLE_KEY, FAB_POSITION_KEY];
  const old = await authStorage().get(keys);

  if (Object.keys(old).length === 0) {
    return;
  }

  const current = await fabSettings().get(keys);
  await fabSettings().set({ ...old, ...current });
  await authStorage().remove(keys);
}
