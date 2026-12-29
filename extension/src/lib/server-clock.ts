// Server time minus this computer's time. The worker measures it; the popup and the panel get it with every timer update.
let clockOffsetMs = 0;

export function getClockOffsetMs(): number {
  return clockOffsetMs;
}

export function setClockOffsetMs(next: number): void {
  clockOffsetMs = next;
}

/** The server decides how long a timer has run, so elapsed time must not use this computer's clock directly. */
export function getServerNow(): Date {
  return new Date(Date.now() + clockOffsetMs);
}

/**
 * The Date header has whole seconds and is already a moment old when it arrives. Both errors make the result
 * slightly early, so a duration based on it never exceeds the server's own.
 */
export function readClockOffsetMs(dateHeader: string | null, receivedAt: number): number | null {
  const serverTime = Date.parse(dateHeader ?? '');

  return Number.isNaN(serverTime) ? null : serverTime - receivedAt;
}
