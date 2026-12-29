import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Tracker } from '@/lib/api/trackers';
import { liveTrackerToFormValues } from '@/lib/schemas/tracker-form.schema';

const SUPABASE_URL = 'http://supabase.test';
const SERVER_TIME = Date.parse('2026-12-28T10:00:00Z');
const HOUR_MS = 60 * 60_000;
// started 30 minutes ago by the server's clock
const TIMER = {
  projectId: 'project-1',
  date: '2026-12-28',
  description: null,
  liveDurationMinutes: 0,
  liveStatus: 'start',
  startLiveDate: '2026-12-28T09:30:00Z'
} as Tracker;

describe('server clock', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'anon');
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it.each([
    ['fast', HOUR_MS],
    ['slow', -HOUR_MS],
    ['right', 0]
  ])('prefills the duration the server will accept when the computer clock is %s', async (_name, skewMs) => {
    vi.setSystemTime(SERVER_TIME + skewMs);
    stubResponse(`${SUPABASE_URL}/rest/v1/trackers`, new Date(SERVER_TIME).toUTCString());
    const { createBrowserClient } = await import('@/lib/supabase/client');
    const { getServerNow } = await import('./server-clock');

    const { error } = await createBrowserClient().from('trackers').select('id');

    expect(error).toBeNull();
    expect(liveTrackerToFormValues(TIMER, getServerNow()).durationMinutes).toBe(30);
  });

  it.each([
    ['an auth response, which may be cached', '/auth/v1/user', new Date(SERVER_TIME).toUTCString()],
    ['a response without a date', '/rest/v1/trackers', null],
    ['a date it cannot read', '/rest/v1/trackers', 'not a date']
  ])('keeps the computer clock after %s', async (_name, path, date) => {
    vi.setSystemTime(SERVER_TIME + HOUR_MS);
    stubResponse(`${SUPABASE_URL}${path}`, date);
    const { fetchAndReadClock, getServerNow } = await import('./server-clock');

    await fetchAndReadClock(`${SUPABASE_URL}${path}`);

    expect(getServerNow().getTime()).toBe(SERVER_TIME + HOUR_MS);
  });

  it('reports a correction once, and not the small error of every measurement', async () => {
    vi.setSystemTime(SERVER_TIME + HOUR_MS);
    const url = `${SUPABASE_URL}/rest/v1/trackers`;
    const { fetchAndReadClock, getServerNow, onServerClockCorrected } = await import('./server-clock');
    const seenTimes: number[] = [];
    const unsubscribe = onServerClockCorrected(() => seenTimes.push(getServerNow().getTime()));

    stubResponse(url, new Date(SERVER_TIME).toUTCString());
    await fetchAndReadClock(url);
    stubResponse(url, new Date(SERVER_TIME - 1000).toUTCString());
    await fetchAndReadClock(url);

    expect(seenTimes).toEqual([SERVER_TIME]);

    unsubscribe();
    stubResponse(url, new Date(SERVER_TIME + HOUR_MS).toUTCString());
    await fetchAndReadClock(url);

    expect(seenTimes).toHaveLength(1);
  });
});

function stubResponse(url: string, date: string | null): void {
  const response = Response.json([], { headers: date ? { date } : {} });
  Object.defineProperty(response, 'url', { value: url });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
}
