"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowRightCircle, CircleCheck, LoaderCircle, TriangleAlert, Check, ListChecks, Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { reviewSummary, safeExternalUrl, type ReviewItem } from "@/lib/action-items/review-summary";

// The web twin of the desktop review panel (ActionItemReview.swift): tick to
// approve, click the text to edit, x to delete, type to add, then Finalize.
// Server: /api/notes/:id/action-items. Notes from before the reviewable rows
// existed have none; then `onInactive` lets the page fall back to the raw list.

type Handoff = { message: string; state: "waiting" | "blocked" | "complete" | "review" };
type Progress = { message: string; stale: boolean; checkedAt: string };
type Loaded = { progress?: Progress | null; hasReview?: boolean; handoff?: Handoff | null; finalized: boolean; items: ReviewItem[] };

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
      const body = (await res.json()) as { progress?: Progress | null; hasReview?: boolean; handoff?: Handoff | null; finalizedAt: string | null; items: ReviewItem[] };
      if (request.current !== version) return;
      setData({ progress: body.progress, hasReview: body.hasReview, handoff: body.handoff, finalized: body.finalizedAt !== null, items: body.items });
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

  const pending = ["waiting", "blocked"].includes(data?.handoff?.state ?? "");
  const watch = data?.finalized && (pending || data.items.some(item => item.externalUrl));
  useEffect(() => {
    if (!watch) return;
    const refresh = () => { if (!document.hidden) void load(true); };
    const timer = setInterval(refresh, pending ? 60000 : 300000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [watch, pending, load]);

  const active = !!data && (data.hasReview || data.finalized || data.items.length > 0);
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

  const [removed, setRemoved] = useState<ReviewItem[]>([]);
  const lastRemoved = removed.at(-1);
  const [confirmed, setConfirmed] = useState(false);
  const [mounted, setMounted] = useState(false);
  useEffect(() => { setMounted(true); }, []);
  useEffect(() => {
    if (data?.finalized) setRemoved([]);
    else setConfirmed(false);
  }, [data?.finalized]);

  if (!data) return null;
  const summary = reviewSummary(data.finalized, data.items);
  const locked = summary.finalized;
  const delivery = data.handoff;
  const Icon = delivery ? { complete: CircleCheck, waiting: LoaderCircle, blocked: TriangleAlert, review: ArrowRightCircle }[delivery.state] : null;
  const base = `/api/notes/${mediaId}/action-items`;

  async function run(work: () => Promise<Response>, saved?: () => void | Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await work();
      if (res.status === 409) setError("These action items are finalized. Reopen them to change them.");
      else if (!res.ok) setError("That didn't save. Try again.");
      else await saved?.();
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
      for (const id of ids) {
        last = await patch(id, { state });
        if (!last.ok) break;
      }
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

  function remove(item: ReviewItem, row: HTMLElement | null) {
    void run(() => fetch(`${base}/${item.id}`, { method: "DELETE" }), async () => {
      if (row && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const collapse = row.animate([
          { height: `${row.offsetHeight}px`, opacity: 1 },
          { opacity: 0, offset: 0.6 },
          { height: "0px", paddingBlock: 0, borderBlockWidth: 0, opacity: 0 },
        ], { duration: 200, easing: "ease-out", fill: "forwards" });
        await collapse.finished.catch(() => {});
      }
      setRemoved((stack) => [...stack, item]);
      setData((prev) => prev && { ...prev, hasReview: true, items: prev.items.filter(it => it.id !== item.id) });
    });
  }

  function undo() {
    if (!lastRemoved) return;
    void run(() => patch(lastRemoved.id, { state: lastRemoved.state }), () => {
      setRemoved(stack => stack.slice(0, -1));
    });
  }

  function add() {
    const text = draft.trim();
    if (text.length < 3) return;
    setDraft("");
    void run(() => fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }));
  }

  return (
    <section data-review-motion={mounted} className="@container mt-10" aria-busy={busy}>
      <div className={cn("relative flex flex-wrap items-center gap-2", confirmed && locked && "review-confirmed")}>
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
          <Icon className={cn("size-4 shrink-0", delivery.state === "waiting" && "motion-safe:animate-[spin_2s_linear_infinite]")} aria-hidden />{delivery.message}
        </p>
      )}
      {data.progress && (
        <p role="status" className="mt-1 flex flex-wrap gap-x-3 text-sm text-text-muted">
          {data.progress.message}
          <time dateTime={data.progress.checkedAt} className={cn("text-xs self-center", data.progress.stale ? "text-warning" : "text-text-subtle")}>
            {data.progress.stale ? "Sync delayed · Last checked " : "Checked "}
            {new Date(data.progress.checkedAt).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" })}
          </time>
        </p>
      )}
      {!locked && data.items.length > 0 && (
        <p className="mt-1 text-sm text-text-subtle">Check items to accept them for follow-up. Finalizing drops unchecked items.</p>
      )}

      {/* Share intrinsic widths across rows. In compact notes the metadata
          moves below the text, leaving the checkbox centered on the whole card. */}
      <ul className="mt-3 grid grid-cols-[auto_minmax(0,1fr)_max-content_auto] gap-y-1 @lg:grid-cols-[auto_minmax(0,1fr)_fit-content(11rem)_max-content_auto]">
        {data.items.map((item) => {
          const approved = item.state === "approved";
          const href = safeExternalUrl(item.externalUrl);
          return (
            <li key={item.id} className="col-span-full grid grid-cols-subgrid items-center rounded-lg border border-border bg-bg-subtle/50 px-2.5 py-2">
              <button
                type="button"
                disabled={locked || busy}
                onClick={() => setState([item.id], approved ? "suggested" : "approved")}
                aria-pressed={approved}
                aria-label={locked ? "Accepted action item" : "Accept action item"}
                title={approved ? "Accepted for follow-up" : "Accept this action item"}
                className={cn(
                  "review-check col-start-1 row-start-1 row-end-3 mr-2 @lg:row-end-2 grid size-[18px] place-items-center rounded-full border motion-safe:transition-colors",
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
                  className="col-start-2 col-end-4 row-start-1 min-w-0 bg-transparent @lg:col-end-3 text-[15px] leading-6 text-text outline-none"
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
                  className={cn("col-start-2 col-end-4 row-start-1 min-w-0 text-left text-[15px] leading-6 [overflow-wrap:anywhere] @lg:col-end-3", approved || locked ? "text-text" : "text-text-muted")}
                >
                  {item.text}
                </button>
              )}
              {item.externalRef && (
                <span className="col-start-2 row-start-2 min-w-0 text-xs tabular-nums text-text-subtle [overflow-wrap:anywhere] @lg:col-start-3 @lg:row-start-1 @lg:pl-3">
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer" className="review-reference inline-block max-w-full text-accent hover:underline">
                      {item.externalRef}
                    </a>
                  ) : item.externalRef}
                  {item.progress && (
                    <span className={cn("flex items-center gap-1", {
                      "text-success": item.progress === "Completed",
                      "text-text-muted": item.progress === "In progress",
                      "text-warning": item.progress === "Waiting" || item.progress === "Unavailable",
                    })}>
                      {item.progress === "Completed" && <CircleCheck className="size-3 shrink-0 motion-safe:animate-[review-done_240ms_ease-out]" aria-hidden />}
                      {item.progress}
                    </span>
                  )}
                </span>
              )}
              {item.timestampSec !== null && (
                <button
                  type="button"
                  onClick={() => onSeek(item.timestampSec ?? 0)}
                  className="col-start-3 row-start-2 ml-3 whitespace-nowrap rounded bg-bg-elevated @lg:col-start-4 @lg:row-start-1 px-1.5 py-0.5 font-mono text-[11px] text-text-subtle hover:text-accent"
                  title="Play from here"
                >
                  {clock(item.timestampSec)}
                </button>
              )}
              {!locked && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={(event) => remove(item, event.currentTarget.closest("li"))}
                  aria-label="Remove this item"
                  className="col-start-4 row-start-1 row-end-3 ml-2 @lg:row-end-2 grid size-5 @lg:col-start-5 place-items-center rounded text-text-subtle hover:bg-bg-elevated hover:text-text"
                >
                  <X className="h-3 w-3" strokeWidth={2.5} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {!locked && lastRemoved && (
        <div role="status" className="mt-2 flex items-center gap-2 text-sm text-text-subtle">
          <span className="min-w-0 flex-1 truncate">Removed “{lastRemoved.text}”</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={undo}>Undo</Button>
        </div>
      )}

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
          <Button size="md" disabled={busy} onClick={() => void run(() => fetch(`${base}/finalize`, { method: "POST" }), () => setConfirmed(true))}>
            {summary.finalizeTitle}
          </Button>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}
