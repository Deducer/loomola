"use client";
import { useState } from "react";
import { BarChart3, ChevronDown, RefreshCw } from "lucide-react";
import { lengthOf, type ActivityRow } from "@/lib/activity/coverage";
import { time } from "@/lib/delivery/model";
import { Button } from "@/components/ui/button";

export function PlaybackActivity({
  recordingId,
  slug,
}: {
  recordingId: string;
  slug: string;
}) {
  const [rows, set] = useState<ActivityRow[]>([]);
  const [busy, loading] = useState(false);
  const [error, failed] = useState(false);
  const [limited, limit] = useState(false);
  async function refresh() {
    loading(true);
    failed(false);
    try {
      const res = await fetch("/api/recordings/" + recordingId + "/activity", {
        cache: "no-store",
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      set(data.rows);
      limit(data.limited);
    } catch {
      failed(true);
    } finally {
      loading(false);
    }
  }
  return (
    <details
      id="activity"
      className="group mb-5 scroll-mt-8 rounded-xl border border-border bg-bg-elevated text-sm"
      ref={(node) => {
        if (node && location.hash === "#activity") node.open = true;
      }}
      onToggle={(e) => {
        if (e.currentTarget.open) void refresh();
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4">
        <BarChart3 size={17} />
        <strong>Viewer activity</strong>
        <span className="hidden text-text-muted sm:block">
          Playback, return visits and next-step clicks
        </span>
        <ChevronDown size={16} className="ml-auto group-open:rotate-180" />
      </summary>
      <section className="border-t border-border px-5 pb-4">
        <div className="flex items-center justify-between gap-3 py-3">
          <p className="text-xs leading-5 text-text-muted">
            {limited ? "Showing the latest 500 visits. " : ""}Only verified
            links identify a recipient. Anonymous visits are grouped by
            estimated browser identity. Earlier views have no detailed history.
          </p>
          <Button size="sm" variant="outline" onClick={refresh} disabled={busy}>
            <RefreshCw size={13} />
            Refresh
          </Button>
        </div>
        {error ? (
          <p role="alert">Couldn’t load activity. Try refreshing.</p>
        ) : (
          !rows.length && (
            <p>{busy ? "Loading…" : "No playback or clicks recorded yet."}</p>
          )
        )}
        {rows.map((row, i) => {
          const covered = lengthOf(row.coverage),
            rewatched = Math.max(0, row.seconds - covered);
          const duration = row.end - row.start;
          const visits = row.visits.filter((v) => v.played);
          const clicks = row.visits.reduce((sum, v) => sum + v.clicks, 0);
          const href = row.deliveryId ? "/v/d/" + row.deliveryId : "/v/" + slug;
          const stamp = (t: number) =>
            row.available ? (
              <a
                className="font-mono underline underline-offset-2"
                href={href + "#t=" + t.toFixed(2)}
                target="_blank"
                rel="noreferrer"
              >
                {time(t)}
              </a>
            ) : (
              <span>{time(t)}</span>
            );
          return (
            <article className="border-t border-border py-4" key={i}>
              <div className="flex flex-wrap justify-between gap-3">
                <div className="min-w-0">
                  <strong className="break-words">
                    {row.recipient ?? "Anonymous viewer"}
                  </strong>
                  <p className="break-words text-text-muted">
                    {row.title}
                    {!row.available && " · Closed"}
                  </p>
                </div>
                <div className="text-right tabular-nums">
                  <strong>
                    {Math.floor((100 * covered) / duration)}% played
                    {row.completed ? " · Finished" : ""}
                  </strong>
                  <div>
                    {visits.length} {visits.length === 1 ? "visit" : "visits"} ·{" "}
                    {clicks} next-step {clicks === 1 ? "click" : "clicks"}
                  </div>
                </div>
              </div>
              <div
                className="relative my-3 h-2 overflow-hidden rounded-full bg-bg-subtle"
                aria-label="Played sections"
              >
                {row.coverage.map(([a, b]) => (
                  <span
                    key={a}
                    className="absolute inset-y-0 bg-accent"
                    style={{
                      left: (100 * (a - row.start)) / duration + "%",
                      width: (100 * (b - a)) / duration + "%",
                    }}
                  />
                ))}
              </div>
              <div className="flex flex-wrap justify-between gap-2 text-xs text-text-muted">
                <p>
                  {time(covered)} of {time(duration)} · {time(rewatched)}{" "}
                  replayed
                  {visits[0] && (
                    <> · Last played at {stamp(visits[0].position)}</>
                  )}
                </p>
                <span>{new Date(row.visits[0].when).toLocaleString()}</span>
              </div>
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer">Visit history</summary>
                {row.visits.map((v, j) => (
                  <div key={j} className="mt-2 flex flex-wrap gap-3">
                    <span>{new Date(v.when).toLocaleString()}</span>
                    {v.played && (
                      <span>
                        {time(v.elapsed)} watch time · Stopped at{" "}
                        {stamp(v.position)}
                      </span>
                    )}
                    <span>
                      {v.clicks} {v.clicks === 1 ? "click" : "clicks"}
                    </span>
                  </div>
                ))}
              </details>
            </article>
          );
        })}
      </section>
    </details>
  );
}
