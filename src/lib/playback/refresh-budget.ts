const MAX_IN_A_ROW = 3;
/** Seconds of playback that count as the file working again. */
const PROGRESS_SEC = 1;

/**
 * How often the player may fetch a fresh URL by itself. A file the browser
 * can't play fails again on every URL, so after three in a row the viewer gets
 * the error and Retry. Playing on starts the count over; seeking does not.
 */
export class RefreshBudget {
  private used = 0;
  private from = 0;

  /** Uses one refresh for a failure at `time`. False = none left. */
  take(time: number): boolean {
    if (this.used >= MAX_IN_A_ROW) return false;
    this.from = time;
    this.used++;
    return true;
  }

  reset() {
    this.used = 0;
  }

  seeked(time: number) {
    this.from = time;
  }

  played(time: number, playing: boolean) {
    if (playing && time > this.from + PROGRESS_SEC) this.reset();
  }
}
