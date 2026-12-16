"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightCircle, CircleCheck, Clock, TriangleAlert, Check, ListChecks, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { reviewSummary, safeExternalUrl, type ReviewItem } from "@/lib/action-items/review-summary";

// The web twin of the desktop review panel (ActionItemReview.swift): tick to
// approve, click the text to edit, x to delete, type to add, then Finalize.
// Server: /api/notes/:id/action-items. Notes from before the reviewable rows
// existed have none; then `onInactive` lets the page fall back to the raw list.

type Handoff = { message: string; state: "waiting" | "blocked" | "complete" | "review" };
type Loaded = { handoff?: Handoff | null; finalized: boolean; items: ReviewItem[] };

function clock(seconds: number): string {
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = (s % 60).toString().padStart(2, "0");
  return h > 0 ? `${h}:${m.toString().padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export function useActionReview(mediaId: string) {
  const [data, setData] = useState<Loaded | null>(null);
  const [loaded, setLoaded] = useState(false);

  const request = useRef(0);
  const load = useCallback(async (background = false) => {
    const version = ++request.current;
    try {
      const res = await fetch(`/api/notes/${mediaId}/action-items`, { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const body = (await res.json()) as { handoff?: Handoff | null; finalizedAt: string | null; items: ReviewItem[] };
      if (request.current !== version) return;
      setData({ handoff: body.handoff, finalized: body.finalizedAt !== null, items: body.items });
    } catch {
      if (!background && request.current === version) setData(null);
    } finally {
      setLoaded(true);
    }
  }, [mediaId]);

  useEffect(() => {
    void load();
    return () => { request.current++; };
  }, [load]);

  const watch = data?.finalized && ["waiting", "blocked"].includes(data.handoff?.state ?? "");
  useEffect(() => {
    if (!watch) return;
    const timer = setInterval(() => { if (!document.hidden) void load(true); }, 60000);
    return () => clearInterval(timer);
  }, [watch, load]);

  const active = !!data && (data.finalized || data.items.length > 0);
  return { data, setData, loaded, active, reload: load };
}

export function ActionItemReview({
  mediaId,
  review,
  onSeek,
}: {
  mediaId: string;
  review: ReturnType<typeof useActionReview>;
  onSeek: (sec: number) => void;
}) {
  const { data, setData, reload } = review;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState("");

  if (!data) return null;
  const summary = reviewSummary(data.finalized, data.items);
  const locked = summary.finalized;
  const delivery = data.handoff;
  const Icon = delivery ? { complete: CircleCheck, waiting: Clock, blocked: TriangleAlert, review: ArrowRightCircle }[delivery.state] : null;
  const base = `/api/notes/${mediaId}/action-items`;

  async function run(work: () => Promise<Response>) {
    setBusy(true);
    setError(null);
    try {
      const res = await work();
      if (res.status === 409) setError("These action items are finalized. Reopen them to change them.");
      else if (!res.ok) setError("That didn't save. Try again.");
    } catch {
      setError("That didn't save. Try again.");
    } finally {
      await reload();
      setBusy(false);
    }
  }

  const patch = (id: string, body: Record<string, unknown>) =>
    fetch(`${base}/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  function setState(ids: string[], state: ReviewItem["state"]) {
    setData((prev) => prev && { ...prev, items: prev.items.map((item) => (ids.includes(item.id) ? { ...item, state } : item)) });
    void run(async () => {
      let last = new Response(null, { status: 200 });
      for (const id of ids) last = await patch(id, { state });
      return last;
    });
  }

  function rename(item: ReviewItem) {
    const text = editText.trim();
    setEditingId(null);
    if (text.length < 3 || text === item.text) return;
    setData((prev) => prev && { ...prev, items: prev.items.map((it) => (it.id === item.id ? { ...it, text } : it)) });
    void run(() => patch(item.id, { text }));
  }

  function remove(item: ReviewItem) {
    setData((prev) => prev && { ...prev, items: prev.items.filter((it) => it.id !== item.id) });
    void run(() => fetch(`${base}/${item.id}`, { method: "DELETE" }));
  }

  function add() {
    const text = draft.trim();
    if (text.length < 3) return;
    setDraft("");
    void run(() => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }));
  }

  return (
    <section className="mt-10" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-2">
        <ListChecks className="h-3.5 w-3.5 text-accent" />
        <h2 className="text-sm font-semibold text-text-muted">Action items</h2>
        <span className={cn("text-sm", summary.waiting > 0 ? "font-semibold text-warning" : "text-text-subtle")}>
          {summary.headline}
        </span>
        <span className="flex-1" />
        {locked ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void run(() => fetch(`${base}/reopen`, { method: "POST" }))}>
            Reopen
          </Button>
        ) : summary.bulkTitle ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => setState(summary.bulkIds, "approved")}>
            {summary.bulkTitle}
          </Button>
        ) : null}
      </div>
      {delivery && Icon && (
        <p role="status" className={cn("mt-2 flex items-center gap-2 text-sm", delivery.state === "blocked" ? "text-warning" : "text-accent")}>
          <Icon className="size-4 shrink-0" aria-hidden />{delivery.message}
        </p>
      )}
      {!locked && (
        <p className="mt-1 text-sm text-text-subtle">Only checked items are kept when you finalize.</p>
      )}

      <ul className="mt-3 space-y-1">
        {data.items.map((item) => {
          const approved = item.state === "approved";
          const href = safeExternalUrl(item.externalUrl);
          return (
            <li key={item.id} className="flex items-start gap-2 rounded-lg border border-border bg-bg-subtle/50 px-2.5 py-2">
              <button
                type="button"
                disabled={locked || busy}
                onClick={() => setState([item.id], approved ? "suggested" : "approved")}
                aria-pressed={approved}
                aria-label={approved ? "Untick to drop this item" : "Tick to keep this item"}
                className={cn(
                  "mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full border transition-colors",
                  approved ? "border-accent bg-accent text-accent-fg" : "border-border-strong text-transparent hover:border-accent"
                )}
              >
                <Check className="h-3 w-3" strokeWidth={3} />
              </button>
              {editingId === item.id ? (
                <input
                  autoFocus
                  value={editText}
                  onChange={(event) => setEditText(event.target.value)}
                  onBlur={() => rename(item)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") rename(item);
                    if (event.key === "Escape") setEditingId(null);
                  }}
                  aria-label="Action item"
                  className="min-w-0 flex-1 bg-transparent text-[15px] leading-6 text-text outline-none"
                />
              ) : (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    setEditText(item.text);
                    setEditingId(item.id);
                  }}
                  title={locked ? undefined : "Click to edit"}
                  className={cn("min-w-0 flex-1 text-left text-[15px] leading-6", approved || locked ? "text-text" : "text-text-muted")}
                >
                  {item.text}
                </button>
              )}
              {item.externalRef &&
                (href ? (
                  <a href={href} target="_blank" rel="noreferrer" className="mt-0.5 shrink-0 text-xs text-accent hover:underline">
                    {item.externalRef}
                  </a>
                ) : (
                  <span className="mt-0.5 shrink-0 text-xs text-text-subtle">{item.externalRef}</span>
                ))}
              {item.timestampSec !== null && (
                <button
                  type="button"
                  onClick={() => onSeek(item.timestampSec ?? 0)}
                  className="mt-0.5 shrink-0 rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[11px] text-text-subtle hover:text-accent"
                  title="Play from here"
                >
                  {clock(item.timestampSec)}
                </button>
              )}
              {!locked && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => remove(item)}
                  aria-label="Delete this item"
                  className="mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded text-text-subtle hover:bg-bg-elevated hover:text-text"
                >
                  <X className="h-3 w-3" strokeWidth={2.5} />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {!locked && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label className="flex min-w-[14rem] flex-1 items-center gap-2 rounded-lg border border-border bg-bg-subtle/50 px-2.5 py-1.5">
            <Plus className="h-3.5 w-3.5 shrink-0 text-text-subtle" />
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") add();
              }}
              placeholder="Add your own action item, then press Return"
              className="min-w-0 flex-1 bg-transparent py-1 text-[15px] text-text outline-none placeholder:text-text-subtle"
            />
            {draft.trim().length >= 3 && (
              <Button variant="outline" size="sm" className="h-7" onClick={add} disabled={busy}>
                Add
              </Button>
            )}
          </label>
          <Button size="md" disabled={busy} onClick={() => void run(() => fetch(`${base}/finalize`, { method: "POST" }))}>
            {summary.finalizeTitle}
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}
