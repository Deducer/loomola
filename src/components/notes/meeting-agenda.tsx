"use client";

import { useEffect, useState } from "react";
import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";

type Agenda = {
  id: string;
  title: string;
  project: string;
  startsAt: string;
  revision: number;
  body: string;
  preparedBy: string;
  ownerEdited: boolean;
};

// Plain text only. Timeboxes are optional, and agents choose the headings.
function AgendaText({ body }: { body: string }) {
  return <div className="mt-4 space-y-4 text-sm leading-6 [overflow-wrap:anywhere]">
    {body.split(/\r?\n[ \t]*\r?\n+/).map((part, index) => {
      const [first, ...lines] = part.split(/\r?\n/);
      const timed = first.match(/^(.+?)\s+·\s+(\d+\s*min)$/i);
      if (!timed && !lines.length) {
        return <p key={index} className="whitespace-pre-wrap text-text-muted">{part}</p>;
      }
      return <div key={index}>
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-semibold text-text">{timed?.[1] ?? first}</span>
          {timed && <span className="shrink-0 rounded-full bg-bg-elevated px-2 text-xs tabular-nums text-accent">{timed[2]}</span>}
        </div>
        <p className="whitespace-pre-wrap text-text-muted">{lines.join("\n")}</p>
      </div>;
    })}
  </div>;
}

function AgendaCard({ agenda, recorded }: { agenda: Agenda; recorded: boolean }) {
  const [saved, setSaved] = useState(agenda);
  const [draft, setDraft] = useState(agenda.body);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/agendas", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({id:saved.id, revision:saved.revision, startsAt:saved.startsAt, title:saved.title, body:draft}),
      });
      if (res.status === 409) {
        setError("The agenda changed or recording started. Copy your edits before refreshing.");
        return;
      }
      if (!res.ok) throw new Error();
      const { agenda: updated } = await res.json() as {agenda: Agenda};
      setSaved(updated);
      setDraft(updated.body);
      setEditing(false);
    } catch {
      setError("Couldn’t save. Your edits are still here.");
    } finally { setBusy(false); }
  }

  return (
    <details className="rounded-xl border border-border bg-bg-subtle/50 px-4 py-3 text-sm">
      <summary className="cursor-pointer text-text [overflow-wrap:anywhere]">
        <span className="text-base font-semibold">{recorded ? "Agenda as planned" : saved.title}</span>
        {!recorded && <time className="ml-2 text-text-muted" dateTime={saved.startsAt}>
          {new Date(saved.startsAt).toLocaleString(undefined, {weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}
        </time>}
        <span className="ml-2 text-xs text-accent">{recorded ? "Private" : "Review agenda"}</span>
      </summary>
      <p className="mt-3 text-xs text-text-muted">
        {[saved.project, "Prepared by " + saved.preparedBy, saved.ownerEdited && saved.preparedBy !== "You" && "Edited by you"].filter(Boolean).join(" · ")}
      </p>
      {editing ? (
        <textarea aria-label="Private meeting agenda" rows={14} maxLength={20000} disabled={busy}
          className="mt-3 w-full rounded-lg border border-border bg-bg p-3 leading-6 text-text"
          value={draft} onChange={event => setDraft(event.target.value)} />
      ) : (
        <AgendaText body={saved.body} />
      )}
      {!recorded && <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="flex-1 text-xs text-text-subtle">
          {editing ? "Saving edits stops automatic rewrites." : "Start recording from Coming up in the Mac app."}
        </span>
        {editing ? <>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => {
            setDraft(saved.body); setError(""); setEditing(false);
          }}>Cancel</Button>
          <Button size="sm" disabled={busy || !draft.trim() || draft.trim() === saved.body}
            onClick={() => void save()}>Save agenda</Button>
        </> : <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Edit agenda</Button>}
      </div>}
      {error && <p role="alert" className="mt-2 text-warning">{error}</p>}
    </details>
  );
}

export function MeetingAgendas({ mediaId }: {mediaId?: string}) {
  const [agendas, setAgendas] = useState<Agenda[]>([]);
  useEffect(() => {
    const abort = new AbortController();
    setAgendas([]);
    const path = mediaId ? "/api/agendas?mediaId=" + encodeURIComponent(mediaId) : "/api/agendas";
    fetch(path, {cache:"no-store",signal:abort.signal})
      .then(async res => { if (res.ok) return res.json(); })
      .then(data => { if (!abort.signal.aborted && data) setAgendas(data.agendas); })
      .catch(() => {});
    return () => abort.abort();
  }, [mediaId]);

  if (!agendas.length) return null;
  return <section className="mt-4 space-y-2" aria-label="Private agendas">
    {!mediaId && <h2 className="flex items-center gap-2 font-medium text-text">
      <ListChecks className="size-4 text-accent" />Coming up · Private agendas
    </h2>}
    {agendas.map(agenda => <AgendaCard key={agenda.id} agenda={agenda} recorded={!!mediaId} />)}
  </section>;
}
