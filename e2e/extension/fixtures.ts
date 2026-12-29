import { type BrowserContext, chromium, test as base, type Worker } from '@playwright/test';

import { EXTENSION_BUILD_DIR } from './environment';
import { buildSession, type FakeBackend, startFakeBackend } from './fake-backend';

// EXTENSION_AUTH_STORAGE_KEY in extension/src/background/services/supabase.ts
const AUTH_STORAGE_KEY = 'soft-bee-extension-auth';

/** A browser with the built extension loaded and signed in, talking to its own fake backend. */
export const test = base.extend<ExtensionFixtures>({
  backend: async ({}, provide) => {
    const backend = await startFakeBackend();
    await provide(backend);
    await backend.close();
  },
  context: async ({ backend, headless }, provide) => {
    const context = await chromium.launchPersistentContext('', {
      // The default headless shell can't load extensions; the full Chromium build can.
      channel: 'chromium',
      headless,
      args: buildBrowserArgs(backend)
    });

    await signIn(context);

    await provide(context);
    await context.close();
  },
  popupUrl: async ({ context }, provide) => {
    const worker = await getServiceWorker(context);
    await provide(new URL('/src/popup/index.html', worker.url()).href);
  }
});

export { expect } from '@playwright/test';

export function buildBrowserArgs(backend: FakeBackend): string[] {
  return [
    `--disable-extensions-except=${EXTENSION_BUILD_DIR}`,
    `--load-extension=${EXTENSION_BUILD_DIR}`,
    // First match wins: .test goes to the fake backend, and nothing else resolves.
    `--host-resolver-rules=MAP *.test 127.0.0.1:${backend.port}, MAP * ~NOTFOUND`
  ];
}

export async function signIn(context: BrowserContext): Promise<void> {
  const worker = await getServiceWorker(context);
  // A string, because the root tsconfig has no `chrome` types.
  await worker.evaluate(`chrome.storage.local.set(${JSON.stringify({ [AUTH_STORAGE_KEY]: JSON.stringify(buildSession()) })})`);
}

async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  // Chromium's built-in extensions can have workers too.
  return context.serviceWorkers().find(isExtensionWorker) ?? (await context.waitForEvent('serviceworker', isExtensionWorker));
}

function isExtensionWorker(worker: Worker): boolean {
  return worker.url().endsWith('/service-worker-loader.js');
}

interface ExtensionFixtures {
  backend: FakeBackend;
  popupUrl: string;
}
