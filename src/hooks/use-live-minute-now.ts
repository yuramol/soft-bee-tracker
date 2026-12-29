import * as React from 'react';

import { getMsUntilNextLiveMinute } from '@/lib/tracker/live-tracker';
import { getServerNow, onServerClockCorrected } from '@/lib/tracker/server-clock';

/** The current time, updated each time the running timer completes another minute. */
export function useLiveMinuteNow(startLiveDate: string | null): LiveMinuteNow {
  const [liveMinuteNow, setLiveMinuteNow] = React.useState(readNow);

  React.useEffect(() => {
    if (!startLiveDate) {
      return;
    }

    const anchor = startLiveDate;
    let timeoutId = 0;

    function scheduleNextTick() {
      timeoutId = window.setTimeout(handleTick, getMsUntilNextLiveMinute(anchor, getServerNow()) + TICK_BUFFER_MS);
    }

    function handleTick() {
      window.clearTimeout(timeoutId);
      setLiveMinuteNow(readNow());
      scheduleNextTick();
    }

    scheduleNextTick();
    // the page can show timers loaded on the server before the browser knows the server time
    const unsubscribe = onServerClockCorrected(handleTick);

    return () => {
      window.clearTimeout(timeoutId);
      unsubscribe();
    };
  }, [startLiveDate]);

  return liveMinuteNow;
}

function readNow(): LiveMinuteNow {
  return { now: new Date(), serverNow: getServerNow() };
}

const TICK_BUFFER_MS = 50;

interface LiveMinuteNow {
  // the user's own clock, for calendar days
  now: Date;
  // for how long a timer has run
  serverNow: Date;
}
