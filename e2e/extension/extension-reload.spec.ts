import type { BrowserContext, CDPSession, Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { clickFloatingButton, findPanel, HOST_ID, openPanel, settlePanel } from './floating-button';

// An update reloads the extension, but open pages keep the old content script until they reload.

test('the button asks for a page reload after the extension reloads', async ({ context, page }) => {
  const { session, errors } = await openSite(page);
  await reloadExtension(context);

  await clickFloatingButton(page);
  await expect.poll(() => readsDisconnected(session)).toBe(true);
  expect(findPanel(page)).toBeUndefined();

  await clickFloatingButton(page);
  await expect.poll(() => readsDisconnected(session)).toBe(false);
  await expectButton(page);
  expect(errors).toEqual([]);
});

test('an open panel is replaced after the extension reloads', async ({ context, page }) => {
  const { session, errors } = await openSite(page);
  await openPanel(page);
  await reloadExtension(context);

  await expect.poll(() => readsDisconnected(session)).toBe(true);
  expect(findPanel(page)).toBeUndefined();

  await page.keyboard.press('Escape');
  await expect.poll(() => readsDisconnected(session)).toBe(false);
  await expectButton(page);
  expect(errors).toEqual([]);
});

test('an open dialog stops covering the page after the extension reloads', async ({ backend, context, page }) => {
  backend.startTimer('Project');
  const { session, errors } = await openSite(page);
  const panel = await openPanel(page);
  await settlePanel(panel);
  await panel.getByRole('button', { name: content.liveWidget.stopAndSave }).click();
  await expect(panel.getByRole('dialog')).toBeVisible();
  expect(await isCovered(page)).toBe(true);
  await reloadExtension(context);

  await expect.poll(() => readsDisconnected(session)).toBe(true);
  expect(await isCovered(page)).toBe(false);
  expect(errors).toEqual([]);
});

test('the button comes back when a site removes it after the extension reloads', async ({ context, page }) => {
  const { errors } = await openSite(page);
  await openPanel(page);
  await reloadExtension(context);

  await page.evaluate((hostId) => document.getElementById(hostId)?.remove(), HOST_ID);
  await page.locator(`#${HOST_ID}`).waitFor();
  await expectButton(page);
  expect(errors).toEqual([]);
});

/** Collects uncaught errors from every script on the page, content scripts included. */
async function openSite(page: Page) {
  const session = await page.context().newCDPSession(page);
  const errors: string[] = [];

  session.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
    errors.push(exceptionDetails.exception?.description ?? exceptionDetails.text);
  });

  await session.send('Runtime.enable');
  await page.goto(SITE_ORIGIN);
  await page.locator(`#${HOST_ID}`).waitFor();

  return { session, errors };
}

async function reloadExtension(context: BrowserContext): Promise<void> {
  const [worker] = context.serviceWorkers();
  const closed = worker.waitForEvent('close');
  // Delayed, so the evaluate call can still return.
  await worker.evaluate('void setTimeout(() => chrome.runtime.reload(), 50)');
  await closed;
}

/** The button's shadow root is closed to locators, but not to the debugger. */
async function readsDisconnected(session: CDPSession): Promise<boolean> {
  const { root } = await session.send('DOM.getDocument', { depth: -1, pierce: true });
  return JSON.stringify(root).includes(content.fab.disconnected);
}

async function isCovered(page: Page): Promise<boolean> {
  return page.evaluate((hostId) => document.elementFromPoint(10, 10)?.id === hostId, HOST_ID);
}

async function expectButton(page: Page): Promise<void> {
  await expect.poll(() => page.locator(`#${HOST_ID}`).boundingBox()).toMatchObject({ width: 52, height: 52 });
}
