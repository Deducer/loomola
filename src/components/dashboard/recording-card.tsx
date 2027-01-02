"use client";

import { ReviewStatusBadge } from "@/components/viewer/review-status";
import { useState } from "react";
import Link from "next/link";
import { Check, CheckCircle2, Eye, Film, LockKeyhole, Send, Link2, MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip } from "@/components/ui/tooltip";
import { cn } from "@/lib/cn";
import { RecordingCardMenu } from "./recording-card-menu";
import { FolderSuggestionPill } from "./folder-suggestion-pill";
import type { RecordingListItem } from "@/db/queries/recordings";
import type { Folder } from "@/db/queries/folders";

function formatDuration(seconds: string | number | null): string {
  if (seconds === null) return "—";
  const n = typeof seconds === "string" ? parseFloat(seconds) : seconds;
  if (!isFinite(n)) return "—";
  const m = Math.floor(n / 60);
  const s = Math.floor(n % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function formatShortDate(date: Date): string {
  const now = new Date();
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

type BadgeVariant =
  | "ready"
  | "uploading"
  | "failed"
  | "processing"
  | "transcribing";

export function RecordingCard({
  rec,
  thumbnailUrl,
  previewUrl,
  folders,
  selectionActive = false,
  selected = false,
  onToggleSelected,
}: {
  rec: RecordingListItem;
  thumbnailUrl: string | null;
  previewUrl: string | null;
  folders: Folder[];
  selectionActive?: boolean;
  selected?: boolean;
  onToggleSelected?: (id: string, range?: boolean) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [suggestionCleared, setSuggestionCleared] = useState(false);
  const displayTitle = rec.title || rec.aiTitle || "Untitled recording";

  const showSuggestion =
    !suggestionCleared &&
    rec.folderId === null &&
    rec.suggestedFolderId !== null;
  const suggestedFolder = showSuggestion
    ? folders.find((f) => f.id === rec.suggestedFolderId)
    : null;
  const accent = rec.brand?.accentColor;
  const statusVariant: BadgeVariant =
    rec.status === "ready"
      ? "ready"
      : rec.status === "uploading"
        ? "uploading"
        : rec.status === "failed"
          ? "failed"
          : rec.status === "transcribing"
            ? "transcribing"
            : "processing";

  async function copyShareLink() {
    const url = `${window.location.origin}/v/${rec.slug}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1200);
  }

  return (
    <div
      draggable={!selectionActive}
      onDragStart={(e) => {
        if (selectionActive) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.setData("application/x-recording-id", rec.id);
        e.dataTransfer.effectAllowed = "move";
      }}
      className="group relative"
      data-recording-id={rec.id}
      onMouseEnter={() => setPreviewing(true)}
      onMouseLeave={() => setPreviewing(false)}
      onFocus={() => setPreviewing(true)}
      onBlur={() => setPreviewing(false)}
    >
      <Link
        href={`/recordings/${rec.id}/edit`}
        onClick={(e) => {
          if (selectionActive) {
            e.preventDefault();
            onToggleSelected?.(rec.id, e.shiftKey);
          }
        }}
        className={cn(
          "flex flex-col rounded-xl focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-4",
          selected && "ring-2 ring-accent ring-offset-4 ring-offset-bg"
        )}
      >
        <div className="relative aspect-video w-full overflow-hidden rounded-xl bg-bg-elevated ring-1 ring-inset ring-border">
          {thumbnailUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={thumbnailUrl}
              alt=""
              className={cn(
                "h-full w-full object-cover motion-safe:transition-all motion-safe:duration-300 motion-safe:group-hover:scale-[1.02]",
                previewing && previewUrl ? "opacity-0" : "opacity-100"
              )}
            />
          ) : (
            <div
              className={cn(
                "flex h-full w-full items-center justify-center text-text-subtle transition-opacity duration-300",
                previewing && previewUrl ? "opacity-0" : "opacity-100"
              )}
            >
              <Film className="h-8 w-8" />
            </div>
          )}
          {previewing && previewUrl && (
            <video
              src={previewUrl}
              className="absolute inset-0 h-full w-full object-cover"
              autoPlay
              muted
              loop
              playsInline
              preload="metadata"
              aria-hidden="true"
            />
          )}
          {rec.status !== "ready" && !selectionActive && (
            <div className="absolute left-2 top-2 group-hover:left-10">
              <Badge variant={statusVariant}>{rec.status}</Badge>
            </div>
          )}
          <div className="absolute bottom-2 right-2 rounded-md bg-black/65 px-2 py-1 text-xs font-medium text-white">
            {formatDuration(rec.durationSeconds)}
          </div>
          {suggestedFolder && rec.suggestedFolderId && (
            <div className="absolute bottom-2 left-2 z-10">
              <FolderSuggestionPill
                recordingId={rec.id}
                recordingTitle={displayTitle}
                suggestedFolderId={rec.suggestedFolderId}
                suggestedFolderName={suggestedFolder.name}
                onAccepted={() => setSuggestionCleared(true)}
                onDismissed={() => setSuggestionCleared(true)}
              />
            </div>
          )}
          {accent && (
            <div
              className="absolute inset-x-0 bottom-0 h-[3px]"
              style={{ backgroundColor: accent }}
            />
          )}
        </div>
        <div className="flex flex-col gap-1.5 px-0.5 pt-3">
          <h3 className="flex items-center gap-1.5 text-base font-semibold leading-tight tracking-tight text-text">
            <span className="line-clamp-2 break-words">{displayTitle}</span>
            {rec.versionCount > 1 && (
              <span
                className="shrink-0 rounded-full border border-border px-1.5 py-px font-mono text-[10px] text-text-muted"
                title={`Version ${rec.versionNumber} of ${rec.versionCount}`}
              >
                v{rec.versionNumber}
              </span>
            )}
            <ReviewStatusBadge status={rec.reviewStatus} className="shrink-0 px-1.5 text-[10px]" />
          </h3>
          {rec.status === "failed" && (
            <p
              className="truncate text-xs text-destructive"
              title={rec.failureReason ?? undefined}
            >
              {rec.failureReason ?? "Processing failed."}
            </p>
          )}
          <div className="flex items-center gap-1.5 text-xs text-text-subtle">
            <span>{formatShortDate(new Date(rec.createdAt))}</span>
            {rec.brand && (
              <>
                <span>·</span>
                <span className="truncate">{rec.brand.name}</span>
              </>
            )}
            {rec.noSpeech && (
              <span className="ml-auto shrink-0 rounded-full border border-border px-1.5 py-px text-[10px] text-text-subtle">
                No speech detected
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-text-muted">
            <span className="inline-flex items-center gap-1" title="Original link viewers">
              <Eye aria-hidden size={14}/>{rec.viewCount} {rec.viewCount===1?"viewer":"viewers"}
            </span>
            {rec.commentCount>0 && <span className="inline-flex items-center gap-1" aria-label={rec.commentCount+" original comments"}>
              <MessageSquare aria-hidden size={14}/>{rec.commentCount}
            </span>}
            {rec.originalLocked && <span className="inline-flex items-center gap-1"><LockKeyhole size={13}/>Original locked</span>}
          </div>
        </div>
      </Link>
      {!selectionActive && (!!rec.liveCopies || !!rec.clientVisits) && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 text-xs font-medium text-text-muted">
          <Link className="inline-flex items-center gap-1.5 hover:underline" href={`/recordings/${rec.id}/edit#copies`}>
            <Send size={13}/>{rec.liveCopies ? rec.liveCopies+(rec.liveCopies===1?" live copy":" live copies"):"No live copies"}
          </Link>
          <Link className="hover:underline" href={`/recordings/${rec.id}/edit#activity`}>{rec.clientVisits ?? 0} client {rec.clientVisits===1?"visit":"visits"}</Link>
        </div>
      )}

      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onToggleSelected?.(rec.id, e.shiftKey);
        }}
        className={cn(
          "absolute left-2 top-2 z-20 flex h-6 w-6 items-center justify-center rounded-md border border-white/80 !bg-white !text-neutral-950 shadow-sm transition-opacity hover:!bg-white/90",
          selectionActive || selected
            ? "opacity-100"
            : "opacity-0 group-hover:opacity-100",
          selected && "border-accent !bg-accent !text-accent-fg"
        )}
        aria-label={selected ? "Deselect recording" : "Select recording"}
        aria-pressed={selected}
      >
        {selected ? <Check className="h-4 w-4" /> : null}
      </button>

      <div
        className={cn(
          "absolute right-2 top-2 flex flex-col gap-2 opacity-0 transition-opacity",
          (selectionActive || selected) && "opacity-100",
          !selectionActive && "group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100"
        )}
      >
        <Tooltip label={copied ? "Copied" : "Copy original link"} side="left">
          <Button
            variant="ghost"
            size="icon"
            className="h-8 w-8 !bg-white !text-neutral-950 shadow-sm hover:!bg-white/90"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void copyShareLink();
            }}
            aria-label="Copy original link"
          >
            {copied ? (
              <CheckCircle2 className="h-4 w-4 text-accent" />
            ) : (
              <Link2 className="h-4 w-4" />
            )}
          </Button>
        </Tooltip>
        <RecordingCardMenu
          recordingId={rec.id}
          status={rec.status}
          folders={folders}
        />
      </div>
    </div>
  );
}
