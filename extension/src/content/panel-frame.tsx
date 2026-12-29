import { useCallback, useEffect, useRef, useState } from 'react';

import {
  buildTokenMessage,
  createPanelToken,
  PANEL_PATH,
  PANEL_PORT,
  readPanelMessage,
  type PanelFrameMessage,
  type PanelLayout
} from '../messaging/panel';
import content from '../ui/content.json';
import { isExtensionConnected, useExtensionConnected } from './extension-connection';
import type { PanelPlacement } from './fab-position';

const CONNECT_TIMEOUT_MS = 5000;

interface PanelFrameProps {
  id: string;
  placement: PanelPlacement;
  onClose: () => void;
  onLayoutKindChange: (kind: PanelLayout['kind']) => void;
}

/**
 * The tracker panel in an iframe on the extension's own origin. The site can't read it,
 * script it, or see what the user types there.
 */
export function PanelFrame({ id, placement, onClose, onLayoutKindChange }: PanelFrameProps) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [token] = useState(createPanelToken);
  const [port, setPort] = useState<chrome.runtime.Port | null>(null);
  const [layout, setLayout] = useState<PanelLayout | null>(null);
  const [isBlocked, setIsBlocked] = useState(false);
  const isConnected = useExtensionConnected();
  // Without the extension the panel can't ask to close its dialog, which would keep covering the page.
  const kind = isConnected ? (layout?.kind ?? 'strip') : 'strip';
  const { availableWidth } = placement;

  useEffect(() => {
    // Even reading onConnect throws then.
    if (!isExtensionConnected()) {
      return;
    }

    let accepted: chrome.runtime.Port | null = null;

    function handleConnect(candidate: chrome.runtime.Port) {
      if (candidate.name !== PANEL_PORT || candidate.sender?.id !== chrome.runtime.id) {
        return;
      }

      candidate.onMessage.addListener((value: unknown) => {
        const message = readPanelMessage(value);

        if (candidate === accepted) {
          handlePanelMessage(message);
          return;
        }

        // A site can embed the panel page itself, but it never learns this token.
        if (accepted || message?.type !== 'HELLO' || message.token !== token) {
          candidate.disconnect();
          return;
        }

        accepted = candidate;
        setPort(candidate);
      });

      candidate.onDisconnect.addListener(() => {
        if (candidate === accepted) {
          onClose();
        }
      });
    }

    function handlePanelMessage(message: ReturnType<typeof readPanelMessage>) {
      if (message?.type === 'CLOSE') {
        onClose();
      } else if (message?.type === 'LAYOUT') {
        setLayout(message.layout);
      }
    }

    chrome.runtime.onConnect.addListener(handleConnect);

    return () => {
      chrome.runtime.onConnect.removeListener(handleConnect);

      if (isExtensionConnected()) {
        accepted?.disconnect();
      }
    };
  }, [onClose, token]);

  useEffect(() => {
    if (port) {
      return;
    }

    const timer = window.setTimeout(() => setIsBlocked(true), CONNECT_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [port]);

  // Runs after the iframe has its new shape, so the panel knows what it can show.
  useEffect(() => {
    if (isExtensionConnected()) {
      port?.postMessage({ type: 'FRAME', kind, availableWidth } satisfies PanelFrameMessage);
    }
  }, [port, kind, availableWidth]);

  useEffect(() => {
    onLayoutKindChange(kind);
  }, [kind, onLayoutKindChange]);

  const handleLoad = useCallback(() => {
    if (!isExtensionConnected()) {
      return;
    }

    // The target origin keeps the token from any other document the frame could hold.
    frameRef.current?.contentWindow?.postMessage(buildTokenMessage(token), new URL(chrome.runtime.getURL('')).origin);
  }, [token]);

  if (!isConnected || (isBlocked && !port)) {
    return (
      <p id={id} className='panel-blocked' role='status' style={{ ...placement.style, maxWidth: Math.min(320, availableWidth) }}>
        {isConnected ? content.fab.blocked : content.fab.disconnected}
      </p>
    );
  }

  return (
    <iframe
      ref={frameRef}
      id={id}
      className='panel-frame'
      title={content.fab.region}
      src={chrome.runtime.getURL(PANEL_PATH)}
      data-ready={layout ? 'true' : 'false'}
      data-kind={kind}
      data-mode={layout?.kind === 'strip' ? layout.mode : undefined}
      style={kind === 'dialog' ? undefined : { ...placement.style, ...getStripSize(layout) }}
      onLoad={handleLoad}
    />
  );
}

function getStripSize(layout: PanelLayout | null) {
  return layout?.kind === 'strip' ? { width: layout.width, height: layout.height } : null;
}
