import type { Page, Route } from '@playwright/test';

import type { Database } from '../../src/types';
import { buildSession } from '../extension/fake-backend';
import { APP_ORIGIN, HARNESS_FILE, SESSION_COOKIE } from './environment';

type TrackerRow = Database['public']['Tables']['trackers']['Row'];

const MINUTE_MS = 60_000;
const PROJECT = { id: '7b0f2c51-6f0e-4d57-9f0b-0d3c1f5b8a01', name: 'Honey Shop', status: 'active', links: [] };

/** Serves the harness page and the few Supabase endpoints the widget calls, from one in-memory timer. */
export async function openWidget(page: Page, initialTimer: TimerState): Promise<FakeApi> {
  let timer: TrackerRow | null = buildTimerRow(initialTimer);
  let isFailing = false;
  const finishedMinutes: number[] = [];

  function finishTimer(route: Route) {
    const input = route.request().postDataJSON() as FinishInput;

    if (!timer || timer.id !== input.target_tracker_id) {
      return sendError(route, 'tracker_live.not_active');
    }

    // same rule as public.finish_live_tracker: shorter is allowed, longer is not
    if (input.target_duration_minutes > Math.max(1, getElapsedMinutes(timer))) {
      return sendError(route, 'tracker_live.duration_exceeds_elapsed');
    }

    const finished = { ...timer, live_status: 'finish', start_live_date: null, duration_minutes: input.target_duration_minutes };
    timer = null;
    finishedMinutes.push(input.target_duration_minutes);

    return route.fulfill({ json: finished });
  }

  await page.route('**/*', (route) => {
    const { origin, pathname } = new URL(route.request().url());

    if (origin !== APP_ORIGIN) {
      return route.abort();
    }

    switch (pathname) {
      case '/':
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html><title>Timer</title><div id="root"></div><script src="/harness.js"></script>'
        });
      case '/harness.js':
        return route.fulfill({ contentType: 'text/javascript', path: HARNESS_FILE });
      case '/auth/v1/user':
        return route.fulfill({ json: buildSession().user });
      case '/rest/v1/projects':
        return route.fulfill({ json: [PROJECT] });
      case '/rest/v1/trackers':
        return isFailing ? route.fulfill({ status: 500, json: { message: 'Database unavailable' } }) : sendTimer(route, timer);
      case '/rest/v1/rpc/finish_live_tracker':
        return finishTimer(route);
      default:
        return route.fulfill({ status: 404, json: { message: `The fake API has no ${pathname}` } });
    }
  });

  await page.context().addCookies([
    {
      name: SESSION_COOKIE,
      value: `base64-${Buffer.from(JSON.stringify(buildSession())).toString('base64url')}`,
      url: APP_ORIGIN
    }
  ]);
  await page.goto(APP_ORIGIN);

  return {
    finishedMinutes,
    setTimer: (next) => {
      timer = next ? buildTimerRow(next) : null;
    },
    setFailing: (next) => {
      isFailing = next;
    }
  };
}

function buildTimerRow({ id = 'timer-1', bankedMinutes = 0, runningForMinutes }: TimerState): TrackerRow {
  const now = new Date();
  const timestamp = now.toISOString();
  const localDate = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  const isRunning = runningForMinutes !== undefined;

  return {
    id,
    created_at: timestamp,
    updated_at: timestamp,
    date: localDate,
    description: null,
    duration_minutes: 0,
    invoice_id: null,
    is_live: true,
    live_duration_minutes: bankedMinutes,
    live_status: isRunning ? 'start' : 'pause',
    status: 'new',
    start_live_date: isRunning ? new Date(now.getTime() - runningForMinutes * MINUTE_MS).toISOString() : null,
    project_id: PROJECT.id,
    user_id: 'user-1',
    transaction_id: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null
  };
}

function getElapsedMinutes(timer: TrackerRow): number {
  const runMs = timer.start_live_date ? Date.now() - Date.parse(timer.start_live_date) : 0;

  return Math.round(timer.live_duration_minutes + runMs / MINUTE_MS);
}

function sendTimer(route: Route, timer: TrackerRow | null) {
  const wantsSingleRow = route.request().headers().accept?.includes('application/vnd.pgrst.object+json');

  if (!wantsSingleRow) {
    return route.fulfill({ json: timer ? [timer] : [] });
  }

  return timer
    ? route.fulfill({ json: timer })
    : route.fulfill({ status: 406, json: { code: 'PGRST116', message: 'Not a single row', details: 'The result contains 0 rows' } });
}

function sendError(route: Route, hint: string) {
  return route.fulfill({ status: 400, json: { code: '23514', message: hint, details: null, hint } });
}

export interface FakeApi {
  /** The duration of every entry the server accepted. */
  finishedMinutes: number[];
  /** Replaces the timer, as if changed in the extension. Null means it was stopped there. */
  setTimer: (timer: TimerState | null) => void;
  /** Makes every read of the timer fail. */
  setFailing: (isFailing: boolean) => void;
}

interface TimerState {
  id?: string;
  bankedMinutes?: number;
  /** How long ago the current run started. Leave out for a paused timer. */
  runningForMinutes?: number;
}

interface FinishInput {
  target_tracker_id: string;
  target_duration_minutes: number;
}
