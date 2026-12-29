import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { extensionMessages } from '../shared/messages';

// Runs the real supabase-js against a fake server. Its signOut deletes the stored session even
// when the request fails, which a mocked client would hide.

const APP_ORIGIN = 'http://localhost:3000';
const AUTH_PAGE = { url: `${APP_ORIGIN}/login`, origin: APP_ORIGIN, frameId: 0, tab: { url: `${APP_ORIGIN}/extension/auth` } };
const EXTENSION_ORIGIN = 'chrome-extension://soft-bee';
const POPUP = { id: 'soft-bee', origin: EXTENSION_ORIGIN, url: `${EXTENSION_ORIGIN}/src/popup/index.html` };
const STORAGE_KEY = 'soft-bee-extension-auth';
const STORE_SESSION = { type: 'STORE_SESSION', tokenHash: 'extension-grant-token-hash' };
const VERIFY = { type: 'GET_AUTH_STATE', verify: true };
const CLEAR_SESSION = { type: 'CLEAR_SESSION' };
const USER = { id: 'user-1', email: 'ada@softbee.dev' };
const PROFILE = { first_name: 'Ada', last_name: 'Lovelace', email: USER.email };
const HOUR = 3600;

let storage: Map<string, string>;
let routes: Record<string, Route>;
let requests: SentRequest[];

describe('the stored extension session', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    storage = new Map();
    requests = [];
    routes = { '/logout': () => new Response(null, { status: 204 }) };
    vi.stubGlobal('fetch', fakeFetch);
    vi.stubEnv('VITE_SUPABASE_URL', 'http://supabase.test');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    vi.stubEnv('VITE_APP_ORIGIN', APP_ORIGIN);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe('when it is verified', () => {
    it.each<[string, Route]>([
      ['the network is down', offline],
      ['the server answers 503', () => new Response('unavailable', { status: 503 })],
      ['the server is rate limiting', () => authError(429, 'over_request_rate_limit')],
      ['a gateway answers 401 without an auth code', () => Response.json({ message: 'Invalid API key' }, { status: 401 })],
      ['a proxy answers 403 with a page', () => new Response('<html></html>', { status: 403 })]
    ])('is kept when %s', async (_name, answer) => {
      storeSession('old');
      routes['/user'] = answer;
      const { internal } = await loadBackground();

      const response = await send(internal, VERIFY, POPUP);

      expect(requestsTo('/user')).not.toHaveLength(0);
      expect(response).toMatchObject({ ok: true, state: { status: 'signed-in', email: 'ada@softbee.dev' } });
      expect(storedRefreshToken()).toBe('refresh-old');
      expect(requestsTo('/logout')).toHaveLength(0);
    });

    it.each(['bad_jwt', 'user_not_found', 'session_not_found', 'session_expired', 'user_banned'])(
      'is dropped when the server rejects it with %s',
      async (code) => {
        storeSession('old');
        routes['/user'] = () => authError(403, code);
        const { internal } = await loadBackground();

        const response = await send(internal, VERIFY, POPUP);

        expect(response).toMatchObject({ ok: true, state: { status: 'signed-out' } });
        expect(storedRefreshToken()).toBeNull();
      }
    );

    it('does not look like a logout when its token expired during an outage', async () => {
      storeSession('old', -HOUR);
      const { internal } = await loadBackground();

      const response = await send(internal, VERIFY, POPUP);

      expect(response).toEqual({ ok: false, message: extensionMessages.unavailable });
      expect(storedRefreshToken()).toBe('refresh-old');
    });

    it('is dropped when its token expired and the server refuses to refresh it', async () => {
      storeSession('old', -HOUR);
      routes['/token'] = () => authError(400, 'refresh_token_not_found');
      const { internal } = await loadBackground();

      const response = await send(internal, VERIFY, POPUP);

      expect(response).toMatchObject({ ok: true, state: { status: 'signed-out' } });
      expect(storedRefreshToken()).toBeNull();
    });

    it('answers signed out when the user logs out while the profile name loads', async () => {
      storeSession('old');
      let releaseProfile = () => {};
      const profileHeld = new Promise<void>((resolve) => {
        releaseProfile = resolve;
      });
      routes['/user'] = () => Response.json(USER);
      routes['/rest/v1/users'] = () => profileHeld.then(() => Response.json(PROFILE));
      const { internal, external } = await loadBackground();
      // Let the worker publish its initial session first, so only the logout changes the auth state.
      await vi.advanceTimersByTimeAsync(0);

      const startupReads = requestsTo('/rest/v1/users').length;
      const verified = vi.fn();
      internal(VERIFY, POPUP, verified);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestsTo('/rest/v1/users')).toHaveLength(startupReads + 1);

      const loggedOut = await send(external, CLEAR_SESSION, AUTH_PAGE);
      expect(loggedOut).toMatchObject({ ok: true, state: { status: 'signed-out' } });
      expect(verified).not.toHaveBeenCalled();

      releaseProfile();
      await vi.advanceTimersByTimeAsync(0);

      expect(verified).toHaveBeenCalledTimes(1);
      expect(verified.mock.calls[0][0]).toMatchObject({ ok: true, state: { status: 'signed-out' } });
    });

    it('keeps the profile name when the worker has only just started', async () => {
      storeSession('old');
      routes['/user'] = () => Response.json(USER);
      routes['/rest/v1/users'] = () => Response.json(PROFILE);
      const { internal } = await loadBackground();

      const response = await send(internal, VERIFY, POPUP);

      expect(response).toMatchObject({ ok: true, state: { status: 'signed-in', displayName: 'Ada Lovelace' } });
    });
  });

  describe('when the extension is connected again', () => {
    it.each<[string, Route]>([
      ['the network is down', offline],
      ['the hash is refused', () => authError(403, 'otp_expired')]
    ])('is kept when %s', async (_name, answer) => {
      storeSession('old');
      routes['/verify'] = answer;
      const { external } = await loadBackground();

      const response = await send(external, STORE_SESSION, AUTH_PAGE);

      expect(requestsTo('/verify')).toHaveLength(1);
      expect(response).toEqual({ ok: false, message: extensionMessages.sessionRejected });
      expect(storedRefreshToken()).toBe('refresh-old');
      expect(requestsTo('/logout')).toHaveLength(0);
    });

    it('is replaced, and only the old one is revoked', async () => {
      const old = storeSession('old');
      routes['/verify'] = () => Response.json(buildSession('new'));
      const { external } = await loadBackground();

      const response = await send(external, STORE_SESSION, AUTH_PAGE);

      expect(response).toMatchObject({ ok: true, state: { status: 'signed-in' } });
      expect(storedRefreshToken()).toBe('refresh-new');
      expect(requestsTo('/logout')).toEqual([
        expect.objectContaining({ search: '?scope=local', authorization: `Bearer ${old.access_token}` })
      ]);
    });

    it('is still replaced when the old one cannot be revoked', async () => {
      storeSession('old');
      routes['/verify'] = () => Response.json(buildSession('new'));
      routes['/logout'] = offline;
      const { external } = await loadBackground();

      const response = await send(external, STORE_SESSION, AUTH_PAGE);

      expect(response).toMatchObject({ ok: true, state: { status: 'signed-in' } });
      expect(storedRefreshToken()).toBe('refresh-new');
    });

    it('does not survive next to a refused agent', async () => {
      const old = storeSession('old');
      const agent = buildSession('agent', HOUR, { bot_owner_id: 'user-1' });
      routes['/verify'] = () => Response.json(agent);
      const { external } = await loadBackground();

      await send(external, STORE_SESSION, AUTH_PAGE);

      expect(storedRefreshToken()).toBeNull();
      const revoked = requestsTo('/logout').map((request) => request.authorization);
      expect(revoked).toContain(`Bearer ${old.access_token}`);
      expect(revoked).toContain(`Bearer ${agent.access_token}`);
    });

    it('stays logged out when the user logs out while the old one is being revoked', async () => {
      storeSession('old');
      const revoke = holdRoute(() => new Response(null, { status: 204 }));
      routes['/verify'] = () => Response.json(buildSession('new'));
      routes['/logout'] = revoke.route;
      const { external } = await loadBackground();

      const connected = vi.fn();
      external(STORE_SESSION, AUTH_PAGE, connected);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestsTo('/logout')).toHaveLength(1);
      expect(storedRefreshToken()).toBe('refresh-new');

      routes['/logout'] = () => new Response(null, { status: 204 });
      const loggedOut = await send(external, CLEAR_SESSION, AUTH_PAGE);
      expect(loggedOut).toMatchObject({ ok: true, state: { status: 'signed-out' } });
      expect(connected).not.toHaveBeenCalled();

      revoke.release();
      // A profile read has no route here, and supabase-js retries it for a few seconds.
      await vi.advanceTimersByTimeAsync(60_000);

      expect(connected).toHaveBeenCalledTimes(1);
      expect(connected.mock.calls[0][0]).toMatchObject({ ok: true, state: { status: 'signed-out' } });
      expect(storedRefreshToken()).toBeNull();
    });

    it('is not deleted by a late rejection of the old one', async () => {
      storeSession('old');
      const check = holdRoute(() => authError(403, 'session_not_found'));
      routes['/user'] = check.route;
      routes['/verify'] = () => Response.json(buildSession('new'));
      const { internal, external } = await loadBackground();

      const verified = vi.fn();
      const connected = vi.fn();
      internal(VERIFY, POPUP, verified);
      await vi.advanceTimersByTimeAsync(0);
      expect(requestsTo('/user')).toHaveLength(1);

      external(STORE_SESSION, AUTH_PAGE, connected);
      await vi.advanceTimersByTimeAsync(0);
      check.release();
      // The profile read has no route, and supabase-js retries it for a few seconds.
      await vi.advanceTimersByTimeAsync(60_000);

      expect(verified).toHaveBeenCalledTimes(1);
      expect(connected).toHaveBeenCalledTimes(1);
      expect(connected.mock.calls[0][0]).toMatchObject({ ok: true, state: { status: 'signed-in' } });
      expect(storedRefreshToken()).toBe('refresh-new');
    });
  });

  describe('when the user logs out', () => {
    it.each<[string, Route]>([
      ['the network is down', offline],
      ['the server answers 503', () => new Response('unavailable', { status: 503 })]
    ])('is gone without an error when %s', async (_name, answer) => {
      storeSession('old');
      routes['/logout'] = answer;
      const { external } = await loadBackground();

      const response = await send(external, CLEAR_SESSION, AUTH_PAGE);

      expect(requestsTo('/logout')).toHaveLength(1);
      expect(response).toMatchObject({ ok: true, state: { status: 'signed-out' } });
      expect(storedRefreshToken()).toBeNull();
    });

    it('reports an error when it is still stored, because its token expired during an outage', async () => {
      storeSession('old', -HOUR);
      const { external } = await loadBackground();

      const response = await send(external, CLEAR_SESSION, AUTH_PAGE);

      expect(response).toEqual({ ok: false, message: extensionMessages.logoutFailed });
      expect(storedRefreshToken()).toBe('refresh-old');
    });
  });
});

function offline(): never {
  throw new TypeError('Failed to fetch');
}

/** A route that answers only after release(). */
function holdRoute(answer: Route): { route: Route; release: () => void } {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { route: () => held.then(answer), release };
}

function authError(status: number, code: string): Response {
  return Response.json({ code, message: code }, { status, headers: { 'x-supabase-api-version': '2024-01-01' } });
}

// Anything without a route is unreachable, including the profile and tracker reads.
function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  const url = new URL(request.url);
  const path = url.pathname.replace('/auth/v1', '');
  requests.push({ path, search: url.search, authorization: request.headers.get('authorization') });

  return Promise.resolve().then(routes[path] ?? offline);
}

function requestsTo(path: string): SentRequest[] {
  return requests.filter((request) => request.path === path);
}

function storeSession(name: string, expiresIn = HOUR): StoredSession {
  const session = buildSession(name, expiresIn);
  storage.set(STORAGE_KEY, JSON.stringify(session));
  return session;
}

function storedRefreshToken(): string | null {
  const value = storage.get(STORAGE_KEY);
  return value ? (JSON.parse(value) as StoredSession).refresh_token : null;
}

function buildSession(name: string, expiresIn = HOUR, claims: Record<string, string> = {}): StoredSession {
  const expiresAt = Math.floor(Date.now() / 1000) + expiresIn;
  // HS256 has no public key, so getClaims asks the server too
  const token = [
    { alg: 'HS256', typ: 'JWT' },
    { sub: 'user-1', session_id: name, exp: expiresAt, ...claims }
  ]
    .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
    .join('.');

  return {
    access_token: `${token}.${Buffer.from('signature').toString('base64url')}`,
    refresh_token: `refresh-${name}`,
    token_type: 'bearer',
    expires_in: expiresIn,
    expires_at: expiresAt,
    user: USER
  };
}

async function loadBackground(): Promise<{ internal: Listener; external: Listener }> {
  const internal = vi.fn();
  const external = vi.fn();
  const event = { addListener: vi.fn() };
  const area = {
    get: (keys: string | string[] | null) => {
      const wanted = keys === null ? [...storage.keys()] : [keys].flat();
      return Promise.resolve(Object.fromEntries(wanted.filter((key) => storage.has(key)).map((key) => [key, storage.get(key)])));
    },
    set: (items: Record<string, string>) => {
      Object.entries(items).forEach(([key, value]) => storage.set(key, value));
      return Promise.resolve();
    },
    remove: (keys: string | string[]) => {
      [keys].flat().forEach((key) => storage.delete(key));
      return Promise.resolve();
    },
    setAccessLevel: () => Promise.resolve()
  };

  vi.stubGlobal('chrome', {
    runtime: {
      id: 'soft-bee',
      getURL: (path: string) => `${EXTENSION_ORIGIN}/${path}`,
      onInstalled: event,
      onStartup: event,
      onMessage: { addListener: internal },
      onMessageExternal: { addListener: external },
      sendMessage: () => Promise.resolve()
    },
    alarms: { onAlarm: event, create: () => Promise.resolve() },
    storage: { local: area },
    tabs: { query: () => Promise.resolve([]) }
  });

  await import('./index');

  return { internal: internal.mock.calls[0][0] as Listener, external: external.mock.calls[0][0] as Listener };
}

async function send(listener: Listener, message: object, sender: object): Promise<unknown> {
  const response = vi.fn();
  listener(message, sender, response);

  // supabase-js retries an unreachable server for up to 30 seconds
  for (let second = 0; second < 90 && response.mock.calls.length === 0; second += 1) {
    await vi.advanceTimersByTimeAsync(1000);
  }

  expect(response).toHaveBeenCalledTimes(1);
  return response.mock.calls[0][0];
}

type Route = () => Response | Promise<Response>;
type Listener = (message: object, sender: object, sendResponse: (response: unknown) => void) => boolean;

interface SentRequest {
  path: string;
  search: string;
  authorization: string | null;
}

interface StoredSession {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  expires_at: number;
  user: { id: string; email: string };
}
