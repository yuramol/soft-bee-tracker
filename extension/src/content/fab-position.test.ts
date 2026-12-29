import { describe, expect, it } from 'vitest';

import { placePanel } from './fab-position';

describe('placePanel', () => {
  it('puts the panel on the side with more room', () => {
    const viewport = { width: 1000, height: 800 };
    expect(placePanel({ left: 932, top: 600 }, viewport)).toEqual({
      availableWidth: 908,
      style: { top: 'auto', bottom: 0, right: 60 }
    });
    expect(placePanel({ left: 16, top: 600 }, viewport)).toEqual({
      availableWidth: 908,
      style: { top: 'auto', bottom: 0, left: 60 }
    });
  });

  it('opens downward in the upper half of the window and upward in the lower half', () => {
    const viewport = { width: 1000, height: 800 };
    expect(placePanel({ left: 932, top: 399 }, viewport).style).toEqual({ top: 0, right: 60 });
    expect(placePanel({ left: 932, top: 400 }, viewport).style).toEqual({ top: 'auto', bottom: 0, right: 60 });
  });

  it('goes above or below a button in the middle of a narrow window', () => {
    const viewport = { width: 420, height: 800 };
    expect(placePanel({ left: 184, top: 16 }, viewport)).toEqual({ availableWidth: 388, style: { top: 60, left: -168 } });
    expect(placePanel({ left: 220, top: 732 }, viewport)).toEqual({
      availableWidth: 388,
      style: { top: 'auto', bottom: 60, right: -132 }
    });
  });

  it.each([320, 420, 600, 1000])('keeps the panel inside a %ipx window', (width) => {
    for (let left = 16; left <= width - 68; left += 1) {
      const { availableWidth, style } = placePanel({ left, top: 16 }, { width, height: 600 });
      const start = style.left === undefined ? left + 52 - (style.right ?? 0) - availableWidth : left + style.left;

      expect(start).toBeGreaterThanOrEqual(16);
      expect(start + availableWidth).toBeLessThanOrEqual(width - 16);
      expect(availableWidth).toBeGreaterThanOrEqual(220);
    }
  });
});
