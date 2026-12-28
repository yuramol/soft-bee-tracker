import { describe, expect, it } from 'vitest';

import { buildTokenMessage, createPanelToken, readFrameMessage, readPanelMessage, readTokenMessage } from './panel';

describe('panel token', () => {
  it('is different for every panel', () => {
    expect(createPanelToken()).not.toBe(createPanelToken());
  });

  it('survives the trip to the panel', () => {
    const token = createPanelToken();
    expect(readTokenMessage(buildTokenMessage(token))).toBe(token);
  });

  it('refuses other window messages', () => {
    expect(readTokenMessage(null)).toBeNull();
    expect(readTokenMessage({ type: 'other', token: createPanelToken() })).toBeNull();
    expect(readTokenMessage(buildTokenMessage('guess'))).toBeNull();
  });
});

describe('readPanelMessage', () => {
  it('keeps layouts the panel can have', () => {
    const strip = { type: 'LAYOUT', layout: { kind: 'strip', mode: 'live', width: 320, height: 48 } };
    expect(readPanelMessage(strip)).toEqual(strip);
    expect(readPanelMessage({ type: 'LAYOUT', layout: { kind: 'dialog' } })).toEqual({ type: 'LAYOUT', layout: { kind: 'dialog' } });
    expect(readPanelMessage({ type: 'CLOSE' })).toEqual({ type: 'CLOSE' });
  });

  it('refuses a strip without a usable size', () => {
    for (const width of [0, -1, Number.NaN, 5000, '320']) {
      expect(readPanelMessage({ type: 'LAYOUT', layout: { kind: 'strip', mode: 'live', width, height: 48 } })).toBeNull();
    }
  });

  it('refuses unknown messages', () => {
    expect(readPanelMessage(undefined)).toBeNull();
    expect(readPanelMessage({ type: 'HELLO' })).toBeNull();
    expect(readPanelMessage({ type: 'LAYOUT' })).toBeNull();
  });
});

describe('readFrameMessage', () => {
  it('reads the shape of the iframe', () => {
    expect(readFrameMessage({ type: 'FRAME', kind: 'strip', availableWidth: 1280 })).toEqual({ kind: 'strip', availableWidth: 1280 });
    expect(readFrameMessage({ type: 'FRAME', kind: 'other', availableWidth: 1280 })).toBeNull();
    expect(readFrameMessage({ kind: 'strip', availableWidth: 1280 })).toBeNull();
  });
});
