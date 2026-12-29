import { beforeEach, describe, expect, it, vi } from 'vitest';

import { extensionMessages } from '../shared/messages';

const { auth, from } = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    getClaims: vi.fn(),
    getUser: vi.fn(),
    signOut: vi.fn(),
    verifyOtp: vi.fn(),
    onAuthStateChange: vi.fn()
  },
  from: vi.fn()
}));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth, from }) }));

const APP_ORIGIN = 'http://localhost:3000';
const TOKEN_HASH = 'extension-grant-token-hash';
const AUTH_PAGE = { url: `${APP_ORIGIN}/login`, origin: APP_ORIGIN, frameId: 0, tab: { url: `${APP_ORIGIN}/extension/auth` } };

const EXTENSION_ORIGIN = 'chrome-extension://soft-bee';
const POPUP = { id: 'soft-bee', origin: EXTENSION_ORIGIN, url: `${EXTENSION_ORIGIN}/src/popup/index.html` };

const AGENT_SESSION = buildSession({ sub: 'bot-1', bot_owner_id: 'user-1' });
const USER_SESSION = buildSession({ sub: 'user-1' });

let stored: SessionStub | null = null;

describe('agent sessions in the background worker', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    stored = null;
    auth.getSession.mockImplementation(() => Promise.resolve({ data: { session: stored }, error: null }));
    auth.getClaims.mockResolvedValue({ data: { claims: { email: 'ada@softbee.dev' } }, error: null });
    auth.signOut.mockImplementation(() => {
      stored = null;
      return Promise.resolve({ error: null });
    });
    from.mockImplementation(() => {
      throw new Error('offline');
    });
    vi.stubEnv('VITE_SUPABASE_URL', 'http://supabase.test');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    vi.stubEnv('VITE_APP_ORIGIN', APP_ORIGIN);
  });

  it('refuses and drops an agent session minted from a hash', async () => {
    const { external } = await loadBackground();
    mintOnVerify(AGENT_SESSION);

    const response = await send(external, { type: 'STORE_SESSION', tokenHash: TOKEN_HASH }, AUTH_PAGE);

    expect(response).toMatchObject({ ok: false, message: extensionMessages.agentRefused });
    expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(stored).toBeNull();
  });

  it('still connects an ordinary user', async () => {
    const { external } = await loadBackground();
    mintOnVerify(USER_SESSION);

    const response = await send(external, { type: 'STORE_SESSION', tokenHash: TOKEN_HASH }, AUTH_PAGE);

    expect(response).toMatchObject({ ok: true, state: { status: 'signed-in' } });
    expect(auth.signOut).not.toHaveBeenCalled();
    expect(stored).toBe(USER_SESSION);
  });

  it.each([true, false])('logs out a stored agent session when the popup opens (verify: %s)', async (verify) => {
    const { internal } = await loadBackground();
    stored = AGENT_SESSION;

    const response = await send(internal, { type: 'GET_AUTH_STATE', verify }, POPUP);

    expect(response).toMatchObject({ ok: true, state: { status: 'signed-out' } });
    expect(stored).toBeNull();
  });

  it.each([true, false])('shows an agent as signed out even when the sign-out fails (verify: %s)', async (verify) => {
    const { internal } = await loadBackground();
    stored = AGENT_SESSION;
    auth.signOut.mockResolvedValue({ error: { message: 'offline' } });

    await expect(send(internal, { type: 'GET_AUTH_STATE', verify }, POPUP)).resolves.toMatchObject({
      ok: true,
      state: { status: 'signed-out' }
    });
  });

  it('drops an agent session restored when the worker starts', async () => {
    await loadBackground();
    stored = AGENT_SESSION;

    const onChange = auth.onAuthStateChange.mock.calls[0][0] as (event: string, session: SessionStub) => void;
    onChange('INITIAL_SESSION', AGENT_SESSION);

    await vi.waitFor(() => expect(auth.signOut).toHaveBeenCalledWith({ scope: 'local' }));
  });
});

function mintOnVerify(session: SessionStub): void {
  auth.verifyOtp.mockImplementation(() => {
    stored = session;
    return Promise.resolve({ data: { session }, error: null });
  });
}

async function loadBackground(): Promise<{ internal: Listener; external: Listener }> {
  const internal = vi.fn();
  const external = vi.fn();
  const event = { addListener: vi.fn() };

  vi.stubGlobal('chrome', {
    runtime: {
      id: 'soft-bee',
      getURL: (path: string) => `${EXTENSION_ORIGIN}/${path}`,
      onInstalled: event,
      onStartup: event,
      onMessage: { addListener: internal },
      onMessageExternal: { addListener: external },
      sendMessage: vi.fn().mockResolvedValue(undefined)
    },
    alarms: { onAlarm: event, create: vi.fn().mockResolvedValue(undefined) },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        remove: vi.fn().mockResolvedValue(undefined),
        setAccessLevel: vi.fn().mockResolvedValue(undefined)
      }
    },
    tabs: { query: vi.fn().mockResolvedValue([]), create: vi.fn().mockResolvedValue(undefined) }
  });

  await import('./index');

  return { internal: internal.mock.calls[0][0] as Listener, external: external.mock.calls[0][0] as Listener };
}

function send(listener: Listener, message: object, sender: object): Promise<unknown> {
  return new Promise((resolve) => {
    listener(message, sender, resolve);
  });
}

function buildSession(claims: Record<string, string>): SessionStub {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');

  return { access_token: `header.${payload}.signature`, user: { id: claims.sub, email: 'ada@softbee.dev' } };
}

type Listener = (message: object, sender: object, sendResponse: (response: unknown) => void) => boolean;

interface SessionStub {
  access_token: string;
  user: { id: string; email: string };
}
