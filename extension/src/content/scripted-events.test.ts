import { describe, expect, it, vi } from 'vitest';

import { blockScriptedEvents, dropScriptedEvent } from './scripted-events';

describe('blockScriptedEvents', () => {
  it.each(['pointerdown', 'pointerup', 'click', 'keydown', 'input', 'submit'])('drops a scripted %s', (type) => {
    const root = new EventTarget();
    const handler = vi.fn();
    blockScriptedEvents(root);
    root.addEventListener(type, handler);

    const event = new Event(type, { bubbles: true, cancelable: true });
    root.dispatchEvent(event);

    expect(handler).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it('leaves real user events alone', () => {
    const event = { isTrusted: true, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() };
    dropScriptedEvent(event);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(event.stopImmediatePropagation).not.toHaveBeenCalled();
  });
});
