import { useEffect, useRef, useState } from 'react';

// How long the panel must be visible after the website or the browser changed what is on screen.
const SETTLE_MS = 250;
// After a switch between the strip and a dialog, Chrome can say "not visible" for about 200 ms while the iframe changes its shape.
const SWITCH_GRACE_MS = 300;
const EARLY_HINT_MS = 2000;
// Chrome refuses to track visibility more often than this.
const TRACKING_DELAY_MS = 100;
// A little less than 1, because the strip rarely ends on a whole pixel.
const MIN_VISIBLE_RATIO = 0.98;

/**
 * Stops a website from tricking the user into clicking the panel. Buttons do nothing while the panel
 * is covered, see-through, cropped or shrunk, and for a moment after it appears, after the user
 * returns to the tab and after a cover is gone. Buttons marked `data-harmless` always work.
 *
 * Switching between the strip and a dialog is the user's own action, so it starts no new wait.
 *
 * @param surface what the user sees now; null while the iframe changes its shape
 * @returns why the last click was refused
 */
export function useCoverGuard(surface: GuardedSurface | null): Refusal | null {
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // Refs, because both outlive a switch between the strip and a dialog.
  const statusRef = useRef<CoverStatus>('settling');
  const switchCountRef = useRef(0);

  useEffect(() => {
    const element = surface ? document.querySelector(`.${surface}`) : null;
    let graceEnd = statusRef.current === 'clear' ? performance.now() + SWITCH_GRACE_MS : 0;
    let isVisible: boolean | null = null;
    let timer: number | undefined;

    function applyStatus(next: CoverStatus) {
      statusRef.current = next;
      document.documentElement.dataset.cover = next;

      if (next === 'clear') {
        setRefusal((current) => (current === 'covered' ? null : current));
      }
    }

    function handleEntries(entries: IntersectionObserverEntry[]) {
      const next = isFullyVisible(entries[entries.length - 1]);

      if (next === isVisible) {
        return;
      }

      isVisible = next;
      window.clearTimeout(timer);

      if (next && statusRef.current === 'clear') {
        return;
      }

      const graceLeft = graceEnd - performance.now();

      if (graceLeft > 0) {
        handleSwitchEntry(next, graceLeft);
        return;
      }

      applyStatus('settling');
      timer = window.setTimeout(() => applyStatus(next ? 'clear' : 'covered'), SETTLE_MS);
    }

    function handleSwitchEntry(next: boolean, graceLeft: number) {
      if (next) {
        applyStatus('clear');
        return;
      }

      // A dialog can start, save or discard a timer, so it never takes a click while Chrome calls it not visible.
      if (surface === 'dialog') {
        applyStatus('settling');
      }

      timer = window.setTimeout(() => applyStatus('covered'), graceLeft);
    }

    // Chrome reports a hidden tab as not visible and may never correct it after the user returns, so ask again.
    function handleVisibilityChange() {
      if (document.visibilityState !== 'visible') {
        return;
      }

      isVisible = null;
      graceEnd = 0;
      window.clearTimeout(timer);
      applyStatus('settling');

      if (element) {
        observer.unobserve(element);
        observer.observe(element);
      }
    }

    const options: VisibilityObserverInit = {
      threshold: [0, MIN_VISIBLE_RATIO, 1],
      trackVisibility: true,
      delay: TRACKING_DELAY_MS
    };
    const observer = new IntersectionObserver(handleEntries, options);

    switchCountRef.current += 1;
    applyStatus(statusRef.current === 'clear' ? 'clear' : 'settling');

    if (element) {
      observer.observe(element);
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      setRefusal(null);
    };
  }, [surface]);

  useEffect(() => {
    let firstClickSwitchCount = 0;
    let hintTimer: number | undefined;

    /** True for the second click of a double-click whose first click opened or closed a dialog. */
    function isLeftoverClick(event: Event): boolean {
      if (!(event instanceof MouseEvent)) {
        return false;
      }

      if (event.detail <= 1) {
        firstClickSwitchCount = switchCountRef.current;
        return false;
      }

      return firstClickSwitchCount !== switchCountRef.current;
    }

    function handleAction(event: Event) {
      const isLeftover = isLeftoverClick(event);

      if (!isGuarded(event)) {
        return;
      }

      window.clearTimeout(hintTimer);

      if (statusRef.current === 'clear' && !isLeftover) {
        setRefusal(null);
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (statusRef.current === 'covered') {
        setRefusal('covered');
      } else if (statusRef.current === 'settling') {
        setRefusal('early');
        hintTimer = window.setTimeout(() => setRefusal((current) => (current === 'early' ? null : current)), EARLY_HINT_MS);
      }
    }

    // Capture on the document runs before React sees the event.
    document.addEventListener('click', handleAction, true);
    document.addEventListener('submit', handleAction, true);

    return () => {
      window.clearTimeout(hintTimer);
      document.removeEventListener('click', handleAction, true);
      document.removeEventListener('submit', handleAction, true);
    };
  }, []);

  return refusal;
}

/** Without visibility tracking `isVisible` is missing, and the panel counts as covered. */
export function isFullyVisible(entry: VisibilityEntry): boolean {
  return entry.isVisible === true && entry.intersectionRatio >= MIN_VISIBLE_RATIO;
}

function isGuarded(event: Event): boolean {
  if (event.type === 'submit') {
    return true;
  }

  const button = event.target instanceof Element ? event.target.closest('button') : null;
  return button !== null && !button.hasAttribute('data-harmless');
}

/** Both are class names in the panel. */
type GuardedSurface = 'strip' | 'dialog';

type CoverStatus = 'settling' | 'clear' | 'covered';

/** `early`: the panel has not been visible long enough yet. */
type Refusal = 'covered' | 'early';

// Chrome's visibility tracking (Intersection Observer v2) is not in TypeScript's DOM types.
interface VisibilityObserverInit extends IntersectionObserverInit {
  trackVisibility: boolean;
  delay: number;
}

interface VisibilityEntry {
  intersectionRatio: number;
  isVisible?: boolean;
}
