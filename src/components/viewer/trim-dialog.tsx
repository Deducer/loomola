"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pause, Play, RotateCcw, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { effectiveFps } from "@/lib/review/frames";
import { formatTrimTime, trimPosition, type Cut, type TrimTarget } from "@/lib/viewer/trim-timeline";
import { TrimTimeline } from "./trim-timeline";

export function TrimDialog({ src, thumbnails, duration, fps, initial, saved, busy, error, cancel, save, copyOnly = false }: {
  src: string;
  thumbnails: string | null;
  duration: number;
  fps: number | null;
  initial: Cut;
  saved: boolean;
  copyOnly?: boolean;
  busy: boolean;
  error: string | null;
  cancel: () => void;
  save: (cut: Cut) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [cut, setCut] = useState(initial);
  const [time, setTime] = useState(initial.start);
  const [playing, setPlaying] = useState(false);
  const [ready, setReady] = useState(false);
  const [playError, setPlayError] = useState("");
  const frame = Math.min(duration, 1 / effectiveFps(fps));
  const full = cut.start === 0 && cut.end === duration;
  const changed = cut.start !== initial.start || cut.end !== initial.end;

  // Open before the filmstrip measures its available width.
  useLayoutEffect(() => {
    const modal = dialog.current!;
    const player = video.current!;
    modal.showModal();
    const pauseWhenHidden = () => { if (document.hidden) player.pause(); };
    document.addEventListener("visibilitychange", pauseWhenHidden);
    return () => {
      document.removeEventListener("visibilitychange", pauseWhenHidden);
      player.pause();
      modal.close();
    };
  }, []);

  // Native timeupdate is too coarse to stop at a cut during normal playback.
  useEffect(() => {
    if (!playing) return;
    const player = video.current!;
    let animation: number;
    function tick() {
      if (player.paused) return;
      if (player.currentTime >= cut.end) {
        player.pause();
        player.currentTime = cut.end;
        setTime(cut.end);
        return;
      }
      setTime(player.currentTime);
      animation = requestAnimationFrame(tick);
    }
    animation = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(animation);
  }, [cut.end, playing]);

  function seek(seconds: number) {
    const player = video.current!;
    player.pause();
    player.currentTime = seconds;
    setTime(seconds);
  }

  function move(target: TrimTarget, seconds: number) {
    if (!ready || busy) return;
    const next = trimPosition(target, seconds, cut, duration, frame);
    if (target !== "playhead") setCut({ ...cut, [target]: next });
    seek(next);
  }

  async function preview() {
    const player = video.current!;
    if (!ready || busy) return;
    if (!player.paused) {
      player.pause();
      return;
    }
    if (time < cut.start || time >= cut.end || player.ended) seek(cut.start);
    setPlayError("");
    try {
      await player.play();
    } catch (e) {
      if (!(e instanceof Error && e.name === "AbortError")) {
        setPlayError("Preview couldn’t start. Reload the page and try again.");
      }
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="trim-title"
      className="m-auto max-h-[96dvh] w-[calc(100%-1rem)] max-w-4xl overflow-y-auto overscroll-contain rounded-xl border border-border bg-bg text-text shadow-2xl backdrop:bg-black/75"
      onCancel={(e) => { e.preventDefault(); if (!busy) cancel(); }}
      onKeyDown={(e) => {
        if (e.key === " " && (e.target as HTMLElement).tagName !== "BUTTON") {
          e.preventDefault();
          if (!e.repeat) void preview();
        }
      }}
    >
      <header className="flex items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <h2 id="trim-title" className="flex items-center gap-2 font-semibold">
          <Scissors size={16} className="text-warning" /> Trim video
        </h2>
        <span className="text-sm tabular-nums text-text-muted">
          {formatTrimTime(cut.end - cut.start)} selected
        </span>
      </header>
      <video
        ref={video}
        className="aspect-video max-h-[max(110px,calc(96dvh-290px))] w-full bg-black object-contain"
        src={src}
        preload="auto"
        playsInline
        aria-label="Trim preview"
        onLoadedMetadata={(e) => { e.currentTarget.currentTime = initial.start; setReady(true); }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setTime(cut.end)}
        onTimeUpdate={({ currentTarget }) => {
          if (!currentTarget.paused && currentTarget.currentTime >= cut.end) seek(cut.end);
        }}
        onError={() => { setReady(false); setPlayError("Video unavailable. Reload to refresh the preview."); }}
      />
      <div className="space-y-3 px-3 pb-4 pt-3 sm:px-5" inert={busy}>
        <div className="flex items-center justify-between gap-1 max-sm:[&_button]:px-2">
          <Button variant="secondary" size="sm" disabled={!ready} onClick={preview}>
            {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
            {playing ? "Pause" : "Preview"}
          </Button>
          <span className="text-xs tabular-nums">
            {formatTrimTime(time)} <span className="hidden text-text-subtle sm:inline">/ {formatTrimTime(duration)}</span>
          </span>
          <Button variant="ghost" size="sm" disabled={full || !ready}
            onClick={() => { setCut({ start: 0, end: duration }); seek(0); }}>
            <RotateCcw size={14} /> Reset
          </Button>
        </div>
        <TrimTimeline src={src} thumbnails={thumbnails} cut={cut} duration={duration}
          time={time} frame={frame} move={move} />
        <p className="text-xs text-text-muted">
          Drag the handles to keep a section. Use the arrow keys for fine adjustments.
          {copyOnly ? "This selection applies only to the new copy. Existing links stay unchanged." : "Trimming changes playback only. The original file stays intact."}
        </p>
        {(error || playError) && <p role="alert" className="text-sm text-destructive">{error || playError}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
          <Button disabled={busy || !ready || (!changed && !(full && saved))}
            onClick={() => { video.current?.pause(); save(cut); }}>
            {copyOnly ? "Use selection" : busy ? "Saving…" : full && saved ? "Remove trim" : "Save trim"}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
