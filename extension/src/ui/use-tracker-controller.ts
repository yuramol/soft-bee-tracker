import { useCallback, useEffect, useRef, useState } from 'react';

import { setClockOffsetMs } from '../lib/server-clock';
import { isTrackerStateChanged, sendExtensionRequest } from '../messaging/messaging';
import type { FinishLiveTrackerInput, StartLiveTrackerInput, Tracker, TrackerProject } from '../shared/tracker';
import type { InternalExtensionRequest, TrackerStateChangedMessage, TrackerSuccessResponse } from '../shared/types';

interface TrackerController {
  tracker: Tracker | null;
  // false until the timer state was read once. a null tracker means "not tracking" only when this is true
  isKnown: boolean;
  isLoading: boolean;
  isBusy: boolean;
  error: string | null;
  refresh: (options?: RefreshOptions) => Promise<Tracker | null>;
  loadProjects: () => Promise<TrackerProject[]>;
  // checks for an active timer first. resolves to false when there is one, or when a start is already running
  start: (input: StartLiveTrackerInput) => Promise<boolean>;
  // these take the id of the timer the user saw. the active timer can change before they act on it
  pause: (trackerId: string) => Promise<boolean>;
  resume: (trackerId: string) => Promise<boolean>;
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
  // kept apart: the next successful read clears a read error, but must not hide why an action failed
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const trackerRef = useRef<Tracker | null>(null);
  const refreshInFlight = useRef<Promise<Tracker | null> | null>(null);
  const isStartingRef = useRef(false);
  const isSignedInRef = useRef(isSignedIn);
  const trackerRevisionRef = useRef(0);
  const isKnownRef = useRef(false);

  function applyTracker(next: Tracker | null) {
    trackerRef.current = next;
    setTracker(next);
  }

  function applyTrackerUpdate({ tracker: next, revision, clockOffsetMs }: TrackerStateChangedMessage | TrackerSuccessResponse) {
    if (revision < trackerRevisionRef.current) {
      return;
    }

    trackerRevisionRef.current = revision;
    setClockOffsetMs(clockOffsetMs);

    if (!isSignedInRef.current) {
      applyTracker(null);
      return;
    }

    applyTracker(next);
    setReadError(null);

    if (!isKnownRef.current) {
      isKnownRef.current = true;
      setIsKnown(true);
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
          setReadError(response.message);
          return trackerRef.current;
        }

        if (response.kind !== 'tracker') {
          setReadError('Unexpected extension response.');
          return trackerRef.current;
        }

        applyTrackerUpdate(response);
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

      applyTrackerUpdate(message);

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
        setReadError(response.message);
        return;
      }

      if (response.kind !== 'tracker') {
        setReadError('Unexpected extension response.');
        return;
      }

      applyTrackerUpdate(response);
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
      setReadError(null);
      setActionError(null);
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
    setReadError(null);
    setActionError(null);

    const response = await sendExtensionRequest(request);
    setIsBusy(false);

    if (!response.ok) {
      setActionError(response.message);
      return false;
    }

    if (response.kind === 'tracker') {
      applyTrackerUpdate(response);
    }

    return true;
  }, []);

  const start = useCallback(
    async (input: StartLiveTrackerInput) => {
      // isBusy disables the button only after a render, so the ref stops the second click of a double-click
      if (isStartingRef.current) {
        return false;
      }

      isStartingRef.current = true;
      setIsBusy(true);

      try {
        const active = await refresh({ silent: true });

        if (active) {
          return false;
        }

        return await runMutation({ type: 'START_LIVE_TRACKER', input });
      } finally {
        isStartingRef.current = false;
        setIsBusy(false);
      }
    },
    [refresh, runMutation]
  );

  const pause = useCallback((trackerId: string) => runMutation({ type: 'PAUSE_LIVE_TRACKER', trackerId }), [runMutation]);

  const resume = useCallback((trackerId: string) => runMutation({ type: 'RESUME_LIVE_TRACKER', trackerId }), [runMutation]);

  const finish = useCallback(
    ({ trackerId, entry }: FinishLiveTrackerInput) => runMutation({ type: 'FINISH_LIVE_TRACKER', trackerId, entry }),
    [runMutation]
  );

  const discard = useCallback((trackerId: string) => runMutation({ type: 'DISCARD_LIVE_TRACKER', trackerId }), [runMutation]);

  const clearError = useCallback(() => {
    setReadError(null);
    setActionError(null);
  }, []);

  // signed-out callers never see state left over from the previous session
  return {
    tracker: isSignedIn ? tracker : null,
    isKnown: isSignedIn && isKnown,
    isLoading: isSignedIn && isLoading,
    isBusy,
    error: isSignedIn ? (actionError ?? readError) : null,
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
