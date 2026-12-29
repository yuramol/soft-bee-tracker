import { useEffect, useState } from 'react';

import { getServerNow } from '../lib/server-clock';

/** Server time, updated every second. */
export function useNow(isEnabled: boolean): Date {
  const [now, setNow] = useState(() => getServerNow());

  useEffect(() => {
    if (!isEnabled) {
      return;
    }

    const timer = window.setInterval(() => {
      setNow(getServerNow());
    }, 1000);

    return () => {
      window.clearInterval(timer);
    };
  }, [isEnabled]);

  return now;
}
