import { useCallback, useEffect, useRef, useState } from 'react';

import { isTrackerStateChanged, sendExtensionRequest } from '../messaging/messaging';
import type { FinishLiveTrackerInput, StartLiveTrackerInput, Tracker, TrackerProject } from '../shared/tracker';
import type { InternalExtensionRequest } from '../shared/types';

interface TrackerController {
  tracker: Tracker | null;
  // false until the timer state was read once. a null tracker means "not tracking" only when this is true
  isKnown: boolean;
  isLoading: boolean;
  isBusy: boolean;
  error: string | null;
  refresh: (options?: RefreshOptions) => Promise<Tracker | null>;
  loadProjects: () => Promise<TrackerProject[]>;
  start: (input: StartLiveTrackerInput) => Promise<boolean>;
  pause: () => Promise<boolean>;
  resume: () => Promise<boolean>;
  // finish and discard take the id the user confirmed. the active timer can change while a dialog is open
  finish: (input: FinishLiveTrackerInput) => Promise<boolean>;
  discard: (trackerId: string) => Promise<boolean>;
  clearError: () => void;
}

interface RefreshOptions {
  silent?: boolean;
}

export function useTrackerController(isSignedIn: boolean): TrackerController {
  const [tracker, setTracker] = useState<Tracker | null>(null);
  const [isKnown, setIsKnown] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trackerRef = useRef<Tracker | null>(null);
  const refreshInFlight = useRef<Promise<Tracker | null> | null>(null);
  const isSignedInRef = useRef(isSignedIn);
  const trackerRevisionRef = useRef(0);
  const isKnownRef = useRef(false);

  function applyTracker(next: Tracker | null) {
    trackerRef.current = next;
    setTracker(next);
  }

  function applyTrackerRevision(next: Tracker | null, revision: number) {
    if (revision < trackerRevisionRef.current) {
      return;
    }

    trackerRevisionRef.current = revision;

    if (!isSignedInRef.current) {
      applyTracker(null);
      return;
    }

    applyTracker(next);

    if (!isKnownRef.current) {
      isKnownRef.current = true;
      setIsKnown(true);
      // drop the message from the failed first read
      setError(null);
    }
  }

  const refresh = useCallback(
    async (options?: RefreshOptions) => {
      if (!isSignedIn) {
        applyTracker(null);
        return null;
      }

      if (refreshInFlight.current) {
        return refreshInFlight.current;
      }

      const silent = Boolean(options?.silent);

      const task = (async () => {
        if (!silent) {
          setIsLoading(true);
        }

        const response = await sendExtensionRequest({ type: 'GET_ACTIVE_TRACKER' });

        if (!silent) {
          setIsLoading(false);
        }

        if (!response.ok) {
          setError(response.message);
          return trackerRef.current;
        }

        if (response.kind !== 'tracker') {
          setError('Unexpected extension response.');
          return trackerRef.current;
        }

        applyTrackerRevision(response.tracker, response.revision);
        return trackerRef.current;
      })();

      refreshInFlight.current = task;

      try {
        return await task;
      } finally {
        refreshInFlight.current = null;
      }
    },
    [isSignedIn]
  );

  useEffect(() => {
    let isCurrent = true;
    isSignedInRef.current = isSignedIn;

    function handleMessage(message: unknown) {
      if (!isTrackerStateChanged(message) || !isCurrent) {
        return;
      }

      applyTrackerRevision(message.tracker, message.revision);

      if (isSignedIn) {
        setIsLoading(false);
      }
    }

    chrome.runtime.onMessage.addListener(handleMessage);

    if (!isSignedIn) {
      return () => {
        isCurrent = false;
        chrome.runtime.onMessage.removeListener(handleMessage);
      };
    }

    void sendExtensionRequest({ type: 'GET_ACTIVE_TRACKER' }).then((response) => {
      if (!isCurrent) {
        return;
      }

      setIsLoading(false);

      if (!response.ok) {
        setError(response.message);
        return;
      }

      if (response.kind !== 'tracker') {
        setError('Unexpected extension response.');
        return;
      }

      applyTrackerRevision(response.tracker, response.revision);
    });

    function handleVisibilityChange() {
      if (document.visibilityState === 'visible') {
        void refresh({ silent: true });
      }
    }

    function handleWindowFocus() {
      void refresh({ silent: true });
    }

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);

    return () => {
      isCurrent = false;
      chrome.runtime.onMessage.removeListener(handleMessage);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);

      // the session ended: drop its state so the next sign-in starts clean
      applyTracker(null);
      isKnownRef.current = false;
      setIsKnown(false);
      setIsLoading(true);
      setError(null);
    };
  }, [isSignedIn, refresh]);

  const loadProjects = useCallback(async () => {
    const response = await sendExtensionRequest({ type: 'GET_PROJECTS' });

    if (!response.ok) {
      throw new Error(response.message);
    }

    if (response.kind !== 'projects') {
      throw new Error('Unexpected extension response.');
    }

    return response.projects;
  }, []);

  const runMutation = useCallback(async (request: InternalExtensionRequest) => {
    setIsBusy(true);
    setError(null);

    const response = await sendExtensionRequest(request);
    setIsBusy(false);

    if (!response.ok) {
      setError(response.message);
      return false;
    }

    if (response.kind === 'tracker') {
      applyTrackerRevision(response.tracker, response.revision);
    }

    return true;
  }, []);

  const start = useCallback((input: StartLiveTrackerInput) => runMutation({ type: 'START_LIVE_TRACKER', input }), [runMutation]);

  const pause = useCallback(async () => {
    const current = trackerRef.current;

    if (!current) {
      return false;
    }

    return runMutation({ type: 'PAUSE_LIVE_TRACKER', trackerId: current.id });
  }, [runMutation]);

  const resume = useCallback(async () => {
    const current = trackerRef.current;

    if (!current) {
      return false;
    }

    return runMutation({ type: 'RESUME_LIVE_TRACKER', trackerId: current.id });
  }, [runMutation]);

  const finish = useCallback(
    ({ trackerId, entry }: FinishLiveTrackerInput) => runMutation({ type: 'FINISH_LIVE_TRACKER', trackerId, entry }),
    [runMutation]
  );

  const discard = useCallback((trackerId: string) => runMutation({ type: 'DISCARD_LIVE_TRACKER', trackerId }), [runMutation]);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  // signed-out callers never see state left over from the previous session
  return {
    tracker: isSignedIn ? tracker : null,
    isKnown: isSignedIn && isKnown,
    isLoading: isSignedIn && isLoading,
    isBusy,
    error: isSignedIn ? error : null,
    refresh,
    loadProjects,
    start,
    pause,
    resume,
    finish,
    discard,
    clearError
  };
}
