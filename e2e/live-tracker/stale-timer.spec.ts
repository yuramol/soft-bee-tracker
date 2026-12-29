import { expect, type Page, test } from '@playwright/test';

import { openWidget } from './fake-api';

// The website keeps the timer in its cache while the extension changes it on the server.
test.describe('timer changed in the extension while the website is open', () => {
  test('stop fills in the shorter time after a pause elsewhere, and saves it', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toHaveText('03h 00m');

    api.setTimer({ bankedMinutes: 60, runningForMinutes: 60 });
    await getStopButton(page).click();

    await expect(getDuration(page)).toHaveValue('02:00');
    await page.getByRole('button', { name: 'Save entry' }).click();
    await expect(page.getByText('Time entry saved')).toBeVisible();
    expect(api.finishedMinutes).toEqual([120]);
  });

  test('stop fills in the longer time after a resume elsewhere, so no time is lost', async ({ page }) => {
    const api = await openWidget(page, { bankedMinutes: 60 });
    await expect(getTimer(page)).toHaveText('01h 00m');

    api.setTimer({ bankedMinutes: 60, runningForMinutes: 60 });
    await getStopButton(page).click();

    await expect(getDuration(page)).toHaveValue('02:00');
    await page.getByRole('button', { name: 'Save entry' }).click();
    await expect(page.getByText('Time entry saved')).toBeVisible();
    expect(api.finishedMinutes).toEqual([120]);
  });

  for (const button of ['Stop and save', 'Discard timer']) {
    test(`"${button}" opens nothing when the timer was stopped elsewhere`, async ({ page }) => {
      const api = await openWidget(page, { runningForMinutes: 180 });
      await expect(getTimer(page)).toBeVisible();

      api.setTimer(null);
      await page.getByRole('button', { name: button }).click();

      await expect(page.getByText('This timer was already stopped somewhere else.')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Start timer' })).toBeVisible();
    });

    test(`"${button}" opens nothing when another timer has replaced this one`, async ({ page }) => {
      const api = await openWidget(page, { runningForMinutes: 180 });
      await expect(getTimer(page)).toBeVisible();

      api.setTimer({ id: 'timer-2', runningForMinutes: 5 });
      await page.getByRole('button', { name: button }).click();

      await expect(page.getByText('This timer was already stopped somewhere else.')).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(getTimer(page)).toHaveText('00h 05m');
    });

    test(`"${button}" shows an error and keeps the timer when the check fails`, async ({ page }) => {
      const api = await openWidget(page, { runningForMinutes: 180 });
      await expect(getTimer(page)).toBeVisible();

      api.setFailing(true);
      await page.getByRole('button', { name: button }).click();

      await expect(page.getByText("Couldn't check the timer. Try again.")).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(getTimer(page)).toBeVisible();
      await expect(page.getByRole('button', { name: button })).toBeEnabled();
    });
  }

  test('discard names the time tracked after a pause elsewhere', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toBeVisible();

    api.setTimer({ bankedMinutes: 60, runningForMinutes: 60 });
    await page.getByRole('button', { name: 'Discard timer' }).click();

    await expect(page.getByRole('dialog')).toContainText('The 02h 00m tracked on Honey Shop');
  });

  test('stop shows an error instead of waiting for the connection when offline', async ({ page, context }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toBeVisible();

    api.setFailing(true);
    await context.setOffline(true);
    await getStopButton(page).click();

    await expect(page.getByText("Couldn't check the timer. Try again.")).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  // the cache counts as fresh for a minute, and these returns happen within it
  test('coming back to the tab updates a timer paused elsewhere', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toHaveText('03h 00m');

    api.setTimer({ bankedMinutes: 60 });
    await returnToTab(page);

    await expect(page.getByRole('button', { name: 'Resume timer' })).toBeVisible();
    await expect(getTimer(page)).toHaveText('01h 00m');
  });

  test('closing the toolbar popup updates a timer paused in it', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toHaveText('03h 00m');

    api.setTimer({ bankedMinutes: 60 });
    await returnToWindow(page);

    await expect(page.getByRole('button', { name: 'Resume timer' })).toBeVisible();
    await expect(getTimer(page)).toHaveText('01h 00m');
  });

  test('coming back to the tab removes a timer stopped elsewhere', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await expect(getTimer(page)).toBeVisible();

    api.setTimer(null);
    await returnToTab(page);

    await expect(page.getByRole('button', { name: 'Start timer' })).toBeVisible();
  });

  test('a failed check on return keeps the open finish form and what was typed', async ({ page }) => {
    const api = await openWidget(page, { runningForMinutes: 180 });
    await getStopButton(page).click();
    await page.getByLabel('Description (optional)').fill('Checkout page');

    api.setFailing(true);
    const retried = waitForFailedReads(page, 2);
    await returnToTab(page);
    await retried;

    // no event marks "nothing happened", so give the page time to react to the last failure
    await page.waitForTimeout(500);
    await expect(page.getByLabel('Description (optional)')).toHaveValue('Checkout page');
  });

  test('closing the finish form returns focus to the stop button', async ({ page }) => {
    await openWidget(page, { runningForMinutes: 180 });
    await getStopButton(page).click();
    await page.getByRole('button', { name: 'Cancel' }).click();

    await expect(getStopButton(page)).toBeFocused();
  });
});

function getTimer(page: Page) {
  return page.getByRole('timer');
}

function getStopButton(page: Page) {
  return page.getByRole('button', { name: 'Stop and save' });
}

function getDuration(page: Page) {
  return page.getByLabel('Duration, HH:mm');
}

/** Playwright pages are always visible, so send the event a browser fires when the tab is shown again. */
async function returnToTab(page: Page) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
}

/** The tab stays visible behind the toolbar popup, so closing the popup only gives the window its focus back. */
async function returnToWindow(page: Page) {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
}

/** The query client retries a failed read once before it reports the error. */
async function waitForFailedReads(page: Page, count: number) {
  let failures = 0;

  await page.waitForResponse(
    (response) => {
      if (response.url().includes('/rest/v1/trackers') && response.status() === 500) {
        failures += 1;
      }

      return failures === count;
    },
    { timeout: 5000 }
  );
}
