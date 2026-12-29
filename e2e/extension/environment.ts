import path from 'node:path';

// Reserved .test hosts. Each browser maps them to its own fake backend, so the build is
// shared by parallel tests and can never reach a real Supabase project.
export const SUPABASE_ORIGIN = 'http://supabase.test';
export const APP_ORIGIN = 'http://app.test';
export const SITE_ORIGIN = 'http://site.test';

export const EXTENSION_ROOT = path.resolve(__dirname, '../../extension');
// Not extension/dist: that folder is the one developers load into Chrome.
export const EXTENSION_BUILD_DIR = path.join(EXTENSION_ROOT, 'dist-e2e');
