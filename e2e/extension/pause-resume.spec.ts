import type { Frame, Locator, Page } from '@playwright/test';

import { extensionMessages } from '../../extension/src/shared/messages';
import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { openPanel, settlePanel } from './floating-button';

const { pause: PAUSE, resume: RESUME } = content.liveWidget;

const SURFACES: Surface[] = [
  { name: 'floating button', open: openFloatingButton },
  { name: 'popup', open: openPopup }
];

const CASES: StaleCase[] = [
  { action: 'pause', shownStatus: 'start', actualStatus: 'pause', label: PAUSE, nextLabel: RESUME, message: extensionMessages.cannotPause },
  {
    action: 'resume',
    shownStatus: 'pause',
    actualStatus: 'start',
    label: RESUME,
    nextLabel: PAUSE,
    message: extensionMessages.cannotResume
  }
];

for (const surface of SURFACES) {
  test(`${surface.name}: pauses and resumes the timer`, async ({ backend, page, popupUrl }) => {
    const timerId = backend.startTimer('First project');
    const view = await surface.open(page, popupUrl);

    await clickWhenSettled(view, PAUSE);
    await expect(getButton(view, RESUME)).toBeEnabled();
    expect(backend.getActiveTimerStatus()).toBe('pause');

    await clickWhenSettled(view, RESUME);
    await expect(getButton(view, PAUSE)).toBeEnabled();
    expect(backend.getActiveTimerStatus()).toBe('start');
    expect(backend.mutations).toEqual([
      expect.objectContaining({ action: 'pause', timerId }),
      expect.objectContaining({ action: 'resume', timerId })
    ]);
  });

  test(`${surface.name}: never pauses a timer that replaced the one shown`, async ({ backend, page, popupUrl }) => {
    const firstTimerId = backend.startTimer('First project');
    const view = await surface.open(page, popupUrl);
    await settle(view, PAUSE);

    backend.startTimer('Second project');
    await getButton(view, PAUSE).click();

    await expect(view.getByText(extensionMessages.trackerNotActive)).toBeVisible();
    expect(backend.mutations).toEqual([expect.objectContaining({ action: 'pause', timerId: firstTimerId })]);
    expect(backend.getActiveTimerStatus()).toBe('start');
  });

  for (const { action, shownStatus, actualStatus, label, nextLabel, message } of CASES) {
    test(`${surface.name}: ${action} never does the opposite when the website got there first`, async ({ backend, page, popupUrl }) => {
      const timerId = backend.startTimer('First project');
      backend.setTimerStatus(shownStatus);
      const view = await surface.open(page, popupUrl);
      await settle(view, label);

      // The extension has not noticed this yet.
      backend.setTimerStatus(actualStatus);
      await getButton(view, label).click();

      await expect(view.getByText(message)).toBeVisible();
      await expect(getButton(view, nextLabel)).toBeVisible();
      expect(backend.mutations).toEqual([expect.objectContaining({ action, timerId })]);
      expect(backend.getActiveTimerStatus()).toBe(actualStatus);
    });

    test(`${surface.name}: ${action} keeps its meaning when the button changes mid-click`, async ({ backend, page, popupUrl }) => {
      const timerId = backend.startTimer('First project');
      backend.setTimerStatus(shownStatus);
      const view = await surface.open(page, popupUrl);
      await settle(view, label);

      backend.setTimerStatus(actualStatus);
      await getButton(view, label).hover();
      await page.mouse.down();
      // Pressing the mouse can focus the window, which refetches the timer before the mouse is released.
      await expect(async () => {
        await view.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(getButton(view, nextLabel)).toBeVisible({ timeout: 500 });
      }).toPass({ timeout: 10_000 });
      await page.mouse.up();

      await expect(view.getByText(message)).toBeVisible();
      expect(backend.mutations).toEqual([expect.objectContaining({ action, timerId })]);
      expect(backend.getActiveTimerStatus()).toBe(actualStatus);
    });
  }
}

async function openFloatingButton(page: Page): Promise<View> {
  await page.goto(SITE_ORIGIN);
  return openPanel(page);
}

async function openPopup(page: Page, popupUrl: string): Promise<View> {
  await page.goto(popupUrl);
  return page;
}

async function clickWhenSettled(view: View, label: string) {
  await settle(view, label);
  await getButton(view, label).click();
}

async function settle(view: View, label: string) {
  await expect(getButton(view, label)).toBeVisible();

  if ('parentFrame' in view) {
    await settlePanel(view);
  }
}

function getButton(view: View, label: string): Locator {
  return view.getByRole('button', { name: label, exact: true });
}

// The floating button shows the tracker in an iframe, the popup in the page itself.
type View = Frame | Page;

interface Surface {
  name: string;
  open: (page: Page, popupUrl: string) => Promise<View>;
}

interface StaleCase {
  action: 'pause' | 'resume';
  shownStatus: 'pause' | 'start';
  actualStatus: 'pause' | 'start';
  label: string;
  nextLabel: string;
  message: string;
}
