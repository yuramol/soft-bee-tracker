import { FAB_SETTINGS_AREA, FAB_POSITION_KEY, fabSettings } from '../shared/fab-settings';

export interface FabPosition {
  left: number;
  top: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

export interface PanelPlacement {
  availableWidth: number;
  /** Offsets from the button. */
  style: { top?: number | 'auto'; right?: number; bottom?: number; left?: number };
}

export type FabEdge = 'left' | 'right' | 'top' | 'bottom';

/** Global, viewport-independent FAB placement (same on every page). */
export interface FabPositionAnchor {
  edge: FabEdge;
  /** Distance along the free axis from EDGE_GAP (left/right → from top; top/bottom → from left). */
  offset: number;
}

const FAB_WIDTH = 52;
const FAB_HEIGHT = 52;
const EDGE_GAP = 16;
const DEFAULT_BOTTOM_OFFSET = 88;
const PANEL_GAP = 8;
// The compact strip still fits here. With less room beside the button, the panel goes above or below it.
const MIN_PANEL_WIDTH = 220;

export function defaultFabPosition(): FabPosition {
  return fromFabAnchor(defaultFabAnchor(), FAB_WIDTH, FAB_HEIGHT);
}

export function defaultFabAnchor(): FabPositionAnchor {
  return {
    edge: 'right',
    offset: Math.max(EDGE_GAP, window.innerHeight - DEFAULT_BOTTOM_OFFSET - FAB_HEIGHT - EDGE_GAP)
  };
}

/**
 * Keep the FAB on the page perimeter only: left/right/top/bottom rails
 * that are one FAB-size wide (plus EDGE_GAP inset from the viewport).
 */
export function clampFabPosition(position: FabPosition, width: number, height: number): FabPosition {
  const minLeft = EDGE_GAP;
  const minTop = EDGE_GAP;
  const maxLeft = Math.max(EDGE_GAP, window.innerWidth - width - EDGE_GAP);
  const maxTop = Math.max(EDGE_GAP, window.innerHeight - height - EDGE_GAP);

  const left = Math.min(Math.max(minLeft, position.left), maxLeft);
  const top = Math.min(Math.max(minTop, position.top), maxTop);

  const distLeft = left - minLeft;
  const distRight = maxLeft - left;
  const distTop = top - minTop;
  const distBottom = maxTop - top;
  const nearest = Math.min(distLeft, distRight, distTop, distBottom);

  if (nearest === distLeft) {
    return { left: minLeft, top };
  }

  if (nearest === distRight) {
    return { left: maxLeft, top };
  }

  if (nearest === distTop) {
    return { left, top: minTop };
  }

  return { left, top: maxTop };
}

/** Where the panel fits next to the button, and how wide it may get there. */
export function placePanel(position: FabPosition, viewport: ViewportSize): PanelPlacement {
  const isStart = position.left < viewport.width / 2;
  const freeStart = position.left;
  const freeEnd = viewport.width - position.left - FAB_WIDTH;
  // The panel grows when an error appears, so it opens toward the larger part of the window.
  const opensUpward = position.top >= viewport.height / 2;
  const besideWidth = (isStart ? freeEnd : freeStart) - PANEL_GAP - EDGE_GAP;

  if (besideWidth >= MIN_PANEL_WIDTH) {
    const offset = FAB_WIDTH + PANEL_GAP;
    const vertical = opensUpward ? { top: 'auto' as const, bottom: 0 } : { top: 0 };

    return { availableWidth: besideWidth, style: { ...vertical, ...(isStart ? { left: offset } : { right: offset }) } };
  }

  const offset = FAB_HEIGHT + PANEL_GAP;
  const vertical = opensUpward ? { top: 'auto' as const, bottom: offset } : { top: offset };

  return {
    availableWidth: viewport.width - 2 * EDGE_GAP,
    // Measured from the button, so the panel starts at the edge of the page.
    style: { ...vertical, ...(isStart ? { left: EDGE_GAP - freeStart } : { right: EDGE_GAP - freeEnd }) }
  };
}

export function toFabAnchor(position: FabPosition, width: number, height: number): FabPositionAnchor {
  const clamped = clampFabPosition(position, width, height);
  const minLeft = EDGE_GAP;
  const minTop = EDGE_GAP;
  const maxLeft = Math.max(EDGE_GAP, window.innerWidth - width - EDGE_GAP);

  if (clamped.left <= minLeft) {
    return { edge: 'left', offset: clamped.top };
  }

  if (clamped.left >= maxLeft) {
    return { edge: 'right', offset: clamped.top };
  }

  if (clamped.top <= minTop) {
    return { edge: 'top', offset: clamped.left };
  }

  return { edge: 'bottom', offset: clamped.left };
}

export function fromFabAnchor(anchor: FabPositionAnchor, width: number, height: number): FabPosition {
  const minLeft = EDGE_GAP;
  const minTop = EDGE_GAP;
  const maxLeft = Math.max(EDGE_GAP, window.innerWidth - width - EDGE_GAP);
  const maxTop = Math.max(EDGE_GAP, window.innerHeight - height - EDGE_GAP);

  if (anchor.edge === 'left') {
    return { left: minLeft, top: clampOffset(anchor.offset, minTop, maxTop) };
  }

  if (anchor.edge === 'right') {
    return { left: maxLeft, top: clampOffset(anchor.offset, minTop, maxTop) };
  }

  if (anchor.edge === 'top') {
    return { left: clampOffset(anchor.offset, minLeft, maxLeft), top: minTop };
  }

  return { left: clampOffset(anchor.offset, minLeft, maxLeft), top: maxTop };
}

export async function loadFabAnchor(): Promise<FabPositionAnchor> {
  try {
    const stored = await fabSettings().get(FAB_POSITION_KEY);
    const value = stored[FAB_POSITION_KEY];
    const anchor = parseStoredPosition(value);

    if (!anchor) {
      return defaultFabAnchor();
    }

    // Persist migrated edge-anchor form when an older absolute { left, top } is found.
    if (!isFabPositionAnchor(value)) {
      await fabSettings().set({ [FAB_POSITION_KEY]: anchor });
    }

    return anchor;
  } catch {
    return defaultFabAnchor();
  }
}

export async function loadFabPosition(): Promise<FabPosition> {
  return fromFabAnchor(await loadFabAnchor(), FAB_WIDTH, FAB_HEIGHT);
}

export async function saveFabPosition(position: FabPosition): Promise<void> {
  try {
    const anchor = toFabAnchor(position, FAB_WIDTH, FAB_HEIGHT);
    await fabSettings().set({ [FAB_POSITION_KEY]: anchor });
  } catch {
    // Persistence is best-effort; dragging still works for the session.
  }
}

/** Sync the global edge anchor when another tab/page updates it. */
export function subscribeFabAnchor(onChange: (anchor: FabPositionAnchor) => void): () => void {
  function handleChange(changes: Record<string, chrome.storage.StorageChange>, areaName: string) {
    if (areaName !== FAB_SETTINGS_AREA || !changes[FAB_POSITION_KEY]) {
      return;
    }

    const anchor = parseStoredPosition(changes[FAB_POSITION_KEY].newValue);

    if (!anchor) {
      return;
    }

    onChange(anchor);
  }

  chrome.storage.onChanged.addListener(handleChange);
  return () => chrome.storage.onChanged.removeListener(handleChange);
}

function isFabPositionAnchor(value: unknown): value is FabPositionAnchor {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  return isFabEdge(record.edge) && typeof record.offset === 'number' && Number.isFinite(record.offset);
}

export function applyFabPosition(host: HTMLElement, position: FabPosition): void {
  host.style.setProperty('left', `${Math.round(position.left)}px`, 'important');
  host.style.setProperty('top', `${Math.round(position.top)}px`, 'important');
  host.style.setProperty('right', 'auto', 'important');
  host.style.setProperty('bottom', 'auto', 'important');
}

function clampOffset(offset: number, min: number, max: number): number {
  return Math.min(Math.max(min, offset), max);
}

function parseStoredPosition(value: unknown): FabPositionAnchor | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }

  const record = value as Record<string, unknown>;

  if (isFabEdge(record.edge) && typeof record.offset === 'number' && Number.isFinite(record.offset)) {
    return { edge: record.edge, offset: record.offset };
  }

  // Migrate legacy absolute { left, top } from older builds.
  if (typeof record.left === 'number' && Number.isFinite(record.left) && typeof record.top === 'number' && Number.isFinite(record.top)) {
    return toFabAnchor({ left: record.left, top: record.top }, FAB_WIDTH, FAB_HEIGHT);
  }

  return null;
}

function isFabEdge(value: unknown): value is FabEdge {
  return value === 'left' || value === 'right' || value === 'top' || value === 'bottom';
}
