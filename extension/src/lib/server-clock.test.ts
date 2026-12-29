import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getLiveElapsedMinutes } from './live-tracker';
import { getServerNow, readClockOffsetMs, setClockOffsetMs } from './server-clock';

const SERVER_TIME = Date.parse('2026-12-28T10:00:00Z');
const HOUR_MS = 60 * 60_000;
const TIMER = { liveDurationMinutes: 0, liveStatus: 'start', startLiveDate: '2026-12-28T09:30:00Z' } as const;

describe('server clock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    setClockOffsetMs(0);
    vi.useRealTimers();
  });

  it.each([
    ['fast', HOUR_MS],
    ['slow', -HOUR_MS],
    ['right', 0]
  ])('measures the same elapsed time when the computer clock is %s', (_name, skewMs) => {
    vi.setSystemTime(SERVER_TIME + skewMs);

    setClockOffsetMs(readClockOffsetMs(new Date(SERVER_TIME).toUTCString(), Date.now()) ?? Number.NaN);

    expect(getLiveElapsedMinutes(TIMER, getServerNow())).toBe(30);
  });

  it('never runs ahead of the server, because the header drops milliseconds and arrives late', () => {
    const trueServerTime = SERVER_TIME + 900;
    const receivedAt = trueServerTime + 200;

    const offset = readClockOffsetMs(new Date(trueServerTime).toUTCString(), receivedAt);

    expect(offset).toBe(-1100);
  });

  it.each([null, '', 'not a date'])('reports no offset for the header %j', (header) => {
    expect(readClockOffsetMs(header, SERVER_TIME)).toBeNull();
  });
});
