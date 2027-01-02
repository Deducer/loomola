"use client";

import { Tracking } from "@/components/viewer/tracking";
import { useCallback, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyLinkButton } from "@/components/share/copy-link-button";
import { time, type Reply, type Finding } from "@/lib/delivery/model";
import { LockKeyhole, MessageCircle, Play } from "lucide-react";

async function submit(url: string, body: unknown, method = "POST") {
  const r = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw new Error(String(r.status));
  return r.json();
}
export function Verify({
  id,
  library = false,
}: {
  id: string;
  library?: boolean;
}) {
  const [challenge, set] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="mx-auto max-w-sm px-5 pt-[16vh]">
      <LockKeyhole size={24} className="mb-5 text-text-muted" />
      <h1 className="text-2xl font-semibold tracking-tight">
        {challenge
          ? "Check your inbox"
          : library
            ? "Private video library"
            : "Private video"}
      </h1>
      <p className="mt-3 text-sm leading-6 text-text-muted">
        {challenge
          ? "If this address has access, a six-digit code is on its way. It’s valid for ten minutes."
          : "Enter the email address this video was shared with. We’ll send a one-time code to verify it."}
      </p>
      <form
        className="mt-6 space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          const input = new FormData(e.currentTarget).get("value");
          setError("");
          setBusy(true);
          try {
            const res = await submit(
              "/api/v/d/" + id + "/" + (challenge ? "verify" : "request"),
              challenge ? { challenge, code: input } : { email: input },
            );
            if (challenge) window.location.reload();
            else set(res.challenge);
          } catch (e) {
            setError(
              e instanceof Error && e.message === "429"
                ? "Too many requests. Please try again in ten minutes."
                : challenge
                  ? "That code didn’t work. Check it or request a new one."
                  : "Couldn’t send a code. Try again later.",
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          key={challenge}
          required
          className="w-full rounded-lg border border-border-strong bg-bg-elevated p-3"
          type={challenge ? "text" : "email"}
          inputMode={challenge ? "numeric" : "email"}
          autoComplete={challenge ? "one-time-code" : "email"}
          aria-label={challenge ? "Access code" : "Email address"}
          name="value"
          placeholder={challenge ? "Six-digit code" : "Email address"}
          pattern={challenge ? "[0-9]{6}" : undefined}
        />
        {error && <p role="alert">{error}</p>}
        <Button disabled={busy} type="submit" className="w-full">
          {busy
            ? "One moment…"
            : challenge
              ? "Watch video"
              : "Send access code"}
        </Button>
        {challenge && (
          <Button
            variant="ghost"
            onClick={() => {
              set("");
              setError("");
            }}
          >
            Use a different email or request a new code
          </Button>
        )}
      </form>
    </main>
  );
}

type Props = {
  id: string;
  accent: string;
  draft: boolean;
  feedback: boolean;
  isOwner: boolean;
  initial: Reply[];
  admin: {
    recording: string;
    recipient: string | null;
    library: boolean;
    expires: string;
    checks: Finding[];
    privacy?: { findings: Finding[]; samples: number; partial: boolean };
  } | null;
};
export function Player({
  id,
  accent,
  draft,
  feedback,
  isOwner,
  initial,
  admin,
}: Props) {
  const [reviewed, acknowledge] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const getVideo = useCallback(() => player.current, []);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [items, setItems] = useState(initial);
  const [reply, to] = useState<Reply | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [at, seek] = useState(0);
  const [body, write] = useState("");
  const api = "/api/v/d/" + id;
  function jump(seconds: number) {
    const el = player.current;
    if (!el) return;
    el.pause();
    el.currentTime = seconds;
    seek(seconds);
    el.scrollIntoView({ block: "nearest" });
  }
  function label(item: Reply) {
    return isOwner === item.fromOwner
      ? "You"
      : item.fromOwner
        ? "Presenter"
        : "Recipient";
  }
  return (
    <>
      {admin && (
        <aside className="mt-5 space-y-2 rounded-lg border border-border-strong bg-bg-elevated p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0">
              <strong>{draft ? "Private preview" : "Published copy"}</strong>
              <p className="break-words text-text-muted">
                {admin.recipient ?? "Anyone with this link"}
                {admin.library ? " · Private library" : ""} · Expires{" "}
                {new Date(admin.expires).toLocaleDateString()} · Comments{" "}
                {feedback ? "on" : "off"}
              </p>
            </div>
            {draft ? (
              <Button
                disabled={
                  busy || (!!admin.privacy?.findings.length && !reviewed)
                }
                onClick={async () => {
                  setBusy(true);
                  try {
                    await submit(
                      "/api/recordings/" + admin.recording + "/deliveries",
                      { id, action: "publish", reviewed },
                      "PATCH",
                    );
                    window.location.reload();
                  } catch {
                    setError(
                      "Couldn’t publish this draft. Refresh and check its access settings.",
                    );
                    setBusy(false);
                  }
                }}
              >
                Publish link
              </Button>
            ) : (
              <CopyLinkButton url={"/v/d/" + id} absolute />
            )}
          </div>
          <p className="text-xs text-text-muted">
            Only you see this panel. Publishing does not send an email.
          </p>
          {admin.privacy && (
            <section className="space-y-2 border-y border-border py-3">
              <strong>
                {admin.privacy.findings.length
                  ? "Review before sharing"
                  : "No sensitive details flagged"}
              </strong>
              <p className="text-xs text-text-muted">
                Checked draft text and {admin.privacy.samples} sampled frames.
                Brief appearances and spoken details can be missed. Play the cut
                through.
              </p>
              <div className="max-h-44 overflow-auto">
                {admin.privacy.findings.map((item, i) =>
                  item.detail.startsWith("Screen ·") ? (
                    <button
                      className="block py-1 text-left hover:underline"
                      key={i}
                      onClick={() => jump(item.at)}
                    >
                      <span className="mr-2 font-mono">{time(item.at)}</span>
                      {item.detail}
                    </button>
                  ) : (
                    <p key={i}>{item.detail}</p>
                  ),
                )}
              </div>
              {draft && admin.privacy.findings.length > 0 && (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={reviewed}
                    onChange={(e) => acknowledge(e.target.checked)}
                  />
                  I reviewed these warnings and want to share this cut.
                </label>
              )}
            </section>
          )}
          <details>
            <summary className="cursor-pointer font-medium">
              {admin.checks.length
                ? admin.checks.length + " moments to check"
                : "No timing or silence warnings"}
            </summary>
            <p className="my-2 text-xs text-text-muted">
              Static screens and pauses can be intentional. Check speech against
              the picture before sending.
            </p>
            <div className="max-h-40 overflow-auto">
              {admin.checks.map((check, i) => (
                <button
                  className="block py-1 text-left hover:underline"
                  key={i}
                  onClick={() => jump(check.at)}
                >
                  <span className="mr-3 font-mono">{time(check.at)}</span>
                  {check.detail}
                </button>
              ))}
            </div>
          </details>
          <a
            className="inline-block text-xs underline"
            href={"/recordings/" + admin.recording + "/edit"}
          >
            Manage copies
          </a>
        </aside>
      )}
      <video
        className="mt-5 max-h-[70vh] w-full rounded-xl bg-bg-sidebar shadow-sm"
        style={{ accentColor: accent }}
        ref={player}
        controls
        playsInline
        preload="metadata"
        src={api + "/movie"}
        poster={api + "/poster"}
        onLoadedMetadata={(e) => {
          if (!isOwner) return;
          const match = location.hash.match(/^#t=(\d+(?:\.\d+)?)$/);
          if (match)
            e.currentTarget.currentTime = Math.min(
              Number(match[1]),
              e.currentTarget.duration,
            );
        }}
        onTimeUpdate={(e) => seek(e.currentTarget.currentTime)}
        onError={() =>
          setError(
            "Playback is unavailable. Refresh the page to check your access.",
          )
        }
      />
      {!isOwner && !draft && (
        <Tracking endpoint={api + "/progress"} getVideo={getVideo} />
      )}
      {error && (
        <p className="mt-3 text-sm" role="alert">
          {error}
        </p>
      )}
      {feedback && (
        <section className="mt-6">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <MessageCircle size={17} />
            Conversation
          </h2>
          <p className="mt-1 text-sm text-text-muted">
            Only the presenter and the invited viewer can read this thread.
          </p>
          <form
            className="mt-4 rounded-xl border border-border-strong bg-bg-elevated p-3 focus-within:border-accent"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!body.trim() || busy || draft) return;
              setBusy(true);
              setError("");
              try {
                setItems(
                  await submit(api + "/comments", {
                    body,
                    atSec: reply?.atSec ?? at,
                    parentId: reply?.id ?? null,
                  }),
                );
                write("");
                to(null);
              } catch {
                setError(
                  "Your message wasn’t posted. Check your connection and try again.",
                );
              } finally {
                setBusy(false);
              }
            }}
          >
            <textarea
              className="w-full resize-y bg-transparent p-1 outline-none"
              ref={composer}
              rows={2}
              aria-label="Comment"
              maxLength={2000}
              disabled={draft || busy}
              placeholder={
                reply ? "Write a reply…" : "Ask a question or leave feedback…"
              }
              value={body}
              onFocus={() => {
                player.current?.pause();
                seek(player.current?.currentTime ?? 0);
              }}
              onChange={(e) => write(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="tabular-nums text-text-muted">
                {reply ? "Reply at " : "Comment at "}
                {time(reply?.atSec ?? at)}{" "}
                {reply && (
                  <button
                    type="button"
                    className="ml-2 underline"
                    onClick={() => to(null)}
                  >
                    Cancel
                  </button>
                )}
              </span>
              <Button
                size="sm"
                type="submit"
                disabled={draft || busy || !body.trim()}
              >
                {reply ? "Post reply" : "Post comment"}
              </Button>
            </div>
          </form>
          {items
            .filter((i) => !i.parentId)
            .map((root) => (
              <article
                key={root.id}
                className="border-b border-border py-5 text-sm"
              >
                <div className="flex items-center gap-4">
                  <strong>{label(root)}</strong>
                  <button
                    className="inline-flex items-center gap-1 rounded-full bg-bg-subtle px-2 py-1 font-mono"
                    onClick={() => jump(root.atSec)}
                  >
                    <Play size={12} />
                    {time(root.atSec)}
                  </button>
                </div>
                <p className="my-2 whitespace-pre-wrap break-words">
                  {root.body}
                </p>
                {items
                  .filter((i) => i.parentId === root.id)
                  .map((r) => (
                    <div
                      key={r.id}
                      className="my-3 ml-3 border-l-2 border-border-strong pl-4"
                    >
                      <strong>{label(r)}</strong>
                      <p className="whitespace-pre-wrap break-words">
                        {r.body}
                      </p>
                    </div>
                  ))}
                <button
                  className="text-text-muted hover:underline"
                  onClick={() => {
                    to(root);
                    jump(root.atSec);
                    composer.current?.focus();
                  }}
                >
                  Reply
                </button>
              </article>
            ))}
        </section>
      )}
    </>
  );
}
