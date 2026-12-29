import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrackerRow } from '../shared/tracker';

const { auth, createClient, from, rpc } = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChange: vi.fn()
  },
  createClient: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn()
}));

vi.mock('@supabase/supabase-js', () => ({ createClient }));

const EXTENSION_ORIGIN = 'chrome-extension://soft-bee';
const POPUP = { id: 'soft-bee', origin: EXTENSION_ORIGIN, url: `${EXTENSION_ORIGIN}/src/popup/index.html` };
const CONTENT_SCRIPT = { id: 'soft-bee', origin: 'https://site.test', url: 'https://site.test/' };
const WEBSITE = { origin: 'http://localhost:3000', url: 'http://localhost:3000/', frameId: 0, tab: { url: 'http://localhost:3000/' } };
const SESSION: SessionStub = { access_token: 'header.e30.signature', user: { id: 'user-1', email: 'ada@softbee.dev' } };
const OFFLINE = { message: 'TypeError: Failed to fetch' };
const RUNNING = buildRow({ live_status: 'start' });
const PAUSED = buildRow({ live_status: 'pause', updated_at: '2026-12-28T09:30:00Z' });

let activeRow: QueryResult;
let session: SessionResult;
let now: number;

describe('tracker updates from the background worker', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    createClient.mockReturnValue({ auth, from, rpc });
    now = Date.parse('2026-12-28T10:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    activeRow = { data: RUNNING, error: null };
    session = { data: { session: SESSION }, error: null };
    auth.getSession.mockImplementation(() => Promise.resolve(session));
    from.mockImplementation((table: string) => buildQuery(() => (table === 'trackers' ? activeRow : { data: null, error: null })));
    vi.stubEnv('VITE_SUPABASE_URL', 'http://supabase.test');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    vi.stubEnv('VITE_APP_ORIGIN', 'http://localhost:3000');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  describe('after Chrome restarts the worker', () => {
    it('sends tracker revisions that open tabs still accept', async () => {
      const before = await startWorker();
      rpc.mockResolvedValue({ data: PAUSED, error: null });
      await before.send({ type: 'PAUSE_LIVE_TRACKER', trackerId: RUNNING.id });
      await before.send({ type: 'PAUSE_LIVE_TRACKER', trackerId: RUNNING.id });
      const seenByTab = lastRevision(before.broadcasts, 'TRACKER_STATE_CHANGED');

      now += 60_000;
      const after = await startWorker();

      expect(lastRevision(after.broadcasts, 'TRACKER_STATE_CHANGED')).toBeGreaterThan(seenByTab);
      await expect(after.send({ type: 'GET_ACTIVE_TRACKER' })).resolves.toSatisfy(
        (response: { revision: number }) => response.revision > seenByTab
      );
    });

    it('sends auth revisions that open tabs still accept', async () => {
      const before = await startWorker();
      before.changeAuth('INITIAL_SESSION', SESSION);
      before.changeAuth('TOKEN_REFRESHED', SESSION);
      before.changeAuth('TOKEN_REFRESHED', SESSION);
      await vi.waitFor(() => expect(before.broadcasts.some(isType('AUTH_STATE_CHANGED'))).toBe(true));
      const seenByTab = lastRevision(before.broadcasts, 'AUTH_STATE_CHANGED');

      now += 60_000;
      const after = await startWorker();
      after.changeAuth('INITIAL_SESSION', SESSION);

      await vi.waitFor(() => expect(lastRevision(after.broadcasts, 'AUTH_STATE_CHANGED')).toBeGreaterThan(seenByTab));
    });

    it('tells open tabs about a timer that was stopped while the worker was down', async () => {
      activeRow = { data: null, error: null };

      const { broadcasts } = await startWorker();

      expect(broadcasts.filter(isType('TRACKER_STATE_CHANGED'))).toEqual([expect.objectContaining({ tracker: null })]);
    });

    it('does not repeat an unchanged empty state on later reads', async () => {
      activeRow = { data: null, error: null };
      const { broadcasts, send } = await startWorker();

      await send({ type: 'GET_ACTIVE_TRACKER' });

      expect(broadcasts.filter(isType('TRACKER_STATE_CHANGED'))).toHaveLength(1);
    });
  });

  describe('messages to tabs', () => {
    it('carry two flags and nothing about the timer or the user', async () => {
      const { send, tabMessages } = await startWorker();
      expect(tabMessages.at(-1)).toEqual({ type: 'BUTTON_STATE_CHANGED', state: { isSignedOut: false, isTracking: true } });

      rpc.mockResolvedValue({ data: RUNNING, error: null });
      await send({ type: 'DISCARD_LIVE_TRACKER', trackerId: RUNNING.id });

      expect(tabMessages.at(-1)).toEqual({ type: 'BUTTON_STATE_CHANGED', state: { isSignedOut: false, isTracking: false } });
      expect(tabMessages.every((message) => message.type === 'BUTTON_STATE_CHANGED')).toBe(true);
    });

    it('do not claim there is no timer before one was read', async () => {
      activeRow = { data: null, error: OFFLINE };
      const { send } = await startWorker();

      await expect(send({ type: 'GET_BUTTON_STATE' }, CONTENT_SCRIPT)).resolves.toMatchObject({
        state: { isSignedOut: false, isTracking: null }
      });
    });
  });

  describe('the clock offset', () => {
    const HOUR_BEHIND = 'Mon, 28 Dec 2026 09:00:00 GMT';

    it('comes from the last database response', async () => {
      const { send } = await startWorker();

      await respondWithDate('http://supabase.test/rest/v1/trackers', HOUR_BEHIND);

      await expect(send({ type: 'GET_ACTIVE_TRACKER' })).resolves.toMatchObject({ clockOffsetMs: -60 * 60_000 });
    });

    it('ignores auth responses, which may be cached', async () => {
      const { send } = await startWorker();

      await respondWithDate('http://supabase.test/auth/v1/.well-known/jwks.json', HOUR_BEHIND);

      await expect(send({ type: 'GET_ACTIVE_TRACKER' })).resolves.toMatchObject({ clockOffsetMs: 0 });
    });
  });

  describe('with a frozen tab that never answers', () => {
    it('still answers a timer button and updates the other tabs', async () => {
      const { send, tabMessages, freezeTabs } = await startWorker();
      rpc.mockResolvedValue({ data: RUNNING, error: null });
      freezeTabs();

      await expect(send({ type: 'DISCARD_LIVE_TRACKER', trackerId: RUNNING.id })).resolves.toMatchObject({ ok: true, tracker: null });

      expect(tabMessages.at(-1)).toMatchObject({ state: { isTracking: false } });
    });

    it('still answers a website logout', async () => {
      const { sendFromWebsite, freezeTabs } = await startWorker();
      auth.signOut.mockResolvedValue({ error: null });
      freezeTabs();

      await expect(sendFromWebsite({ type: 'CLEAR_SESSION' })).resolves.toMatchObject({ ok: true });
    });
  });

  it('refuses timer commands from a content script', async () => {
    const { send } = await startWorker();

    await expect(send({ type: 'DISCARD_LIVE_TRACKER', trackerId: RUNNING.id }, CONTENT_SCRIPT)).resolves.toMatchObject({ ok: false });

    expect(rpc).not.toHaveBeenCalled();
  });

  describe('when the network fails', () => {
    it('keeps the running timer when a mutation and the follow-up read both fail', async () => {
      const { broadcasts, send } = await startWorker();
      rpc.mockResolvedValue({ data: null, error: OFFLINE });
      activeRow = { data: null, error: OFFLINE };

      await expect(send({ type: 'PAUSE_LIVE_TRACKER', trackerId: RUNNING.id })).resolves.toMatchObject({ ok: false });

      expect(broadcasts.filter(isNoTimer)).toEqual([]);
    });

    it('still clears the timer when the server confirms it is gone', async () => {
      const { broadcasts, send } = await startWorker();
      rpc.mockResolvedValue({ data: null, error: { message: 'not active', hint: 'tracker_live.not_active' } });
      activeRow = { data: null, error: null };

      await expect(send({ type: 'PAUSE_LIVE_TRACKER', trackerId: RUNNING.id })).resolves.toMatchObject({ ok: false });

      expect(broadcasts.filter(isNoTimer)).toHaveLength(1);
    });

    it('keeps the running timer when the poll cannot refresh the session', async () => {
      const { broadcasts, poll } = await startWorker();
      session = { data: { session: null }, error: OFFLINE };

      await poll();

      expect(broadcasts.filter(isNoTimer)).toEqual([]);
    });

    it('keeps the running timer when the session cannot be refreshed right after a read', async () => {
      const { broadcasts, send } = await startWorker();
      // dropAgentSession and the tracker query see the session. the check after the query does not
      auth.getSession
        .mockResolvedValueOnce(session)
        .mockResolvedValueOnce(session)
        .mockResolvedValue({ data: { session: null }, error: OFFLINE });

      await expect(send({ type: 'GET_ACTIVE_TRACKER' })).resolves.toMatchObject({ ok: false });

      expect(broadcasts.filter(isNoTimer)).toEqual([]);
    });

    it('does not report a logout when the worker starts offline with an expired token', async () => {
      session = { data: { session: null }, error: OFFLINE };
      const { broadcasts, changeAuth } = await startWorker();

      // supabase-js reports a failed refresh as an initial session of null
      changeAuth('INITIAL_SESSION', null);
      await settle();

      expect(broadcasts).toEqual([]);
    });

    it('still reports a real logout', async () => {
      const { broadcasts, changeAuth } = await startWorker();
      session = { data: { session: null }, error: null };

      changeAuth('SIGNED_OUT', null);

      await vi.waitFor(() => expect(broadcasts.filter(isNoTimer)).toHaveLength(1));
      expect(broadcasts.find(isType('AUTH_STATE_CHANGED'))).toMatchObject({ state: { status: 'signed-out' } });
    });
  });
});

async function startWorker(): Promise<Worker> {
  const onMessage = vi.fn();
  const onMessageExternal = vi.fn();
  const onAlarm = vi.fn();
  let areTabsFrozen = false;
  const deliver = () => (areTabsFrozen ? new Promise<void>(() => {}) : Promise.resolve());
  const event = { addListener: vi.fn() };
  const broadcasts: Broadcast[] = [];
  const tabMessages: Broadcast[] = [];

  auth.onAuthStateChange.mockClear();
  vi.resetModules();
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'soft-bee',
      getURL: (path: string) => `${EXTENSION_ORIGIN}/${path}`,
      onInstalled: event,
      onStartup: event,
      onMessage: { addListener: onMessage },
      onMessageExternal: { addListener: onMessageExternal },
      sendMessage: vi.fn((message: Broadcast) => {
        broadcasts.push(message);
        // an open panel lives inside a tab and freezes with it
        return deliver();
      })
    },
    alarms: { onAlarm: { addListener: onAlarm }, create: vi.fn().mockResolvedValue(undefined) },
    storage: {
      local: {
        get: vi.fn().mockResolvedValue({}),
        remove: vi.fn().mockResolvedValue(undefined),
        setAccessLevel: vi.fn().mockResolvedValue(undefined)
      }
    },
    tabs: {
      query: vi.fn().mockResolvedValue([{ id: 1 }]),
      sendMessage: vi.fn((_tabId: number, message: Broadcast) => {
        tabMessages.push(message);
        return deliver();
      })
    }
  });

  await import('./index');
  await settle();

  const listener = onMessage.mock.calls[0][0] as MessageListener;
  const externalListener = onMessageExternal.mock.calls[0][0] as MessageListener;
  const handleAlarm = onAlarm.mock.calls[0][0] as (alarm: { name: string }) => void;

  return {
    broadcasts,
    tabMessages,
    send: (message, sender = POPUP) => new Promise((resolve) => listener(message, sender, resolve)),
    sendFromWebsite: (message) => new Promise((resolve) => externalListener(message, WEBSITE, resolve)),
    freezeTabs: () => {
      areTabsFrozen = true;
    },
    changeAuth: auth.onAuthStateChange.mock.calls[0][0] as Worker['changeAuth'],
    poll: async () => {
      handleAlarm({ name: 'soft-bee-poll-tracker' });
      await settle();
    }
  };
}

/** Sends a request through the fetch that the worker gave to supabase-js. */
async function respondWithDate(url: string, date: string): Promise<void> {
  const response = new Response('[]', { headers: { date } });
  Object.defineProperty(response, 'url', { value: url });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));

  const options = createClient.mock.calls.at(-1)?.[2] as { global: { fetch: typeof fetch } };
  await options.global.fetch(url);
}

function settle(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
}

function buildQuery(result: () => QueryResult) {
  const query = {
    select: () => query,
    eq: () => query,
    in: () => query,
    order: () => query,
    limit: () => query,
    maybeSingle: () => Promise.resolve(result())
  };

  return query;
}

function isType(type: string) {
  return (message: Broadcast) => message.type === type;
}

function isNoTimer(message: Broadcast): boolean {
  return message.type === 'TRACKER_STATE_CHANGED' && message.tracker === null;
}

function lastRevision(broadcasts: Broadcast[], type: string): number {
  return broadcasts.filter(isType(type)).at(-1)?.revision ?? -1;
}

function buildRow(overrides: Partial<TrackerRow>): TrackerRow {
  return {
    id: 'tracker-1',
    created_at: '2026-12-28T09:00:00Z',
    updated_at: '2026-12-28T09:00:00Z',
    date: '2026-12-28',
    description: null,
    duration_minutes: 0,
    invoice_id: null,
    is_live: true,
    live_duration_minutes: 0,
    live_status: 'start',
    status: 'new',
    start_live_date: '2026-12-28T09:00:00Z',
    project_id: 'project-1',
    user_id: 'user-1',
    transaction_id: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    ...overrides
  };
}

type MessageListener = (message: object, sender: object, sendResponse: (response: unknown) => void) => boolean;

interface Worker {
  // what the popup and the panel receive
  broadcasts: Broadcast[];
  tabMessages: Broadcast[];
  send: (message: object, sender?: object) => Promise<unknown>;
  sendFromWebsite: (message: object) => Promise<unknown>;
  // from now on no tab or panel answers a message
  freezeTabs: () => void;
  changeAuth: (event: string, session: SessionStub | null) => void;
  poll: () => Promise<void>;
}

interface Broadcast {
  type: string;
  revision: number;
  tracker?: object | null;
}

interface SessionStub {
  access_token: string;
  user: { id: string; email: string };
}

interface SessionResult {
  data: { session: SessionStub | null };
  error: { message: string } | null;
}

interface QueryResult {
  data: TrackerRow | null;
  error: { message: string } | null;
}
