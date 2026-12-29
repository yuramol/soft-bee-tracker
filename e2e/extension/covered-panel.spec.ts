import type { Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import type { FakeBackend } from './fake-backend';
import { expect, test } from './fixtures';
import { HOST_ID, openPanel, settleDialog, settlePanel, waitForCover } from './floating-button';

const PROJECT = 'Secret project';

// Real clicks go through all of these to the panel below, so the user can't tell what they press.
const DISGUISES: Disguise[] = [
  { name: 'an opaque cover', overlay: 'inset: 0; background: white' },
  { name: 'a nearly invisible cover', overlay: 'inset: 0; background: rgb(255 255 255 / 1%)' },
  { name: 'a cover over a part of the panel', overlay: 'inset: 0 70px 0 auto; width: 60px; background: white' },
  { name: 'a see-through panel', host: { opacity: '0.02' } },
  { name: 'a shrunken panel', host: { transform: 'scale(0.5)' } }
];

for (const disguise of DISGUISES) {
  test(`refuses clicks under ${disguise.name}`, async ({ backend, page }) => {
    const panel = await openTimer(page, backend);
    await disguisePanel(page, disguise);
    await waitForCover(panel, 'covered');

    const discard = panel.getByRole('button', { name: content.liveWidget.discardLabel });

    if (disguise.host?.transform) {
      // Playwright can't work out where a scaled frame is on the page.
      await discard.dispatchEvent('click');
    } else {
      await discard.click({ force: true });
    }

    await expect(panel.getByText(content.fab.covered)).toBeVisible();
    await expect(panel.getByRole('dialog')).toHaveCount(0);

    // Nothing is stuck once the panel can be seen again.
    await revealPanel(page);
    await settlePanel(panel);
    await expect(panel.getByText(content.fab.covered)).toHaveCount(0);
    await discard.click();
    await expect(panel.getByRole('dialog')).toBeVisible();
  });
}

test('refuses the confirmation and still cancels when a dialog gets covered', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  await panel.getByRole('button', { name: content.liveWidget.discardLabel }).click();
  const dialog = panel.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await waitForCover(panel, 'clear');

  await disguisePanel(page, DISGUISES[0]);
  await waitForCover(panel, 'covered');
  await dialog.getByRole('button', { name: content.liveWidget.discardDialog.confirmButton }).click({ force: true });

  await expect(dialog.getByText(content.fab.covered)).toBeVisible();
  expect(backend.mutations).toEqual([]);

  await dialog.getByRole('button', { name: content.liveWidget.discardDialog.cancelButton }).click({ force: true });
  await expect(dialog).toHaveCount(0);
});

test('refuses to save a covered form with the Enter key', async ({ backend, page }) => {
  // So low that the dialog scrolls and the hint lies over its fields.
  await page.setViewportSize({ width: 800, height: 360 });
  const panel = await openTimer(page, backend);
  await panel.getByRole('button', { name: content.liveWidget.stopAndSave }).click();
  // Not the description: Enter adds a line there instead of saving.
  await panel.getByLabel(content.finishDialog.durationLabel).click();
  await waitForCover(panel, 'clear');

  await disguisePanel(page, DISGUISES[0]);
  await waitForCover(panel, 'covered');
  await page.keyboard.press('Enter');

  const hint = panel.getByRole('dialog').getByText(content.fab.covered);
  await expect(hint).toBeVisible();
  expect(backend.mutations).toEqual([]);

  // The hint itself must not count as a cover.
  await revealPanel(page);
  await waitForCover(panel, 'clear');
  await expect(hint).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect.poll(() => backend.mutations.length).toBe(1);
});

test('ignores a click right after the cover is gone', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  const discard = panel.getByRole('button', { name: content.liveWidget.discardLabel });
  const box = await discard.boundingBox();
  await disguisePanel(page, DISGUISES[0]);
  await waitForCover(panel, 'covered');

  await revealPanel(page);
  await page.mouse.click((box?.x ?? 0) + 20, (box?.y ?? 0) + 20);

  await waitForCover(panel, 'clear');
  await expect(panel.getByRole('dialog')).toHaveCount(0);
});

test('a banner next to the panel does not matter', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  await disguisePanel(page, { name: 'a banner', overlay: 'inset: 0 0 auto 0; height: 200px; background: white' });
  // Long enough for a wrong "covered" to appear.
  await page.waitForTimeout(1000);
  await waitForCover(panel, 'clear');

  await panel.getByRole('button', { name: content.liveWidget.stopAndSave }).click();
  await expect(panel.getByRole('dialog')).toBeVisible();
});

test('opening and closing a dialog starts no new wait', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  const discard = panel.getByRole('button', { name: content.liveWidget.discardLabel });
  const dialog = panel.getByRole('dialog');

  // Written down in the page, because a wait is too short to catch from here.
  await panel.evaluate(() => {
    const root = document.documentElement;
    new MutationObserver(() => {
      root.dataset.history = `${root.dataset.history ?? ''} ${root.dataset.cover}`;
    }).observe(root, { attributeFilter: ['data-cover'] });
  });

  for (let round = 0; round < 3; round += 1) {
    await discard.click();
    await expect(dialog).toBeVisible();
    // Long enough for a wrong status to appear.
    await page.waitForTimeout(500);
    await dialog.getByRole('button', { name: content.liveWidget.discardDialog.cancelButton }).click();
    await expect(dialog).toHaveCount(0);
    await page.waitForTimeout(500);
  }

  // Chrome's own short "not visible" is fine. A second "settling" in a row would be a new wait.
  await expect(panel.locator('html')).toHaveAttribute('data-history', /^( clear)+( settling( clear)+)*$/);
});

test('refuses a dialog that opens under a cover', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  await disguisePanel(page, { name: 'a cover in the middle', overlay: 'inset: 200px 400px; background: white' });
  await page.waitForTimeout(500);
  await waitForCover(panel, 'clear');

  await panel.getByRole('button', { name: content.liveWidget.discardLabel }).click();
  const dialog = panel.getByRole('dialog');
  await waitForCover(panel, 'covered');
  await dialog.getByRole('button', { name: content.liveWidget.discardDialog.confirmButton }).click({ force: true });

  await expect(dialog.getByText(content.fab.covered)).toBeVisible();
  expect(backend.mutations).toEqual([]);
});

test('notices a cover that appears just as a dialog closes', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  await panel.getByRole('button', { name: content.liveWidget.discardLabel }).click();
  const dialog = panel.getByRole('dialog');
  await dialog.getByRole('button', { name: content.liveWidget.discardDialog.cancelButton }).click();
  await disguisePanel(page, DISGUISES[0]);

  await waitForCover(panel, 'covered');
});

test('a double-click on Discard does not also confirm it', async ({ backend, page }) => {
  const panel = await openTimer(page, backend);
  await panel.getByRole('button', { name: content.liveWidget.discardLabel }).click();
  const dialog = panel.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: content.liveWidget.discardDialog.confirmButton });
  // Otherwise the click could be refused for being early, and not for being a double-click.
  await settleDialog(panel);

  // The browser counts this as the second click of the same double-click.
  await confirm.hover();
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await page.waitForTimeout(500);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(content.fab.early)).toHaveCount(0);
  expect(backend.mutations).toEqual([]);

  await confirm.click();
  await expect.poll(() => backend.mutations.length).toBe(1);
});

async function openTimer(page: Page, backend: FakeBackend) {
  backend.startTimer(PROJECT);
  await page.goto(SITE_ORIGIN);
  const panel = await openPanel(page);
  await expect(panel.getByText(PROJECT, { exact: true })).toBeVisible();
  await settlePanel(panel);

  return panel;
}

async function disguisePanel(page: Page, { overlay, host = {} }: Disguise) {
  await page.evaluate(
    ({ hostId, overlayStyle, hostStyle }) => {
      const element = document.getElementById(hostId);

      for (const [property, value] of Object.entries(hostStyle)) {
        element?.style.setProperty(property, value, 'important');
      }

      if (overlayStyle) {
        const cover = document.createElement('div');
        cover.id = 'cover';
        cover.style.cssText = `position: fixed; z-index: 2147483647; pointer-events: none; ${overlayStyle}`;
        document.documentElement.append(cover);
      }
    },
    { hostId: HOST_ID, overlayStyle: overlay, hostStyle: host }
  );
}

async function revealPanel(page: Page) {
  await page.evaluate((hostId) => {
    document.getElementById('cover')?.remove();
    document.getElementById(hostId)?.style.setProperty('opacity', '1', 'important');
    document.getElementById(hostId)?.style.setProperty('transform', 'none', 'important');
  }, HOST_ID);
}

interface Disguise {
  name: string;
  overlay?: string;
  host?: Record<string, string>;
}
