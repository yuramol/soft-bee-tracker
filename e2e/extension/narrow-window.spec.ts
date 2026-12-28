import type { Frame } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { HOST_ID, openPanel, settlePanel } from './floating-button';

const LONG_PROJECT = 'A very long project name that nobody would ever want to read in full';

for (const width of [320, 420, 600]) {
  test(`the panel fits a ${width}px window`, async ({ backend, context, page }) => {
    backend.startTimer(LONG_PROJECT);
    await page.setViewportSize({ width, height: 400 });
    await page.goto(SITE_ORIGIN);
    const panel = await openPanel(page);
    await expect(panel.getByText(LONG_PROJECT, { exact: true })).toBeVisible();

    await expectStripInside(panel, width);

    // The middle of the top edge leaves the least room on both sides.
    const [worker] = context.serviceWorkers();
    const offset = Math.round(width / 2 - 26);
    await worker.evaluate(`chrome.storage.sync.set({ 'soft-bee-fab-position': { edge: 'top', offset: ${offset} } })`);
    await expect.poll(async () => (await page.locator(`#${HOST_ID}`).boundingBox())?.y).toBe(16);
    await expectStripInside(panel, width);

    await settlePanel(panel);
    await panel.getByRole('button', { name: content.liveWidget.stopAndSave }).click();
    const dialog = await panel.getByRole('dialog').boundingBox();
    expect(dialog?.x).toBeGreaterThanOrEqual(24);
    expect((dialog?.x ?? 0) + (dialog?.width ?? 0)).toBeLessThanOrEqual(width - 24);
  });
}

async function expectStripInside(panel: Frame, width: number) {
  const strip = panel.getByRole('region', { name: content.fab.region });
  const discard = panel.getByRole('button', { name: content.liveWidget.discardLabel });

  await expect(async () => {
    // Frame boxes are relative to the main page.
    const box = await strip.boundingBox();
    const button = await discard.boundingBox();
    const start = box?.x ?? -1;
    const end = start + (box?.width ?? 0);

    expect(start).toBeGreaterThanOrEqual(15);
    expect(end).toBeLessThanOrEqual(width - 15);
    expect((button?.x ?? 0) + (button?.width ?? width)).toBeLessThanOrEqual(end);
  }).toPass({ timeout: 5000 });
}
