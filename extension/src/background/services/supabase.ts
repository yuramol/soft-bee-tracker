import {
  createClient,
  isAuthApiError,
  isAuthRetryableFetchError,
  isAuthSessionMissingError,
  type AuthError,
  type Session,
  type SupabaseClient
} from '@supabase/supabase-js';

import { extensionAuthStorage } from '../../infrastructure/storage';
import { readClockOffsetMs, setClockOffsetMs } from '../../lib/server-clock';
import { EXTENSION_AUTH_PATH } from '../../messaging/bridge';
import { isAgentAccessToken } from '../../shared/agent-session';
import { formatFullName } from '../../shared/display-name';
import { isRecord } from '../../shared/record';
import type { AuthState, ExtensionConfig } from '../../shared/types';

let client: SupabaseClient | null = null;
// The last session check or connect. The next one starts when it settles.
let sessionTurn: Promise<void> = Promise.resolve();

const EXTENSION_AUTH_STORAGE_KEY = 'soft-bee-extension-auth';

export function readExtensionConfig(): ExtensionConfig | null {
  const url = readEnv(import.meta.env.VITE_SUPABASE_URL);
  const anonKey = readEnv(import.meta.env.VITE_SUPABASE_ANON_KEY);
  const appOrigin = readEnv(import.meta.env.VITE_APP_ORIGIN).replace(/\/$/, '');

  if (!url || !anonKey || !appOrigin) {
    return null;
  }

  return { url, anonKey, appOrigin };
}

export function getExtensionClient(config: ExtensionConfig): SupabaseClient {
  if (!client) {
    client = createClient(config.url, config.anonKey, {
      auth: {
        storage: extensionAuthStorage,
        // Not the website's `sb-*-auth-token` key. This session is minted by verifyOtp
        // and refreshed on its own, so a refresh here does not rotate the site token.
        storageKey: EXTENSION_AUTH_STORAGE_KEY,
        autoRefreshToken: true,
        persistSession: true,
        detectSessionInUrl: false,
        // MV3 can kill the worker while navigator.locks is held, which stalls later auth calls.
        lock: withoutAuthLock
      },
      global: { fetch: fetchAndReadClock }
    });
  }

  return client;
}

/**
 * Signs out a read-only agent session and reports whether there was one. The site and the
 * auth hook already refuse to connect an agent; this covers a session that got here anyway.
 */
export async function dropAgentSession(supabase: SupabaseClient): Promise<boolean> {
  const { data } = await supabase.auth.getSession();

  if (!data.session || !isAgentAccessToken(data.session.access_token)) {
    return false;
  }

  await supabase.auth.signOut({ scope: 'local' });
  return true;
}

/**
 * Swaps the one-time hash for a session of the extension's own, and returns the one it replaced.
 * verifyOtp replaces the stored session only on success, so a failed re-connect keeps the old one.
 */
export function connectSession(supabase: SupabaseClient, tokenHash: string): Promise<ConnectResult> {
  return takeSessionTurn(async () => {
    const { data: previous } = await supabase.auth.getSession();
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: 'magiclink' });

    return { previous: previous.session, session: data.session, error };
  });
}

/** Reads storage itself. getSession also answers null for a stored session that is expired and cannot be refreshed. */
export async function hasStoredSession(): Promise<boolean> {
  return (await extensionAuthStorage.getItem(EXTENSION_AUTH_STORAGE_KEY)) !== null;
}

export function toAuthState(session: Session | null): AuthState {
  // An agent session counts as signed out even while its sign-out is pending or has failed.
  if (!session || isAgentAccessToken(session.access_token)) {
    return { status: 'signed-out', email: null, displayName: null };
  }

  const email = session.user.email ?? null;

  return { status: 'signed-in', email, displayName: email };
}

/**
 * Replaces the email label with the profile full name when both name parts exist.
 * A failed profile read keeps the email so sign-in still shows who is connected.
 */
export async function resolveAuthState(supabase: SupabaseClient, session: Session | null): Promise<AuthState> {
  const state = toAuthState(session);

  if (state.status !== 'signed-in' || !session) {
    return state;
  }

  return attachDisplayName(supabase, session.user.id, state.email);
}

/**
 * Verifies the stored access token instead of trusting chrome.storage alone.
 * Prefers getClaims() (JWT signature / expiry). Falls back to getUser() against
 * the Auth server when claims cannot be verified locally.
 * Signs out only when the server rejects the session. An outage keeps it.
 */
export async function verifyAuthState(supabase: SupabaseClient): Promise<AuthState> {
  const user = await takeSessionTurn(() => checkStoredSession(supabase));

  if (!user) {
    return { status: 'signed-out', email: null, displayName: null };
  }

  // Outside the turn, so a slow profile read does not hold up a connect.
  return attachDisplayName(supabase, user.id, user.email);
}

async function checkStoredSession(supabase: SupabaseClient): Promise<SessionUser | null> {
  const session = await readStoredSession(supabase);

  if (!session || isAgentAccessToken(session.access_token)) {
    return null;
  }

  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();

  if (!claimsError && claimsData?.claims) {
    return { id: session.user.id, email: claimsData.claims.email ?? session.user.email ?? null };
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();

  if (userError && isSessionRejected(userError)) {
    // signOut deletes the stored session even when its own request fails, so nothing else may get here.
    await supabase.auth.signOut({ scope: 'local' });
    return null;
  }

  if (userError || !userData.user) {
    // The server could not answer. Read again, because the user may have logged out while we waited.
    const current = await readStoredSession(supabase);

    if (!current || isAgentAccessToken(current.access_token)) {
      return null;
    }

    return { id: current.user.id, email: current.user.email ?? null };
  }

  return { id: userData.user.id, email: userData.user.email ?? null };
}

export function buildLoginUrl(appOrigin: string): string {
  return `${appOrigin}/login?next=${encodeURIComponent(EXTENSION_AUTH_PATH)}`;
}

export async function refreshSessionIfDue(supabase: SupabaseClient): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const expiresAt = data.session?.expires_at;

  if (!expiresAt) {
    return;
  }

  if (Date.now() < expiresAt * 1000 - REFRESH_BEFORE_EXPIRY_MS) {
    return;
  }

  await supabase.auth.refreshSession();
}

/**
 * Runs session checks and connects one after the other. When the server rejects a session, supabase-js deletes
 * whatever is stored by then, so a late answer about the old session would delete one connected meanwhile.
 * The queue lives in memory. Unlike navigator.locks, it cannot outlive a killed worker.
 */
function takeSessionTurn<T>(task: () => Promise<T>): Promise<T> {
  const result = sessionTurn.then(task);

  sessionTurn = result.then(
    () => undefined,
    () => undefined
  );

  return result;
}

/** Throws when an expired token cannot be refreshed because the server is unreachable. The session is still stored then. */
async function readStoredSession(supabase: SupabaseClient): Promise<Session | null> {
  const { data, error } = await supabase.auth.getSession();

  if (error && isAuthRetryableFetchError(error)) {
    throw new Error(error.message);
  }

  return data.session;
}

/** Matches codes, not 401/403, because a proxy or a wrong API key returns those too. */
function isSessionRejected(error: AuthError): boolean {
  // supabase-js reports the server's session_not_found as a missing session
  if (isAuthSessionMissingError(error)) {
    return true;
  }

  return isAuthApiError(error) && SESSION_REJECTED_CODES.has(error.code ?? '');
}

async function attachDisplayName(supabase: SupabaseClient, userId: string, email: string | null): Promise<AuthState> {
  try {
    const displayName = await readDisplayName(supabase, userId, email);

    return { status: 'signed-in', email, displayName };
  } catch {
    return { status: 'signed-in', email, displayName: email };
  }
}

async function readDisplayName(supabase: SupabaseClient, userId: string, email: string | null): Promise<string | null> {
  const { data, error } = await supabase.from('users').select('first_name, last_name, email').eq('id', userId).maybeSingle();

  if (error || !isUserNameRow(data)) {
    return email;
  }

  const name = formatFullName(data.first_name, data.last_name, data.email || email);

  return name || email;
}

// The extension client has no generated Database type, so the profile row is untyped here.
function isUserNameRow(value: unknown): value is UserNameRow {
  if (!isRecord(value)) {
    return false;
  }

  return typeof value.first_name === 'string' && typeof value.last_name === 'string' && typeof value.email === 'string';
}

function readEnv(value: string | undefined): string {
  return value?.trim() ?? '';
}

/** Reads the server time from database responses only. Auth keys may come from a cache, with an old Date. */
async function fetchAndReadClock(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);

  if (response.url.includes(DATABASE_API_PATH)) {
    const offset = readClockOffsetMs(response.headers.get('date'), Date.now());

    if (offset !== null) {
      setClockOffsetMs(offset);
    }
  }

  return response;
}

function withoutAuthLock<R>(name: string, acquireTimeout: number, fn: () => Promise<R>): Promise<R> {
  void name;
  void acquireTimeout;
  return fn();
}

const DATABASE_API_PATH = '/rest/v1/';
const REFRESH_BEFORE_EXPIRY_MS = 20 * 60 * 1000;
const SESSION_REJECTED_CODES: ReadonlySet<string> = new Set(['bad_jwt', 'user_not_found', 'session_expired', 'user_banned']);

interface ConnectResult {
  previous: Session | null;
  session: Session | null;
  error: AuthError | null;
}

interface SessionUser {
  id: string;
  email: string | null;
}

interface UserNameRow {
  first_name: string;
  last_name: string;
  email: string;
}
