import type { Frame, Page } from '@playwright/test';

import { PANEL_PATH } from '../../extension/src/messaging/panel';
import content from '../../extension/src/ui/content.json';
import { expect } from './fixtures';

// HOST_ID in extension/src/messaging/bridge.ts, which only loads in a Vite build
export const HOST_ID = 'soft-bee-tracker-host';

/** Clicks the floating button as a user does. Its shadow root is closed, so locators can't find it either. */
export async function clickFloatingButton(page: Page): Promise<void> {
  const box = await page.locator(`#${HOST_ID}`).boundingBox();

  if (!box) {
    throw new Error('The floating button is not on the page');
  }

  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

export async function openPanel(page: Page): Promise<Frame> {
  await page.locator(`#${HOST_ID}`).waitFor();
  await clickFloatingButton(page);
  await expect.poll(() => findPanel(page)?.url()).toBeTruthy();

  const panel = findPanel(page);

  if (!panel) {
    throw new Error('The panel closed right after it opened');
  }

  await expect(panel.getByRole('region', { name: content.fab.region })).toBeVisible();

  return panel;
}

/**
 * Waits until the panel stops moving and accepts clicks. It resizes when the timer and the project
 * name arrive, and Playwright would click where a button was a moment earlier.
 */
export async function settlePanel(panel: Frame): Promise<void> {
  const strip = panel.getByRole('region', { name: content.fab.region });
  let previous = '';

  await expect(async () => {
    const current = JSON.stringify(await strip.boundingBox());
    const isSame = current === previous;
    previous = current;

    expect(isSame).toBe(true);
    expect(await strip.evaluate((element) => window.innerWidth === Math.ceil(element.getBoundingClientRect().width))).toBe(true);
  }).toPass({ intervals: [200], timeout: 10_000 });

  await waitForCover(panel, 'clear');
}

/**
 * Waits until an open dialog accepts clicks. Chrome can call it "not visible" for a moment after it
 * opens (SWITCH_GRACE_MS in use-cover-guard.ts), and Playwright clicks faster than any person.
 */
export async function settleDialog(panel: Frame): Promise<void> {
  await expect(panel.getByRole('dialog')).toBeVisible();
  await panel.waitForTimeout(400);
  await waitForCover(panel, 'clear');
}

/** useCoverGuard publishes on the panel's root element whether something covers the panel. */
export async function waitForCover(panel: Frame, status: 'clear' | 'covered'): Promise<void> {
  await expect(panel.locator('html')).toHaveAttribute('data-cover', status);
}

export function findPanel(page: Page): Frame | undefined {
  return page.frames().find((frame) => frame.url().endsWith(`/${PANEL_PATH}`));
}
