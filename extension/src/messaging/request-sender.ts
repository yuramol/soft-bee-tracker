import type { InternalExtensionRequest } from '../shared/types';

export const POPUP_PATH = 'src/popup/index.html';

/**
 * Content scripts share a process with the website, so a request from one is trusted the least:
 * it may only ask how to draw the button. Logging out is for the popup.
 * Chrome fills in the sender; the message can't change it.
 */
export function isRequestAllowed(request: InternalExtensionRequest, sender: RequestSender, extension: ExtensionIdentity): boolean {
  if (sender.id !== extension.id) {
    return false;
  }

  if (request.type === 'GET_BUTTON_STATE') {
    return true;
  }

  const isExtensionPage = sender.origin === extension.baseUrl.replace(/\/$/, '') && Boolean(sender.url?.startsWith(extension.baseUrl));

  if (!isExtensionPage) {
    return false;
  }

  return request.type !== 'CLEAR_SESSION' || sender.url?.split(/[?#]/)[0] === `${extension.baseUrl}${POPUP_PATH}`;
}

export interface RequestSender {
  id?: string;
  url?: string;
  origin?: string;
}

export interface ExtensionIdentity {
  id: string;
  /** chrome.runtime.getURL(''), with the trailing slash. */
  baseUrl: string;
}
