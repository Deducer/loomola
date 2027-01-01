"use client";

import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { formatTrimTime, trimBounds, type Cut, type TrimTarget } from "@/lib/viewer/trim-timeline";
import { TrimFilmstrip } from "./trim-filmstrip";

const labels = { start: "Trim start", end: "Trim end", playhead: "Preview position" };

export function TrimTimeline({ src, thumbnails, cut, time, duration, frame, move }: {
  src: string;
  thumbnails: string | null;
  cut: Cut;
  time: number;
  duration: number;
  frame: number;
  move: (target: TrimTarget, seconds: number) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<{ id: number; offset: number } | null>(null);
  const percent = (value: number) => `${100 * value / duration}%`;

  function pointerTime(x: number) {
    const rect = track.current!.getBoundingClientRect();
    return (x - rect.left) * duration / rect.width;
  }

  function slider(target: TrimTarget) {
    const [min, max] = trimBounds(target, cut, duration, frame);
    const value = target === "playhead" ? time : cut[target];
    return {
      role: "slider",
      tabIndex: 0,
      "aria-label": labels[target],
      "aria-valuemin": min,
      "aria-valuemax": max,
      "aria-valuenow": value,
      "aria-valuetext": formatTrimTime(value),
      onKeyDown(event: KeyboardEvent) {
        const step = event.shiftKey ? 1 : frame;
        switch (event.key) {
          case "ArrowLeft": case "ArrowDown": move(target, value - step); break;
          case "ArrowRight": case "ArrowUp": move(target, value + step); break;
          case "Home": move(target, min); break;
          case "End": move(target, max); break;
          default: return;
        }
        event.preventDefault();
      },
      onPointerDown(event: PointerEvent<HTMLDivElement>) {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const hit = pointerTime(event.clientX);
        // Grabbing the outside edge of a handle must not shift the cut.
        drag.current = { id: event.pointerId, offset: target === "playhead" ? 0 : value - hit };
        move(target, target === "playhead" ? hit : value);
      },
      onPointerMove(event: PointerEvent<HTMLDivElement>) {
        if (drag.current?.id !== event.pointerId) return;
        move(target, pointerTime(event.clientX) + drag.current.offset);
      },
      onLostPointerCapture() { drag.current = null; },
    };
  }

  const handle = "absolute inset-y-0 z-10 flex w-6 touch-none cursor-ew-resize items-center justify-center bg-warning text-black focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
  return (
    <div className="mx-6 select-none">
      <div ref={track} className="relative h-12 sm:h-14">
        <TrimFilmstrip src={src} thumbnails={thumbnails} />
        <div className="absolute inset-y-0 left-0 bg-black/70" style={{ width: percent(cut.start) }} />
        <div className="absolute inset-y-0 right-0 bg-black/70" style={{ left: percent(cut.end) }} />
        <div className="absolute inset-y-0 border-y-[3px] border-warning"
          style={{ left: percent(cut.start), right: percent(duration - cut.end) }} />
        <div {...slider("start")} className={handle + " -translate-x-full rounded-l-md"}
          style={{ left: percent(cut.start) }}>
          <ChevronRight size={17} strokeWidth={3} aria-hidden />
        </div>
        <div {...slider("playhead")}
          className="absolute inset-0 touch-none cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
          <div className="absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-white shadow-[0_0_3px_black]"
            style={{ left: percent(time) }} />
        </div>
        <div {...slider("end")} className={handle + " rounded-r-md"} style={{ left: percent(cut.end) }}>
          <ChevronLeft size={17} strokeWidth={3} aria-hidden />
        </div>
      </div>
      <div className="mt-2 flex justify-between text-xs tabular-nums text-text-muted">
        <span>Start {formatTrimTime(cut.start)}</span>
        <span>End {formatTrimTime(cut.end)}</span>
      </div>
    </div>
  );
}
