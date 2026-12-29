import { useCallback, useEffect, useRef, useState } from 'react';

import { isAuthStateChanged, sendExtensionRequest } from '../messaging/messaging';
import type { AuthState } from '../shared/types';

interface AuthController {
  state: AuthState | null;
  error: string | null;
  login: () => Promise<void>;
  logout: () => Promise<void>;
}

interface AuthControllerOptions {
  // Check the access token with getClaims/getUser instead of trusting chrome.storage.
  verify?: boolean;
}

export function useAuthController(options?: AuthControllerOptions): AuthController {
  const verify = Boolean(options?.verify);
  const [state, setState] = useState<AuthState | null>(null);
  // kept apart: the next auth update clears a read error, but must not hide why an action failed
  const [readError, setReadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const revisionRef = useRef(0);

  const apply = useCallback((next: AuthState, revision: number) => {
    if (revision < revisionRef.current) {
      return;
    }

    revisionRef.current = revision;
    setState(next);
    setReadError(null);
  }, []);

  useEffect(() => {
    let isCurrent = true;

    function applyIfCurrent(next: AuthState, revision: number) {
      if (!isCurrent) {
        return;
      }

      apply(next, revision);
    }

    function handleMessage(message: unknown) {
      if (!isAuthStateChanged(message)) {
        return;
      }

      applyIfCurrent(message.state, message.revision);
    }

    chrome.runtime.onMessage.addListener(handleMessage);

    void sendExtensionRequest({ type: 'GET_AUTH_STATE', verify }).then((response) => {
      if (!isCurrent) {
        return;
      }

      if (!response.ok) {
        setReadError(response.message);
        return;
      }

      if (response.kind !== 'auth') {
        setReadError('Unexpected extension response.');
        return;
      }

      applyIfCurrent(response.state, response.revision);
    });

    return () => {
      isCurrent = false;
      chrome.runtime.onMessage.removeListener(handleMessage);
    };
  }, [apply, verify]);

  async function login(): Promise<void> {
    setReadError(null);
    setActionError(null);
    const response = await sendExtensionRequest({ type: 'OPEN_LOGIN' });

    if (!response.ok) {
      setActionError(response.message);
    }
  }

  async function logout(): Promise<void> {
    setReadError(null);
    setActionError(null);
    const response = await sendExtensionRequest({ type: 'CLEAR_SESSION' });

    if (!response.ok) {
      setActionError(response.message);
      return;
    }

    if (response.kind !== 'auth') {
      setActionError('Unexpected extension response.');
      return;
    }

    apply(response.state, response.revision);
  }

  return { state, error: actionError ?? readError, login, logout };
}
