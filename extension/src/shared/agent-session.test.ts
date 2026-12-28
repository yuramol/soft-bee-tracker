import { describe, expect, it } from 'vitest';

import { isAgentAccessToken } from './agent-session';

describe('isAgentAccessToken', () => {
  it.each([{ bot_owner_id: 'user-1' }, { bot_owner_id: null }])('recognizes an agent by its claim %j', (claims) => {
    expect(isAgentAccessToken(buildToken({ sub: 'bot-1', ...claims }))).toBe(true);
  });

  it('leaves an ordinary user alone', () => {
    expect(isAgentAccessToken(buildToken({ sub: 'user-1', user_role: 'admin' }))).toBe(false);
  });

  it('reads a payload with url-safe characters and non-ASCII values', () => {
    const token = buildToken({ sub: 'bot-1', name: 'Юрій ÿ?>~', bot_owner_id: 'user-1' });

    expect(token).toMatch(/[-_]/);
    expect(isAgentAccessToken(token)).toBe(true);
  });

  it.each(['', 'not-a-jwt', 'a.%%%.c', `a.${Buffer.from('null').toString('base64url')}.c`])('ignores a malformed token %j', (token) => {
    expect(isAgentAccessToken(token)).toBe(false);
  });
});

function buildToken(claims: Record<string, string | null>): string {
  return `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
}
