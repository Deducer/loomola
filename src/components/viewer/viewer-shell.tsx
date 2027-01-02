"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { VideoPlayer, type VideoPlayerHandle } from "./video-player";
import type { HlsSource } from "./use-hls";
import { TranscriptPanel } from "./transcript-panel";
import { ChaptersList } from "./chapters-list";
import { SummaryBlock } from "./summary-block";
import { ActionItemsBlock } from "./action-items-block";
import { ContentTabs } from "./content-tabs";
import { Tracking } from "./tracking";
import { CommentsSection } from "./comments-section";
import { AnnotationOverlay, type DrawTool } from "./annotation-overlay";
import { EMPTY_DRAFT, type ReviewDraft } from "./review-draft";
import { CompareView, type CompareSide } from "./compare-view";
import type { Word } from "@/lib/viewer/paragraphs";
import { toast } from "sonner";
import {
  MAX_ANNOTATION_BYTES,
  MAX_STROKES,
  annotationBytes,
  isEmptyAnnotation,
  redoMark,
  undoMark,
  type RemovedMark,
} from "@/lib/review/annotation";
import { effectiveFps, snapToFrame } from "@/lib/review/frames";
import {
  annotationAnchor,
  buildThreads,
  filterThreads,
  threadsNearTime,
  type CommentFilter,
  type CommentThread,
  type ReviewComment,
} from "@/lib/review/comments";

export type ViewerShellProps = {
  slug: string;
  signedVideoUrl: string;
  /** Still frame shown before play; null until the thumbnail exists. */
  posterUrl?: string | null;
  accentColor: string;
  summary: string | null | undefined;
  chapters: Array<{ start_sec: number; title: string }>;
  actionItems: Array<{ timestamp_sec: number; text: string }>;
  words: Word[];
  fullText: string;
  /** Shown in the transcript area while the transcript is still to come or
   *  failed (video watchable before the pipeline finishes). */
  transcriptPlaceholder?: string | null;
  /** Same for the summary area, which follows the AI summary, not the transcript. */
  summaryPlaceholder?: string | null;
  isOwner: boolean;
  comments: ReviewComment[];
  trimStartSec: number | null;
  trimEndSec: number | null;
  durationSec: number | null;
  previewThumbnailsVttUrl: string | null;
  /** Probed frame rate (null = unknown). */
  fps?: number | null;
  /** Share page only: adaptive renditions and the source file's MIME type. */
  hls?: HlsSource | null;
  originalType?: string | null;
  afterPlayer?: ReactNode;
  stickyPlayer?: boolean;
  showCommentForm?: boolean;
  previewOnly?: boolean;
  /** "split": at xl (>=1280px) the Transcript/Comments tabs move into a
   *  sticky, viewport-height column beside the player (share page).
   *  Below xl, and for "stacked", they sit under the chapters. */
  layout?: "stacked" | "split";
  /** Client-facing page: render the player alone. The caller must also leave
   *  the withheld data out of the props, which reach the browser regardless. */
  playerOnly?: boolean;
  /** Version stack: this page's position (null = not stacked), every
   *  version for the compare pickers, and the version shown beside it. */
  versionNumber?: number | null;
  versions?: Array<{ number: number; slug: string }>;
  compareWith?: CompareSide | null;
};

export function ViewerShell({
  slug,
  signedVideoUrl,
  posterUrl = null,
  accentColor,
  summary,
  chapters,
  actionItems,
  words,
  fullText,
  transcriptPlaceholder = null,
  summaryPlaceholder = null,
  isOwner,
  comments: serverComments,
  trimStartSec,
  trimEndSec,
  durationSec,
  previewThumbnailsVttUrl,
  fps = null,
  hls = null,
  originalType = null,
  afterPlayer,
  stickyPlayer = false,
  showCommentForm = true,
  previewOnly = false,
  layout = "stacked",
  playerOnly = false,
  versionNumber = null,
  versions = [],
  compareWith = null,
}: ViewerShellProps) {
  const split = layout === "split";
  const playerRef = useRef<VideoPlayerHandle | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const fpsEff = effectiveFps(fps);

  // Local comments seeded from the server render. The form adds the new row
  // immediately; router.refresh() later re-seeds with the same ids.
  const [comments, setComments] = useState(serverComments);
  useEffect(() => {
    setComments(serverComments);
  }, [serverComments]);

  const threads = useMemo(() => buildThreads(comments), [comments]);
  const [filter, setFilter] = useState<CommentFilter>("all");
  // Resolved comments leave the seek bar unless you're looking at them.
  const markerThreads = useMemo(
    () => filterThreads(threads, filter === "resolved" ? "resolved" : "open"),
    [threads, filter]
  );
  const [activeId, setActiveId] = useState<string | null>(null);
  const activeThread = threads.find((t) => t.id === activeId) ?? null;
  const [draft, setDraft] = useState<ReviewDraft>(EMPTY_DRAFT);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  // Marks taken off by undo, newest last; any new mark or a clear empties it.
  const redoRef = useRef<RemovedMark[]>([]);
  const [tabRequest, setTabRequest] = useState<{ tab: "comments"; nonce: number } | null>(null);

  const addComment = useCallback((c: ReviewComment) => {
    setComments((prev) => (prev.some((p) => p.id === c.id) ? prev : [...prev, c]));
  }, []);
  const replaceComment = useCallback((c: ReviewComment) => {
    setComments((prev) => prev.map((p) => (p.id === c.id ? c : p)));
  }, []);

  const handleSeek = useCallback((sec: number) => {
    playerRef.current?.seek(sec);
  }, []);

  const getVideo = useCallback(() => playerRef.current?.getVideoElement() ?? null, []);
  const getCurrentTime = useCallback(() => {
    return playerRef.current?.getCurrentTime() ?? 0;
  }, []);

  const handlePlayState = useCallback((playing: boolean) => {
    setIsPlaying(playing);
    if (playing) {
      // The frame overlay clears on play.
      setActiveId(null);
      setDraft((d) => (d.tool ? { ...d, tool: null } : d));
    }
  }, []);

  const selectThread = useCallback(
    (t: CommentThread) => {
      playerRef.current?.pause();
      playerRef.current?.seek(snapToFrame(t.timestampSec, fpsEff));
      setActiveId(t.id);
      setDraft((d) => (d.tool ? { ...d, tool: null } : d));
      setTabRequest({ tab: "comments", nonce: Date.now() });
    },
    [fpsEff]
  );

  const selectThreadById = useCallback(
    (id: string) => {
      const t = threads.find((x) => x.id === id);
      if (t) selectThread(t);
    },
    [threads, selectThread]
  );

  const changeTool = useCallback(
    (tool: DrawTool | null) => {
      if (tool) playerRef.current?.pause();
      setActiveId(null);
      setDraft((d) => ({
        ...d,
        tool,
        anchorSec:
          tool && d.anchorSec === null
            ? snapToFrame(playerRef.current?.getCurrentTime() ?? 0, fpsEff)
            : d.anchorSec,
      }));
    },
    [fpsEff]
  );

  const changeAnnotation = useCallback(
    (annotation: ReviewDraft["annotation"]) => {
      // Refuse the mark here rather than fail the post after typing.
      if (annotationBytes(annotation) > MAX_ANNOTATION_BYTES - 512) {
        toast.error("That drawing is as detailed as a comment can hold. Post it, or undo a stroke.");
        return;
      }
      if ((annotation.strokes?.length ?? 0) >= MAX_STROKES) {
        toast.message(`${MAX_STROKES} marks is the most one comment can hold.`);
      }
      redoRef.current = [];
      setDraft((d) => ({
        ...d,
        annotation,
        // The first mark pins the comment to the frame it was drawn on.
        anchorSec: isEmptyAnnotation(d.annotation)
          ? snapToFrame(playerRef.current?.getCurrentTime() ?? 0, fpsEff)
          : d.anchorSec,
      }));
    },
    [fpsEff]
  );

  const undoLastMark = useCallback(() => {
    const d = draftRef.current;
    const { annotation, removed } = undoMark(d.annotation);
    if (!removed) return;
    redoRef.current.push(removed);
    setDraft({ ...d, annotation });
  }, []);

  const redoLastMark = useCallback(() => {
    const mark = redoRef.current.pop();
    if (!mark) return;
    const d = draftRef.current;
    setDraft({ ...d, annotation: redoMark(d.annotation, mark) });
  }, []);

  // ⌘Z / Ctrl+Z undoes the last mark, ⇧⌘Z / Ctrl+Y redoes it. Only while
  // there's a drawing to act on, and never in a text field (there ⌘Z
  // undoes typing).
  useEffect(() => {
    if (!showCommentForm) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const key = e.key.toLowerCase();
      const redo = (key === "z" && e.shiftKey) || (key === "y" && e.ctrlKey && !e.metaKey);
      const undo = key === "z" && !e.shiftKey;
      if (undo && !isEmptyAnnotation(draftRef.current.annotation)) {
        e.preventDefault();
        undoLastMark();
      } else if (redo && redoRef.current.length > 0) {
        e.preventDefault();
        redoLastMark();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showCommentForm, undoLastMark, redoLastMark]);

  const setDraftFromForm = useCallback((next: ReviewDraft) => {
    // Clear, discard and post empty the drawing: nothing left to redo.
    if (isEmptyAnnotation(next.annotation)) redoRef.current = [];
    setDraft(next);
  }, []);

  const showDraft = useCallback(() => {
    if (draft.anchorSec === null) return;
    playerRef.current?.pause();
    playerRef.current?.seek(draft.anchorSec);
    setActiveId(null);
  }, [draft.anchorSec]);

  const handleReady = useCallback(() => {
    if (typeof window === "undefined") return;
    const match = window.location.hash.match(/^#t=(\d+(?:\.\d+)?)/);
    if (match) {
      const t = parseFloat(match[1]);
      if (isFinite(t) && t >= 0) {
        playerRef.current?.seek(t);
      }
    }
  }, []);

  const atDraftFrame =
    draft.anchorSec !== null && Math.abs(currentTime - draft.anchorSec) < 0.75 / fpsEff;
  const renderOverlay = (video: HTMLVideoElement) => {
    if (draft.tool || (!isPlaying && atDraftFrame && !isEmptyAnnotation(draft.annotation))) {
      return (
        <AnnotationOverlay
          videoEl={video}
          annotation={draft.annotation}
          label={null}
          tool={draft.tool}
          color={draft.color}
          accentColor={accentColor}
          onChange={changeAnnotation}
        />
      );
    }
    if (!isPlaying && activeThread?.annotation) {
      return (
        <AnnotationOverlay
          videoEl={video}
          annotation={activeThread.annotation}
          label={activeThread.number}
          tool={null}
          color={draft.color}
          accentColor={accentColor}
        />
      );
    }
    if (isPlaying) {
      const pins = threadsNearTime(markerThreads, currentTime).flatMap((t) => {
        const a = annotationAnchor(t.annotation);
        return a ? [{ id: t.id, number: t.number, x: a.x, y: a.y }] : [];
      });
      if (pins.length === 0) return null;
      return (
        <AnnotationOverlay
          videoEl={video}
          annotation={null}
          tool={null}
          color={draft.color}
          accentColor={accentColor}
          pins={pins}
          onPinClick={selectThreadById}
        />
      );
    }
    return null;
  };

  const mainPlayer = (muted?: boolean) => (
      <VideoPlayer
        // A new version (switcher, ?v=) is a new video: start a fresh player.
        key={slug}
        ref={playerRef}
        slug={slug}
        initialSignedUrl={signedVideoUrl}
        // Not in compare: the other side has none, and the two must match.
        posterUrl={compareWith ? null : posterUrl}
        chapters={chapters}
        accentColor={accentColor}
        onTimeUpdate={setCurrentTime}
        onPlayStateChange={handlePlayState}
        onReady={handleReady}
        trimStartSec={trimStartSec}
        trimEndSec={trimEndSec}
        durationSec={durationSec}
        previewThumbnailsVttUrl={previewThumbnailsVttUrl}
        threads={markerThreads}
        onSelectThread={selectThread}
        fps={fps}
        renderOverlay={renderOverlay}
        drawing={draft.tool !== null}
        // Once something is drawn it belongs to this frame: no stepping
        // away from it while the tool is out.
        lockFrame={draft.tool !== null && !isEmptyAnnotation(draft.annotation)}
        muted={muted}
        // Compare keeps two players frame-locked on their MP4s.
        hls={compareWith ? null : hls}
        originalType={originalType}
      />
  );

  const playerBlock = (
    <>
      {compareWith && versionNumber ? (
        <CompareView
          left={compareWith}
          rightNumber={versionNumber}
          versions={versions}
          currentSlug={slug}
          primaryRef={playerRef}
          renderPrimary={({ muted }) => mainPlayer(muted)}
          primaryFps={fps}
          accentColor={accentColor}
        />
      ) : (
        mainPlayer()
      )}
      {!isOwner && !previewOnly && (
        <Tracking key={slug} endpoint={`/api/v/${slug}/progress`} getVideo={getVideo} />
      )}
      {afterPlayer}
    </>
  );

  if (playerOnly) return <div>{playerBlock}</div>;

  const tabs = (
    <ContentTabs
      panelOnXl={split}
      request={tabRequest}
      transcript={
        <TranscriptPanel
          words={words}
          wordsEndpoint={`/api/v/${slug}/transcript-words`}
          fullText={fullText}
          placeholder={transcriptPlaceholder}
          currentTime={currentTime}
          onSeek={handleSeek}
          showTimestamps
          fillHeightOnXl={split}
        />
      }
      comments={
        <CommentsSection
          threads={threads}
          slug={slug}
          fps={fps}
          isOwner={isOwner}
          filter={filter}
          onFilterChange={setFilter}
          activeId={activeId}
          onSelect={selectThread}
          currentTime={currentTime}
          getCurrentTime={getCurrentTime}
          onCommentAdded={addComment}
          onCommentChanged={replaceComment}
          draft={draft}
          onDraftChange={setDraftFromForm}
          onToolChange={changeTool}
          onShowDraft={showDraft}
          onUndo={undoLastMark}
          showForm={showCommentForm}
        />
      }
      commentCount={threads.length}
    />
  );

  const mainColumn = (
    <>
      {stickyPlayer ? (
        <div className="lg:sticky lg:top-6 lg:z-20">{playerBlock}</div>
      ) : (
        playerBlock
      )}

      <SummaryBlock summary={summary} placeholder={summaryPlaceholder} />
      <ActionItemsBlock actionItems={actionItems} onSeek={handleSeek} />
      <ChaptersList chapters={chapters} onSeek={handleSeek} />
    </>
  );

  if (!split) {
    return (
      <div>
        {mainColumn}
        {tabs}
      </div>
    );
  }

  // One ContentTabs instance at every width (so the transcript is fetched
  // once and there is one comment form): the grid moves it into a sticky
  // right column at xl; below xl, block flow leaves it under the chapters.
  return (
    <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_minmax(340px,400px)] xl:gap-8">
      <div className="min-w-0">{mainColumn}</div>
      <aside aria-label="Transcript and comments" className="min-w-0">
        <div className="xl:sticky xl:top-6 xl:h-[calc(100dvh-3rem)]">{tabs}</div>
      </aside>
    </div>
  );
}
