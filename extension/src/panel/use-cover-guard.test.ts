import { describe, expect, it } from 'vitest';

import { isFullyVisible } from './use-cover-guard';

describe('isFullyVisible', () => {
  it('needs the whole panel in view with nothing over it', () => {
    expect(isFullyVisible({ isVisible: true, intersectionRatio: 1 })).toBe(true);
    expect(isFullyVisible({ isVisible: true, intersectionRatio: 0.99 })).toBe(true);
    expect(isFullyVisible({ isVisible: true, intersectionRatio: 0.5 })).toBe(false);
    expect(isFullyVisible({ isVisible: false, intersectionRatio: 1 })).toBe(false);
  });

  it('counts as covered when the browser does not track visibility', () => {
    expect(isFullyVisible({ intersectionRatio: 1 })).toBe(false);
  });
});
