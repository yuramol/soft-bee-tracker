import { afterEach, describe, expect, it, vi } from 'vitest';

import { FAB_POSITION_KEY, FAB_VISIBLE_KEY } from '../shared/fab-settings';
import { moveFabSettings, protectSessionStorage } from './storage';

describe('extension storage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('closes the session storage to content scripts', async () => {
    const { local } = stubStorage({}, {});
    await protectSessionStorage();
    expect(local.setAccessLevel).toHaveBeenCalledWith({ accessLevel: 'TRUSTED_CONTEXTS' });
  });

  it('moves the button settings and leaves the session alone', async () => {
    const { local, sync } = stubStorage({ [FAB_VISIBLE_KEY]: false, session: 'secret' }, {});
    await moveFabSettings();
    expect(sync.items).toEqual({ [FAB_VISIBLE_KEY]: false });
    expect(local.items).toEqual({ session: 'secret' });
  });

  it('keeps a setting that is already in the new place', async () => {
    const { local, sync } = stubStorage({ [FAB_VISIBLE_KEY]: false, [FAB_POSITION_KEY]: 'old' }, { [FAB_VISIBLE_KEY]: true });
    await moveFabSettings();
    expect(sync.items).toEqual({ [FAB_VISIBLE_KEY]: true, [FAB_POSITION_KEY]: 'old' });
    expect(local.items).toEqual({});
  });
});

function stubStorage(localItems: Items, syncItems: Items) {
  const local = buildArea(localItems);
  const sync = buildArea(syncItems);
  vi.stubGlobal('chrome', { storage: { local, sync } });

  return { local, sync };
}

function buildArea(items: Items) {
  return {
    items,
    get: (keys: string[]) => Promise.resolve(Object.fromEntries(Object.entries(items).filter(([key]) => keys.includes(key)))),
    set: (next: Items) => Promise.resolve(void Object.assign(items, next)),
    remove: (keys: string[]) => Promise.resolve(keys.forEach((key) => delete items[key])),
    setAccessLevel: vi.fn().mockResolvedValue(undefined)
  };
}

type Items = Record<string, boolean | string>;
