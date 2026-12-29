import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Tracker } from '../shared/tracker';
import type { ExtensionResponse, InternalExtensionRequest } from '../shared/types';
import { useTrackerController } from './use-tracker-controller';

const INPUT = { projectId: 'project-1', description: null };

const TRACKER: Tracker = {
  id: 'tracker-1',
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
  date: '2026-01-01',
  description: null,
  durationMinutes: 0,
  invoiceId: null,
  isLive: true,
  liveDurationMinutes: 0,
  liveStatus: 'start',
  status: 'new',
  startLiveDate: '2026-01-01T10:00:00.000Z',
  projectId: 'project-1',
  userId: 'user-1',
  transactionId: null,
  reviewedBy: null,
  reviewedAt: null,
  reviewNote: null
};

const sendMessage = vi.fn<(request: InternalExtensionRequest) => Promise<ExtensionResponse>>();

beforeEach(() => {
  vi.stubGlobal('chrome', { runtime: { sendMessage } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  sendMessage.mockReset();
});

describe('start', () => {
  it('sends one start request when the form is submitted twice', async () => {
    sendMessage.mockImplementation((request) => Promise.resolve(trackerResponse(request.type === 'START_LIVE_TRACKER' ? TRACKER : null)));
    const controller = renderController();

    const results = await Promise.all([controller.start(INPUT), controller.start(INPUT)]);

    expect(results).toEqual([true, false]);
    expect(sentTypes()).toEqual(['GET_ACTIVE_TRACKER', 'START_LIVE_TRACKER']);
  });

  it('sends no start request when a timer is already active', async () => {
    sendMessage.mockResolvedValue(trackerResponse(TRACKER));
    const controller = renderController();

    expect(await controller.start(INPUT)).toBe(false);
    expect(sentTypes()).toEqual(['GET_ACTIVE_TRACKER']);
  });

  it('can be tried again after a failed start', async () => {
    sendMessage
      .mockResolvedValueOnce(trackerResponse(null))
      .mockResolvedValueOnce({ ok: false, message: 'Failed.' })
      .mockResolvedValueOnce(trackerResponse(null))
      .mockResolvedValueOnce(trackerResponse(TRACKER));
    const controller = renderController();

    expect(await controller.start(INPUT)).toBe(false);
    expect(await controller.start(INPUT)).toBe(true);
  });
});

// The tests run without a DOM. One static render is enough to get the callbacks; state updates after it do nothing.
function renderController(): ReturnType<typeof useTrackerController> {
  const rendered: ReturnType<typeof useTrackerController>[] = [];

  function Probe() {
    rendered.push(useTrackerController(true));
    return null;
  }

  renderToStaticMarkup(createElement(Probe));
  return rendered[0];
}

function trackerResponse(tracker: Tracker | null): ExtensionResponse {
  return { ok: true, kind: 'tracker', tracker, revision: 1, clockOffsetMs: 0 };
}

function sentTypes(): string[] {
  return sendMessage.mock.calls.map(([request]) => request.type);
}
