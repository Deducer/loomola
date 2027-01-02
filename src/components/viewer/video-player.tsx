"use client";

import "plyr/dist/plyr.css";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { CommentMarkersOverlay } from "./comment-markers";
import { Seekbar } from "./seekbar";
import { useHls, type HlsSource } from "./use-hls";
import { AUTO, ORIGINAL, qualityOptions } from "@/lib/playback/quality";
import { RefreshBudget } from "@/lib/playback/refresh-budget";
import { skipTarget } from "@/lib/playback/skip-target";
import { effectiveFps, stepFrame } from "@/lib/review/frames";
import type { CommentThread } from "@/lib/review/comments";

/** Loom skips 6 s (J / L, ← / →); the skip buttons use the same. */
const SKIP_SECONDS = 6;

export type Chapter = { start_sec: number; title: string };

export type VideoPlayerHandle = {
  seek: (sec: number) => void;
  getCurrentTime: () => number;
  play: () => void;
  pause: () => void;
  isPaused: () => boolean;
  /** One frame forward/back (pauses first). */
  stepFrame: (dir: 1 | -1) => void;
  getVideoElement: () => HTMLVideoElement | null;
};

type Props = {
  slug: string;
  protectedCopy?: boolean;
  initialSignedUrl: string;
  /** Still frame shown before play, instead of a black box. */
  posterUrl?: string | null;
  chapters: Chapter[];
  accentColor: string;
  onTimeUpdate: (sec: number) => void;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onReady?: () => void;
  trimStartSec?: number | null;
  trimEndSec?: number | null;
  // Duration in seconds, passed in from the recording metadata.
  // Required because Chrome's <video>.duration returns Infinity for
  // MediaRecorder-produced webm files, breaking Plyr's duration display.
  durationSec?: number | null;
  // VTT URL for hover-scrub thumbnails (Plyr's previewThumbnails feature).
  // When null, hover-scrub is silently disabled.
  previewThumbnailsVttUrl?: string | null;
  // Numbered comment threads to render as markers on the seekbar.
  threads?: CommentThread[];
  onSelectThread?: (thread: CommentThread) => void;
  /** Probed frame rate; null = unknown (frame steps use 30 fps). */
  fps?: number | null;
  /** Space / arrow / , . shortcuts. Only one player on a page should own them. */
  keyboard?: boolean;
  /** Review layer, portaled into Plyr's video wrapper (follows full screen). */
  renderOverlay?: (video: HTMLVideoElement) => ReactNode;
  /** A drawing tool is active: hide controls so the pen owns the frame. */
  drawing?: boolean;
  muted?: boolean;
  /** Seek-bar markers off (e.g. while drawing). */
  hideMarkers?: boolean;
  /** Frame stepping is refused (a drawing belongs to this frame). */
  lockFrame?: boolean;
  /** Adaptive renditions; null = play the MP4 (compare, edit, flag off). */
  hls?: HlsSource | null;
  /** MIME type of the uploaded file, offered as Original when playable. */
  originalType?: string | null;
};

export const VideoPlayer = forwardRef<VideoPlayerHandle, Props>(function VideoPlayer(
  {
    slug,
    protectedCopy = false,
    initialSignedUrl,
    posterUrl = null,
    chapters,
    accentColor,
    onTimeUpdate,
    onPlayStateChange,
    onReady,
    trimStartSec,
    trimEndSec,
    durationSec,
    previewThumbnailsVttUrl,
    threads,
    onSelectThread,
    fps,
    keyboard = true,
    renderOverlay,
    drawing = false,
    muted,
    hideMarkers = false,
    lockFrame = false,
    hls: hlsProp = null,
    originalType: originalTypeProp = null,
  },
  ref
) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  // Keep the first signed URL. router.refresh() (after every comment) hands
  // down a freshly signed one; letting it reach <video src> reloads the
  // video from 0:00. An expired URL is replaced by refreshUrl() instead,
  // which keeps the playhead.
  const [src] = useState(initialSignedUrl);
  // Each page refresh signs a new URL for the same image: keep the first one,
  // so the still doesn't reload, but accept one that arrives after the player.
  const [poster, setPoster] = useState(posterUrl);
  if (!poster && posterUrl) setPoster(posterUrl);
  // The still is for before the first play only: once frames have been shown
  // it is dropped, or a reloaded source (expired URL, quality switch) would
  // bring it back over the video. Dropped on evidence of a real frame (a
  // finished seek, or the clock moving), not on 'playing': Chrome announces
  // that before it has decoded anything, and holds the still itself till then.
  const [posterDone, setPosterDone] = useState(false);
  const playFromRef = useRef(0);
  // It is the frame at 1 s, and a mark made before pressing play is stored
  // against the frame the player is on. A seek in place swaps the still for
  // that frame; with nothing loaded yet there is no frame, so just drop it.
  useEffect(() => {
    const v = videoRef.current;
    if (!drawing || posterDone || !v) return;
    if (v.readyState < 1) setPosterDone(true);
    else {
      const here = v.currentTime;
      v.currentTime = here;
    }
  }, [drawing, posterDone]);
  // Same for the adaptive source: it must not appear, change or vanish under
  // a playing video.
  const [hls] = useState(hlsProp);
  const [originalType] = useState(originalTypeProp);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const plyrRef = useRef<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshBudget] = useState(() => new RefreshBudget());
  // Where to pick up once a refreshed URL loads. Kept across failed refreshes:
  // the element itself is back at 0:00 and paused by then.
  const resumeRef = useRef<{ time: number; playing: boolean; apply: () => void } | null>(null);
  const [playerRoot, setPlayerRoot] = useState<HTMLElement | null>(null);
  const [videoWrapper, setVideoWrapper] = useState<HTMLElement | null>(null);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  // The video's own shape ("1080 / 1920"). Desktop always uses a 16:9 stage;
  // phones use this, capped in height (see .plyr-rounded rules in globals.css).
  const [videoAspect, setVideoAspect] = useState<string | null>(null);
  // Seed from the durationSec prop (server-known value) so the seekbar
  // can paint immediately. `loadedmetadata` will overwrite this once
  // the browser parses the media — but for MediaRecorder webms with
  // Infinity duration, the seed stays as the source of truth.
  const [totalDuration, setTotalDuration] = useState(
    durationSec && isFinite(durationSec) && durationSec > 0 ? durationSec : 0
  );
  // The seekbar element renders inside playerRoot via a portal once
  // the Seekbar component mounts. We re-render after that mount so
  // the comment markers can pick up the new anchor element.
  const [seekbarEl, setSeekbarEl] = useState<HTMLElement | null>(null);
  // True while full screen was entered by turning the phone, not by the button.
  const rotatedIntoFullscreen = useRef(false);

  const trimRef = useRef({ start: trimStartSec ?? null, end: trimEndSec ?? null });
  trimRef.current = { start: trimStartSec ?? null, end: trimEndSec ?? null };

  const { sourceRef, state: hlsState } = useHls(videoRef, {
    slug,
    hls,
    mp4Url: src,
    startAt: trimStartSec && trimStartSec > 0 ? trimStartSec : 0,
    onChoice: (q) => {
      if (plyrRef.current) plyrRef.current.quality = q;
    },
  });

  useEffect(() => {
    if (!videoRef.current) return;
    let cancelled = false;
    (async () => {
      const Plyr = (await import("plyr")).default;
      if (cancelled || !videoRef.current) return;
      // Plyr applies its starting quality while it builds; only the viewer's
      // own picks may reach the source.
      let menuReady = false;
      if (hls) forgetStoredQuality();
      plyrRef.current = new Plyr(videoRef.current, {
        // Self-host the SVG sprite so CSP does not block Plyr's default CDN.
        iconUrl: "/plyr.svg",
        // YouTube-style fixed 16:9 stage: portrait or odd-shaped videos are
        // scaled to fit inside it with bars, so the page layout is the same
        // for every recording instead of a 9:16 video filling the screen.
        ratio: "16:9",
        // Show elapsed time with total duration in "0:45 / 1:52" format,
        // not Plyr's default countdown (which renders weirdly when seconds
        // go briefly negative due to floating-point precision).
        invertTime: false,
        // Review shortcuts (Space, arrows = one frame while paused) are
        // handled below; Plyr's own would seek 10 s on the same keys.
        keyboard: { focused: false, global: false },
        // Skip buttons jump 6 s, matching Loom's J/L and arrow-key skip.
        seekTime: SKIP_SECONDS,
        // ...but through skip(), so they respect the drawing lock and the trim
        // like the keys do. Returning false cancels Plyr's own seek. Reads
        // skipRef at click time: the effect must not depend on it.
        listeners: {
          rewind: () => {
            plyrRef.current.lastSeekTime = Date.now(); // keeps touch controls up, as Plyr's own does
            skipRef.current(-1);
            return false;
          },
          fastForward: () => {
            plyrRef.current.lastSeekTime = Date.now();
            skipRef.current(1);
            return false;
          },
        },
        toggleInvert: false,
        displayDuration: true,
        // Chrome reports Infinity for <video>.duration on MediaRecorder
        // webms — pass the real duration explicitly so Plyr renders
        // "0:00 / 0:21" instead of "0:00 / 0:00".
        ...(durationSec && isFinite(durationSec) && durationSec > 0
          ? { duration: durationSec }
          : {}),
        // Quality menu. `forced` makes onChange the only thing Plyr runs.
        // Entries that stop applying are hidden below (see menuOptions).
        ...(hls
          ? {
              quality: {
                default: AUTO,
                options: qualityOptions({
                  names: hls.names,
                  original: canPlay(videoRef.current, originalType),
                  native: false,
                }),
                forced: true,
                onChange: (q: number) => {
                  if (menuReady) sourceRef.current?.choose(q);
                },
              },
              i18n: { qualityLabel: { [AUTO]: "Auto", [ORIGINAL]: "Original" } },
            }
          : {}),
        // YouTube/Loom-style hover-scrub: Plyr fetches a WebVTT cue list
        // pointing at slices of an R2-hosted sprite sheet. Silently
        // disabled when the VTT URL is unset (recording too short, sprite
        // job still pending, or job failed — viewer just sees no preview).
        ...(previewThumbnailsVttUrl
          ? {
              previewThumbnails: {
                enabled: true,
                src: previewThumbnailsVttUrl,
              },
            }
          : {}),
        controls: [
          "play-large",
          "rewind",
          "play",
          "fast-forward",
          "progress",
          "current-time",
          "duration",
          "mute",
          "volume",
          "captions",
          "settings",
          "pip",
          "airplay",
          "fullscreen",
        ],
      });
      menuReady = true;
      plyrRef.current.on("timeupdate", () => {
        // Between two sources the element says 0:00 for a moment.
        if (sourceRef.current?.isRestoring()) return;
        const t = plyrRef.current?.currentTime ?? 0;
        const trimEndSec = trimRef.current.end;
        if (
          typeof trimEndSec === "number" &&
          trimEndSec > 0 &&
          t >= trimEndSec
        ) {
          plyrRef.current?.pause();
          if (videoRef.current) {
            videoRef.current.currentTime = Math.max(0, trimEndSec - 0.05);
          }
          onTimeUpdate(trimEndSec);
          return;
        }
        // Parent gets the ~4 Hz cadence (HTMLMediaElement's native
        // timeupdate rate) so the transcript paragraph / chapters list
        // don't re-render at 60 fps. Local visual currentTime is driven
        // by the RAF loop below for a smooth playhead.
        onTimeUpdate(t);
      });
      plyrRef.current.on("play", () => onPlayStateChange?.(true));
      plyrRef.current.on("pause", () => onPlayStateChange?.(false));
      plyrRef.current.on("ended", () => onPlayStateChange?.(false));
      // Tapping full screen with the phone upright turns a landscape video
      // sideways (Android; iOS refuses the lock). Skipped when rotation got us
      // here: a locked screen fires no event when the phone is turned back,
      // so it could never leave full screen. Leaving full screen drops the lock.
      plyrRef.current.on("enterfullscreen", () => {
        const v = videoRef.current;
        if (rotatedIntoFullscreen.current || !v || v.videoWidth <= v.videoHeight) return;
        if (!isPhone() || isLandscape()) return;
        const orientation = screen.orientation as
          | (ScreenOrientation & { lock?: (o: string) => Promise<void> })
          | undefined;
        orientation?.lock?.("landscape").catch(() => {});
      });
      plyrRef.current.on("ready", () => {
        onReady?.();
        // Plyr exposes its DOM via player.elements.container — that's
        // where our custom Seekbar portals into. Plyr's own
        // .plyr__progress is hidden via globals.css since we render
        // our own bar; no need to grab a ref to it anymore.
        const root = plyrRef.current?.elements?.container as HTMLElement | undefined;
        if (root) setPlayerRoot(root);
        const wrapper = plyrRef.current?.elements?.wrapper as HTMLElement | undefined;
        if (wrapper) setVideoWrapper(wrapper);
        setVideoEl(videoRef.current);
        // Metadata may have loaded before Plyr attached its listener.
        const v = videoRef.current;
        if (v?.videoWidth && v.videoHeight) setVideoAspect(`${v.videoWidth} / ${v.videoHeight}`);
        // Force-render the duration display when Chrome's
        // <video>.duration is Infinity (the well-known MediaRecorder webm
        // bug). Plyr's `duration` config option overrides player.duration,
        // but its built-in duration element only paints if the underlying
        // <video>'s duration event fires with a finite number — which it
        // doesn't here, so the Duration "0:21" stays blank during playback
        // until the video actually reaches its end. Paint it ourselves.
        if (durationSec && isFinite(durationSec) && durationSec > 0) {
          paintDuration(plyrRef.current, durationSec);
        }
      });
      plyrRef.current.on("loadedmetadata", () => {
        const v = videoRef.current;
        if (v?.videoWidth && v.videoHeight) setVideoAspect(`${v.videoWidth} / ${v.videoHeight}`);
        const dur = videoRef.current?.duration ?? 0;
        if (isFinite(dur) && dur > 0) setTotalDuration(dur);
        const trimStartSec = trimRef.current.start;
        if (
          typeof trimStartSec === "number" &&
          trimStartSec > 0 &&
          (plyrRef.current?.currentTime ?? 0) < trimStartSec &&
          videoRef.current
        ) {
          videoRef.current.currentTime = trimStartSec;
        }
      });
    })();
    return () => {
      cancelled = true;
      plyrRef.current?.destroy();
      plyrRef.current = null;
    };
    // Not `chapters`: the AI pass delivers them while the video may already be
    // playing (early viewing). Not the trim (read through trimRef): Plyr's
    // destroy() stops the video, swaps it for a clone and leaves our ref on a
    // detached element, so a rebuilt player never comes back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onTimeUpdate, onPlayStateChange, onReady, hls, originalType, sourceRef]);

  // 60 fps polling of <video>.currentTime for the chapter bars. The
  // browser's native `timeupdate` event fires roughly every 250 ms, which
  // makes the playhead visibly chunk forward; reading the value directly
  // off rAF (which is paint-aligned) is the same trick Loom/YouTube use.
  // Cheap because setCurrentTime with the same value is a React no-op
  // when paused. Stopped automatically on unmount.
  useEffect(() => {
    let rafId = 0;
    let last = -1;
    const tick = () => {
      const player = plyrRef.current;
      if (player && !sourceRef.current?.isRestoring()) {
        const t = player.currentTime ?? 0;
        if (t !== last) {
          last = t;
          setCurrentTime(t);
        }
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [sourceRef]);

  // Phones, YouTube-style: turning the phone sideways while the player is on
  // screen goes full screen, and turning it back upright leaves again.
  // Portrait videos are left alone (sideways would only shrink them).
  // screen.orientation's own event is the one Chrome accepts as the "user
  // gesture" for requestFullscreen; older iOS only has orientationchange.
  useEffect(() => {
    const onRotate = () => {
      const fs = plyrRef.current?.fullscreen;
      const video = videoRef.current;
      if (!fs || !video || !isPhone()) return;
      if (!isLandscape()) {
        if (fs.active && rotatedIntoFullscreen.current) fs.exit();
        rotatedIntoFullscreen.current = false;
        return;
      }
      if (fs.active || video.videoWidth <= video.videoHeight) return;
      const box = video.getBoundingClientRect();
      if (box.bottom <= 0 || box.top >= window.innerHeight) return;
      rotatedIntoFullscreen.current = true;
      fs.enter();
    };
    const target: EventTarget = screen.orientation ?? window;
    const eventName = screen.orientation ? "change" : "orientationchange";
    target.addEventListener(eventName, onRotate);
    return () => target.removeEventListener(eventName, onRotate);
  }, []);

  const lockRef = useRef(lockFrame);
  lockRef.current = lockFrame;
  const fpsRef = useRef(effectiveFps(fps));
  fpsRef.current = effectiveFps(fps);
  const durationRef = useRef(totalDuration);
  durationRef.current = totalDuration;

  function seekTo(sec: number) {
    const video = videoRef.current;
    if (!video) return;
    // Metadata must be loaded before a seek takes effect; otherwise the
    // browser silently stores the request and only applies it once data
    // arrives, which feels like a dead click. If unloaded, trigger a load
    // and apply the seek once `loadedmetadata` fires.
    const apply = () => {
      video.currentTime = sec;
      if (plyrRef.current) plyrRef.current.currentTime = sec;
    };
    const source = sourceRef.current;
    if (video.readyState >= 1 && !source?.isSwitching()) {
      apply();
    } else if (!source?.noteSeek(sec)) {
      const onMeta = () => {
        apply();
        video.removeEventListener("loadedmetadata", onMeta);
      };
      video.addEventListener("loadedmetadata", onMeta);
      video.load();
    }
  }

  // Between two adaptive sources the element reads 0:00 and paused; these
  // answer for the viewer instead.
  const position = (video: HTMLVideoElement) => sourceRef.current?.position() ?? video.currentTime;
  const isPaused = (video: HTMLVideoElement) => sourceRef.current?.isPaused() ?? video.paused;
  function setPlaying(video: HTMLVideoElement, playing: boolean) {
    const target = sourceRef.current ?? video;
    if (playing) void Promise.resolve(target.play()).catch(() => {});
    else target.pause();
  }
  const playStateRef = useRef({ isPaused, setPlaying });
  playStateRef.current = { isPaused, setPlaying };

  function step(dir: 1 | -1) {
    const video = videoRef.current;
    if (!video || lockRef.current) return;
    if (!isPaused(video)) setPlaying(video, false);
    seekTo(stepFrame(position(video), fpsRef.current, dir, durationRef.current || undefined));
  }

  const stepRef = useRef(step);
  stepRef.current = step;

  function skip(dir: 1 | -1) {
    const video = videoRef.current;
    if (!video || lockRef.current) return;
    seekTo(
      skipTarget({
        current: position(video),
        delta: dir * SKIP_SECONDS,
        duration: durationRef.current || video.duration,
        trimStart: trimRef.current.start,
        trimEnd: trimRef.current.end,
      })
    );
  }

  const skipRef = useRef(skip);
  skipRef.current = skip;

  useImperativeHandle(ref, () => ({
    seek: seekTo,
    getCurrentTime: () =>
      (sourceRef.current?.isRestoring() ? sourceRef.current.position() : null) ??
      plyrRef.current?.currentTime ?? videoRef.current?.currentTime ?? 0,
    play: () => {
      if (videoRef.current) setPlaying(videoRef.current, true);
    },
    pause: () => {
      if (videoRef.current) setPlaying(videoRef.current, false);
    },
    isPaused: () => (videoRef.current ? isPaused(videoRef.current) : true),
    stepFrame: (dir) => stepRef.current(dir),
    getVideoElement: () => videoRef.current,
  }));

  // Review shortcuts. Space toggles play; while paused ←/→ (and , / .) step
  // one frame, while playing ←/→ jump 6 s; J / L always jump 6 s (Loom's
  // keys). Ignored while typing.
  useEffect(() => {
    if (!keyboard) return;
    const onKey = (e: KeyboardEvent) => {
      if (wrapperRef.current?.closest("[hidden]") || e.metaKey || e.ctrlKey || e.altKey) return;
      // Only when nothing in particular has focus, or focus is in this
      // player (its buttons keep Space). Buttons, links, tabs and the
      // comment filter elsewhere keep their own keys.
      const t = e.target as HTMLElement | null;
      const inPlayer = !!t && !!wrapperRef.current?.contains(t);
      const idle = !t || t === document.body || t === document.documentElement;
      if (!inPlayer && !idle) return;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (inPlayer && t?.tagName === "BUTTON" && e.key === " ") return;
      const video = videoRef.current;
      if (!video) return;
      if (e.key === " ") {
        e.preventDefault();
        const player = playStateRef.current;
        player.setPlaying(video, player.isPaused(video));
        return;
      }
      if (e.key === "," || e.key === ".") {
        e.preventDefault();
        stepRef.current(e.key === "." ? 1 : -1);
        return;
      }
      if (e.key === "j" || e.key === "J" || e.key === "l" || e.key === "L") {
        e.preventDefault();
        skipRef.current(e.key.toLowerCase() === "l" ? 1 : -1);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        const dir = e.key === "ArrowRight" ? 1 : -1;
        if (playStateRef.current.isPaused(video)) stepRef.current(dir);
        else skipRef.current(dir);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboard]);

  // Keep the quality menu to what can be chosen now: renditions only through
  // hls.js, Original until it fails, and no Quality row when Auto is all.
  useEffect(() => {
    const menu = playerRoot?.querySelector(".plyr__menu__container");
    if (!menu || !hls || !hlsState || hlsState.mode === "pending") return;
    const options = qualityOptions({
      names: hls.names,
      original: hlsState.originalOk && canPlay(videoRef.current, originalType),
      native: hlsState.mode === "native" || hlsState.mode === "mp4",
    });
    for (const b of menu.querySelectorAll<HTMLButtonElement>('[data-plyr="quality"]')) {
      b.style.display = options.includes(Number(b.value)) ? "" : "none";
    }
    const row = plyrRef.current?.elements?.settings?.buttons?.quality as HTMLElement | undefined;
    if (row) row.style.display = options.length > 1 ? "" : "none";
    if (hlsState.mode === "mp4" && plyrRef.current) plyrRef.current.quality = AUTO;
  }, [playerRoot, hls, hlsState, originalType]);

  useEffect(() => {
    if (videoRef.current && muted !== undefined) videoRef.current.muted = muted;
  }, [muted]);

  async function refreshUrl() {
    // A client copy has no public recording URL. Recheck access on its own route.
    if (protectedCopy) {
      setError("check your connection or access to this video");
      return;
    }
    if (refreshing) return;
    setRefreshing(true);
    try {
      const res = await fetch(`/api/v/${slug}/refresh-url`, { method: "POST" });
      if (!res.ok) throw new Error(`refresh failed: ${res.status}`);
      const { url } = (await res.json()) as { url: string };
      const video = videoRef.current;
      if (!video || !plyrRef.current) return;
      if (sourceRef.current) {
        // Adaptive session, now on the MP4.
        sourceRef.current.playMp4(url);
        setError(null);
        return;
      }
      const prior = resumeRef.current;
      if (prior) video.removeEventListener("loadedmetadata", prior.apply);
      const resume = {
        time: prior?.time ?? video.currentTime,
        playing: prior?.playing ?? !video.paused,
        apply: () => {
          video.currentTime = resume.time;
          if (resume.playing) void video.play();
          video.removeEventListener("loadedmetadata", resume.apply);
          resumeRef.current = null;
        },
      };
      resumeRef.current = resume;
      video.src = url;
      video.load();
      video.addEventListener("loadedmetadata", resume.apply);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "refresh_failed");
    } finally {
      setRefreshing(false);
    }
  }

  function handleError() {
    if (sourceRef.current?.onElementError()) return;
    if (refreshing) return;
    if (refreshBudget.take(videoRef.current?.currentTime ?? 0)) void refreshUrl();
    else setError("the video could not be played");
  }

  function retry() {
    if (protectedCopy) {
      setError(null);
      videoRef.current?.load();
      return;
    }
    refreshBudget.reset();
    refreshBudget.take(videoRef.current?.currentTime ?? 0);
    void refreshUrl();
  }

  return (
    <div
      ref={wrapperRef}
      className="plyr-wrapper plyr-rounded"
      data-drawing={drawing ? "true" : undefined}
      style={{
        ["--plyr-color-main" as never]: accentColor,
        ...(videoAspect ? { ["--video-aspect" as never]: videoAspect } : {}),
      }}
    >
      <video
        ref={videoRef}
        // With renditions the source is chosen in the browser (use-hls.ts), so
        // the MP4 isn't fetched as well. data-fallback-src: see HlsBootFallback.
        src={hls ? undefined : src}
        data-fallback-src={hls ? src : undefined}
        poster={posterDone ? undefined : (poster ?? undefined)}
        onPlay={(e) => {
          playFromRef.current = e.currentTarget.currentTime;
        }}
        onSeeked={() => setPosterDone(true)}
        controls
        playsInline
        preload="metadata"
        onError={handleError}
        onSeeking={(e) => refreshBudget.seeked(e.currentTarget.currentTime)}
        onTimeUpdate={({ currentTarget: v }) => {
          refreshBudget.played(v.currentTime, !v.paused && !v.seeking);
          if (!posterDone && !v.paused && v.currentTime > playFromRef.current) {
            setPosterDone(true);
          }
        }}
        className="aspect-video w-full bg-black object-contain"
      />
      {hls && (
        <noscript>
          <style>{"video[data-fallback-src]{display:none}"}</style>
          <video src={src} controls playsInline preload="metadata" className="aspect-video w-full bg-black object-contain" />
        </noscript>
      )}
      <Seekbar
        playerEl={playerRoot}
        previewUrl={protectedCopy ? src : undefined}
        videoEl={videoRef.current}
        chapters={chapters}
        totalDuration={totalDuration}
        currentTime={currentTime}
        accentColor={accentColor}
        onSeek={(sec) => {
          const video = videoRef.current;
          if (!video) return;
          if (sourceRef.current?.isSwitching() && sourceRef.current.noteSeek(sec)) return;
          video.currentTime = sec;
          if (plyrRef.current) plyrRef.current.currentTime = sec;
        }}
        onBarElementChange={setSeekbarEl}
      />
      <CommentMarkersOverlay
        progressEl={hideMarkers || drawing ? null : seekbarEl}
        threads={threads ?? []}
        totalDuration={totalDuration}
        accentColor={accentColor}
        onSelect={(thread) => onSelectThread?.(thread)}
      />
      {videoWrapper && videoEl && renderOverlay
        ? createPortal(renderOverlay(videoEl), videoWrapper)
        : null}
      {error && (
        <div className="mt-2 flex items-center gap-3 rounded border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          <span className="opacity-80">Playback interrupted ({error}).</span>
          <button
            onClick={retry}
            className="rounded bg-destructive/80 px-2 py-1 text-xs text-white"
          >
            Retry
          </button>
        </div>
      )}
    </div>
  );
});

// Touch device whose short side is phone-sized. Tablets keep the inline page.
function isPhone() {
  return (
    window.matchMedia("(pointer: coarse)").matches &&
    Math.min(screen.width, screen.height) <= 500
  );
}

function isLandscape() {
  return screen.orientation
    ? screen.orientation.type.startsWith("landscape")
    : Math.abs(Number(window.orientation)) === 90;
}

/** Plausibly playable here. A file that then fails goes back to Auto. */
function canPlay(video: HTMLVideoElement | null, type: string | null) {
  return !!type && !!video?.canPlayType(type);
}

/**
 * Plyr remembers the last quality for the whole site and starts the next video
 * with it. A choice (Original above all) is for one video only.
 */
function forgetStoredQuality() {
  try {
    const stored = JSON.parse(localStorage.getItem("plyr") ?? "null");
    if (!stored || !("quality" in stored)) return;
    delete stored.quality;
    localStorage.setItem("plyr", JSON.stringify(stored));
  } catch {
    /* storage blocked: nothing was remembered */
  }
}

/**
 * Plyr's built-in duration display element doesn't render a value when
 * `<video>.duration` is `Infinity` (Chrome's MediaRecorder webm bug).
 * Paint the formatted duration into it ourselves once the player is ready.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function paintDuration(player: any, durationSec: number) {
  try {
    const el = player?.elements?.display?.duration as HTMLElement | undefined;
    if (!el) return;
    el.textContent = formatPlyrDuration(durationSec);
  } catch {
    /* ignore — Plyr's internal layout might change between versions */
  }
}

function formatPlyrDuration(seconds: number): string {
  const totalSec = Math.max(0, Math.floor(seconds));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}
