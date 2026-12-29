// keep in sync with extension/src/lib/server-clock.ts

const DATABASE_API_PATH = '/rest/v1/';
// smaller changes come from the header's whole seconds and slow responses, not from a wrong clock
const CORRECTION_MS = 2000;

// server time minus this computer's time; 0 until the first database response
let clockOffsetMs = 0;
const correctionListeners = new Set<() => void>();

/** The server decides how long a timer has run, so a duration to save must not use this computer's clock directly. */
export function getServerNow(): Date {
  return new Date(Date.now() + clockOffsetMs);
}

/** Calls back when the server time turns out to differ from what getServerNow returned so far. Returns the unsubscribe function. */
export function onServerClockCorrected(listener: () => void): () => void {
  correctionListeners.add(listener);
  return () => {
    correctionListeners.delete(listener);
  };
}

/** A fetch that learns the server time from database responses only. Auth responses may come from a cache, with an old Date. */
export async function fetchAndReadClock(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);

  if (response.url.includes(DATABASE_API_PATH)) {
    updateClockOffset(response.headers.get('date'));
  }

  return response;
}

/**
 * The Date header has whole seconds and is already a moment old when it arrives. Both errors make the result
 * slightly early, so a duration based on it never exceeds the server's own.
 */
function updateClockOffset(dateHeader: string | null): void {
  const serverTime = Date.parse(dateHeader ?? '');

  if (Number.isNaN(serverTime)) {
    return;
  }

  const previousOffsetMs = clockOffsetMs;
  clockOffsetMs = serverTime - Date.now();

  if (Math.abs(clockOffsetMs - previousOffsetMs) >= CORRECTION_MS) {
    correctionListeners.forEach((listener) => listener());
  }
}
