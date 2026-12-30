import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { TrackerRow } from '../../extension/src/shared/tracker';

export const TIMER_READ_ERROR = 'The timer could not be read';

const USER = { id: 'user-1', email: 'ada@example.test', first_name: 'Ada', last_name: 'Lovelace' };

/**
 * The few Supabase endpoints the extension calls. Like the live tracker RPCs, a write is
 * applied only when its id is the active timer; otherwise it fails with tracker_live.not_active.
 */
export async function startFakeBackend(): Promise<FakeBackend> {
  const projects: ProjectRow[] = [];
  const mutations: TrackerMutation[] = [];
  let activeTimer: TrackerRow | null = null;
  let clockSkewMs = 0;
  let areTimerReadsFailing = false;
  let responseDelayMs = 0;
  let startedTimers = 0;

  function startTimer(projectName: string): string {
    const sequence = projects.length + 1;
    const now = new Date(Date.now() + clockSkewMs);
    const project: ProjectRow = { id: `project-${sequence}`, name: projectName, status: 'active' };

    projects.push(project);
    activeTimer = buildTimer(`timer-${sequence}`, project.id, now);

    return activeTimer.id;
  }

  function setTimerStatus(status: 'pause' | 'start') {
    if (!activeTimer) {
      throw new Error('There is no active timer');
    }

    const timestamp = new Date(Date.now() + clockSkewMs).toISOString();
    activeTimer = {
      ...activeTimer,
      live_status: status,
      start_live_date: status === 'start' ? timestamp : null,
      updated_at: timestamp
    };
  }

  async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const { pathname } = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('date', new Date(Date.now() + clockSkewMs).toUTCString());

    switch (pathname) {
      case '/':
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><title>Any site</title><h1>Any site</h1>');
        return;
      // Sites with the strictest embedding rules. The panel has to open there too.
      case '/strict':
        response.setHeader('content-type', 'text/html');
        response.setHeader('content-security-policy', "default-src 'none'");
        response.setHeader('cross-origin-opener-policy', 'same-origin');
        response.setHeader('cross-origin-embedder-policy', 'require-corp');
        response.end('<!doctype html><title>Strict site</title><h1>Strict site</h1>');
        return;
      case '/auth/v1/user':
        sendJson(response, 200, buildAuthUser());
        return;
      case '/rest/v1/users':
        sendRows(request, response, [USER]);
        return;
      case '/rest/v1/projects':
        sendRows(request, response, projects);
        return;
      case '/rest/v1/trackers':
        if (areTimerReadsFailing) {
          sendJson(response, 500, { message: TIMER_READ_ERROR });
          return;
        }

        sendRows(request, response, activeTimer ? [activeTimer] : []);
        return;
      case '/rest/v1/rpc/start_live_tracker': {
        const input = JSON.parse(await readBody(request)) as StartTrackerRpcInput;

        if (activeTimer) {
          sendJson(response, 400, {
            code: '23505',
            message: 'another timer is already active',
            details: null,
            hint: 'tracker_live.already_active'
          });
          return;
        }

        startedTimers += 1;
        activeTimer = buildTimer(`started-timer-${startedTimers}`, input.target_project_id, new Date(Date.now() + clockSkewMs));
        sendJson(response, 200, activeTimer);
        return;
      }
      case '/rest/v1/rpc/finish_live_tracker':
      case '/rest/v1/rpc/discard_live_tracker': {
        const input = JSON.parse(await readBody(request)) as LiveTrackerRpcInput;
        const timer = activeTimer;

        mutations.push({
          action: pathname.endsWith('finish_live_tracker') ? 'finish' : 'discard',
          timerId: input.target_tracker_id,
          description: input.target_description ?? null,
          durationMinutes: input.target_duration_minutes ?? null
        });

        if (timer?.id !== input.target_tracker_id) {
          sendJson(response, 400, {
            code: 'P0002',
            message: 'this timer is no longer active',
            details: null,
            hint: 'tracker_live.not_active'
          });
          return;
        }

        activeTimer = null;
        sendJson(response, 200, { ...timer, live_status: 'finish', start_live_date: null });
        return;
      }
      case '/rest/v1/rpc/pause_live_tracker':
      case '/rest/v1/rpc/resume_live_tracker': {
        const input = JSON.parse(await readBody(request)) as LiveTrackerRpcInput;
        const action = pathname.endsWith('pause_live_tracker') ? 'pause' : 'resume';

        mutations.push({ action, timerId: input.target_tracker_id, description: null, durationMinutes: null });

        if (activeTimer?.id !== input.target_tracker_id) {
          sendJson(response, 400, {
            code: 'P0002',
            message: 'this timer is no longer active',
            details: null,
            hint: 'tracker_live.not_active'
          });
          return;
        }

        if (activeTimer.live_status !== (action === 'pause' ? 'start' : 'pause')) {
          sendJson(response, 400, {
            code: '23514',
            message: action === 'pause' ? 'this timer is not running' : 'this timer is not paused',
            details: null,
            hint: action === 'pause' ? 'tracker_live.not_running' : 'tracker_live.not_paused'
          });
          return;
        }

        setTimerStatus(action === 'pause' ? 'pause' : 'start');
        sendJson(response, 200, activeTimer);
        return;
      }
      default:
        sendJson(response, 404, { message: `The fake backend has no ${request.method} ${pathname}` });
    }
  }

  const server = createServer((request, response) => {
    void respond(request, response);
  });

  async function respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (responseDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, responseDelayMs));
    }

    try {
      await handleRequest(request, response);
    } catch (error) {
      sendJson(response, 500, { message: error instanceof Error ? error.message : 'The fake backend failed' });
    }
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  return {
    port: (server.address() as AddressInfo).port,
    mutations,
    startTimer,
    setClockSkew: (skewMs) => {
      clockSkewMs = skewMs;
    },
    setTimerReadsFailing: (isFailing) => {
      areTimerReadsFailing = isFailing;
    },
    setResponseDelay: (delayMs) => {
      responseDelayMs = delayMs;
    },
    endTimer: () => {
      activeTimer = null;
    },
    setTimerStatus,
    getActiveTimerId: () => activeTimer?.id ?? null,
    getActiveTimerStatus: () => activeTimer?.live_status ?? null,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      })
  };
}

/** A stored session as supabase-js writes it. The token is unsigned: only the fake backend accepts it. */
export function buildSession() {
  const expiresAt = Math.floor(Date.now() / 1000) + 24 * 60 * 60;
  const claims = { sub: USER.id, email: USER.email, role: 'authenticated', aud: 'authenticated', exp: expiresAt };

  return {
    access_token: [{ alg: 'HS256', typ: 'JWT' }, claims, 'signature']
      .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
      .join('.'),
    refresh_token: 'e2e-refresh-token',
    token_type: 'bearer',
    expires_in: 24 * 60 * 60,
    expires_at: expiresAt,
    user: buildAuthUser()
  };
}

function buildAuthUser() {
  return {
    id: USER.id,
    email: USER.email,
    aud: 'authenticated',
    role: 'authenticated',
    app_metadata: {},
    user_metadata: {},
    created_at: '2026-01-01T00:00:00.000Z'
  };
}

function buildTimer(id: string, projectId: string, now: Date): TrackerRow {
  const timestamp = now.toISOString();
  const localDate = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');

  return {
    id,
    created_at: timestamp,
    updated_at: timestamp,
    date: localDate,
    description: null,
    duration_minutes: 0,
    invoice_id: null,
    is_live: true,
    live_duration_minutes: 30,
    live_status: 'start',
    status: 'new',
    start_live_date: timestamp,
    project_id: projectId,
    user_id: USER.id,
    transaction_id: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null
  };
}

function sendRows(request: IncomingMessage, response: ServerResponse, rows: object[]) {
  const wantsSingleRow = request.headers.accept?.includes('application/vnd.pgrst.object+json');

  if (!wantsSingleRow) {
    sendJson(response, 200, rows);
    return;
  }

  if (rows.length === 1) {
    sendJson(response, 200, rows[0]);
    return;
  }

  sendJson(response, 406, {
    code: 'PGRST116',
    message: 'Not a single row',
    details: `The result contains ${rows.length} rows`,
    hint: null
  });
}

function sendJson(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }

  return Buffer.concat(chunks).toString('utf8');
}

export interface FakeBackend {
  port: number;
  /** Every timer change the extension sent, in order. */
  mutations: TrackerMutation[];
  /** Starts a timer on a new project, replacing the active one, as if done on the website. Returns its id. */
  startTimer: (projectName: string) => string;
  /** Moves the server clock away from the browser's. Negative means the user's clock runs fast. */
  setClockSkew: (skewMs: number) => void;
  /** Makes every timer read fail with TIMER_READ_ERROR, as when the network is down. */
  setTimerReadsFailing: (isFailing: boolean) => void;
  /** Makes every answer wait, as on a slow connection. */
  setResponseDelay: (delayMs: number) => void;
  /** Ends the active timer, as if done on the website. */
  endTimer: () => void;
  /** Pauses or resumes the active timer, as if done on the website. */
  setTimerStatus: (status: 'pause' | 'start') => void;
  getActiveTimerId: () => string | null;
  getActiveTimerStatus: () => TrackerRow['live_status'];
  close: () => Promise<void>;
}

interface TrackerMutation {
  action: 'discard' | 'finish' | 'pause' | 'resume';
  timerId: string;
  description: string | null;
  durationMinutes: number | null;
}

interface StartTrackerRpcInput {
  target_project_id: string;
}

interface LiveTrackerRpcInput {
  target_tracker_id: string;
  target_description?: string | null;
  target_duration_minutes?: number;
}

interface ProjectRow {
  id: string;
  name: string;
  status: 'active' | 'archived';
}
