"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { TrimDialog } from "./trim-dialog";
import { formatTrimTime, type Cut } from "@/lib/viewer/trim-timeline";
import { Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { validateTrim, type TrimError } from "@/lib/viewer/trim-validate";

const ERROR_LABELS: Record<TrimError, string> = {
  start_negative: "Start must be >= 0.",
  end_out_of_bounds: "End can't be past the recording duration.",
  start_ge_end: "Start must be less than end.",
};

export function TrimEditor({
  videoUrl,
  thumbnails,
  fps,
  recordingId,
  durationSec,
  initialStart,
  initialEnd,
}: {
  videoUrl?: string | null;
  thumbnails: string | null;
  fps: number | null;
  recordingId: string;
  durationSec: number | null;
  initialStart: number | null;
  initialEnd: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(initialStart ?? 0);
  const [end, setEnd] = useState(initialEnd ?? durationSec ?? 0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (durationSec == null || !Number.isFinite(durationSec) || durationSec <= 0 || videoUrl === null) {
    return (
      <div className="rounded-xl border border-border bg-bg-subtle p-3 text-sm text-text-subtle">
        Trimming will be available when the recording is ready.
      </div>
    );
  }
  const dur = durationSec;
  const hasTrim = initialStart != null && initialEnd != null;
  const check = validateTrim({ startSec: start, endSec: end, durationSec: dur });

  async function save(cut: Cut | null) {
    const clear = !cut || (!!videoUrl && cut.start === 0 && cut.end === dur);
    if (cut && !clear) {
      const result = validateTrim({ startSec: cut.start, endSec: cut.end, durationSec: dur });
      if (!result.ok) {
        setError(ERROR_LABELS[result.error]);
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/recordings/${recordingId}/trim`,
        clear ? { method: "DELETE" } : {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ startSec: cut.start, endSec: cut.end }),
        });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: TrimError };
      if (!res.ok || !data.ok) {
        setError(data.error && Object.hasOwn(ERROR_LABELS, data.error)
          ? ERROR_LABELS[data.error] : "Couldn’t save the trim. Try again.");
        return;
      }
      setOpen(false);
      setStart(clear ? 0 : cut.start);
      setEnd(clear ? dur : cut.end);
      router.refresh();
    } catch {
      setError("Couldn’t connect. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (videoUrl) {
    return (
      <div className="flex items-center justify-between gap-2 rounded-xl border border-border bg-bg-subtle p-3">
        <span className="text-xs tabular-nums text-text-muted">
          {hasTrim ? `${formatTrimTime(start)} – ${formatTrimTime(end)}` : "Full video"}
        </span>
        <Button variant="outline" size="sm" onClick={(event) => {
          event.currentTarget.closest("main")?.querySelector("video")?.pause();
          setError(null);
          setOpen(true);
        }}>
          <Scissors size={14} /> {hasTrim ? "Edit trim" : "Trim video"}
        </Button>
        {open && (
          <TrimDialog
            src={videoUrl} thumbnails={thumbnails} fps={fps} duration={dur}
            initial={{ start, end }} saved={hasTrim} busy={busy} error={error}
            cancel={() => setOpen(false)} save={save}
          />
        )}
      </div>
    );
  }

  // Retain the existing time controls for audio.
  return (
    <div className="rounded-xl border border-border bg-bg-subtle p-3 text-sm">
      <div className="flex items-center gap-3">
        <Scissors className="h-4 w-4 text-text-subtle" />
        <span className="text-text-muted">Trim</span>
        <span className={hasTrim ? "text-accent" : "text-text-subtle"}>
          {hasTrim
            ? `${formatTrimTime(initialStart!)}–${formatTrimTime(initialEnd!)}`
            : "off"}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setOpen(!open);
              setError(null);
            }}
          >
            {hasTrim ? "Edit" : "Set trim"}
          </Button>
          {hasTrim && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => save(null)}
              disabled={busy}
              className="text-destructive hover:bg-destructive/10"
            >
              Reset
            </Button>
          )}
        </div>
      </div>
      {open && (
        <div className="mt-3 space-y-3 border-t border-border pt-3">
          <div className="flex items-center justify-between text-xs text-text-muted">
            <span>Start: {formatTrimTime(start)}</span>
            <span>End: {formatTrimTime(end)}</span>
          </div>
          <input
            type="range"
            min={0}
            max={dur}
            step={0.5}
            value={start}
            onChange={(e) => setStart(parseFloat(e.target.value))}
            className="w-full"
            style={{ accentColor: "var(--accent)" }}
          />
          <input
            type="range"
            min={0}
            max={dur}
            step={0.5}
            value={end}
            onChange={(e) => setEnd(parseFloat(e.target.value))}
            className="w-full"
            style={{ accentColor: "var(--accent)" }}
          />
          {error && <p className="text-xs text-destructive">{error}</p>}
          <div className="flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setError(null);
                setStart(initialStart ?? 0);
                setEnd(initialEnd ?? dur);
              }}
            >
              Cancel
            </Button>
            <Button size="sm" onClick={() => save({ start, end })} disabled={busy || !check.ok}>
              {busy ? "Saving…" : "Save"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
