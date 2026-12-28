const GUARDED_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'auxclick',
  'contextmenu',
  'touchstart',
  'touchmove',
  'touchend',
  'touchcancel',
  'keydown',
  'keypress',
  'keyup',
  'beforeinput',
  'input',
  'change',
  'submit'
] as const;

/**
 * Drops events that a script made instead of the user. Attach it to the shadow root:
 * its capture listeners run before the ones React adds inside.
 */
export function blockScriptedEvents(root: EventTarget): void {
  for (const type of GUARDED_EVENTS) {
    root.addEventListener(type, dropScriptedEvent, { capture: true });
  }
}

export function dropScriptedEvent(event: Pick<Event, 'isTrusted' | 'preventDefault' | 'stopImmediatePropagation'>): void {
  if (event.isTrusted) {
    return;
  }

  // Stopping the event is not enough: a scripted click still submits a form, and that submit is trusted.
  event.preventDefault();
  event.stopImmediatePropagation();
}
