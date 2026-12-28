import type { Locator, Page } from '@playwright/test';

import { extensionMessages } from '../../extension/src/shared/messages';
import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';

const FIRST_PROJECT = 'First project';
const SECOND_PROJECT = 'Second project';

const SURFACES: Surface[] = [
  { name: 'floating button', open: openFloatingButton, discardLabel: content.liveWidget.discardDialog.confirmButton },
  { name: 'popup', open: openPopup, discardLabel: content.popup.reset }
];

for (const surface of SURFACES) {
  const actions: DialogAction[] = [
    { name: 'save', mutation: 'finish', openLabel: content.liveWidget.stopAndSave, confirmLabel: content.finishDialog.submitButton },
    { name: 'discard', mutation: 'discard', openLabel: content.liveWidget.discardLabel, confirmLabel: surface.discardLabel }
  ];

  for (const action of actions) {
    test.describe(`${surface.name}: ${action.name} dialog`, () => {
      test('acts on the active timer', async ({ backend, page, popupUrl }) => {
        const timerId = backend.startTimer(FIRST_PROJECT);
        await surface.open(page, popupUrl);
        const dialog = await openDialog(page, action);

        await confirm(dialog, action);

        await expect(dialog).toHaveCount(0);
        await expect(page.getByText(content.fab.notTracking)).toBeVisible();
        expect(backend.mutations).toEqual([expect.objectContaining({ action: action.mutation, timerId })]);
        expect(backend.getActiveTimerId()).toBeNull();
      });

      test('never touches a timer that replaced the one it was opened for', async ({ backend, page, popupUrl }) => {
        const firstTimerId = backend.startTimer(FIRST_PROJECT);
        await surface.open(page, popupUrl);
        const dialog = await openDialog(page, action);

        // The extension has not noticed the new timer yet.
        const secondTimerId = backend.startTimer(SECOND_PROJECT);
        await confirm(dialog, action);

        await expect(page.getByText(extensionMessages.trackerNotActive)).toBeVisible();
        await expect(dialog).toHaveCount(0);
        expect(backend.mutations).toEqual([expect.objectContaining({ action: action.mutation, timerId: firstTimerId })]);
        expect(backend.getActiveTimerId()).toBe(secondTimerId);
      });

      test('closes when another timer takes over', async ({ backend, page, popupUrl }) => {
        backend.startTimer(FIRST_PROJECT);
        await surface.open(page, popupUrl);
        const dialog = await openDialog(page, action);

        backend.startTimer(SECOND_PROJECT);
        await refocusUntil(page, () => expect(dialog).toHaveCount(0, { timeout: 500 }));

        await expect(liveProject(page, SECOND_PROJECT)).toBeVisible();
        expect(backend.mutations).toEqual([]);
      });

      test('does not reappear for a later timer', async ({ backend, page, popupUrl }) => {
        backend.startTimer(FIRST_PROJECT);
        await surface.open(page, popupUrl);
        const dialog = await openDialog(page, action);

        backend.endTimer();
        await refocusUntil(page, () => expect(page.getByText(content.fab.notTracking)).toBeVisible({ timeout: 500 }));
        await expect(dialog).toHaveCount(0);

        backend.startTimer(SECOND_PROJECT);
        await refocusUntil(page, () => expect(liveProject(page, SECOND_PROJECT)).toBeVisible({ timeout: 500 }));
        await expect(dialog).toHaveCount(0);
      });
    });
  }
}

async function openFloatingButton(page: Page) {
  await page.goto(SITE_ORIGIN);
  // The button pulses while a timer runs, so it never counts as stable for a normal click.
  await page.getByRole('button', { name: content.fab.open }).click({ force: true });
}

async function openPopup(page: Page, popupUrl: string) {
  await page.goto(popupUrl);
}

async function openDialog(page: Page, action: DialogAction): Promise<Locator> {
  await expect(liveProject(page, FIRST_PROJECT)).toBeVisible();
  await page.getByRole('button', { name: action.openLabel }).click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();

  return dialog;
}

async function confirm(dialog: Locator, action: DialogAction) {
  await dialog.getByRole('button', { name: action.confirmLabel }).click();
}

/**
 * The extension refetches the timer when its window gains focus. A focus that lands during
 * another refetch is ignored, so repeat it until the page shows the new state.
 */
async function refocusUntil(page: Page, assertion: () => Promise<void>) {
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await assertion();
  }).toPass({ timeout: 10_000 });
}

function liveProject(page: Page, projectName: string): Locator {
  return page
    .getByRole('region', { name: content.fab.region })
    .or(page.getByRole('region', { name: content.liveWidget.label }))
    .getByText(projectName, { exact: true });
}

interface Surface {
  name: string;
  open: (page: Page, popupUrl: string) => Promise<void>;
  discardLabel: string;
}

interface DialogAction {
  name: string;
  mutation: 'discard' | 'finish';
  openLabel: string;
  confirmLabel: string;
}
