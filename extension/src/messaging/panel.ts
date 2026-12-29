import { isRecord } from '../shared/record';

/** The extension page that shows the tracker panel. The site embeds it but can't read or script it. */
export const PANEL_PATH = 'src/panel/index.html';
export const PANEL_PORT = 'soft-bee-panel';

const PANEL_TOKEN = 'soft-bee-panel-token';
const TOKEN_BYTES = 16;
const TOKEN_PATTERN = /^[0-9a-f]{32}$/;
// No real panel is larger. Keeps a broken measurement from covering the site.
const MAX_STRIP_SIZE = 2000;

/** crypto.randomUUID is missing on http pages, where the content script also runs. */
export function createPanelToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function buildTokenMessage(token: string): PanelTokenMessage {
  return { type: PANEL_TOKEN, token };
}

export function readTokenMessage(value: unknown): string | null {
  if (!isRecord(value) || value.type !== PANEL_TOKEN) {
    return null;
  }

  return typeof value.token === 'string' && TOKEN_PATTERN.test(value.token) ? value.token : null;
}

/** Reads what the panel sends to the content script. */
export function readPanelMessage(value: unknown): PanelMessage | null {
  if (!isRecord(value)) {
    return null;
  }

  if (value.type === 'CLOSE') {
    return { type: 'CLOSE' };
  }

  if (value.type === 'HELLO') {
    return typeof value.token === 'string' ? { type: 'HELLO', token: value.token } : null;
  }

  if (value.type !== 'LAYOUT' || !isRecord(value.layout)) {
    return null;
  }

  const { kind, mode, width, height } = value.layout;

  if (kind === 'dialog') {
    return { type: 'LAYOUT', layout: { kind } };
  }

  if (kind === 'strip' && (mode === 'live' || mode === 'idle') && isStripSize(width) && isStripSize(height)) {
    return { type: 'LAYOUT', layout: { kind, mode, width, height } };
  }

  return null;
}

/** Reads what the content script sends to the panel. */
export function readFrameMessage(value: unknown): PanelFrameState | null {
  if (!isRecord(value) || value.type !== 'FRAME') {
    return null;
  }

  if ((value.kind !== 'strip' && value.kind !== 'dialog') || typeof value.availableWidth !== 'number') {
    return null;
  }

  return { kind: value.kind, availableWidth: value.availableWidth };
}

function isStripSize(value: unknown): value is number {
  return typeof value === 'number' && value > 0 && value <= MAX_STRIP_SIZE;
}

export interface StripLayout {
  kind: 'strip';
  mode: 'live' | 'idle';
  width: number;
  height: number;
}

/** A dialog covers the whole viewport; the strip is as large as its content. */
export type PanelLayout = StripLayout | { kind: 'dialog' };

export type PanelMessage = { type: 'HELLO'; token: string } | { type: 'LAYOUT'; layout: PanelLayout } | { type: 'CLOSE' };

/** The shape the iframe currently has on the page. */
export interface PanelFrameState {
  kind: PanelLayout['kind'];
  /** How wide the strip may get without leaving the page. */
  availableWidth: number;
}

export type PanelFrameMessage = PanelFrameState & { type: 'FRAME' };

interface PanelTokenMessage {
  type: typeof PANEL_TOKEN;
  token: string;
}
