import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { EXTENSION_AUTH_PATH, EXTENSION_SESSION_CLEAR, EXTENSION_SESSION_PUBLISHER } from '../messaging/bridge';
import { installAuthBridge } from './auth-bridge-page';

const TOKEN_HASH = 'extension-grant-token-hash';

describe('auth bridge installer', () => {
  const extensionId = 'abcdefghijklmnopabcdefghijklmnop';

  it('mints an extension session instead of storing the website refresh token', () => {
    const background = ['index.ts', 'services/supabase.ts']
      .map((file) => readFileSync(path.join(process.cwd(), 'extension/src/background', file), 'utf8'))
      .join('\n');

    expect(background).toContain("type: 'magiclink'");
    expect(background).not.toContain('setSession');
    expect(background).not.toContain('refresh_token');
  });

  it('delivers tokens only to the captured extension channel', async () => {
    const calls: { id: string; message: { type: string; tokenHash?: string } }[] = [];
    const runtime: RuntimeStub = {
      sendMessage(id, message, callback) {
        calls.push({ id, message });
        callback({ ok: true });
      }
    };
    const page = installBridge(runtime, '/extension/auth');
    const publish = readPublisher(page);

    await expect(publish({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH, extra: 'drop-me' })).resolves.toEqual({
      ok: true
    });
    expect(calls).toEqual([
      {
        id: extensionId,
        message: { type: 'STORE_SESSION', tokenHash: TOKEN_HASH }
      }
    ]);
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  it('does not reveal tokens to a later Function.prototype.call hook', async () => {
    const runtime: RuntimeStub = {
      sendMessage(_id, _message, callback) {
        callback({ ok: true });
      }
    };
    const page = installBridge(runtime, '/extension/auth');
    const originalCall = Function.prototype.call;
    const seen: unknown[] = [];

    Function.prototype.call = function (thisArg: unknown, ...args: unknown[]) {
      seen.push(args);
      return originalCall.apply(this, [thisArg, ...args]);
    };

    try {
      await readPublisher(page)({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH });
    } finally {
      Function.prototype.call = originalCall;
    }

    expect(JSON.stringify(seen)).not.toContain(TOKEN_HASH);
  });

  it('keeps using the captured channel after the page replaces sendMessage', async () => {
    const calls: string[] = [];
    const runtime: RuntimeStub = {
      sendMessage(_id, _message, callback) {
        calls.push('original');
        callback({ ok: true });
      }
    };
    const page = installBridge(runtime, '/extension/auth');

    runtime.sendMessage = () => {
      calls.push('patched');
      throw new Error('patched');
    };

    await expect(readPublisher(page)({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH })).resolves.toEqual({
      ok: true
    });
    expect(calls).toEqual(['original']);
  });

  it('does not send from any other path', async () => {
    const sendMessage = vi.fn();
    const page = installBridge({ sendMessage }, '/login');

    await expect(readPublisher(page)({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH })).resolves.toEqual({
      ok: false,
      unavailable: true
    });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('reports an unreachable extension without broadcasting', async () => {
    const runtime: RuntimeStub = {
      sendMessage(_id, _message, callback) {
        runtime.lastError = { message: 'Could not establish connection. Receiving end does not exist.' };
        callback(undefined);
      }
    };
    const page = installBridge(runtime, '/extension/auth');

    await expect(readPublisher(page)({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH })).resolves.toEqual({
      ok: false,
      unavailable: true
    });
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  it('clears the extension session from any page', async () => {
    const calls: { type: string; tokenHash?: string }[] = [];
    const runtime: RuntimeStub = {
      sendMessage(_id, message, callback) {
        calls.push(message);
        callback({ ok: true });
      }
    };
    const page = installBridge(runtime, '/tracker');

    await expect(readClearer(page)()).resolves.toEqual({ ok: true });
    expect(calls).toEqual([{ type: 'CLEAR_SESSION' }]);
  });

  it('does not install the bridge in a child frame', () => {
    const page = installBridge({ sendMessage: vi.fn() }, '/extension/auth', extensionId, true);

    expect(Reflect.get(page, EXTENSION_SESSION_PUBLISHER)).toBeUndefined();
    expect(Reflect.get(page, EXTENSION_SESSION_CLEAR)).toBeUndefined();
  });

  it('locks the publisher so a later script cannot replace it', () => {
    const page = installBridge({ sendMessage: vi.fn() }, '/extension/auth');
    const descriptor = Object.getOwnPropertyDescriptor(page, EXTENSION_SESSION_PUBLISHER);

    expect(descriptor?.writable).toBe(false);
    expect(descriptor?.configurable).toBe(false);
    expect(descriptor?.enumerable).toBe(false);
    expect(Reflect.set(page, EXTENSION_SESSION_PUBLISHER, () => undefined)).toBe(false);
  });

  it('keeps a hostile extension id inside the channel', async () => {
    const hostileId = 'abc";window.pwned=true;//';
    const calls: string[] = [];
    const runtime: RuntimeStub = {
      sendMessage(id, _message, callback) {
        calls.push(id);
        callback({ ok: false });
      }
    };
    const page = installBridge(runtime, '/extension/auth', hostileId);

    await expect(readPublisher(page)({ type: 'STORE_SESSION', tokenHash: TOKEN_HASH })).resolves.toEqual({
      ok: false
    });
    expect(calls).toEqual([hostileId]);
    expect(page.pwned).toBeUndefined();
  });
});

interface PageStub {
  location: { pathname: string };
  postMessage: ReturnType<typeof vi.fn>;
  top: PageStub | null;
  pwned?: boolean;
}

interface RuntimeStub {
  id?: string;
  lastError?: { message: string };
  sendMessage: (id: string, message: { type: string; tokenHash?: string }, callback: (response: unknown) => void) => void;
}

function installBridge(runtime: RuntimeStub, pathname: string, extensionId = 'abcdefghijklmnopabcdefghijklmnop', framed = false): PageStub {
  const page: PageStub = {
    location: { pathname },
    postMessage: vi.fn(),
    top: null
  };
  page.top = framed ? null : page;

  runtime.id = extensionId;
  installAuthBridge(
    {
      id: extensionId,
      get lastError() {
        return runtime.lastError;
      },
      sendMessage: runtime.sendMessage.bind(runtime)
    },
    page,
    EXTENSION_AUTH_PATH,
    EXTENSION_SESSION_PUBLISHER,
    EXTENSION_SESSION_CLEAR
  );

  return page;
}

function readPublisher(page: PageStub): (message: SessionHandoff) => Promise<ExtensionStoreResult> {
  return readBridgeFunction(page, EXTENSION_SESSION_PUBLISHER, 'missing session publisher');
}

function readClearer(page: PageStub): () => Promise<ExtensionStoreResult> {
  return readBridgeFunction(page, EXTENSION_SESSION_CLEAR, 'missing session clearer');
}

function readBridgeFunction<T extends (...args: never[]) => Promise<ExtensionStoreResult>>(
  page: PageStub,
  key: string,
  missing: string
): T {
  const fn: unknown = Reflect.get(page, key);

  if (typeof fn !== 'function') {
    throw new Error(missing);
  }

  return fn as T;
}

interface SessionHandoff {
  type: string;
  tokenHash: string;
  extra?: string;
}

interface ExtensionStoreResult {
  ok: boolean;
  unavailable?: boolean;
}
