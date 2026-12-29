import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { chromium, type Page } from '@playwright/test';

import content from '../../extension/src/ui/content.json';
import { SITE_ORIGIN } from './environment';
import { buildBrowserArgs, expect, signIn, test as base } from './fixtures';
import { openPanel, settlePanel, waitForCover } from './floating-button';

// Playwright keeps every tab of a browser it starts "visible". This one is started by hand and
// joined with noDefaults, so a tab in the background is really hidden.
const test = base.extend({
  context: async ({ backend, headless }, provide) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'soft-bee-tabs-'));
    const args = [
      ...buildBrowserArgs(backend),
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      // Playwright's own launch adds this too. Without it Chromium exits at once on Ubuntu CI runners.
      '--no-sandbox'
    ];
    const child = spawn(chromium.executablePath(), [...args, ...(headless ? ['--headless=new'] : []), 'about:blank'], {
      stdio: ['ignore', 'ignore', 'pipe']
    });
    const exited = once(child, 'exit');

    try {
      const browser = await chromium.connectOverCDP(await readDebuggerUrl(child), { noDefaults: true });
      const [context] = browser.contexts();
      await signIn(context);
      await provide(context);
      await browser.close();
    } finally {
      child.kill();
      await exited;
      await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  }
});

test('the first click on Start works after the user returns to the tab', async ({ context, page }) => {
  await page.goto(SITE_ORIGIN);
  const panel = await openPanel(page);
  await settlePanel(panel);
  await visitOtherTab(await context.newPage(), page);

  await waitForCover(panel, 'clear');
  await panel.getByRole('button', { name: content.fab.start }).click();

  await expect(panel.getByRole('dialog')).toBeVisible();
  await expect(panel.getByText(content.fab.covered)).toHaveCount(0);
});

test('a cover added while the tab was hidden still blocks Start', async ({ context, page }) => {
  await page.goto(SITE_ORIGIN);
  const panel = await openPanel(page);
  await settlePanel(panel);

  await visitOtherTab(await context.newPage(), page, async () => {
    await page.evaluate(() => {
      const cover = document.createElement('div');
      cover.style.cssText = 'position: fixed; inset: 0; z-index: 2147483647; background: white; pointer-events: none';
      document.documentElement.append(cover);
    });
  });

  // It is "covered" from the time in the background too, so wait for the new check to end.
  await page.waitForTimeout(1500);
  await waitForCover(panel, 'covered');
  await panel.getByRole('button', { name: content.fab.start }).click({ force: true });

  await expect(panel.getByText(content.fab.covered)).toBeVisible();
  await expect(panel.getByRole('dialog')).toHaveCount(0);
});

test('a click right after the return asks to press again', async ({ context, page }) => {
  await page.goto(SITE_ORIGIN);
  const panel = await openPanel(page);
  await settlePanel(panel);
  const start = panel.getByRole('button', { name: content.fab.start });

  // Clicked from inside the panel, because the wait is too short to hit from here.
  await start.evaluate((button: HTMLButtonElement) => {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        button.click();
      }
    });
  });
  await visitOtherTab(await context.newPage(), page);

  await expect(panel.getByText(content.fab.early)).toBeVisible();
  await expect(panel.getByRole('dialog')).toHaveCount(0);

  await waitForCover(panel, 'clear');
  await start.click();
  await expect(panel.getByRole('dialog')).toBeVisible();
});

async function visitOtherTab(other: Page, page: Page, whileAway?: () => Promise<void>) {
  await other.goto(SITE_ORIGIN);
  await other.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('hidden');
  // Long enough for the guard to see the hidden panel as covered.
  await other.waitForTimeout(1000);
  await whileAway?.();
  await page.bringToFront();
  await expect.poll(() => page.evaluate(() => document.visibilityState)).toBe('visible');
}

async function readDebuggerUrl(child: ChildProcess): Promise<string> {
  if (!child.stderr) {
    throw new Error('Chromium was started without stderr');
  }

  for await (const line of createInterface({ input: child.stderr })) {
    const url = /DevTools listening on (ws:\S+)/.exec(line)?.[1];

    if (url) {
      // Keeps the pipe flowing, or Chromium could block on a full one.
      child.stderr.resume();
      return url;
    }
  }

  throw new Error('Chromium closed before it could be debugged');
}
