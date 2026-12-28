import { useEffect, useState } from 'react';

// Long enough for a person to see what they are about to click.
const SETTLE_MS = 500;
// Chrome refuses to track visibility more often than this.
const TRACKING_DELAY_MS = 100;
// A little less than 1, because the strip rarely ends on a whole pixel.
const MIN_VISIBLE_RATIO = 0.98;

/**
 * Stops a website from tricking the user into clicking the panel. Every button does nothing until
 * the panel has been fully visible for a moment: not covered, see-through, cropped or shrunk.
 * Buttons marked `data-harmless` always work.
 *
 * @param target selector of what must be visible
 * @returns true after a click was refused because something covers the panel
 */
export function useCoverGuard(target: string): boolean {
  const [isRefused, setIsRefused] = useState(false);

  useEffect(() => {
    const element = document.querySelector(target);
    let status: CoverStatus = 'settling';
    let isVisible: boolean | null = null;
    let timer: number | undefined;

    function applyStatus(next: CoverStatus) {
      status = next;
      document.documentElement.dataset.cover = next;

      if (next === 'clear') {
        setIsRefused(false);
      }
    }

    function handleEntries(entries: IntersectionObserverEntry[]) {
      const next = isFullyVisible(entries[entries.length - 1]);

      if (next === isVisible) {
        return;
      }

      isVisible = next;
      applyStatus('settling');
      window.clearTimeout(timer);
      timer = window.setTimeout(() => applyStatus(next ? 'clear' : 'covered'), SETTLE_MS);
    }

    function handleAction(event: Event) {
      if (status === 'clear' || !isGuarded(event)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();

      if (status === 'covered') {
        setIsRefused(true);
      }
    }

    const options: VisibilityObserverInit = {
      threshold: [0, MIN_VISIBLE_RATIO, 1],
      trackVisibility: true,
      delay: TRACKING_DELAY_MS
    };
    const observer = new IntersectionObserver(handleEntries, options);

    applyStatus('settling');

    if (element) {
      observer.observe(element);
    }

    // Capture on the document runs before React sees the event.
    document.addEventListener('click', handleAction, true);
    document.addEventListener('submit', handleAction, true);

    return () => {
      observer.disconnect();
      window.clearTimeout(timer);
      document.removeEventListener('click', handleAction, true);
      document.removeEventListener('submit', handleAction, true);
      setIsRefused(false);
    };
  }, [target]);

  return isRefused;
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

type CoverStatus = 'settling' | 'clear' | 'covered';

// Chrome's visibility tracking (Intersection Observer v2) is not in TypeScript's DOM types.
interface VisibilityObserverInit extends IntersectionObserverInit {
  trackVisibility: boolean;
  delay: number;
}

interface VisibilityEntry {
  intersectionRatio: number;
  isVisible?: boolean;
}
