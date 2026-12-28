import { describe, expect, it } from 'vitest';

import type { InternalExtensionRequest } from '../shared/types';
import { isRequestAllowed } from './request-sender';

const EXTENSION = { id: 'soft-bee', baseUrl: 'chrome-extension://soft-bee/' };
const ORIGIN = 'chrome-extension://soft-bee';
const POPUP = { id: 'soft-bee', origin: ORIGIN, url: `${ORIGIN}/src/popup/index.html` };
const PANEL = { id: 'soft-bee', origin: ORIGIN, url: `${ORIGIN}/src/panel/index.html` };
const CONTENT_SCRIPT = { id: 'soft-bee', origin: 'https://site.test', url: 'https://site.test/' };

const REQUESTS: InternalExtensionRequest[] = [
  { type: 'GET_AUTH_STATE' },
  { type: 'OPEN_LOGIN' },
  { type: 'GET_ACTIVE_TRACKER' },
  { type: 'GET_PROJECTS' },
  { type: 'START_LIVE_TRACKER', input: { projectId: 'project-1', description: null } },
  { type: 'PAUSE_LIVE_TRACKER', trackerId: 'timer-1' },
  { type: 'DISCARD_LIVE_TRACKER', trackerId: 'timer-1' }
];

describe('isRequestAllowed', () => {
  it.each(REQUESTS)('keeps $type for the popup and the panel', (request) => {
    expect(isRequestAllowed(request, POPUP, EXTENSION)).toBe(true);
    expect(isRequestAllowed(request, PANEL, EXTENSION)).toBe(true);
    expect(isRequestAllowed(request, CONTENT_SCRIPT, EXTENSION)).toBe(false);
  });

  it('lets a content script ask only for the button state', () => {
    expect(isRequestAllowed({ type: 'GET_BUTTON_STATE' }, CONTENT_SCRIPT, EXTENSION)).toBe(true);
  });

  it('accepts a logout from the popup only', () => {
    expect(isRequestAllowed({ type: 'CLEAR_SESSION' }, POPUP, EXTENSION)).toBe(true);
    expect(isRequestAllowed({ type: 'CLEAR_SESSION' }, PANEL, EXTENSION)).toBe(false);
    expect(isRequestAllowed({ type: 'CLEAR_SESSION' }, CONTENT_SCRIPT, EXTENSION)).toBe(false);
  });

  it('refuses a sender that is not fully this extension', () => {
    const request: InternalExtensionRequest = { type: 'GET_PROJECTS' };
    expect(isRequestAllowed(request, {}, EXTENSION)).toBe(false);
    expect(isRequestAllowed(request, { ...POPUP, id: 'other' }, EXTENSION)).toBe(false);
    expect(isRequestAllowed(request, { ...POPUP, origin: 'https://site.test' }, EXTENSION)).toBe(false);
    expect(isRequestAllowed(request, { ...POPUP, url: 'https://site.test/' }, EXTENSION)).toBe(false);
    expect(isRequestAllowed(request, { ...POPUP, origin: undefined }, EXTENSION)).toBe(false);
  });
});
