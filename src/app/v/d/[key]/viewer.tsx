"use client";

import { Tracking } from "@/components/viewer/tracking";
import {
  VideoPlayer,
  type VideoPlayerHandle,
} from "@/components/viewer/video-player";
import { buildThreads } from "@/lib/review/comments";
import { useCallback, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { CopyLinkButton } from "@/components/share/copy-link-button";
import { time, type Reply, type Finding } from "@/lib/delivery/model";
import {
  LockKeyhole,
  MessageCircle,
  Play,
  Heart,
  ThumbsUp,
  Lightbulb,
  CornerDownRight,
  Send,
} from "lucide-react";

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

const reactions = [
  { label: "Like", body: "👍", Icon: ThumbsUp },
  { label: "Love", body: "❤️", Icon: Heart },
  { label: "Great idea", body: "💡", Icon: Lightbulb },
] as const;

type Props = {
  duration: number;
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
  duration,
  id,
  accent,
  draft,
  feedback,
  isOwner,
  initial,
  admin,
}: Props) {
  const [reviewed, acknowledge] = useState(false);
  const player = useRef<VideoPlayerHandle>(null);
  const getVideo = useCallback(
    () => player.current?.getVideoElement() ?? null,
    [],
  );
  // Plyr is initialized once. A fresh ready handler on every timestamp
  // would destroy the playing element and replace it with a detached clone.
  const restorePosition = useCallback(() => {
    if (!isOwner) return;
    const match = location.hash.match(/^#t=(\d+(?:\.\d+)?)$/);
    if (match) player.current?.seek(Math.min(Number(match[1]), duration));
  }, [isOwner, duration]);
  const composer = useRef<HTMLTextAreaElement>(null);
  const [items, setItems] = useState(initial);
  const [reply, to] = useState<Reply | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [at, seek] = useState(0);
  const [body, write] = useState("");
  const api = "/api/v/d/" + id;
  const [posting, setPosting] = useState("");
  const [anchor, pin] = useState<number | null>(null);
  const threads = useMemo(
    () =>
      buildThreads(
        items.map((item) => ({
          ...item,
          timestampSec: item.atSec,
          commenterName:
            item.fromOwner === isOwner
              ? "You"
              : item.fromOwner
                ? "Presenter"
                : "Recipient",
          annotation: null,
          endSec: null,
          resolvedAt: null,
        })),
      ),
    [items, isOwner],
  );
  function focusThread(threadId: string) {
    const node = document.getElementById("thread-" + threadId);
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  }
  async function post(text: string, reaction = false) {
    if (!text.trim() || busy || draft) return;
    setBusy(true);
    setPosting("");
    setError("");
    const atSec = reaction
      ? (player.current?.getCurrentTime() ?? at)
      : (reply?.atSec ?? anchor ?? at);
    const parentId = reaction ? null : (reply?.id ?? null);
    try {
      const updated: Reply[] = await submit(api + "/comments", {
        body: text,
        atSec,
        parentId,
      });
      setItems(updated);
      if (!reaction) {
        write("");
        to(null);
        pin(null);
      }
      setPosting(
        (reaction
          ? "Reaction sent"
          : parentId
            ? "Reply posted"
            : "Comment posted") +
          " at " +
          time(atSec),
      );
    } catch {
      setError("Couldn’t send feedback. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  function jump(seconds: number) {
    const el = getVideo();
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
              <CopyLinkButton
                label="Copy client link"
                url={"/v/d/" + id}
                absolute
              />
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
      <div
        className={
          "mt-6 min-w-0 gap-7 sm:mt-8 " +
          (feedback ? "grid xl:grid-cols-[minmax(0,1fr)_350px]" : "")
        }
      >
        <div className="min-w-0 self-start xl:sticky xl:top-6">
          <div className="client-stage">
            <VideoPlayer
              ref={player}
              slug={id}
              protectedCopy
              initialSignedUrl={api + "/movie"}
              posterUrl={api + "/poster"}
              durationSec={duration}
              accentColor={accent}
              chapters={[]}
              onTimeUpdate={seek}
              onReady={restorePosition}
              threads={threads}
              onSelectThread={(thread) => {
                jump(thread.timestampSec);
                focusThread(thread.id);
              }}
            />
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1">
            {!isOwner && !draft && (
              <Tracking endpoint={api + "/progress"} getVideo={getVideo} />
            )}
            {feedback && !draft && (
              <div
                className="ml-auto flex items-center gap-1"
                role="group"
                aria-label="Send a reaction at the current time"
              >
                <span className="mr-1 text-xs text-text-muted">
                  React at {time(at)}
                </span>
                {reactions.map(({ label, body: emoji, Icon }) => (
                  <button
                    key={label}
                    type="button"
                    disabled={busy}
                    onClick={() => void post(emoji, true)}
                    title={"Send " + label}
                    aria-label={"Send " + label}
                    className="flex size-10 items-center justify-center rounded-full border border-border bg-bg-elevated hover:border-border-strong hover:text-accent disabled:opacity-50"
                  >
                    <Icon size={17} />
                  </button>
                ))}
              </div>
            )}
          </div>
          <div role="status" className="text-sm text-text-muted">
            {posting}
          </div>
          {error && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
        </div>
        {feedback && (
          <section
            aria-label="Private conversation"
            className="min-w-0 self-start border-t border-border pt-5 xl:border-l xl:border-t-0 xl:pl-6 xl:pt-0"
          >
            <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight">
              <MessageCircle size={18} />
              Conversation
              {items.length > 0 && (
                <span className="text-sm font-normal text-text-muted">
                  {items.length}
                </span>
              )}
            </h2>
            <p className="mb-4 mt-1 text-xs leading-5 text-text-muted">
              {draft
                ? "Private comments open when this copy is published."
                : "Only the presenter and invited viewer can read this."}
            </p>
            {!draft && (
              <form
                className="rounded-xl border border-border-strong bg-bg-elevated p-3 focus-within:border-accent"
                onSubmit={(e) => {
                  e.preventDefault();
                  void post(body);
                }}
              >
                {reply && (
                  <div className="mb-2 flex items-center gap-2 text-xs">
                    <CornerDownRight size={14} />
                    <span className="truncate">
                      Replying to {label(reply)} at {time(reply.atSec)}
                    </span>
                    <button
                      type="button"
                      className="ml-auto underline"
                      onClick={() => {
                        to(null);
                        pin(at);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                )}
                <textarea
                  ref={composer}
                  rows={2}
                  aria-label="Comment"
                  className="w-full resize-y bg-transparent text-base leading-relaxed outline-none sm:text-sm"
                  maxLength={2000}
                  disabled={busy}
                  placeholder={
                    reply
                      ? "Write a reply…"
                      : "Ask a question about this moment…"
                  }
                  value={body}
                  onFocus={() => {
                    player.current?.pause();
                    if (!body) pin(player.current?.getCurrentTime() ?? at);
                  }}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  onChange={(e) => {
                    write(e.target.value);
                    if (!e.target.value) pin(null);
                  }}
                />
                <div className="mt-2 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    disabled={!!reply}
                    title="Use current playback time"
                    className="flex items-center gap-1 text-xs tabular-nums text-text-muted"
                    onClick={() => pin(player.current?.getCurrentTime() ?? at)}
                  >
                    <Play size={12} />
                    {time(reply?.atSec ?? anchor ?? at)}
                  </button>
                  <Button
                    size="sm"
                    type="submit"
                    disabled={busy || !body.trim()}
                  >
                    <Send size={13} />
                    {reply ? "Post reply" : "Post comment"}
                  </Button>
                </div>
              </form>
            )}
            <div className="mt-3 divide-y divide-border xl:max-h-[55vh] xl:overflow-y-auto xl:pr-2">
              {threads.map((root) => (
                <article
                  key={root.id}
                  id={"thread-" + root.id}
                  tabIndex={-1}
                  className="rounded-sm px-1 py-4 text-sm focus:bg-bg-subtle focus:outline-none focus:ring-1 focus:ring-inset focus:ring-border-strong"
                >
                  <div className="flex items-center gap-2">
                    <strong>{root.commenterName}</strong>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 rounded-md bg-bg-elevated px-2 py-1 text-xs font-medium tabular-nums hover:underline"
                      onClick={() => jump(root.timestampSec)}
                    >
                      <Play size={12} />
                      {time(root.timestampSec)}
                    </button>
                  </div>
                  <p className="my-2 whitespace-pre-wrap break-words leading-relaxed">
                    {root.body}
                  </p>
                  {root.replies.map((r) => (
                    <div
                      key={r.id}
                      className="my-3 ml-1 border-l-2 border-border-strong pl-4"
                    >
                      <strong>{r.commenterName}</strong>
                      <p className="whitespace-pre-wrap break-words leading-relaxed">
                        {r.body}
                      </p>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 text-xs text-text-muted hover:underline"
                    disabled={busy}
                    onClick={() => {
                      const item = items.find((x) => x.id === root.id);
                      if (!item) return;
                      to(item);
                      jump(item.atSec);
                      composer.current?.focus();
                    }}
                  >
                    <CornerDownRight size={14} /> Reply
                  </button>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
