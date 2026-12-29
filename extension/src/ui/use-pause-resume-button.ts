import { useRef, type MouseEvent } from 'react';

import type { Tracker } from '../shared/tracker';

interface PauseResumeButtonHandlers {
  onPointerDown: () => void;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}

/**
 * Reports the timer the button showed when the user pressed it. Pressing can also focus the window,
 * which refetches the timer and may turn Pause into Resume before the click arrives.
 */
export function usePauseResumeButton(tracker: Tracker, onPauseResume: (shown: Tracker) => void): PauseResumeButtonHandlers {
  const pressedRef = useRef<Tracker | null>(null);

  function handlePointerDown() {
    pressedRef.current = tracker;
  }

  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    // a click from the keyboard has detail 0 and no press before it
    const pressed = event.detail > 0 ? pressedRef.current : null;
    pressedRef.current = null;
    onPauseResume(pressed ?? tracker);
  }

  return { onPointerDown: handlePointerDown, onClick: handleClick };
}
