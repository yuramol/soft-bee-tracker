import { isRecord } from './record';

/**
 * True for the access token of a read-only agent account. The auth hook puts bot_owner_id
 * on every agent token (null once the owner is gone), and on no other token.
 * The signature is not checked: this only decides whether to drop a session, never to trust one.
 */
export function isAgentAccessToken(accessToken: string): boolean {
  const claims = readClaims(accessToken);

  return claims !== null && 'bot_owner_id' in claims;
}

function readClaims(accessToken: string): Record<string, unknown> | null {
  const payload = accessToken.split('.')[1];

  if (!payload) {
    return null;
  }

  try {
    // Non-ASCII claim values come out garbled, which doesn't matter: only a key name is read.
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));

    return isRecord(claims) ? claims : null;
  } catch {
    return null;
  }
}
