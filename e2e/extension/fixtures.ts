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
      args: [
        `--disable-extensions-except=${EXTENSION_BUILD_DIR}`,
        `--load-extension=${EXTENSION_BUILD_DIR}`,
        // First match wins: .test goes to the fake backend, and nothing else resolves.
        `--host-resolver-rules=MAP *.test 127.0.0.1:${backend.port}, MAP * ~NOTFOUND`
      ]
    });

    const worker = await getServiceWorker(context);
    // A string, because the root tsconfig has no `chrome` types.
    await worker.evaluate(`chrome.storage.local.set(${JSON.stringify({ [AUTH_STORAGE_KEY]: JSON.stringify(buildSession()) })})`);

    await provide(context);
    await context.close();
  },
  popupUrl: async ({ context }, provide) => {
    const worker = await getServiceWorker(context);
    await provide(new URL('/src/popup/index.html', worker.url()).href);
  }
});

export { expect } from '@playwright/test';

async function getServiceWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
}

interface ExtensionFixtures {
  backend: FakeBackend;
  popupUrl: string;
}
