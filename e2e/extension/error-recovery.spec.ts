import type { Frame, Page } from '@playwright/test';

import { extensionMessages } from '../../extension/src/shared/messages';
import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { TIMER_READ_ERROR } from './fake-backend';
import { expect, test } from './fixtures';
import { openPanel, settleDialog, settlePanel } from './floating-button';

const { pause: PAUSE, resume: RESUME, discardLabel: DISCARD } = content.liveWidget;

const SURFACES: Surface[] = [
  { name: 'floating button', open: openFloatingButton },
  { name: 'popup', open: openPopup }
];

for (const surface of SURFACES) {
  test(`${surface.name}: a failed refresh stops showing once a later one succeeds`, async ({ backend, page, popupUrl }) => {
    backend.startTimer('First project');
    const view = await surface.open(page, popupUrl);
    await expect(getButton(view, PAUSE)).toBeEnabled();

    backend.setTimerReadsFailing(true);
    await refocusUntil(view, () => expect(view.getByText(TIMER_READ_ERROR)).toBeVisible({ timeout: 500 }));

    backend.setTimerReadsFailing(false);
    await refocusUntil(view, () => expect(view.getByText(TIMER_READ_ERROR)).toHaveCount(0, { timeout: 500 }));
    await expect(getButton(view, PAUSE)).toBeEnabled();
  });

  test(`${surface.name}: a refused action stays explained after a refresh, until the next action`, async ({ backend, page, popupUrl }) => {
    backend.startTimer('First project');
    const view = await surface.open(page, popupUrl);
    await settle(view, PAUSE);

    // the website paused it first, so the server refuses this click
    backend.setTimerStatus('pause');
    await getButton(view, PAUSE).click();
    await expect(view.getByText(extensionMessages.cannotPause)).toBeVisible();

    // the changed label proves that this refresh reached the page
    backend.setTimerStatus('start');
    await refocusUntil(view, () => expect(getButton(view, PAUSE)).toBeVisible({ timeout: 500 }));
    await expect(getButton(view, RESUME)).toHaveCount(0);
    await expect(view.getByText(extensionMessages.cannotPause)).toBeVisible();

    await settle(view, DISCARD);
    await getButton(view, DISCARD).click();
    await expect(view.getByRole('dialog')).toBeVisible();

    if ('parentFrame' in view) {
      await settleDialog(view);
    }

    await expect(view.getByText(extensionMessages.cannotPause)).toHaveCount(0);
  });
}

async function openFloatingButton(page: Page): Promise<View> {
  await page.goto(SITE_ORIGIN);
  return openPanel(page);
}

async function openPopup(page: Page, popupUrl: string): Promise<View> {
  await page.goto(popupUrl);
  return page;
}

async function settle(view: View, label: string) {
  await expect(getButton(view, label)).toBeEnabled();

  if ('parentFrame' in view) {
    await settlePanel(view);
  }
}

/** A focus that lands during another refetch is ignored, so repeat it until the page shows the new state. */
async function refocusUntil(view: View, assertion: () => Promise<void>) {
  await expect(async () => {
    await view.evaluate(() => window.dispatchEvent(new Event('focus')));
    await assertion();
  }).toPass({ timeout: 10_000 });
}

function getButton(view: View, label: string) {
  return view.getByRole('button', { name: label, exact: true });
}

// The floating button shows the tracker in an iframe, the popup in the page itself.
type View = Frame | Page;

interface Surface {
  name: string;
  open: (page: Page, popupUrl: string) => Promise<View>;
}
