import type { BrowserContext, Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { HOST_ID, openPanel, settlePanel } from './floating-button';

const PROJECT_NAME = 'A project with a fairly long name';
// Longer than LOADING_REVEAL_MS in extension/src/panel/panel.tsx, so the loading text has to show.
const SLOW_RESPONSE_MS = 1000;

for (const { edge, slideName } of [
  { edge: 'right', slideName: 'slide-in' },
  { edge: 'left', slideName: 'slide-in-start' }
]) {
  test(`the panel slides in once and at its final size, button on the ${edge}`, async ({ backend, context, page }) => {
    backend.startTimer(PROJECT_NAME);
    await openSiteWithButtonOn(edge, context, page);
    const recording = await recordPanel(context, page);

    const panel = await openPanel(page);
    await settlePanel(panel);

    await expect(panel.getByText(PROJECT_NAME)).toBeVisible();
    expect(recording.slides).toEqual([{ name: slideName, duration: 180 }]);
    expect(recording.widths).toHaveLength(1);
  });
}

test('a slow connection shows one loading text, then the timer', async ({ backend, context, page }) => {
  backend.startTimer(PROJECT_NAME);
  await openSiteWithButtonOn('right', context, page);
  const recording = await recordPanel(context, page);
  backend.setResponseDelay(SLOW_RESPONSE_MS);

  const panel = await openPanel(page);
  await expect.poll(() => recording.widths.length).toBe(1);
  await expect(panel.getByText(content.fab.loadingTracker)).toBeVisible();

  await expect(panel.getByText(PROJECT_NAME)).toBeVisible();
  await settlePanel(panel);
  expect(recording.slides).toHaveLength(1);
  expect(recording.widths).toHaveLength(2);
});

async function openSiteWithButtonOn(edge: string, context: BrowserContext, page: Page): Promise<void> {
  const [worker] = context.serviceWorkers();
  // A string, because the root tsconfig has no `chrome` types.
  await worker.evaluate(`chrome.storage.sync.set({ 'soft-bee-fab-position': { edge: '${edge}', offset: 300 } })`);
  await page.goto(SITE_ORIGIN);

  // The button moves to its saved place a moment after it appears.
  await expect
    .poll(async () => {
      const box = await page.locator(`#${HOST_ID}`).boundingBox();
      return box ? (box.x < 100 ? 'left' : 'right') : null;
    })
    .toBe(edge);
}

/** Records every width and slide-in of the panel's iframe. It sits in a closed shadow root, which only DevTools can see into. */
async function recordPanel(context: BrowserContext, page: Page): Promise<PanelRecording> {
  const recording: PanelRecording = { widths: [], slides: [] };
  const devTools = await context.newCDPSession(page);

  devTools.on('Animation.animationStarted', ({ animation }) => {
    if (animation.name.startsWith('slide-in')) {
      recording.slides.push({ name: animation.name, duration: animation.source?.duration ?? 0 });
    }
  });
  // React sets styles through the CSSOM, which DevTools reports without the new value.
  devTools.on('DOM.inlineStyleInvalidated', ({ nodeIds }) => {
    for (const nodeId of nodeIds) {
      void recordWidth(nodeId);
    }
  });

  async function recordWidth(nodeId: number): Promise<void> {
    const { attributes } = await devTools.send('DOM.getAttributes', { nodeId });
    const isPanel = attributes.includes('panel-frame');
    const width = isPanel ? /(?:^|[ ;])width: (\d+)px/.exec(attributes[attributes.indexOf('style') + 1])?.[1] : undefined;

    if (width && width !== recording.widths.at(-1)) {
      recording.widths.push(width);
    }
  }

  await devTools.send('Animation.enable');
  await devTools.send('DOM.enable');
  // DevTools reports changes only below nodes it has already read.
  await devTools.send('DOM.getDocument', { depth: -1, pierce: true });

  return recording;
}

interface PanelRecording {
  widths: string[];
  slides: { name: string; duration: number }[];
}
