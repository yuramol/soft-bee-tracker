import { PANEL_PATH } from '../../extension/src/messaging/panel';
import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { expect, test } from './fixtures';
import { clickFloatingButton, findPanel, HOST_ID, openPanel, settlePanel } from './floating-button';

const PROJECT = 'Secret project';

test('a site cannot read the open panel', async ({ backend, page }) => {
  backend.startTimer(PROJECT);
  await page.goto(SITE_ORIGIN);
  const panel = await openPanel(page);
  await expect(panel.getByText(PROJECT, { exact: true })).toBeVisible();

  const seen = await page.evaluate((hostId) => {
    const host = document.getElementById(hostId);

    return {
      hasShadowRoot: Boolean(host?.shadowRoot),
      reachableFrames: window.length,
      markup: document.documentElement.outerHTML
    };
  }, HOST_ID);

  expect(seen.hasShadowRoot).toBe(false);
  expect(seen.reachableFrames).toBe(0);
  expect(seen.markup).not.toContain(PROJECT);
});

test('a site cannot open the panel with scripted events', async ({ backend, page }) => {
  backend.startTimer(PROJECT);
  await page.goto(SITE_ORIGIN);
  await page.locator(`#${HOST_ID}`).waitFor();

  await page.evaluate((hostId) => {
    const host = document.getElementById(hostId);

    if (!host) {
      throw new Error('The floating button is not on the page');
    }

    const { x, y, width, height } = host.getBoundingClientRect();
    const point = { clientX: x + width / 2, clientY: y + height / 2 };
    const target = document.elementFromPoint(point.clientX, point.clientY) ?? host;

    for (const type of ['pointerdown', 'pointerup', 'click']) {
      target.dispatchEvent(new PointerEvent(type, { ...point, bubbles: true, composed: true, cancelable: true, pointerId: 1 }));
    }

    host.click();
  }, HOST_ID);

  // Nothing marks "still closed", so give a wrongly opened panel time to appear.
  await page.waitForTimeout(1000);
  expect(findPanel(page)).toBeUndefined();

  // The same button does open for a real click.
  await openPanel(page);
});

test('a site does not see what the user types', async ({ backend, page }) => {
  backend.startTimer(PROJECT);
  await page.goto(SITE_ORIGIN);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { seenKeys: seen });

    for (const type of ['keydown', 'keyup', 'beforeinput', 'input']) {
      window.addEventListener(type, (event) => seen.push(event.type), true);
    }
  });

  const panel = await openPanel(page);
  await expect(panel.getByText(PROJECT, { exact: true })).toBeVisible();
  await settlePanel(panel);
  await panel.getByRole('button', { name: content.liveWidget.stopAndSave }).click();
  const description = panel.getByLabel(content.finishDialog.descriptionLabel);
  await description.click();
  await page.keyboard.type('private note');

  await expect(description).toHaveValue('private note');
  expect(await page.evaluate('window.seenKeys')).toEqual([]);
});

test('a panel embedded by a site stays empty', async ({ backend, page, popupUrl }) => {
  backend.startTimer(PROJECT);
  await page.goto(SITE_ORIGIN);
  await page.locator(`#${HOST_ID}`).waitFor();

  const panelUrl = new URL(`/${PANEL_PATH}`, popupUrl).href;
  await page.evaluate(
    (url) =>
      new Promise<void>((resolve) => {
        const frame = document.createElement('iframe');
        frame.src = url;
        frame.addEventListener('load', () => {
          frame.contentWindow?.postMessage({ type: 'soft-bee-panel-token', token: '0'.repeat(32) }, '*');
          resolve();
        });
        document.body.append(frame);
      }),
    panelUrl
  );

  const embedded = findPanel(page);
  expect(embedded).toBeDefined();
  await page.waitForTimeout(1000);
  expect(await embedded?.locator('#root').innerHTML()).toBe('');

  // The guess doesn't use up the connection of the real panel either.
  await clickFloatingButton(page);
  await expect.poll(() => page.frames().filter((frame) => frame.url() === panelUrl).length).toBe(2);
  const real = page.frames().find((frame) => frame.url() === panelUrl && frame !== embedded);
  await expect(real!.getByText(PROJECT, { exact: true })).toBeVisible();
  expect(await embedded?.locator('#root').innerHTML()).toBe('');
});

test('the panel opens on a site with strict embedding rules', async ({ backend, page }) => {
  backend.startTimer(PROJECT);
  await page.goto(`${SITE_ORIGIN}/strict`);
  const panel = await openPanel(page);
  await expect(panel.getByText(PROJECT, { exact: true })).toBeVisible();
});

test('the panel closes on Escape, an outside click and a second click', async ({ page }) => {
  await page.goto(SITE_ORIGIN);

  const panel = await openPanel(page);
  await expect(panel.getByText(content.fab.notTracking)).toBeVisible();
  await settlePanel(panel);
  await panel.getByText(content.fab.notTracking).click();
  await page.keyboard.press('Escape');
  await expect.poll(() => findPanel(page)).toBeUndefined();

  await openPanel(page);
  await page.mouse.click(10, 200);
  await expect.poll(() => findPanel(page)).toBeUndefined();

  await openPanel(page);
  await clickFloatingButton(page);
  await expect.poll(() => findPanel(page)).toBeUndefined();
});

test('Enter and Space open and close the panel', async ({ page }) => {
  await page.goto(SITE_ORIGIN);
  await page.locator(`#${HOST_ID}`).waitFor();
  await page.keyboard.press('Tab');

  for (const key of ['Enter', 'Space']) {
    await page.keyboard.press(key);
    await expect.poll(() => findPanel(page)).toBeDefined();
    await page.keyboard.press(key);
    await expect.poll(() => findPanel(page)).toBeUndefined();
  }
});

test('dragging the floating button does not open the panel', async ({ page }) => {
  await page.goto(SITE_ORIGIN);
  const host = page.locator(`#${HOST_ID}`);
  await host.waitFor();
  const start = await host.boundingBox();

  if (!start) {
    throw new Error('The floating button is not on the page');
  }

  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(start.x + start.width / 2, start.y - 150, { steps: 5 });
  await page.mouse.up();

  await expect.poll(async () => (await host.boundingBox())?.y).not.toBe(start.y);
  // Nothing marks "still closed", so give a wrongly opened panel time to appear.
  await page.waitForTimeout(1000);
  expect(findPanel(page)).toBeUndefined();
});
