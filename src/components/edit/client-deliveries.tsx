"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronDown, Send, ExternalLink } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyLinkButton } from "@/components/share/copy-link-button";
import { TrimDialog } from "@/components/viewer/trim-dialog";
import { formatTrimTime } from "@/lib/viewer/trim-timeline";
import { presets } from "@/lib/delivery/model";

type Preset = keyof typeof presets;
type Item = {
  id: string;
  title: string;
  recipient: string | null;
  libraryId: string | null;
  state: string;
  feedback: boolean;
  expires: string;
  count: number;
};
const field =
  "block mt-1 w-full rounded-md border border-border-strong bg-bg-elevated px-3 py-2 text-text";
export function ClientDeliveries({
  recordingId,
  title,
  start,
  end,
  brand,
  locked,
  videoUrl,
  duration,
  thumbnails,
  fps,
}: {
  recordingId: string;
  title: string;
  start: number;
  end: number;
  locked: boolean;
  videoUrl: string | null;
  duration: number;
  thumbnails: string | null;
  fps: number | null;
  brand: {
    name: string;
    ctaLabel: string | null;
    ctaUrl: string | null;
  } | null;
}) {
  const api = "/api/recordings/" + recordingId + "/deliveries";
  const [cut, setCut] = useState({ start, end });
  const [trimming, setTrimming] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<Preset>("update");
  const [named, setNamed] = useState(true);
  const [feedback, setFeedback] = useState(true);
  const [button, setButton] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch(api, { cache: "no-store" });
      if (!r.ok) throw new Error();
      setItems(await r.json());
    } catch {
      setError("Could not refresh copies. Reload the page.");
    }
  }, [api]);
  const pending = items.some((x) => x.state === "rendering");
  useEffect(() => {
    if (!open) return;
    void load();
    if (pending) {
      const id = setInterval(load, 5000);
      return () => clearInterval(id);
    }
  }, [open, pending, load]);
  async function act(method: string, data: unknown) {
    setBusy(true);
    setError("");
    try {
      const r = await fetch(api, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await r.json();
      if (!r.ok) throw new Error(result.message || "Try again.");
      await load();
      setConfirm("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save this copy.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="group mb-6 rounded-xl border border-border bg-bg-elevated text-sm"
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 px-5 py-4">
        <Send size={17} />
        <strong>Client copies</strong>
        <span className="hidden text-text-muted sm:inline">
          Prepare a separate cut, preview it and manage access
        </span>
        <ChevronDown className="ml-auto group-open:rotate-180" size={16} />
      </summary>
      {open && (
        <div className="grid gap-7 border-t border-border p-5 lg:grid-cols-[1.1fr_1fr]">
          <form
            className="min-w-0 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void act("POST", {
                preset,
                start,
                end,
                cut,
                title: f.get("title"),
                intro: f.get("intro"),
                recipient: named ? f.get("recipient") : null,
                days: Number(f.get("days")),
                feedback: named && feedback,
                library: named && f.has("library"),
                generateText: f.has("generateText"),
                button: button
                  ? { label: f.get("label"), url: f.get("url") }
                  : null,
              });
            }}
          >
            <div className="flex flex-wrap gap-2">
              {(Object.keys(presets) as Preset[]).map((k) => (
                <Button
                  key={k}
                  size="sm"
                  aria-pressed={preset === k}
                  variant={preset === k ? "default" : "outline"}
                  onClick={() => {
                    setPreset(k);
                    setNamed(locked || presets[k].named);
                    setFeedback(presets[k].feedback);
                    setButton(k === "prospect" && !!brand?.ctaUrl);
                  }}
                >
                  {presets[k].label}
                </Button>
              ))}
            </div>
            <p className="text-text-muted">{presets[preset].hint}</p>
            <label className="block">
              Title
              <input
                className={field}
                name="title"
                maxLength={180}
                required
                defaultValue={title}
              />
            </label>
            <label className="block">
              Introduction (optional)
              <textarea
                rows={2}
                className={field}
                name="intro"
                maxLength={1500}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
              <label>
                Who can watch
                <select
                  className={field}
                  value={named ? "named" : "link"}
                  onChange={(e) => setNamed(e.target.value === "named")}
                >
                  <option value="named">One verified email</option>
                  {!locked && (
                    <option value="link">Anyone with this link</option>
                  )}
                </select>
              </label>
              <label>
                Expires in
                <select
                  name="days"
                  key={preset}
                  className={field}
                  defaultValue={presets[preset].days}
                >
                  {[1, 7, 14, 30, 90].map((n) => (
                    <option key={n} value={n}>
                      {n} {n === 1 ? "day" : "days"}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {named ? (
              <>
                <label className="block">
                  Recipient email
                  <input
                    className={field}
                    type="email"
                    name="recipient"
                    required
                    autoComplete="off"
                  />
                </label>
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={feedback}
                    onChange={(e) => setFeedback(e.target.checked)}
                  />
                  Allow private comments and replies
                </label>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    name="library"
                    key={preset}
                    className="mt-1"
                  />
                  Include in the private library for this email and brand. One
                  verification opens all published copies in that library.
                </label>
              </>
            ) : (
              <p>Anyone who receives the link can watch. Comments are off.</p>
            )}
            <label className="flex gap-2">
              <input
                type="checkbox"
                checked={button}
                onChange={(e) => setButton(e.target.checked)}
              />
              Show a next step
            </label>
            {button && (
              <div className="grid gap-2 sm:grid-cols-2">
                <label>
                  Button label
                  <input
                    name="label"
                    required
                    maxLength={50}
                    className={field}
                    defaultValue={brand?.ctaLabel ?? ""}
                  />
                </label>
                <label>
                  HTTPS link
                  <input
                    name="url"
                    type="url"
                    required
                    className={field}
                    defaultValue={brand?.ctaUrl ?? ""}
                  />
                </label>
              </div>
            )}
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                name="generateText"
                className="mt-1"
                key={preset}
              />
              Generate a fresh transcript and summary from this cut using
              transcription and AI services
            </label>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm tabular-nums">
                {formatTrimTime(cut.start)} – {formatTrimTime(cut.end)}
              </span>
              {videoUrl && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={(e) => {
                    e.currentTarget
                      .closest("main")
                      ?.querySelector("video")
                      ?.pause();
                    setTrimming(true);
                  }}
                >
                  Trim this copy
                </Button>
              )}
            </div>
            {trimming && videoUrl && (
              <TrimDialog
                copyOnly
                src={videoUrl}
                thumbnails={thumbnails}
                duration={duration}
                fps={fps}
                initial={cut}
                saved={false}
                busy={false}
                error={null}
                cancel={() => setTrimming(false)}
                save={(value) => {
                  setCut(value);
                  setTrimming(false);
                }}
              />
            )}
            <p className="text-xs leading-5 text-text-muted">
              {brand?.name ?? "No brand"}. The original link and its access stay
              unchanged. No invitation is sent.
            </p>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Prepare private draft"}
            </Button>
          </form>
          <section className="min-w-0">
            <h3 className="font-semibold">Drafts and links</h3>
            {error && (
              <p role="alert" className="my-3 text-destructive">
                {error}
              </p>
            )}
            {items.length === 0 && (
              <p className="mt-2 text-text-muted">
                Preview the finished video here before publishing a new link.
              </p>
            )}
            {items.map((item) => {
              const url = "/v/d/" + item.id;
              const status = item.state;
              return (
                <article
                  key={item.id}
                  className="space-y-2 border-b border-border py-4"
                >
                  <h4 className="break-words font-medium">{item.title}</h4>
                  <p className="break-words text-xs text-text-muted">
                    {item.recipient ?? "Anyone with link"} · {status} ·{" "}
                    {new Date(item.expires).toLocaleDateString()}{" "}
                    {item.feedback && " · " + item.count + " comments"}
                  </p>
                  {status === "failed" && (
                    <p>Export failed. Check the source and try a new draft.</p>
                  )}
                  <div className="flex flex-wrap items-center gap-3">
                    {["live", "draft"].includes(status) && (
                      <a
                        href={url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 underline"
                      >
                        {status === "draft"
                          ? "Preview and publish"
                          : "Open copy"}
                        <ExternalLink size={14} />
                      </a>
                    )}
                    {status === "live" && <CopyLinkButton url={url} absolute />}
                    {status === "live" && item.libraryId && (
                      <>
                        <a
                          href={"/v/library/" + item.libraryId}
                          target="_blank"
                          rel="noreferrer"
                          className="underline"
                        >
                          Open library
                        </a>
                        <CopyLinkButton
                          label="Copy library link"
                          url={"/v/library/" + item.libraryId}
                          absolute
                        />
                      </>
                    )}
                    {["live", "draft", "rendering"].includes(status) &&
                      (confirm === item.id ? (
                        <>
                          <Button
                            disabled={busy}
                            size="sm"
                            variant="destructive"
                            onClick={() =>
                              void act("PATCH", {
                                id: item.id,
                                action: "revoke",
                              })
                            }
                          >
                            Confirm revocation
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => setConfirm("")}
                          >
                            Cancel
                          </Button>
                        </>
                      ) : (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => setConfirm(item.id)}
                        >
                          Revoke
                        </Button>
                      ))}
                  </div>
                </article>
              );
            })}
            <Button
              className="mt-3"
              variant="outline"
              size="sm"
              onClick={() => void load()}
            >
              Refresh
            </Button>
          </section>
        </div>
      )}
    </details>
  );
}
