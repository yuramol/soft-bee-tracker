import type { Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { expect, test } from './fixtures';

const PROJECT_NAME = 'Quarterly report';
// Long enough to tell the loading steps apart.
const RESPONSE_DELAY_MS = 200;
// Leaves enough time to look at the spinner.
const SLOW_RESPONSE_MS = 1000;
const HISTORY_ATTRIBUTE = 'data-test-history';

for (const { name, projectName, finalText } of [
  { name: 'an active timer', projectName: PROJECT_NAME, finalText: PROJECT_NAME },
  { name: 'no timer', projectName: null, finalText: content.popup.notTracking }
]) {
  test(`the popup with ${name} loads in one step and keeps its height`, async ({ backend, page, popupUrl }) => {
    if (projectName) {
      backend.startTimer(projectName);
    }

    await recordPopup(page);
    backend.setResponseDelay(RESPONSE_DELAY_MS);
    await page.goto(popupUrl);

    await expect.poll(async () => (await readHistory(page)).at(-1)?.card).toBe(finalText);
    // Anything that arrives later would add another step.
    await page.waitForTimeout(3 * RESPONSE_DELAY_MS);

    const history = await readHistory(page);
    expect(history.map((step) => step.card)).toEqual([null, finalText]);
    expect(new Set(history.map((step) => step.height)).size).toBe(1);
  });
}

test('a spinner stands in for the account and the timer only', async ({ backend, page, popupUrl }) => {
  backend.startTimer(PROJECT_NAME);
  backend.setResponseDelay(SLOW_RESPONSE_MS);
  await page.goto(popupUrl);

  const spinner = page.getByRole('status', { name: content.popup.loadingTracker });
  const title = page.getByRole('heading', { name: content.popup.title });
  const checkbox = page.getByRole('checkbox', { name: content.popup.showButton });
  await expect(spinner).toBeVisible();
  await expect(title).toBeVisible();
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  await expect(page.getByRole('button')).toHaveCount(0);
  const before = [await title.boundingBox(), await checkbox.boundingBox()];

  await expect(page.getByText(PROJECT_NAME, { exact: true })).toBeVisible();
  await expect(spinner).toHaveCount(0);
  expect([await title.boundingBox(), await checkbox.boundingBox()]).toEqual(before);
});

test('a timer started in the popup has its project name at once', async ({ backend, page, popupUrl }) => {
  backend.startTimer(PROJECT_NAME);
  backend.endTimer();
  await recordPopup(page);
  await page.goto(popupUrl);
  await page.getByRole('button', { name: content.popup.start, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').selectOption({ label: PROJECT_NAME });
  backend.setResponseDelay(RESPONSE_DELAY_MS);

  await dialog.getByRole('button', { name: content.startDialog.submitButton }).click();

  await expect(page.getByRole('region', { name: content.liveWidget.label })).toContainText(PROJECT_NAME);
  await page.waitForTimeout(3 * RESPONSE_DELAY_MS);
  const cards = (await readHistory(page)).map((step) => step.card);
  expect(cards.filter((card) => card?.startsWith(content.fallbackProjectName))).toEqual([]);
});

/** Notes on every frame how tall the popup is and what its timer card says. */
async function recordPopup(page: Page): Promise<void> {
  await page.addInitScript((attribute) => {
    const history: PopupStep[] = [];

    function recordFrame() {
      const popup = document.querySelector<HTMLElement>('.popup');
      const card = document.querySelector<HTMLElement>('section.tracker-card');
      // Without the timer: it may tick during the test.
      const text = card?.querySelector('.project, .status')?.textContent ?? null;
      const last = history.at(-1);

      if (popup && (last?.height !== popup.offsetHeight || last.card !== text)) {
        history.push({ height: popup.offsetHeight, card: text });
        document.documentElement.setAttribute(attribute, JSON.stringify(history));
      }

      requestAnimationFrame(recordFrame);
    }

    recordFrame();
  }, HISTORY_ATTRIBUTE);
}

async function readHistory(page: Page): Promise<PopupStep[]> {
  return JSON.parse((await page.locator('html').getAttribute(HISTORY_ATTRIBUTE)) ?? '[]');
}

interface PopupStep {
  height: number;
  /** null while there is no card yet. */
  card: string | null;
}
