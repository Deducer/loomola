"use client";

import { useEffect } from "react";
import { lengthOf, merge, type Span } from "@/lib/activity/coverage";

type Props = { endpoint: string; getVideo: () => HTMLVideoElement | null };

// Keep a cumulative snapshot per page load. Retries and out-of-order beacons
// replace a visit only when newer. Playback is never blocked by analytics.
export function Tracking({ endpoint, getVideo }: Props) {
  useEffect(() => {
    const video = getVideo();
    if (!video || !globalThis.crypto?.randomUUID) return;
    const id = crypto.randomUUID();
    let sequence = 0,
      clicks = 0,
      seconds = 0,
      elapsed = 0,
      previous: number | null = null,
      last = 0,
      dirty = false;
    let ranges: Span[] = [];
    let position = 0;
    function sample() {
      if (!video || video.seeking) return;
      const now = performance.now(),
        t = video.currentTime;
      if (previous !== null) {
        const delta = t - previous,
          real = (now - last) / 1000;
        if (delta > 0 && delta <= real * video.playbackRate + 0.25) {
          seconds += delta;
          elapsed += Math.min(real, delta / video.playbackRate);
          position = t;
          dirty = true;
        }
      }
      previous = t;
      last = now;
    }
    function send() {
      if (!video || !dirty) return;
      const played = video.played;
      const spans: Span[] = Array.from({ length: played.length }, (_, i) => [
        played.start(i),
        played.end(i),
      ]);
      ranges = merge([...ranges, ...spans]).slice(-256);
      const body = JSON.stringify({
        id,
        sequence: ++sequence,
        position,
        seconds: Math.max(seconds, lengthOf(ranges)),
        elapsed,
        clicks,
        ranges,
      });
      dirty = false;
      void fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
        keepalive: true,
      }).catch(() => {
        dirty = true;
      });
    }
    function resume() {
      previous = null;
      sample();
    }
    function tick() {
      if (previous !== null) sample();
      if (sequence === 0 && seconds > 0) send();
    }
    function stop() {
      if (previous !== null) sample();
      previous = null;
      send();
    }
    function seek() {
      previous = null;
      send();
    }
    function click(e: MouseEvent) {
      if (
        e.target instanceof Element &&
        e.target.closest("a[data-video-next]")
      ) {
        clicks++;
        dirty = true;
        send();
      }
    }
    function hide() {
      if (document.visibilityState === "hidden") send();
    }
    const events = {
      playing: resume,
      timeupdate: tick,
      waiting: stop,
      pause: stop,
      ended: stop,
      seeking: seek,
      seeked: () => {
        if (!video.paused) resume();
      },
    };
    for (const [event, fn] of Object.entries(events))
      video.addEventListener(event, fn);
    if (!video.paused) resume();
    const timer = setInterval(send, 15000);
    document.addEventListener("click", click, true);
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", send);
    return () => {
      clearInterval(timer);
      stop();
      for (const [event, fn] of Object.entries(events))
        video.removeEventListener(event, fn);
      document.removeEventListener("click", click, true);
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", send);
    };
  }, [endpoint, getVideo]);
  return (
    <p className="mt-2 text-xs leading-5 text-text-subtle">
      The sender can see playback progress and next-step clicks.
    </p>
  );
}
