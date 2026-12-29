import type { Frame, Locator, Page } from '@playwright/test';

import { extensionMessages } from '../../extension/src/shared/messages';
import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { openPanel, settleDialog, settlePanel } from './floating-button';

const FIRST_PROJECT = 'First project';
const SECOND_PROJECT = 'Second project';

const SURFACES: Surface[] = [
  { name: 'floating button', open: openFloatingButton, discardLabel: content.liveWidget.discardDialog.confirmButton },
  { name: 'popup', open: openPopup, discardLabel: content.popup.reset }
];

for (const surface of SURFACES) {
  const saveAction: DialogAction = {
    name: 'save',
    mutation: 'finish',
    openLabel: content.liveWidget.stopAndSave,
    confirmLabel: content.finishDialog.submitButton
  };
  const actions: DialogAction[] = [
    saveAction,
    { name: 'discard', mutation: 'discard', openLabel: content.liveWidget.discardLabel, confirmLabel: surface.discardLabel }
  ];

  test(`${surface.name}: saves the server's duration when the computer clock is an hour fast`, async ({ backend, page, popupUrl }) => {
    backend.setClockSkew(-60 * 60_000);
    backend.startTimer(FIRST_PROJECT);
    const view = await surface.open(page, popupUrl);
    const dialog = await openDialog(view, saveAction);

    await confirm(dialog, saveAction);

    await expect(dialog).toHaveCount(0);
    // the fake timer starts with 30 minutes already counted
    expect(backend.mutations).toEqual([expect.objectContaining({ action: 'finish', durationMinutes: 30 })]);
  });

  test(`${surface.name}: the start dialog closes when a timer starts elsewhere`, async ({ backend, page, popupUrl }) => {
    const view = await surface.open(page, popupUrl);
    const dialog = await openStartDialog(view);

    backend.startTimer(FIRST_PROJECT);
    await refocusUntil(view, () => expect(liveProject(view, FIRST_PROJECT)).toBeVisible({ timeout: 500 }));
    await expect(dialog).toHaveCount(0);

    backend.endTimer();
    await refocusUntil(view, () => expect(view.getByText(content.fab.notTracking)).toBeVisible({ timeout: 500 }));
    await expect(dialog).toHaveCount(0);
  });

  test(`${surface.name}: the start dialog closes when the user logs out`, async ({ context, page, popupUrl }) => {
    const view = await surface.open(page, popupUrl);
    const dialog = await openStartDialog(view);

    const popup = await context.newPage();
    await popup.goto(popupUrl);
    await popup.getByRole('button', { name: content.popup.logout }).click();
    await expect(popup.getByRole('button', { name: content.popup.login })).toBeVisible();
    await page.bringToFront();

    await expect(dialog).toHaveCount(0);
    await expect(view.getByRole('button', { name: content.fab.login })).toBeVisible();
  });

  for (const action of actions) {
    test.describe(`${surface.name}: ${action.name} dialog`, () => {
      test('acts on the active timer', async ({ backend, page, popupUrl }) => {
        const timerId = backend.startTimer(FIRST_PROJECT);
        const view = await surface.open(page, popupUrl);
        const dialog = await openDialog(view, action);

        await confirm(dialog, action);

        await expect(dialog).toHaveCount(0);
        await expect(view.getByText(content.fab.notTracking)).toBeVisible();
        expect(backend.mutations).toEqual([expect.objectContaining({ action: action.mutation, timerId })]);
        expect(backend.getActiveTimerId()).toBeNull();
      });

      test('never touches a timer that replaced the one it was opened for', async ({ backend, page, popupUrl }) => {
        const firstTimerId = backend.startTimer(FIRST_PROJECT);
        const view = await surface.open(page, popupUrl);
        const dialog = await openDialog(view, action);

        // The extension has not noticed the new timer yet.
        const secondTimerId = backend.startTimer(SECOND_PROJECT);
        await confirm(dialog, action);

        await expect(view.getByText(extensionMessages.trackerNotActive)).toBeVisible();
        await expect(dialog).toHaveCount(0);
        expect(backend.mutations).toEqual([expect.objectContaining({ action: action.mutation, timerId: firstTimerId })]);
        expect(backend.getActiveTimerId()).toBe(secondTimerId);
      });

      test('closes when another timer takes over', async ({ backend, page, popupUrl }) => {
        backend.startTimer(FIRST_PROJECT);
        const view = await surface.open(page, popupUrl);
        const dialog = await openDialog(view, action);

        backend.startTimer(SECOND_PROJECT);
        await refocusUntil(view, () => expect(dialog).toHaveCount(0, { timeout: 500 }));

        await expect(liveProject(view, SECOND_PROJECT)).toBeVisible();
        expect(backend.mutations).toEqual([]);
      });

      test('does not reappear for a later timer', async ({ backend, page, popupUrl }) => {
        backend.startTimer(FIRST_PROJECT);
        const view = await surface.open(page, popupUrl);
        const dialog = await openDialog(view, action);

        backend.endTimer();
        await refocusUntil(view, () => expect(view.getByText(content.fab.notTracking)).toBeVisible({ timeout: 500 }));
        await expect(dialog).toHaveCount(0);

        backend.startTimer(SECOND_PROJECT);
        await refocusUntil(view, () => expect(liveProject(view, SECOND_PROJECT)).toBeVisible({ timeout: 500 }));
        await expect(dialog).toHaveCount(0);
      });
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

async function openStartDialog(view: View): Promise<Locator> {
  await expect(view.getByText(content.fab.notTracking)).toBeVisible();

  if ('parentFrame' in view) {
    await settlePanel(view);
  }

  await view.getByRole('button', { name: content.fab.start, exact: true }).click();

  const dialog = view.getByRole('dialog');
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openDialog(view: View, action: DialogAction): Promise<Locator> {
  await expect(liveProject(view, FIRST_PROJECT)).toBeVisible();

  if ('parentFrame' in view) {
    await settlePanel(view);
  }

  await view.getByRole('button', { name: action.openLabel }).click();

  const dialog = view.getByRole('dialog');
  await expect(dialog).toBeVisible();

  if ('parentFrame' in view) {
    await settleDialog(view);
  }

  return dialog;
}

async function confirm(dialog: Locator, action: DialogAction) {
  await dialog.getByRole('button', { name: action.confirmLabel }).click();
}

/**
 * The extension refetches the timer when its window gains focus. A focus that lands during
 * another refetch is ignored, so repeat it until the page shows the new state.
 */
async function refocusUntil(view: View, assertion: () => Promise<void>) {
  await expect(async () => {
    await view.evaluate(() => window.dispatchEvent(new Event('focus')));
    await assertion();
  }).toPass({ timeout: 10_000 });
}

function liveProject(view: View, projectName: string): Locator {
  return view
    .getByRole('region', { name: content.fab.region })
    .or(view.getByRole('region', { name: content.liveWidget.label }))
    .getByText(projectName, { exact: true });
}

// The floating button shows the tracker in an iframe, the popup in the page itself.
type View = Frame | Page;

interface Surface {
  name: string;
  open: (page: Page, popupUrl: string) => Promise<View>;
  discardLabel: string;
}

interface DialogAction {
  name: string;
  mutation: 'discard' | 'finish';
  openLabel: string;
  confirmLabel: string;
}
