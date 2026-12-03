/**
 * Native HLS on Safari and on every iOS browser (they are all WebKit): it keeps
 * AirPlay, which MSE does not. canPlayType alone can't tell, since current
 * Chromium also answers "maybe". navigator.vendor can, and unlike the user
 * agent it isn't rewritten by "request desktop site".
 */
export function preferNativeHls(o: { vendor: string; nativeHls: string }): boolean {
  return o.vendor.startsWith("Apple") && o.nativeHls !== "";
}

/** Nothing arriving for this long = a dead source. */
const IDLE_MS = 15_000;
/** Bytes but still no picture after this long = broken, not slow. */
const CEILING_MS = 120_000;
/** Longer gaps between ticks are a sleeping or throttled page, not waiting. */
const MAX_TICK_MS = 2_000;

/**
 * Tells a dead source from a slow one. `seen` is anything that changes when data
 * arrives; `counts` is false while waiting is nobody's fault (hidden tab,
 * offline, a preload the browser holds back).
 */
export class StartWatch {
  private idle = 0;
  private total = 0;
  private seen = "";

  constructor(private last: number) {}

  /** True when it is time to give up. */
  tick(now: number, seen: string, counts: boolean): boolean {
    const step = Math.min(now - this.last, MAX_TICK_MS);
    this.last = now;
    if (!counts) return false;
    this.idle += step;
    this.total += step;
    if (seen !== this.seen) {
      this.seen = seen;
      this.idle = 0;
    }
    return this.idle >= IDLE_MS || this.total >= CEILING_MS;
  }
}
