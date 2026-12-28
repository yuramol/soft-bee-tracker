import { PANEL_PORT, readFrameMessage, readTokenMessage, type PanelFrameState, type PanelMessage } from '../messaging/panel';

/**
 * Connects to the content script in this tab. It answers only when the token is the one it
 * gave to its own iframe, so a panel embedded by a site never gets past this step.
 */
export function waitForHost(onAccept: (port: chrome.runtime.Port, frame: PanelFrameState) => void): void {
  let isAccepted = false;

  if (window.parent === window) {
    return;
  }

  window.addEventListener('message', (event) => {
    const token = readTokenMessage(event.data);

    if (!token || event.source !== window.parent || isAccepted) {
      return;
    }

    void connect(token);
  });

  async function connect(token: string) {
    const tab = await chrome.tabs.getCurrent();

    if (tab?.id === undefined) {
      return;
    }

    const port = chrome.tabs.connect(tab.id, { name: PANEL_PORT, frameId: 0 });

    port.onMessage.addListener(function handleFirstFrame(value: unknown) {
      const frame = readFrameMessage(value);

      if (!frame || isAccepted) {
        return;
      }

      isAccepted = true;
      port.onMessage.removeListener(handleFirstFrame);
      onAccept(port, frame);
    });

    sendPanelMessage(port, { type: 'HELLO', token });
  }
}

export function sendPanelMessage(port: chrome.runtime.Port, message: PanelMessage): void {
  try {
    port.postMessage(message);
  } catch {
    // The page is closing the panel.
  }
}
