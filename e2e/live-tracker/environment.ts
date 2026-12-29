import path from 'node:path';

// A reserved .test host that only the fake API answers, so the tests can never reach a real Supabase project.
// The page and Supabase share it, so there is no CORS to fake.
export const APP_ORIGIN = 'http://app.test';
// @supabase/ssr names the cookie after the first label of the Supabase host
export const SESSION_COOKIE = 'sb-app-auth-token';

export const REPO_ROOT = path.resolve(__dirname, '../..');
// Not in test-results: Playwright clears that folder.
export const HARNESS_BUILD_DIR = path.join(REPO_ROOT, 'node_modules/.cache/live-tracker-harness');
export const HARNESS_FILE = path.join(HARNESS_BUILD_DIR, 'harness.js');
