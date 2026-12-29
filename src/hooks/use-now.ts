import * as React from 'react';

import { getServerNow } from '@/lib/tracker/server-clock';

/** Server time, updated every `intervalMs` while ticking. */
export function useNow(isTicking: boolean, intervalMs = 1000): Date {
  const [now, setNow] = React.useState(() => getServerNow());

  React.useEffect(() => {
    if (!isTicking) {
      return;
    }

    const intervalId = window.setInterval(() => setNow(getServerNow()), intervalMs);

    return () => window.clearInterval(intervalId);
  }, [isTicking, intervalMs]);

  return now;
}
