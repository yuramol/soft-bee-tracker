import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TrackerRow } from '../shared/tracker';

const { auth, from, rpc } = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChange: vi.fn()
  },
  from: vi.fn(),
  rpc: vi.fn()
}));

vi.mock('@supabase/supabase-js', () => ({ createClient: () => ({ auth, from, rpc }) }));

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
  const onAlarm = vi.fn();
  const event = { addListener: vi.fn() };
  const broadcasts: Broadcast[] = [];

  auth.onAuthStateChange.mockClear();
  vi.resetModules();
  vi.stubGlobal('chrome', {
    runtime: {
      onInstalled: event,
      onStartup: event,
      onMessage: { addListener: onMessage },
      onMessageExternal: event,
      sendMessage: vi.fn((message: Broadcast) => {
        broadcasts.push(message);
        return Promise.resolve();
      })
    },
    alarms: { onAlarm: { addListener: onAlarm }, create: vi.fn().mockResolvedValue(undefined) },
    storage: { local: { get: vi.fn().mockResolvedValue({}), remove: vi.fn().mockResolvedValue(undefined) } },
    tabs: { query: vi.fn().mockResolvedValue([]) }
  });

  await import('./index');
  await settle();

  const listener = onMessage.mock.calls[0][0] as MessageListener;
  const handleAlarm = onAlarm.mock.calls[0][0] as (alarm: { name: string }) => void;

  return {
    broadcasts,
    send: (message) => new Promise((resolve) => listener(message, {}, resolve)),
    changeAuth: auth.onAuthStateChange.mock.calls[0][0] as Worker['changeAuth'],
    poll: async () => {
      handleAlarm({ name: 'soft-bee-poll-tracker' });
      await settle();
    }
  };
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
  broadcasts: Broadcast[];
  send: (message: object) => Promise<unknown>;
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
