import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';

import { APP_ORIGIN, EXTENSION_BUILD_DIR, EXTENSION_ROOT, SUPABASE_ORIGIN } from './environment';

export default function buildExtension() {
  const requireFromExtension = createRequire(path.join(EXTENSION_ROOT, 'package.json'));
  const viteBin = path.join(path.dirname(requireFromExtension.resolve('vite/package.json')), 'bin/vite.js');

  execFileSync(
    process.execPath,
    [viteBin, 'build', '--mode', 'e2e', '--outDir', EXTENSION_BUILD_DIR, '--emptyOutDir', '--logLevel', 'warn'],
    {
      cwd: EXTENSION_ROOT,
      stdio: 'inherit',
      env: {
        ...process.env,
        // Playwright sets NODE_ENV=test, which vite.config.ts would inline into the content script.
        NODE_ENV: 'production',
        // Process variables win over extension/.env, so a developer's real settings are never used.
        VITE_SUPABASE_URL: SUPABASE_ORIGIN,
        VITE_SUPABASE_ANON_KEY: 'e2e-placeholder-anon-key',
        VITE_APP_ORIGIN: APP_ORIGIN
      }
    }
  );
}
