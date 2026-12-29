import { useEffect, useState } from 'react';

import { isButtonStateChanged, sendExtensionRequest } from '../messaging/messaging';
import type { ButtonState } from '../shared/types';

const UNKNOWN_STATE: ButtonState = { isSignedOut: null, isTracking: null };

/** All the button knows about the user. Names, projects and timers stay in the panel. */
export function useButtonState(): ButtonState {
  const [state, setState] = useState(UNKNOWN_STATE);

  useEffect(() => {
    let isCurrent = true;

    function apply(next: ButtonState) {
      if (!isCurrent) {
        return;
      }

      // null means the worker could not tell, so keep what the button already shows
      setState((previous) => ({
        isSignedOut: next.isSignedOut ?? previous.isSignedOut,
        isTracking: next.isTracking ?? previous.isTracking
      }));
    }

    async function refresh(verify: boolean) {
      const response = await sendExtensionRequest({ type: 'GET_BUTTON_STATE', verify });

      if (response.ok && response.kind === 'button') {
        apply(response.state);
      }
    }

    function handleMessage(message: unknown) {
      if (isButtonStateChanged(message)) {
        apply(message.state);
      }
    }

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        void refresh(false);
      }
    }

    function handleWindowFocus() {
      void refresh(false);
    }

    chrome.runtime.onMessage.addListener(handleMessage);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    void refresh(true);

    return () => {
      isCurrent = false;
      chrome.runtime.onMessage.removeListener(handleMessage);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, []);

  return state;
}
