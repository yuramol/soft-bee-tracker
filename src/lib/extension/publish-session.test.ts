import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  EXTENSION_SESSION_CLEAR,
  EXTENSION_SESSION_PUBLISHER,
  buildExtensionSessionMessage,
  clearExtensionSession,
  publishSessionToExtension
} from './publish-session';

const createExtensionSessionGrant = vi.hoisted(() => vi.fn());

vi.mock('@/lib/api/extension/actions', () => ({ createExtensionSessionGrant }));

const TOKEN_HASH = 'extension-grant-token-hash';

describe('buildExtensionSessionMessage', () => {
  it('sends the one-time hash', () => {
    expect(buildExtensionSessionMessage(TOKEN_HASH)).toEqual({
      type: 'STORE_SESSION',
      tokenHash: TOKEN_HASH
    });
  });

  it.each(['', 'short', 'has spaces'])('drops an unusable hash %j', (tokenHash) => {
    expect(buildExtensionSessionMessage(tokenHash)).toBeNull();
  });
});

describe('publishSessionToExtension', () => {
  let publish: ReturnType<typeof vi.fn>;
  let postMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    publish = vi.fn();
    postMessage = vi.fn();
    createExtensionSessionGrant.mockReset();
    createExtensionSessionGrant.mockResolvedValue({ status: 'granted', tokenHash: TOKEN_HASH });
    stubWindow({
      postMessage,
      [EXTENSION_SESSION_PUBLISHER]: publish
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the one-time hash through the extension publisher', async () => {
    publish.mockResolvedValue({ ok: true });

    await expect(publishSessionToExtension()).resolves.toBe('connected');
    expect(publish).toHaveBeenCalledWith({
      type: 'STORE_SESSION',
      tokenHash: TOKEN_HASH
    });
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('does not mint a grant from a framed document', async () => {
    stubWindow(
      {
        postMessage,
        [EXTENSION_SESSION_PUBLISHER]: publish
      },
      true
    );

    await expect(publishSessionToExtension()).resolves.toBe('rejected');
    expect(createExtensionSessionGrant).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not mint a grant when the frame check throws', async () => {
    const page = {
      postMessage,
      self: null as WindowStub | null,
      get top(): WindowStub | null {
        throw new Error('cross-origin');
      },
      [EXTENSION_SESSION_PUBLISHER]: publish
    };
    page.self = page;
    vi.stubGlobal('window', page);

    await expect(publishSessionToExtension()).resolves.toBe('rejected');
    expect(createExtensionSessionGrant).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not mint a grant when the extension is not installed', async () => {
    vi.useFakeTimers();
    stubWindow({ postMessage });

    try {
      const pending = publishSessionToExtension();
      await vi.advanceTimersByTimeAsync(2000);
      await expect(pending).resolves.toBe('unavailable');
      expect(createExtensionSessionGrant).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports a missing session without calling the extension', async () => {
    createExtensionSessionGrant.mockResolvedValue({ status: 'missing' });

    await expect(publishSessionToExtension()).resolves.toBe('missing');
    expect(publish).not.toHaveBeenCalled();
  });

  it('refuses an agent and drops the session the extension already has', async () => {
    const clear = vi.fn().mockResolvedValue({ ok: true });
    stubWindow({ postMessage, [EXTENSION_SESSION_PUBLISHER]: publish, [EXTENSION_SESSION_CLEAR]: clear });
    createExtensionSessionGrant.mockResolvedValue({ status: 'agent' });

    await expect(publishSessionToExtension()).resolves.toBe('agent');
    expect(clear).toHaveBeenCalledOnce();
    expect(publish).not.toHaveBeenCalled();
  });

  it('reports a rejected grant without calling the extension', async () => {
    createExtensionSessionGrant.mockResolvedValue({ status: 'error' });

    await expect(publishSessionToExtension()).resolves.toBe('rejected');
    expect(publish).not.toHaveBeenCalled();
  });

  it('reports a rejected session', async () => {
    publish.mockResolvedValue({ ok: false });

    await expect(publishSessionToExtension()).resolves.toBe('rejected');
    expect(postMessage).not.toHaveBeenCalled();
  });

  it('reports an unavailable extension', async () => {
    publish.mockResolvedValue({ ok: false, unavailable: true });

    await expect(publishSessionToExtension()).resolves.toBe('unavailable');
  });

  it('does not publish a malformed publisher result', async () => {
    publish.mockResolvedValue({ ok: 'yes' });

    await expect(publishSessionToExtension()).resolves.toBe('unavailable');
  });

  it('does not publish when the publisher throws', async () => {
    publish.mockRejectedValue(new Error('blocked'));

    await expect(publishSessionToExtension()).resolves.toBe('unavailable');
  });
});

describe('clearExtensionSession', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks the extension to drop its session', async () => {
    const clear = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('window', { [EXTENSION_SESSION_CLEAR]: clear });

    await clearExtensionSession();

    expect(clear).toHaveBeenCalledOnce();
  });

  it('finishes when the extension is not installed', async () => {
    vi.stubGlobal('window', {});

    await expect(clearExtensionSession()).resolves.toBeUndefined();
  });
});

describe('extension bridge contract', () => {
  it('uses the same publisher name the extension installs', () => {
    const bridge = readFileSync(path.join(process.cwd(), 'extension/src/messaging/bridge.ts'), 'utf8');
    const authPage = readFileSync(path.join(process.cwd(), 'extension/src/messaging/external-session.ts'), 'utf8');

    const bridgePage = readFileSync(path.join(process.cwd(), 'extension/src/content/auth-bridge-page.ts'), 'utf8');
    const bridgeMain = readFileSync(path.join(process.cwd(), 'extension/src/content/auth-bridge-main.iife.ts'), 'utf8');
    const manifest = readFileSync(path.join(process.cwd(), 'extension/manifest.config.ts'), 'utf8');

    expect(bridge).toContain(`export const EXTENSION_SESSION_PUBLISHER = '${EXTENSION_SESSION_PUBLISHER}'`);
    expect(bridge).toContain(`export const EXTENSION_SESSION_CLEAR = '${EXTENSION_SESSION_CLEAR}'`);
    expect(bridge).toContain("export const EXTENSION_AUTH_PATH = '/extension/auth'");
    expect(authPage).toContain("const EXTENSION_AUTH_PATH = '/extension/auth'");
    expect(bridgePage).not.toContain('window.postMessage');
    expect(bridgeMain).not.toContain('window.postMessage');
    expect(bridgePage).not.toContain('refreshToken');
    expect(manifest).toContain("world: 'MAIN'");
    expect(manifest).not.toContain('auth-bridge.iife');
  });
});

interface WindowStub {
  top: WindowStub | null;
  self: WindowStub | null;
  postMessage?: ReturnType<typeof vi.fn>;
  [key: string]: unknown;
}

function stubWindow(properties: Record<string, unknown>, framed = false): WindowStub {
  const page: WindowStub = {
    ...properties,
    top: null,
    self: null
  };

  page.self = page;
  page.top = framed ? { top: null, self: null } : page;
  vi.stubGlobal('window', page);
  return page;
}
