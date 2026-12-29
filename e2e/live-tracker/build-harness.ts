import { createRequire } from 'node:module';
import path from 'node:path';

import type * as Vite from 'vite';

import { APP_ORIGIN, HARNESS_BUILD_DIR, HARNESS_FILE, REPO_ROOT } from './environment';

/** Bundles harness.tsx, with its styles inside the script, once per test run. */
export default async function buildHarness(): Promise<void> {
  // vite is a dependency of the extension workspace, not of the website
  const requireFromExtension = createRequire(path.join(REPO_ROOT, 'extension/package.json'));
  const { build } = requireFromExtension('vite') as typeof Vite;

  await build({
    root: REPO_ROOT,
    configFile: false,
    envFile: false,
    publicDir: false,
    logLevel: 'error',
    resolve: {
      alias: {
        '@ui': path.join(REPO_ROOT, 'src/components/ui'),
        '@components': path.join(REPO_ROOT, 'src/components'),
        '@': path.join(REPO_ROOT, 'src')
      }
    },
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'process.env.NEXT_PUBLIC_SUPABASE_URL': JSON.stringify(APP_ORIGIN),
      'process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY': JSON.stringify('e2e-placeholder-anon-key'),
      'process.env': '{}'
    },
    build: {
      outDir: HARNESS_BUILD_DIR,
      emptyOutDir: true,
      minify: false,
      rollupOptions: {
        input: path.join(__dirname, 'harness.tsx'),
        output: { format: 'iife', entryFileNames: path.basename(HARNESS_FILE) }
      }
    }
  });
}
