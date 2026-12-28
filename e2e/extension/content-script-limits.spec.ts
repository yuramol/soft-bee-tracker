import type { Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { HOST_ID, openPanel } from './floating-button';

const PROJECT = 'Secret project';

// These tests run code as the content script itself: what a website could do after taking over its tab process.

test('a content script cannot read the session storage', async ({ page }) => {
  const run = await openContentScript(page);

  expect(await run(`chrome.storage.local.get(null).then((items) => Object.keys(items), () => 'refused')`)).toBe('refused');
});

test('a content script gets the button state and nothing else', async ({ backend, page }) => {
  const timerId = backend.startTimer(PROJECT);
  const run = await openContentScript(page);
  const request = (message: object) => run(`chrome.runtime.sendMessage(${JSON.stringify(message)})`);

  expect(await request({ type: 'GET_BUTTON_STATE' })).toEqual({
    ok: true,
    kind: 'button',
    state: { isSignedOut: false, isTracking: true }
  });

  for (const type of ['GET_AUTH_STATE', 'GET_ACTIVE_TRACKER', 'GET_PROJECTS', 'CLEAR_SESSION']) {
    expect(await request({ type }), type).toMatchObject({ ok: false });
  }

  expect(await request({ type: 'DISCARD_LIVE_TRACKER', trackerId: timerId })).toMatchObject({ ok: false });
  expect(backend.mutations).toEqual([]);

  // The refused logout left the session alone.
  expect(await request({ type: 'GET_BUTTON_STATE' })).toMatchObject({ state: { isSignedOut: false } });
});

test('a change in the popup reaches the panel in full and the tab as flags', async ({ backend, context, page, popupUrl }) => {
  backend.startTimer(PROJECT);
  const run = await openContentScript(page);
  await run(`void (globalThis.seen = [], chrome.runtime.onMessage.addListener((message) => void globalThis.seen.push(message)))`);
  const panel = await openPanel(page);
  await expect(panel.getByText(PROJECT, { exact: true })).toBeVisible();

  const popup = await context.newPage();
  await popup.goto(popupUrl);
  await popup.getByRole('button', { name: content.liveWidget.discardLabel }).click();
  await popup.getByRole('dialog').getByRole('button', { name: content.popup.reset }).click();

  await expect(panel.getByText(content.fab.notTracking)).toBeVisible();
  await expect
    .poll(() => run('globalThis.seen.at(-1)'))
    .toEqual({ type: 'BUTTON_STATE_CHANGED', state: { isSignedOut: false, isTracking: false } });
  expect(await run(`globalThis.seen.every((message) => message.type === 'BUTTON_STATE_CHANGED')`)).toBe(true);
});

test('the popup can still log out', async ({ page, popupUrl }) => {
  await page.goto(popupUrl);
  await page.getByRole('button', { name: content.popup.logout }).click();
  await expect(page.getByRole('button', { name: content.popup.login })).toBeVisible();
});

test('the button reads its position from the synced settings', async ({ context, page }) => {
  const [worker] = context.serviceWorkers();
  await worker.evaluate(`chrome.storage.sync.set({ 'soft-bee-fab-position': { edge: 'left', offset: 200 } })`);
  await page.goto(SITE_ORIGIN);

  await expect.poll(async () => (await page.locator(`#${HOST_ID}`).boundingBox())?.x).toBe(16);
});

/** Opens a site and returns a function that evaluates code in the content script's own world. */
async function openContentScript(page: Page) {
  const session = await page.context().newCDPSession(page);
  const contextIds: number[] = [];

  session.on('Runtime.executionContextCreated', ({ context }) => {
    if (context.origin.startsWith('chrome-extension://')) {
      contextIds.push(context.id);
    }
  });

  await page.goto(SITE_ORIGIN);
  await page.locator(`#${HOST_ID}`).waitFor();
  await session.send('Runtime.enable');
  await expect.poll(() => contextIds.length).toBeGreaterThan(0);

  return async (expression: string) => {
    const { result, exceptionDetails } = await session.send('Runtime.evaluate', {
      expression,
      contextId: contextIds[contextIds.length - 1],
      awaitPromise: true,
      returnByValue: true
    });

    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }

    return result.value;
  };
}
