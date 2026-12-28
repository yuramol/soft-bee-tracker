import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { startLiveTracker } from './trackers';

describe('startLiveTracker', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('sends the local day when it is still the day before in UTC+2', async () => {
    vi.stubEnv('TZ', 'Europe/Kyiv');
    vi.useFakeTimers();
    // 00:30 on 15 July in Kyiv (UTC+3), 23:30 on 14 July in UTC+2
    vi.setSystemTime(new Date('2026-07-14T21:30:00Z'));
    const rpc = vi.fn(() => Promise.resolve({ data: { id: 'tracker-1' }, error: null }));

    await startLiveTracker({ rpc } as unknown as SupabaseClient, { projectId: 'project-1', description: 'Work' });

    expect(rpc).toHaveBeenCalledWith('start_live_tracker', {
      target_project_id: 'project-1',
      target_description: 'Work',
      target_date: '2026-07-15'
    });
  });
});
