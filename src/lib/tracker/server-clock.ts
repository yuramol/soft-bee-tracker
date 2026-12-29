// keep in sync with extension/src/lib/server-clock.ts

const DATABASE_API_PATH = '/rest/v1/';

// server time minus this computer's time; 0 until the first database response
let clockOffsetMs = 0;

/** The server decides how long a timer has run, so a duration to save must not use this computer's clock directly. */
export function getServerNow(): Date {
  return new Date(Date.now() + clockOffsetMs);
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

  if (!Number.isNaN(serverTime)) {
    clockOffsetMs = serverTime - Date.now();
  }
}
