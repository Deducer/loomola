import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, ExternalLink, EyeOff, Pencil } from "lucide-react";
import { getOptionalAuthUser } from "@/lib/require-auth";
import { getRecordingBySlug } from "@/db/queries/recordings";
import { getTranscriptByRecording } from "@/db/queries/transcripts";
import { listCommentsForRecording } from "@/db/queries/comments";
import { toReviewComment } from "@/lib/review/comments";
import { presignGet } from "@/lib/r2/presigned-get";
import { BrandLogo } from "@/components/brand/brand-logo";
import { ViewerShell } from "@/components/viewer/viewer-shell";
import { ShareStatusWatcher } from "@/components/processing-status-watcher";
import { PasswordGate } from "@/components/viewer/password-gate";
import { ViewerThemeToggle } from "@/components/viewer/viewer-theme-toggle";
import { isUnlockedForStack } from "@/lib/viewer/stack-unlock";
import { isCleanFor } from "@/lib/viewer/client-facing";
import { listStack, type StackVersion } from "@/db/queries/versions";
import { compareDefaults } from "@/lib/review/versions";
import type { CompareSide } from "@/components/viewer/compare-view";
import {
  ReviewStatusBadge,
  ReviewStatusControl,
  ReviewStatusDot,
} from "@/components/viewer/review-status";
import { isNoSpeechTranscript } from "@/lib/transcript/no-speech";
import { activeHls } from "@/lib/playback/active-hls";
import { videoExtensionForKey } from "@/lib/recordings/artifact-keys";
import { HlsBootFallback } from "@/components/viewer/hls-boot-fallback";
import {
  playbackKeyFor,
  waitingNoticeFor,
  summaryPlaceholderFor,
  transcriptPlaceholderFor,
} from "@/lib/playback/watchable";
import type { Word } from "@/lib/viewer/paragraphs";
import type { Metadata } from "next";

type SharePageParams = {
  params: Promise<{ slug: string }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

function positionParam(raw: string | string[] | undefined): number | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (!v) return null;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

export async function generateMetadata({
  params,
}: SharePageParams): Promise<Metadata> {
  const { slug } = await params;
  const rec = await getRecordingBySlug(slug);

  const origin = appOrigin();
  const url = `${origin}/v/${slug}`;
  const imageUrl = `${origin}/api/v/${slug}/thumbnail.jpg`;
  const title = metadataTitle(rec);
  const description = metadataDescription(rec);

  return {
    title,
    description,
    robots: { index: false, follow: false },
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      siteName: "Loomola",
      type: "video.other",
      images: [
        {
          url: imageUrl,
          width: 1280,
          height: 720,
          alt: title,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [imageUrl],
    },
  };
}

type BrandLike = {
  name?: string | null;
  logoUrl?: string | null;
  logoUrlDark?: string | null;
  accentColor?: string | null;
  tagline?: string | null;
  fontFamily?: string | null;
  ctaLabel?: string | null;
  ctaUrl?: string | null;
  footerText?: string | null;
  defaultTheme?: "light" | "dark" | null;
} | null;

export default async function SharePage({
  params,
  searchParams,
}: SharePageParams) {
  const { slug } = await params;
  const query = (await searchParams) ?? {};
  const rec = await getRecordingBySlug(slug);
  if (!rec) notFound();

  const user = await getOptionalAuthUser();
  const ownsRecording = !!user && user.id === rec.ownerId;
  const preview = ownsRecording && query.preview === "1";
  const isOwner = ownsRecording && !preview;

  const brand = rec.brand ?? null;
  const accent = brand?.accentColor ?? null;

  // One unlock covers every version in the stack (they share a password).
  const unlocked = ownsRecording || (await isUnlockedForStack(slug, rec));

  if (!unlocked) {
    return (
      <BrandFrame brand={brand}>
        <BrandHeader
          brand={brand}
          isOwner={false}
          recordingId={rec.id}
          showCta={true}
        />
        <PasswordGate slug={slug} />
        <BrandFooter brand={brand} />
      </BrandFrame>
    );
  }

  // Client-facing: this visitor gets the title and the player. Withheld data
  // is never loaded or passed on, not just left undrawn: props of a client
  // component are readable in the page source. That covers the other versions
  // too (their titles, slugs and review status), so no switcher, ?v= or
  // ?compare=.
  const clean = isCleanFor(rec, preview ? null : user);

  // Version stack. ?v=N opens version N; ?compare=N puts version N beside
  // this one (this page's version is always the right-hand player, so the
  // comments column follows it).
  const stack: StackVersion[] = rec.versionGroupId && !clean ? await listStack(rec) : [];
  const current = stack.find((v) => v.id === rec.id)?.number ?? 1;
  const wantV = positionParam(query.v);
  if (wantV && stack[wantV - 1] && stack[wantV - 1].id !== rec.id) {
    redirect(`/v/${stack[wantV - 1].slug}`);
  }
  const wantCompare = query.compare !== undefined && stack.length >= 2;
  let comparePair: { left: number; right: number } | null = null;
  if (wantCompare) {
    const asked = positionParam(query.compare);
    comparePair =
      asked && asked !== current && stack[asked - 1]
        ? { left: asked, right: current }
        : compareDefaults(stack.length, current);
    if (comparePair && comparePair.right !== current) {
      redirect(`/v/${stack[comparePair.right - 1].slug}?compare=${comparePair.left}`);
    }
  }

  // Skip the heavy wordTimestamps blob here — ViewerShell's TranscriptPanel
  // fetches it lazily via /api/v/[slug]/transcript-words only once a viewer
  // scrolls to the transcript. Cuts Supabase egress on share-page loads.
  const transcript = clean
    ? null
    : await getTranscriptByRecording(rec.id, { includeWordTimestamps: false });
  const words: Word[] = [];

  const rawComments = clean ? [] : await listCommentsForRecording(rec.id);
  const commentRows = rawComments.map(toReviewComment);

  let compareWith: CompareSide | null = null;
  if (comparePair) {
    const left = await getRecordingBySlug(stack[comparePair.left - 1].slug);
    const leftKey = left ? playbackKeyFor(left) : null;
    // Versions share one password; if this one somehow doesn't, the
    // unlock that opened this page doesn't cover it.
    const sharesLock = !left?.passwordHash || isOwner || left.passwordHash === rec.passwordHash;
    if (left && sharesLock && leftKey) {
      compareWith = {
        slug: left.slug,
        number: comparePair.left,
        signedUrl: await presignGet(leftKey),
        durationSec: left.durationSeconds != null ? Number(left.durationSeconds) : null,
        fps: left.fps != null ? Number(left.fps) : null,
        previewThumbnailsVttUrl: left.previewSpriteKey
          ? `/api/v/${left.slug}/preview-thumbnails.vtt`
          : null,
        trimStartSec: left.trimStartSec != null ? Number(left.trimStartSec) : null,
        trimEndSec: left.trimEndSec != null ? Number(left.trimEndSec) : null,
        // The other version can be client-facing when this one is not.
        comments: isCleanFor(left, user)
          ? []
          : (await listCommentsForRecording(left.id)).map(toReviewComment),
      };
    }
  }

  const trimStartSec =
    rec.trimStartSec != null ? parseFloat(String(rec.trimStartSec)) : null;
  const trimEndSec =
    rec.trimEndSec != null ? parseFloat(String(rec.trimEndSec)) : null;

  // A visitor can arrive before the AI title does: no placeholder wording.
  const displayTitle =
    rec.title ||
    (clean ? null : visitorAiTitle(rec.aiTitle)) ||
    (isOwner ? "Untitled recording" : brand?.name ? `A video from ${brand.name}` : "Shared video");
  // Watchable as soon as the upload is whole, before transcript and AI finish.
  const playbackKey = playbackKeyFor(rec);
  const signedVideoUrl = playbackKey ? await presignGet(playbackKey) : null;
  // The stored thumbnail, not /thumbnail.jpg: that route answers with the
  // Loomola logo (cached for an hour) when there is no thumbnail yet.
  // It is the frame 1 s into the untrimmed file, so not when a trim starts
  // later than that: it would show footage the owner cut.
  const posterUrl =
    signedVideoUrl && rec.compositeThumbnailKey && !(trimStartSec && trimStartSec > 1)
      ? await presignGet(rec.compositeThumbnailKey)
      : null;
  const waiting = waitingNoticeFor(rec.status, isOwner);
  const renditions = activeHls(rec);
  const hls = renditions
    ? {
        url: `/api/v/${slug}/hls/master.m3u8`,
        names: renditions.renditions.map((r) => r.name),
      }
    : null;
  const originalType = rec.r2CompositeKey
    ? `video/${videoExtensionForKey(rec.r2CompositeKey)}`
    : null;
  const playerAccent = accent ?? "#8b5cf6";
  const noSpeech = isNoSpeechTranscript(transcript);
  const transcriptPlaceholder = clean ? null : transcriptPlaceholderFor(rec.status, !!transcript);
  const summaryPlaceholder = clean ? null : summaryPlaceholderFor(rec.status, !!rec.aiSummary);
  // Watchable pages widen at xl to fit the transcript column beside the player.
  // The title band shares this container so the title lines up with the
  // player's left edge at every width.
  const contentWidth = signedVideoUrl && !clean ? "max-w-5xl xl:max-w-[1360px]" : "max-w-5xl";

  return (
    <BrandFrame brand={brand}>
      <BrandHeader
        brand={brand}
        isOwner={isOwner}
        recordingId={rec.id}
        showCta={!isOwner}
      />

      {preview && (
        <div className="bg-bg-subtle px-4 py-2 text-center text-sm text-text-muted">
          Recipient preview · {rec.passwordHash ? "Password required before playback" : "Anyone with the link"} · {clean ? "Comments hidden" : "Comments enabled"} · Views are not counted
        </div>
      )}
      {/* Title band — full-width tint, but the title + meta sit in the
          same centred container as the player below, so they line up
          with the player's left edge. The radial brand glow shines
          through the bg-subtle/40 tint. */}
      <section className="border-b border-border/40 bg-bg-subtle/40 py-4 sm:py-5">
        <div className={`mx-auto ${contentWidth} px-4 sm:px-6`}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h1 className="max-w-3xl text-2xl font-semibold tracking-[-0.01em] text-text sm:text-[28px] sm:leading-[1.2]">
              {displayTitle}
            </h1>
            {stack.length > 1 && (
              <VersionSwitcher
                stack={stack}
                current={current}
                comparing={!!compareWith}
                compareLeft={compareWith?.number ?? null}
              />
            )}
          </div>
          {/* empty:hidden: a clean page without a brand has nothing here. */}
          <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text-muted empty:hidden">
            {brand?.name && <span className="font-medium text-text">{brand.name}</span>}
            {!clean && (
              <>
                {brand?.name && (
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                )}
                <span>{formatRelativeTime(rec.createdAt)}</span>
              </>
            )}
            {!clean && rec.type === "video" && (isOwner || rec.reviewStatus) && (
              <>
                <span aria-hidden="true" className="text-text-subtle">
                  ·
                </span>
                {isOwner ? (
                  <ReviewStatusControl recordingId={rec.id} status={rec.reviewStatus} />
                ) : (
                  <ReviewStatusBadge status={rec.reviewStatus} />
                )}
              </>
            )}
            {noSpeech && (
              <>
                <span aria-hidden="true" className="text-text-subtle">
                  ·
                </span>
                <span className="rounded-full border border-border px-2 py-px text-xs text-text-subtle">
                  No speech detected
                </span>
              </>
            )}
            {!signedVideoUrl && (
              <>
                {(!clean || brand?.name) && (
                  <span aria-hidden="true" className="text-text-subtle">
                    ·
                  </span>
                )}
                <span className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={
                      waiting.failed
                        ? "h-1.5 w-1.5 rounded-full bg-destructive"
                        : "h-1.5 w-1.5 animate-pulse rounded-full bg-accent"
                    }
                  />
                  {waiting.label}
                </span>
              </>
            )}
          </div>
          {isOwner && rec.clientFacing && (
            <p className="mt-2 flex items-center gap-1.5 text-xs text-text-subtle">
              <EyeOff aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
              Client-facing: visitors see a clean page with only the title and the video.
            </p>
          )}
        </div>
      </section>

      <main className={`mx-auto ${contentWidth} px-4 pb-10 pt-6 sm:px-6 sm:pb-14 sm:pt-8`}>
        {/* Beside the player, in the same slot for both views, so the
            player stays mounted when the page refreshes as the pipeline
            moves on. Renders nothing once the recording is terminal. */}
        <ShareStatusWatcher
          slug={slug}
          status={rec.status}
          watchable={!!signedVideoUrl}
        />
        {signedVideoUrl ? (
          <ViewerShell
            layout="split"
            slug={slug}
            signedVideoUrl={signedVideoUrl}
            posterUrl={posterUrl}
            hls={hls}
            originalType={hls ? originalType : null}
            accentColor={playerAccent}
            playerOnly={clean}
            previewOnly={preview}
            showCommentForm={!preview}
            summary={clean ? null : rec.aiSummary}
            chapters={clean ? [] : (rec.aiChapters ?? [])}
            actionItems={isOwner ? (rec.aiActionItems ?? []) : []}
            words={words}
            fullText={transcript?.fullText ?? ""}
            transcriptPlaceholder={transcriptPlaceholder}
            summaryPlaceholder={summaryPlaceholder}
            isOwner={isOwner}
            comments={commentRows}
            fps={rec.fps != null ? Number(rec.fps) : null}
            versionNumber={stack.length > 1 ? current : null}
            versions={stack.map((v) => ({ number: v.number, slug: v.slug }))}
            compareWith={compareWith}
            trimStartSec={trimStartSec}
            trimEndSec={trimEndSec}
            durationSec={
              rec.durationSeconds != null
                ? parseFloat(String(rec.durationSeconds))
                : null
            }
            previewThumbnailsVttUrl={
              rec.previewSpriteKey
                ? `/api/v/${slug}/preview-thumbnails.vtt`
                : null
            }
          />
        ) : (
          <div className="rounded-xl border border-dashed border-border bg-bg-subtle/40 p-12 text-center">
            <div className="inline-flex items-center gap-2 text-base font-medium text-text">
              <span
                aria-hidden="true"
                className={
                  waiting.failed
                    ? "h-2 w-2 rounded-full bg-destructive"
                    : "h-2 w-2 animate-pulse rounded-full bg-accent"
                }
              />
              {waiting.title}
            </div>
            <p className="mt-3 text-sm text-text-subtle">
              {/* failure_reason can mention provider/billing details:
                  owner-only. */}
              {waiting.failed && isOwner && rec.failureReason
                ? rec.failureReason
                : waiting.detail}
            </p>
          </div>
        )}
        {hls && !compareWith && <HlsBootFallback />}
      </main>

      <BrandFooter brand={brand} />
    </BrandFrame>
  );
}

/** v1 · v2 · v3 links beside the title, the latest marked, plus Compare. */
function VersionSwitcher({
  stack,
  current,
  comparing,
  compareLeft,
}: {
  stack: StackVersion[];
  current: number;
  comparing: boolean;
  compareLeft: number | null;
}) {
  const latest = stack.length;
  return (
    <nav aria-label="Versions" className="flex flex-wrap items-center gap-1 text-xs">
      {stack.map((v) => {
        const isCurrent = v.number === current;
        const isLeft = comparing && v.number === compareLeft;
        return (
          <Link
            key={v.id}
            href={`/v/${v.slug}`}
            aria-current={isCurrent ? "page" : undefined}
            title={`${v.title ?? "Version " + v.number}${v.number === latest ? " (latest)" : ""}`}
            className={
              "rounded-full border px-2 py-0.5 font-mono tabular-nums transition-colors " +
              (isCurrent
                ? "border-accent bg-accent/15 text-accent"
                : isLeft
                  ? "border-border-strong text-text"
                  : "border-border text-text-muted hover:border-border-strong hover:text-text")
            }
          >
            v{v.number}
            <ReviewStatusDot status={v.reviewStatus} />
            {v.number === latest && <span className="ml-1 font-sans text-[10px] opacity-70">latest</span>}
          </Link>
        );
      })}
      {comparing ? (
        <Link
          href={`/v/${stack[current - 1].slug}`}
          className="ml-1 rounded-full border border-border px-2.5 py-0.5 text-text-muted hover:border-border-strong hover:text-text"
        >
          Exit compare
        </Link>
      ) : (
        <Link
          href={`/v/${stack[current - 1].slug}?compare`}
          className="ml-1 rounded-full border border-border px-2.5 py-0.5 text-text-muted hover:border-accent hover:text-text"
        >
          Compare
        </Link>
      )}
    </nav>
  );
}

function formatRelativeTime(date: Date): string {
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffSec = Math.floor(diffMs / 1000);
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} minute${diffMin === 1 ? "" : "s"} ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? "" : "s"} ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 7) return `${diffDay} day${diffDay === 1 ? "" : "s"} ago`;
  const diffWk = Math.floor(diffDay / 7);
  if (diffWk < 4) return `${diffWk} week${diffWk === 1 ? "" : "s"} ago`;
  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) return `${diffMo} month${diffMo === 1 ? "" : "s"} ago`;
  const diffYr = Math.floor(diffDay / 365);
  return `${diffYr} year${diffYr === 1 ? "" : "s"} ago`;
}

function appOrigin(): string {
  return (process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000").replace(
    /\/$/,
    ""
  );
}

function metadataTitle(rec: Awaited<ReturnType<typeof getRecordingBySlug>>): string {
  if (!rec) return "Loomola recording";
  if (rec.passwordHash) return "Protected Loomola recording";
  // Previews are for visitors, so no AI title or summary, whoever asks.
  if (rec.clientFacing) return rec.title || "Shared video";
  return rec.title || visitorAiTitle(rec.aiTitle) || "Shared video";
}

/** The AI jobs store "Untitled recording" as the title of a recording with no
 *  speech (the title must be non-null for it to become ready). That is our
 *  placeholder, not a title to show a visitor. */
function visitorAiTitle(aiTitle: string | null | undefined): string | null {
  return aiTitle && aiTitle !== "Untitled recording" ? aiTitle : null;
}

function metadataDescription(
  rec: Awaited<ReturnType<typeof getRecordingBySlug>>
): string {
  if (!rec) return "This Loomola link could not be found.";
  if (rec.passwordHash) return "Open this Loomola link to enter the password.";

  const fallback = "Watch this Loomola recording.";
  if (rec.clientFacing) return fallback;
  // The summary the AI jobs store for a recording with no speech is ours,
  // not something to put in a link preview.
  const summary =
    rec.aiSummary === "This recording has no detected speech." ? null : rec.aiSummary;
  const text = (summary ?? fallback).replace(/\s+/g, " ").trim();
  if (text.length <= 180) return text;
  return `${text.slice(0, 177).trimEnd()}...`;
}

function googleFontHref(fontFamily: string): string {
  // e.g. "IBM Plex Sans" → "IBM+Plex+Sans"
  const encoded = encodeURIComponent(fontFamily.trim()).replace(/%20/g, "+");
  return `https://fonts.googleapis.com/css2?family=${encoded}:wght@400;500;600;700&display=swap`;
}

function BrandFrame({
  brand,
  children,
}: {
  brand: BrandLike;
  children: React.ReactNode;
}) {
  const fontFamily = brand?.fontFamily?.trim();
  const accent = brand?.accentColor ?? null;
  const brandDefaultTheme = brand?.defaultTheme ?? null;
  // Apply the brand font as the page's primary font when set; otherwise the
  // `text-text`/etc tokens cascade naturally from globals.css.
  const style = fontFamily
    ? { fontFamily: `"${fontFamily}", var(--font-sans, ui-sans-serif, system-ui, sans-serif)` }
    : undefined;
  // Bootstrap script: when the brand has a defaultTheme set AND the
  // visitor has no stored next-themes preference yet, force-apply the
  // brand's theme before paint. Once the visitor toggles via
  // <ViewerThemeToggle>, their explicit choice goes into localStorage
  // and wins on subsequent visits. Wrapped in try/catch so a hostile
  // localStorage (private mode in some browsers) doesn't break render.
  const themeBootstrap = brandDefaultTheme
    ? `try{var s=localStorage.getItem('theme');if(!s){var t='${brandDefaultTheme}';document.documentElement.classList.remove('light','dark');document.documentElement.classList.add(t);}}catch(e){}`
    : null;
  return (
    // overflow-x-clip, not overflow-hidden: a hidden-overflow ancestor
    // becomes the scroll container and breaks the sticky transcript column.
    <div className="relative min-h-screen overflow-x-clip" style={style}>
      {themeBootstrap && (
        <script dangerouslySetInnerHTML={{ __html: themeBootstrap }} />
      )}
      {fontFamily && (
        <>
          {/* eslint-disable-next-line @next/next/no-page-custom-font */}
          <link
            rel="preconnect"
            href="https://fonts.googleapis.com"
          />
          {/* eslint-disable-next-line @next/next/no-page-custom-font */}
          <link
            rel="preconnect"
            href="https://fonts.gstatic.com"
            crossOrigin=""
          />
          {/* eslint-disable-next-line @next/next/no-page-custom-font */}
          <link
            rel="stylesheet"
            href={googleFontHref(fontFamily)}
          />
        </>
      )}
      {/* Subtle accent-tinted radial glow at the top of branded share
          pages — gives the page a hint of the brand's color without
          overwhelming. Unbranded recordings get the flat dark theme. */}
      {accent && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-0 z-0 h-[520px]"
          style={{
            background: `radial-gradient(ellipse 75% 65% at 50% 0%, color-mix(in srgb, ${accent} 18%, transparent), transparent 65%)`,
          }}
        />
      )}
      <div className="relative z-10">{children}</div>
    </div>
  );
}

function BrandHeader({
  brand,
  isOwner,
  recordingId,
  showCta,
}: {
  brand: BrandLike;
  isOwner: boolean;
  recordingId?: string;
  showCta: boolean;
}) {
  const accent = brand?.accentColor ?? null;
  const ctaActive =
    showCta && !!brand?.ctaLabel?.trim() && !!brand?.ctaUrl?.trim();

  return (
    <>
      <header className="relative flex min-h-16 flex-wrap items-center justify-between gap-3 border-b border-border/60 px-4 py-4 sm:px-6">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-3">
            <BrandLogo
              light={brand?.logoUrl ?? null}
              dark={brand?.logoUrlDark ?? null}
              alt={brand?.name ?? ""}
              className="h-8 w-auto object-contain"
            />
            {/* Brand-name text only renders when the brand has NO logo.
                When a logo exists it almost always already contains the
                brand name in its asset, so showing both reads as
                duplicated wordmark. */}
            {brand?.name && !brand.logoUrl && !brand.logoUrlDark && (
              <span className="text-base font-semibold tracking-tight text-text">
                {brand.name}
              </span>
            )}
          </div>
          {brand?.tagline && (
            <p className="ml-0 max-w-[60ch] text-xs text-text-muted">
              {brand.tagline}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3">
          <ViewerThemeToggle />
          {ctaActive && (
            <a
              data-video-next=""
              href={brand!.ctaUrl!}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-accent-fg shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:opacity-95 hover:shadow-md active:scale-[0.98]"
              style={{
                backgroundColor: accent ?? "var(--accent)",
              }}
            >
              {brand!.ctaLabel}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {isOwner && recordingId && (
            <>
              <Link
                href={`/recordings/${recordingId}/edit`}
                className="inline-flex items-center gap-1.5 rounded-md border border-border-strong px-2.5 py-1 text-xs text-text-muted hover:border-accent hover:text-text"
              >
                <Pencil className="h-3.5 w-3.5" />
                Edit
              </Link>
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 text-xs text-text-muted hover:text-text"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                Dashboard
              </Link>
            </>
          )}
        </div>
      </header>
      {accent && (
        // Soft accent fade replaces the old hard 2px line. Reads as a
        // brand presence rather than a flat divider — pairs with the
        // radial glow at the top of the page.
        <div
          aria-hidden
          className="h-[5px] w-full"
          style={{
            background: `linear-gradient(to bottom, ${accent}, transparent)`,
            opacity: 0.45,
          }}
        />
      )}
    </>
  );
}

function BrandFooter({ brand }: { brand: BrandLike }) {
  const text = brand?.footerText?.trim();
  if (!text) return null;
  return (
    <footer className="mt-12 border-t border-border px-4 py-8 sm:px-6">
      <div className="mx-auto max-w-5xl text-xs leading-relaxed text-text-muted">
        {text}
      </div>
    </footer>
  );
}
