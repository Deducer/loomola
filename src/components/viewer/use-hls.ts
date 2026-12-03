"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type Hls from "hls.js";
import type { Fragment, HlsConfig, LoadPolicy } from "hls.js";
import { AUTO, ORIGINAL } from "@/lib/playback/quality";
import { preferNativeHls, StartWatch } from "@/lib/playback/engine";
import { recoveryStep, type FailureKind } from "@/lib/playback/recovery";

const REFRESH_TIMEOUT_MS = 5_000;
/** One decode failure can arrive as several errors at once. */
const SAME_FAILURE_MS = 300;
/** hls.js NetworkErrorAction.RetryRequest (a const enum, types only). */
const RETRY_REQUEST = 5;

export type HlsSource = { url: string; names: string[] };

/** What the <video> is playing. "pending" = adaptive source being chosen. */
export type SourceMode = "pending" | "hlsjs" | "native" | "mp4" | "original";

export type HlsState = { mode: SourceMode; originalOk: boolean };

type Resume = { time: number; rate: number; playing: boolean };

type HlsClass = typeof Hls;

type Options = {
  slug: string;
  hls: HlsSource;
  mp4Url: string;
  /** Where the first load should begin (trim start), seconds. */
  startAt: number;
  onState: (s: HlsState) => void;
  /** The player changed the quality itself (Original could not play). */
  onChoice: (quality: number) => void;
};

/**
 * Owns the <video>'s source when a recording has adaptive renditions:
 * native HLS on Safari and iOS, else hls.js, else playback.mp4, plus the Original file on demand.
 * Every switch keeps the time, speed and play state, and every failure ends at
 * playback.mp4: at most one such fallback per session, never back again.
 */
export class AdaptiveSource {
  private mode: SourceMode = "pending";
  private fellBack = false;
  private originalOk = true;
  private choice = AUTO;
  private hls: Hls | null = null;
  /** Bumped by every source change; async work from an older one is dropped. */
  private gen = 0;
  /** Same, for an Original URL being fetched while the old source plays on. */
  private originalGen = 0;
  private resume: Resume | null = null;
  private onMetadata: (() => void) | null = null;
  /** A seek asked for before any source was attached. */
  private wanted: number | null = null;
  private watchTimer: ReturnType<typeof setInterval> | undefined;
  /** Counts everything hls.js has received from its current source. */
  private hlsProgress: () => string = () => "";
  private nativeProgress = 0;
  private remotePlaybackWasDisabled = false;
  private lastFatalAt: number | null = null;
  private recovered = true;
  private progressFrom = 0;
  private reloads = 0;
  private dead = false;

  constructor(
    private readonly el: HTMLVideoElement,
    private readonly o: Options
  ) {}

  start() {
    const { el } = this;
    el.dataset.hlsStarted = "1"; // stops the page's no-script-loaded fallback
    el.addEventListener("timeupdate", this.onProgress);
    el.addEventListener("progress", this.onNativeProgress);
    el.addEventListener("play", this.onPlayState);
    el.addEventListener("pause", this.onPlayState);
    if (el.dataset.fallbackUsed) {
      // That fallback already ran (our code took too long): leave it playing.
      this.fellBack = true;
      this.setMode("mp4");
      return;
    }
    void this.startHls();
  }

  destroy() {
    this.dead = true;
    this.gen++;
    this.originalGen++;
    this.stopWatch();
    this.dropResume();
    this.el.removeEventListener("timeupdate", this.onProgress);
    this.el.removeEventListener("progress", this.onNativeProgress);
    this.el.removeEventListener("play", this.onPlayState);
    this.el.removeEventListener("pause", this.onPlayState);
    this.teardown();
    this.el.removeAttribute("src");
    delete this.el.dataset.hlsStarted;
  }

  getMode() {
    return this.mode;
  }

  /** A source switch is under way; the element's own time means nothing. */
  isRestoring() {
    return this.resume !== null && this.resume.time > 0;
  }

  /** Where the viewer is, also between two sources (the element says 0). */
  position() {
    return this.resume?.time ?? this.wanted ?? this.el.currentTime;
  }

  /** Between two sources, or before the first. */
  isSwitching() {
    return this.resume !== null || this.mode === "pending";
  }

  isPaused() {
    return this.resume ? !this.resume.playing : this.el.paused;
  }

  pause() {
    if (this.resume) this.resume.playing = false;
    this.el.pause();
  }

  play() {
    if (this.resume) this.resume.playing = true;
    void this.el.play().catch(() => {});
  }

  /**
   * Seek before metadata. Loading is already under way, and video.load() would
   * tear down an MSE source, so just remember the time. False = not ours.
   */
  noteSeek(sec: number): boolean {
    if (this.resume) {
      this.resume.time = sec;
      // Some phones hold back a preload until asked.
      if (this.mode === "native" && this.el.networkState !== HTMLMediaElement.NETWORK_LOADING) {
        this.el.load();
      }
      return true;
    }
    if (this.mode === "pending") {
      this.wanted = sec;
      return true;
    }
    return false;
  }

  /** The viewer picked a quality. */
  choose(quality: number) {
    if (this.dead || quality === this.choice) return;
    this.choice = quality;
    this.originalGen++;
    if (quality === ORIGINAL) {
      void this.playOriginal(false);
    } else if (this.mode === "original") {
      this.playBase();
    } else if (this.mode === "hlsjs") {
      this.applyLevel();
    }
  }

  /** The element's error event. True when handled here. */
  onElementError(): boolean {
    if (this.mode === "mp4") return false;
    if (this.mode === "pending") return true;
    const code = this.el.error?.code;
    if (!code) return true;
    if (this.mode === "hlsjs") {
      if (!this.hls) return true;
      // hls.js reports its own failures; this one it only logs.
      if (code === MediaError.MEDIA_ERR_DECODE) this.fatal("media");
      return true;
    }
    this.fatal("network");
    return true;
  }

  /** Plays this MP4 at the current time (the page's URL refresh). */
  playMp4(url: string) {
    this.setUrl(url, "mp4");
  }

  // ---- sources ----------------------------------------------------------

  private async startHls() {
    const gen = ++this.gen;
    this.watch();
    // A fresh query per reload, so no cache can hand back old signed URLs.
    const url = this.reloads ? `${this.o.hls.url}?r=${this.reloads}` : this.o.hls.url;
    const nativeHls = this.el.canPlayType("application/vnd.apple.mpegurl");
    // Safari and iOS: hls.js isn't even fetched.
    if (preferNativeHls({ vendor: navigator.vendor, nativeHls })) return this.attachNative(url);
    let HlsCtor: HlsClass | null;
    try {
      HlsCtor = (await import("hls.js/light")).default;
    } catch {
      HlsCtor = null;
    }
    if (gen !== this.gen) return;
    if (!HlsCtor) return this.toMp4();
    if (HlsCtor.isSupported()) this.attachHlsJs(HlsCtor, url);
    else if (nativeHls) this.attachNative(url);
    else this.toMp4();
  }

  private attachNative(url: string) {
    this.setUrl(url, "native");
    this.watch();
  }

  private attachHlsJs(HlsCtor: HlsClass, url: string) {
    const { el } = this;
    const resume = this.prepare();
    this.remotePlaybackWasDisabled = el.disableRemotePlayback;
    const hls = new HlsCtor({
      ...this.config(HlsCtor),
      startPosition: resume.time || this.o.startAt || -1,
    });
    this.hls = hls;
    this.setMode("hlsjs");
    this.watch();
    const { Events, ErrorTypes, ErrorDetails } = HlsCtor;

    hls.on(Events.MANIFEST_PARSED, () => {
      const level = this.levelIndex();
      if (level < 0) return;
      hls.startLevel = level;
      hls.loadLevel = level;
    });
    // Progress for the watch: finished loads, plus the bytes so far of the
    // segment being loaded (one segment can take longer than the watch allows).
    let loads = 0;
    let loading: Fragment | null = null;
    this.hlsProgress = () => `${loads}/${loading?.stats.loaded ?? 0}`;
    const loaded = () => void loads++;
    hls.on(Events.MANIFEST_LOADED, loaded);
    hls.on(Events.LEVEL_LOADED, loaded);
    hls.on(Events.FRAG_LOADED, loaded);
    hls.on(Events.FRAG_LOADING, (_e, data) => {
      loading = data.frag;
    });
    hls.on(Events.FRAG_BUFFERED, () => {
      this.recovered = true;
    });
    hls.on(Events.ERROR, (_e, data) => {
      if (this.hls !== hls) return;
      const code = data.response?.code ?? 0;
      // Every rendition's URL is signed at about the same time, so a refused
      // segment means they have all expired: ask for fresh ones rather than
      // letting hls.js try the others. 0 = refused without CORS headers.
      const refused =
        data.details === ErrorDetails.FRAG_LOAD_ERROR &&
        (code === 0 || (code >= 400 && code < 500)) &&
        data.errorAction?.action !== RETRY_REQUEST;
      if (!data.fatal && !refused) return;
      const kind: FailureKind =
        data.type === ErrorTypes.NETWORK_ERROR
          ? "network"
          : data.type === ErrorTypes.MEDIA_ERROR &&
              data.details !== ErrorDetails.MANIFEST_INCOMPATIBLE_CODECS_ERROR &&
              data.details !== ErrorDetails.BUFFER_ADD_CODEC_ERROR
            ? "media"
            : "other";
      // Out of hls.js's own error dispatch before tearing it down.
      queueMicrotask(() => {
        if (this.hls === hls) this.fatal(kind);
      });
    });
    hls.loadSource(url);
    hls.attachMedia(el);
    this.keepPlaying(resume);
  }

  private config(HlsCtor: HlsClass): Partial<HlsConfig> {
    // hls.js gives up at once on status 0 (connection dropped) unless the
    // browser knows it is offline. Wait out a short drop while there is video
    // left to play; don't keep a viewer waiting when there isn't.
    const patient = (policy: LoadPolicy): LoadPolicy => {
      const retry = policy.default.errorRetry;
      if (!retry) return policy;
      return {
        default: {
          ...policy.default,
          errorRetry: {
            ...retry,
            shouldRetry: (_c, count, _timeout, response, willRetry) =>
              willRetry || (response?.code === 0 && count < (this.bufferedAhead() > 1 ? 5 : 2)),
          },
        },
      };
    };
    const d = HlsCtor.DefaultConfig;
    return {
      // Lowest first: a slow link shows a picture soonest, a fast one moves up
      // on the next segment.
      startLevel: 0,
      // Full screen must be able to reach 1080p.
      capLevelToPlayerSize: false,
      // The default buffers up to 60 MB (10 min at 540p), even before play.
      maxMaxBufferLength: 60,
      fragLoadPolicy: patient(d.fragLoadPolicy),
      playlistLoadPolicy: patient(d.playlistLoadPolicy),
      manifestLoadPolicy: patient(d.manifestLoadPolicy),
    };
  }

  private bufferedAhead() {
    const { buffered, currentTime } = this.el;
    for (let i = 0; i < buffered.length; i++) {
      if (buffered.start(i) <= currentTime + 0.1 && buffered.end(i) > currentTime) {
        return buffered.end(i) - currentTime;
      }
    }
    return 0;
  }

  private levelIndex() {
    if (this.choice === AUTO || this.choice === ORIGINAL) return -1;
    const file = `/${this.choice}.m3u8`;
    return this.hls?.levels.findIndex((l) => l.uri.split("?")[0].endsWith(file)) ?? -1;
  }

  private applyLevel() {
    // Takes effect from the next segment; what is on screen plays on.
    if (this.hls) this.hls.nextLevel = this.levelIndex();
  }

  /** Auto/rendition choice: adaptive, or the MP4 once that has failed. */
  private playBase() {
    if (this.fellBack) this.toMp4();
    else void this.startHls();
  }

  private async playOriginal(reload: boolean) {
    const originalGen = ++this.originalGen;
    const url = await this.refresh("?source=original");
    if (originalGen !== this.originalGen || this.dead) return;
    if (url) this.setUrl(url, "original");
    else this.leaveOriginal(reload);
  }

  /** Original can't be had or played: back to what worked, for this session. */
  private leaveOriginal(playing: boolean) {
    this.choice = AUTO;
    this.originalOk = !playing && this.originalOk;
    this.o.onChoice(AUTO);
    this.emit();
    if (this.mode === "original") {
      this.lastFatalAt = null;
      this.recovered = true;
      // Off now, not when the next source is ready: it may be sound only.
      this.prepare();
      this.el.removeAttribute("src");
      this.el.load();
      this.playBase();
    } else if (this.mode === "hlsjs") {
      this.applyLevel();
    }
  }

  private toMp4() {
    this.fellBack = true;
    if (this.choice !== ORIGINAL) this.choice = AUTO;
    this.stopWatch();
    const gen = ++this.gen;
    // The page's URL may have expired; a fresh one is better, but never wait
    // on it for long and never end up with nothing.
    void this.refresh("").then((url) => {
      if (gen === this.gen) this.setUrl(url ?? this.o.mp4Url, "mp4");
    });
  }

  private async refresh(query: string): Promise<string | null> {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), REFRESH_TIMEOUT_MS);
    try {
      const res = await fetch(`/api/v/${this.o.slug}/refresh-url${query}`, {
        method: "POST",
        signal: abort.signal,
      });
      if (!res.ok) return null;
      const { url } = (await res.json()) as { url?: string };
      return url || null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private setUrl(url: string, mode: SourceMode) {
    this.gen++;
    this.stopWatch();
    const resume = this.prepare();
    this.setMode(mode);
    this.el.src = url;
    this.el.load();
    this.keepPlaying(resume);
  }

  // ---- switching --------------------------------------------------------

  /** Remembers where we are, drops the old source, resumes on metadata. */
  private prepare(): Resume {
    const { el } = this;
    const resume: Resume = {
      time: this.position(),
      rate: this.resume?.rate ?? el.playbackRate,
      playing: !this.isPaused(),
    };
    this.wanted = null;
    this.teardown();
    this.resumeOnMetadata(resume);
    return resume;
  }

  private resumeOnMetadata(resume: Resume) {
    const { el } = this;
    this.dropResume();
    this.resume = resume;
    this.progressFrom = resume.time;
    this.onMetadata = () => {
      // Sound but no picture: the browser can't decode this file's video and
      // reports no error. Keep the resume point for what replaces it.
      if (this.mode === "original" && el.videoWidth === 0) return this.leaveOriginal(true);
      this.dropResume();
      if (resume.time > 0) el.currentTime = resume.time;
      // Not if it was set since (Plyr applies the viewer's remembered speed).
      if (el.playbackRate === el.defaultPlaybackRate) el.playbackRate = resume.rate;
      if (resume.playing) void el.play().catch(() => {});
    };
    el.addEventListener("loadedmetadata", this.onMetadata);
  }

  /**
   * Loading a source pauses the element. Ask again at once rather than on
   * metadata, so it doesn't read as paused meanwhile; a pause by the viewer
   * then shows up as an event (onPlayState).
   */
  private keepPlaying(resume: Resume) {
    if (resume.playing) void this.el.play().catch(() => {});
  }

  /**
   * Viewer's play or pause during a switch. A source that fails also fires
   * pause in Chrome; that, or one overtaken by a new load, is nobody's choice.
   */
  private readonly onPlayState = (e: Event) => {
    const { resume, el } = this;
    if (!resume) return;
    if (e.type === "play") resume.playing = true;
    else if (el.paused && !el.error) resume.playing = false;
  };

  private dropResume() {
    if (this.onMetadata) this.el.removeEventListener("loadedmetadata", this.onMetadata);
    this.onMetadata = null;
    this.resume = null;
  }

  private teardown() {
    this.stopWatch();
    const hls = this.hls;
    if (!hls) return;
    this.hls = null;
    this.hlsProgress = () => "";
    hls.destroy();
    // hls.js turns AirPlay off for ManagedMediaSource and leaves it off.
    this.el.disableRemotePlayback = this.remotePlaybackWasDisabled;
  }

  // ---- failures ---------------------------------------------------------

  private fatal(kind: FailureKind) {
    // Already on the way to the MP4: nothing the old source says matters.
    if (this.dead || (this.fellBack && this.mode !== "original")) return;
    const now = performance.now();
    if (kind === "media" && this.lastFatalAt !== null && now - this.lastFatalAt < SAME_FAILURE_MS) return;
    const step = recoveryStep({
      kind,
      sinceLastMs: this.lastFatalAt === null ? null : now - this.lastFatalAt,
      recovered: this.recovered,
    });
    this.lastFatalAt = now;
    this.recovered = false;
    if (this.mode === "original") {
      if (step === "mp4") this.leaveOriginal(true);
      else void this.playOriginal(true);
      return;
    }
    if (step === "mp4") return this.toMp4();
    if (step === "recover-media" && this.hls) {
      const { el } = this;
      const resume: Resume = {
        time: this.position(),
        rate: this.resume?.rate ?? el.playbackRate,
        playing: !this.isPaused(),
      };
      this.resumeOnMetadata(resume);
      this.watch();
      this.hls.recoverMediaError();
      this.keepPlaying(resume);
      return;
    }
    this.reloads++;
    this.prepare(); // now, so nothing more arrives from the old one
    void this.startHls();
  }

  private readonly onProgress = () => {
    if (this.recovered || this.resume || this.el.paused) return;
    if (this.el.currentTime > this.progressFrom + 1) this.recovered = true;
  };

  private readonly onNativeProgress = () => {
    this.nativeProgress++;
  };

  /**
   * Gives up on a source that has gone dead: no metadata and nothing arriving
   * ends in the MP4 (once a session: the MP4 has no watch). On native HLS it
   * keeps watching, because Safari reports no error when a segment is refused
   * (an expired URL): it just waits. A slow link keeps delivering, so is left
   * alone.
   */
  private watch() {
    this.stopWatch();
    if (this.fellBack) return;
    const { el } = this;
    let watch = new StartWatch(performance.now());
    let starting = true;
    let lastTime = -1;
    this.watchTimer = setInterval(() => {
      const now = performance.now();
      const native = this.mode === "native";
      if (starting && this.resume === null && this.mode !== "pending") {
        if (!native) return this.stopWatch();
        starting = false;
        watch = new StartWatch(now);
      }
      const requested = !this.isPaused() || el.seeking || !el.paused;
      // hls.js loads by itself; a native preload may be held back until play.
      const counts =
        !document.hidden &&
        navigator.onLine !== false &&
        !el.ended &&
        (requested || (starting && !native));
      const buffered = Array.from(
        { length: el.buffered.length },
        (_, i) => `${el.buffered.start(i)}-${el.buffered.end(i)}`
      );
      const seen = [
        el.currentTime,
        el.readyState,
        buffered,
        this.hlsProgress(),
        starting ? this.nativeProgress : 0,
      ].join("|");
      if (!watch.tick(now, seen, counts)) {
        // Playing on (the time moves; readyState alone can lie): start over, so
        // the ceiling only ever covers one wait.
        if (!starting && el.currentTime !== lastTime) watch = new StartWatch(now);
        lastTime = el.currentTime;
        return;
      }
      if (starting) return this.toMp4();
      watch = new StartWatch(now);
      this.fatal("network");
    }, 1000);
  }

  private stopWatch() {
    clearInterval(this.watchTimer);
    this.watchTimer = undefined;
  }

  private setMode(mode: SourceMode) {
    this.mode = mode;
    this.emit();
  }

  private emit() {
    this.o.onState({ mode: this.mode, originalOk: this.originalOk });
  }
}

/** Null controller and state when the recording has no renditions (plain MP4). */
export function useHls(
  videoRef: RefObject<HTMLVideoElement | null>,
  o: {
    slug: string;
    hls: HlsSource | null;
    mp4Url: string;
    startAt: number;
    onChoice: (quality: number) => void;
  }
) {
  const sourceRef = useRef<AdaptiveSource | null>(null);
  const [state, setState] = useState<HlsState | null>(null);
  const latest = useRef(o);
  latest.current = o;

  // Once per mount: VideoPlayer is keyed by recording, and a page refresh must
  // not restart the video.
  useEffect(() => {
    const el = videoRef.current;
    const { slug, hls, mp4Url, startAt } = latest.current;
    if (!el || !hls) return;
    const source = new AdaptiveSource(el, {
      slug,
      hls,
      mp4Url,
      startAt,
      onState: setState,
      onChoice: (q) => latest.current.onChoice(q),
    });
    sourceRef.current = source;
    source.start();
    return () => {
      sourceRef.current = null;
      source.destroy();
    };
  }, [videoRef]);

  return { sourceRef, state };
}
