import {
  pgTable,
  pgEnum,
  uuid,
  text,
  timestamp,
  numeric,
  jsonb,
  integer,
  bigserial,
  bigint,
  doublePrecision,
  boolean,
  date,
  primaryKey,
  uniqueIndex,
  index,
  customType,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { HlsInfo } from "../lib/playback/hls-types";
import type { ReviewAnnotation } from "../lib/review/annotation";

const tsvector = customType<{ data: string; driverData: string }>({
  dataType() {
    return "tsvector";
  },
});

const vector1536 = customType<{ data: number[]; driverData: string }>({
  dataType() {
    return "vector(1536)";
  },
  toDriver(value: number[]): string {
    return `[${value.join(",")}]`;
  },
  fromDriver(value: string): number[] {
    return JSON.parse(value);
  },
});

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/** A raw-track segment appended by Resume (media_objects.audio_segments). */
export type AudioNoteSegment = {
  micKey: string | null;
  systemAudioKey: string | null;
  durationSeconds: number;
  recordedAt: string;
};

export const mediaObjectType = pgEnum("media_object_type", ["video", "audio"]);

export const mediaObjectStatus = pgEnum("media_object_status", [
  "uploading",
  "transcribing",
  "processing",
  "ready",
  "failed",
]);

export const generationStatus = pgEnum("generation_status", [
  "pending",
  "streaming",
  "complete",
  "failed",
]);

// ---------------------------------------------------------------------------
// brand_profiles — branding applied to share pages (Layer 1: accent + logo)
// ---------------------------------------------------------------------------

export const brandProfiles = pgTable("brand_profiles", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  name: text("name").notNull(),
  accentColor: text("accent_color").notNull(),
  logoUrl: text("logo_url"),
  logoR2Key: text("logo_r2_key"),
  logoR2KeyDark: text("logo_r2_key_dark"),
  // Layer 2 — full-page theming on share pages.
  tagline: text("tagline"),
  fontFamily: text("font_family"),
  ctaLabel: text("cta_label"),
  ctaUrl: text("cta_url"),
  footerText: text("footer_text"),
  // 'light' | 'dark' | null. When set, the share page applies that
  // theme on a visitor's first load (no prior localStorage preference).
  // Visitor toggle on /v/<slug> still wins thereafter. CHECK
  // constraint enforces enum at the DB layer (see 0010 migration).
  defaultTheme: text("default_theme"),
  meetingNotesVaultPath: text("meeting_notes_vault_path"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// folders — hierarchical organization (one folder per recording)
// ---------------------------------------------------------------------------

export const folders = pgTable(
  "folders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    parentId: uuid("parent_id"),
    defaultBrandProfileId: uuid("default_brand_profile_id").references(() => brandProfiles.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    // See media_objects.importSource above. Full unique index
    // folders_import_source_unique (migration 0033; the 0022 partial index
    // was not inferable by the import route's bare ON CONFLICT target).
    importSource: text("import_source"),
    importSourceId: text("import_source_id"),
    // Sidebar pinning + per-space emoji icon (Granola pattern, Stage 15).
    isFavorite: boolean("is_favorite").default(false).notNull(),
    icon: text("icon"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    ownerIdx: index("folders_owner_idx").on(t.ownerId),
    parentIdx: index("folders_parent_idx").on(t.parentId),
  })
);

// ---------------------------------------------------------------------------
// media_folder_assignments — many-to-many between recordings and folders.
//
// Phase 1 of the multi-folder migration (spec:
// docs/superpowers/specs/2026-05-06-multi-folder-assignments-design.md).
// During the dual-write phase this table is kept in sync with the legacy
// `media_objects.folder_id` column. Reads still go through `folder_id`.
// In Phase 2 we flip reads here and in Phase 3 drop the legacy column.
// ---------------------------------------------------------------------------

export const mediaFolderAssignments = pgTable(
  "media_folder_assignments",
  {
    mediaObjectId: uuid("media_object_id").notNull(),
    folderId: uuid("folder_id").notNull(),
    ownerId: uuid("owner_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({
      name: "media_folder_assignments_pkey",
      columns: [t.mediaObjectId, t.folderId],
    }),
    folderIdx: index("media_folder_assignments_folder_idx").on(
      t.folderId,
      t.createdAt
    ),
    ownerMediaIdx: index("media_folder_assignments_owner_media_idx").on(
      t.ownerId,
      t.mediaObjectId
    ),
  })
);

// ---------------------------------------------------------------------------
// user_preferences — account-level defaults and notification controls
// ---------------------------------------------------------------------------

export const userPreferences = pgTable("user_preferences", {
  ownerId: uuid("owner_id").primaryKey(),
  transcriptionLanguage: text("transcription_language")
    .notNull()
    .default("en"),
  summaryLanguage: text("summary_language")
    .notNull()
    .default("same-as-transcript"),
  transcriptRetentionDays: integer("transcript_retention_days"),
  meetingDetectionEnabled: boolean("meeting_detection_enabled")
    .notNull()
    .default(true),
  floatingRecordingIndicatorEnabled: boolean(
    "floating_recording_indicator_enabled"
  )
    .notNull()
    .default(true),
  notifyFirstView: boolean("notify_first_view").notNull().default(true),
  notifyCompletion: boolean("notify_completion").notNull().default(false),
  notifyComments: boolean("notify_comments").notNull().default(true),
  notifyMarketing: boolean("notify_marketing").notNull().default(false),
  // "admin" can invite/revoke users; "member" is everything else. The first
  // account (first-run /setup) is admin; invited accounts are members.
  role: text("role").notNull().default("member"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// media_objects — polymorphic core (video today, audio in future milestones)
// ---------------------------------------------------------------------------

export const mediaObjects = pgTable("media_objects", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  type: mediaObjectType("type").notNull(),
  slug: text("slug").notNull().unique(),
  title: text("title"),
  description: text("description"),
  status: mediaObjectStatus("status").notNull(),
  // Human-readable cause when status='failed'. Written at known failure
  // points (Deepgram 402, LLM fallback exhaustion) and by the stuck-job
  // watchdog. Cleared by every transition back to a healthy status.
  failureReason: text("failure_reason"),
  brandProfileId: uuid("brand_profile_id").references(() => brandProfiles.id, {
    onDelete: "set null",
  }),
  durationSeconds: numeric("duration_seconds"),
  r2CompositeKey: text("r2_composite_key"),
  playbackMp4Key: text("playback_mp4_key"),
  // Adaptive renditions of r2_composite_key, written only once every object
  // is uploaded. Null = play the MP4. Cleared when a clip is appended.
  hls: jsonb("hls").$type<HlsInfo>(),
  r2ScreenKey: text("r2_screen_key"),
  r2CameraKey: text("r2_camera_key"),
  r2MicKey: text("r2_mic_key"),
  r2SystemaudioKey: text("r2_systemaudio_key"),
  compositeThumbnailKey: text("composite_thumbnail_key"),
  previewSpriteKey: text("preview_sprite_key"),
  trimStartSec: numeric("trim_start_sec"),
  trimEndSec: numeric("trim_end_sec"),
  passwordHash: text("password_hash"),
  uploadMetadata: jsonb("upload_metadata"),
  folderId: uuid("folder_id"),
  searchTsv: tsvector("search_tsv"),
  meetingDetectedApp: text("meeting_detected_app"),
  meetingStartedAtLocal: timestamp("meeting_started_at_local", {
    withTimezone: true,
  }),
  attendees: jsonb("attendees"),
  // Which calendar event the desktop matched at recording start (or the
  // user linked afterwards). Provenance for the Today pill — Stage 16.
  calendarEventTitle: text("calendar_event_title"),
  calendarEventStartedAt: timestamp("calendar_event_started_at", {
    withTimezone: true,
  }),
  r2MixedKey: text("r2_mixed_key"),
  // 100 ms mic/system loudness frames (activity.bin) from mix_audio —
  // the capture evidence behind "Me" detection. Speaker recognition v2.
  r2ActivityKey: text("r2_activity_key"),
  // Resume after Stop: raw tracks recorded after the first segment, in
  // order. Segment 1 stays in r2_mic_key / r2_systemaudio_key; mix_audio
  // concatenates every segment's tracks before ducking and loudnorm.
  audioSegments: jsonb("audio_segments").$type<AudioNoteSegment[]>(),
  obsidianSaveRequestedAt: timestamp("obsidian_save_requested_at", {
    withTimezone: true,
  }),
  obsidianSyncedAt: timestamp("obsidian_synced_at", { withTimezone: true }),
  // Set when the owner finalizes this meeting's action items; null = not reviewed.
  actionsFinalizedAt: timestamp("actions_finalized_at", { withTimezone: true }),
  sourceContextHint: text("source_context_hint"),
  // AI-suggested folder. Populated by the suggest_folder pg-boss job after
  // generate_title_summary completes for any note that arrives without a
  // folderId. Cleared when the user accepts (folderId becomes set) or
  // dismisses (suggestedFolderDismissedAt is stamped).
  suggestedFolderId: uuid("suggested_folder_id"),
  suggestedFolderAt: timestamp("suggested_folder_at", { withTimezone: true }),
  suggestedFolderDismissedAt: timestamp(
    "suggested_folder_dismissed_at",
    { withTimezone: true }
  ),
  // Imported-from-elsewhere metadata. NULL for natively-recorded rows.
  // Source values constrained to ('loom', 'granola') by DB CHECK
  // constraint (migration 0022). Partial unique index on
  // (owner_id, import_source, import_source_id) is the dedup key for
  // merge-idempotent imports.
  importSource: text("import_source"),
  importSourceId: text("import_source_id"),
  // Probed frame rate of the uploaded video (thumbnail job / CLI upload).
  // Null = unknown; the share page then shows m:ss and steps at 30 fps.
  fps: numeric("fps"),
  // Version stack (Stage 25): rows sharing version_group_id (the id of the
  // first version) are drafts of one piece; version_number orders them
  // (an order key with possible gaps, see src/lib/review/versions.ts).
  versionGroupId: uuid("version_group_id"),
  versionNumber: integer("version_number"),
  // Owner-set review status (Stage 25): 'approved' | 'needs_changes' | null.
  reviewStatus: text("review_status").$type<"approved" | "needs_changes" | null>(),
  // Client-facing page: visitors get the title and the player only. Everything
  // else is withheld on the server, see src/lib/viewer/client-facing.ts.
  clientFacing: boolean("client_facing").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
  deletedAt: timestamp("deleted_at", { withTimezone: true }),
});

// ---------------------------------------------------------------------------
// transcripts — Deepgram output
// ---------------------------------------------------------------------------

export const transcripts = pgTable("transcripts", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaObjectId: uuid("media_object_id")
    .notNull()
    .references(() => mediaObjects.id, { onDelete: "cascade" }),
  deepgramRequestId: text("deepgram_request_id"),
  language: text("language").default("en"),
  fullText: text("full_text").notNull(),
  wordTimestamps: jsonb("word_timestamps").notNull(),
  searchTsv: tsvector("search_tsv"),
  provider: text("provider").notNull().default("deepgram"),
  providerRequestId: text("provider_request_id"),
  // Speaker recognition v2: per-voice capture evidence (mic vs system
  // share) for THIS transcript's speaker indices. Replaced with the row.
  speakerProfile: jsonb("speaker_profile"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// ai_outputs — LLM-derived title/summary/chapters/action_items
// ---------------------------------------------------------------------------

export const aiOutputs = pgTable("ai_outputs", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaObjectId: uuid("media_object_id")
    .notNull()
    .references(() => mediaObjects.id, { onDelete: "cascade" }),
  titleSuggested: text("title_suggested"),
  summary: text("summary"),
  chapters: jsonb("chapters"),
  actionItems: jsonb("action_items"),
  llmModel: text("llm_model").notNull(),
  searchTsv: tsvector("search_tsv"),
  templateId: text("template_id").notNull().default("general-meeting"),
  generationStatusValue: generationStatus("generation_status")
    .notNull()
    .default("complete"),
  generatedAt: timestamp("generated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// views — anonymous playback tracking (drop-off chart source)
// ---------------------------------------------------------------------------

export const views = pgTable(
  "views",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    viewerIpHash: text("viewer_ip_hash").notNull(),
    viewerCountry: text("viewer_country"),
    watchedSeconds: numeric("watched_seconds").default("0"),
    maxWatchedSec: numeric("max_watched_sec").default("0"),
    userAgentSummary: text("user_agent_summary"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    uqMediaVisitor: uniqueIndex("views_media_visitor_uq").on(
      t.mediaObjectId,
      t.viewerIpHash
    ),
  })
);

// ---------------------------------------------------------------------------
// comments — timestamped, anonymous (email required)
// ---------------------------------------------------------------------------

export const comments = pgTable("comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaObjectId: uuid("media_object_id")
    .notNull()
    .references(() => mediaObjects.id, { onDelete: "cascade" }),
  commenterName: text("commenter_name").notNull(),
  commenterEmail: text("commenter_email").notNull(),
  timestampSec: numeric("timestamp_sec").notNull(),
  // Range comment end (null = a single moment). Stage 25.
  endSec: numeric("end_sec"),
  // Pin and/or drawing on the frame at timestampSec. Shape and caps live
  // in src/lib/review/annotation.ts (validated on every write).
  annotation: jsonb("annotation").$type<ReviewAnnotation>(),
  // Reply to a top-level comment (one level deep). Cascades on delete.
  parentId: uuid("parent_id").references((): AnyPgColumn => comments.id, {
    onDelete: "cascade",
  }),
  // Owner-set; only top-level comments resolve.
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  body: text("body").notNull(),
  readByCreatorAt: timestamp("read_by_creator_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// notes — user's hand-typed markdown notes per audio meeting
// ---------------------------------------------------------------------------

export const notes = pgTable(
  "notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull(),
    body: text("body").notNull().default(""),
    templateId: text("template_id").notNull().default("general-meeting"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    mediaObjectIdx: uniqueIndex("notes_media_object_idx").on(t.mediaObjectId),
    ownerIdx: index("notes_owner_idx").on(t.ownerId),
    ownerTemplateIdx: index("notes_owner_template_idx").on(
      t.ownerId,
      t.templateId
    ),
  })
);

// ---------------------------------------------------------------------------
// note_attachments — image context attached to audio notes
// ---------------------------------------------------------------------------

export const noteAttachments = pgTable(
  "note_attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull(),
    // "image" = attached by hand; "screenshot" = saved automatically from the
    // meeting window by the desktop app while recording.
    kind: text("kind").notNull().default("image"),
    r2Key: text("r2_key").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    // Screenshots only. Recorded-audio time (pauses excluded), so it lines up
    // with transcript word times.
    offsetMs: integer("offset_ms"),
    // Screenshots only. Model-written; "" means the model saw no shared
    // content, null means not described yet.
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    mediaObjectIdx: index("note_attachments_media_object_idx").on(
      t.mediaObjectId
    ),
    ownerIdx: index("note_attachments_owner_idx").on(t.ownerId),
  })
);

// Caption lines pushed by the desktop app while a note records (live call
// partner, phase 0). Append-only; the saved transcript does not read these.
export const liveCaptionLines = pgTable(
  "live_caption_lines",
  {
    seq: bigserial("seq", { mode: "number" }).primaryKey(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull(),
    // Chosen by the sender; a retried push with the same key is ignored.
    clientKey: text("client_key").notNull(),
    // "mic" = the person recording; "system" = everyone else on the call.
    source: text("source").notNull(),
    speaker: integer("speaker"),
    text: text("text").notNull(),
    startSec: doublePrecision("start_sec").notNull(),
    endSec: doublePrecision("end_sec").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    mediaKeyIdx: uniqueIndex("live_caption_lines_media_key_idx").on(
      t.mediaObjectId,
      t.clientKey
    ),
    ownerCreatedIdx: index("live_caption_lines_owner_created_idx").on(
      t.ownerId,
      t.createdAt
    ),
  })
);

// One row per call the partner is following: the heartbeat behind the
// desktop's "listening" indicator.
export const partnerSessions = pgTable("partner_sessions", {
  mediaObjectId: uuid("media_object_id")
    .primaryKey()
    .references(() => mediaObjects.id, { onDelete: "cascade" }),
  ownerId: uuid("owner_id").notNull(),
  playbook: text("playbook").notNull(),
  lastSeq: bigint("last_seq", { mode: "number" }).notNull().default(0),
  // The watcher saw this call and it is outside its playbook.
  declined: boolean("declined").notNull().default(false),
  startedAt: timestamp("started_at", { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).defaultNow().notNull(),
});

// What the partner noticed on a call. Written by an agent through MCP; the
// text comes from a model reading a call, so render it as plain text only.
export const partnerEvents = pgTable(
  "partner_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull(),
    // Chosen by the writer; posting the same key again updates the row.
    clientKey: text("client_key").notNull(),
    lane: text("lane").notNull(), // heard | facts | ideas
    status: text("status").notNull().default("open"), // open | cancelled
    title: text("title").notNull(),
    detail: text("detail"),
    sourceLabel: text("source_label"),
    sourceUrl: text("source_url"),
    evidence: text("evidence"),
    atSec: doublePrecision("at_sec"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    mediaKeyIdx: uniqueIndex("partner_events_media_key_idx").on(t.mediaObjectId, t.clientKey),
  })
);

// ---------------------------------------------------------------------------
// people — known meeting participants
// ---------------------------------------------------------------------------

export const people = pgTable(
  "people",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    displayName: text("display_name").notNull(),
    email: text("email"),
    // Additional emails the same human is known by (work + personal,
    // multiple Granola accounts, etc.). Populated by POST /api/people/merge
    // and read by findPersonByAnyEmail. Primary canonical address stays in
    // `email` above. Migration 0024.
    emailAliases: jsonb("email_aliases").notNull().default(sql`'[]'::jsonb`),
    notes: text("notes"),
    // Marks the user's own Person row. Used by speaker-suggestion to pick
    // the host speaker_idx and (later, in v2 voice biometrics) seeded as
    // the user's voice fingerprint baseline. At most one is_self=true per
    // owner, enforced by partial unique index people_owner_self_unique.
    isSelf: boolean("is_self").notNull().default(false),
    // See media_objects.importSource above. Full unique index
    // people_import_source_unique (migration 0033; the 0022 partial index
    // was not inferable by the import route's bare ON CONFLICT target).
    importSource: text("import_source"),
    importSourceId: text("import_source_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    ownerIdx: index("people_owner_idx").on(t.ownerId),
  })
);

// ---------------------------------------------------------------------------
// speaker_assignments — per-recording speaker_idx to person mapping
// ---------------------------------------------------------------------------

export const speakerAssignments = pgTable(
  "speaker_assignments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    speakerIdx: integer("speaker_idx").notNull(),
    personId: uuid("person_id").references(() => people.id, {
      onDelete: "set null",
    }),
    displayLabelOverride: text("display_label_override"),
    // suggest_speakers job sets is_suggestion = true on auto-suggested
    // rows; UI ✓ flips it to false (confirmed) and ✗ deletes the row +
    // stamps dismissed_at on a separate marker row to suppress re-suggest.
    isSuggestion: boolean("is_suggestion").notNull().default(false),
    suggestedAt: timestamp("suggested_at", { withTimezone: true }),
    dismissedAt: timestamp("dismissed_at", { withTimezone: true }),
    // Pre-fill payload for "create Person from meeting attendee" suggestions.
    // Shape: { displayName: string | null, email: string | null }. NULL
    // when person_id is set (no creation needed).
    suggestedNewPersonPayload: jsonb("suggested_new_person_payload"),
    // Stage 17 transcript-content attribution: how the suggestion was
    // derived ("self_via_dominant_speech", "llm_transcript_evidence", …)
    // and the verbatim quote that justifies it — surfaced in the UI so
    // the user can judge before accepting.
    suggestionConfidence: text("suggestion_confidence"),
    suggestionEvidence: text("suggestion_evidence"),
    // Speaker recognition v2: the "<provider>:<created_at>" transcript this
    // row's speaker_idx refers to. A live transcript's indices are capture
    // channels; a batch transcript's are diarization order — a row on an
    // older version is reconciled, never trusted as-is.
    transcriptVersion: text("transcript_version"),
    // A user decision that couldn't be carried onto a new transcript with
    // capture evidence. Shown for review; never silently rewritten.
    needsReview: boolean("needs_review").notNull().default(false),
    // Applied without a click from capture evidence (mic track, sole
    // remote voice on a 1:1). Dismissable like a suggestion.
    autoApplied: boolean("auto_applied").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    mediaSpeakerIdx: uniqueIndex(
      "speaker_assignments_media_speaker_idx"
    ).on(t.mediaObjectId, t.speakerIdx),
  })
);

// ---------------------------------------------------------------------------
// dictionary_terms — shared vocabulary for transcription
// ---------------------------------------------------------------------------

// Per-user note templates (Stage 18). Built-in templates stay in
// src/lib/ai/note-templates.ts; personal templates live here so a
// public codebase never carries anyone's private meeting shapes.
// `id` is a text slug so a template moved out of the code keeps its id
// and existing notes' template_id references keep resolving.
export const noteTemplates = pgTable(
  "note_templates",
  {
    ownerId: uuid("owner_id").notNull(),
    id: text("id").notNull(),
    name: text("name").notNull(),
    category: text("category").notNull().default("Custom"),
    description: text("description").notNull().default(""),
    meetingContext: text("meeting_context").notNull(),
    sections: jsonb("sections").notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.ownerId, t.id] }),
  })
);

export const voiceinkDictionaries = pgTable("voiceink_dictionaries", {
  ownerId: uuid("owner_id").primaryKey(),
  words: jsonb("words").$type<string[]>().notNull(),
  corrections: jsonb("corrections").$type<[string, string][]>().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

export const dictionaryTerms = pgTable(
  "dictionary_terms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    term: text("term").notNull(),
    variantOf: uuid("variant_of"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    ownerIdx: index("dictionary_terms_owner_idx").on(t.ownerId),
    ownerTermIdx: uniqueIndex("dictionary_terms_owner_term_idx").on(
      t.ownerId,
      t.term
    ),
  })
);

// ---------------------------------------------------------------------------
// transcript_chunks — chunked transcript with embeddings
// ---------------------------------------------------------------------------

export const transcriptChunks = pgTable(
  "transcript_chunks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    chunkIdx: integer("chunk_idx").notNull(),
    text: text("text").notNull(),
    startMs: integer("start_ms").notNull(),
    endMs: integer("end_ms").notNull(),
    embedding: vector1536("embedding").notNull(),
    modelVersion: text("model_version")
      .notNull()
      .default("openai/text-embedding-3-small"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    mediaIdx: index("transcript_chunks_media_idx").on(t.mediaObjectId),
  })
);

// ---------------------------------------------------------------------------
// summary_embeddings — one embedding per meeting summary
// ---------------------------------------------------------------------------

export const summaryEmbeddings = pgTable("summary_embeddings", {
  id: uuid("id").primaryKey().defaultRandom(),
  mediaObjectId: uuid("media_object_id")
    .notNull()
    .references(() => mediaObjects.id, { onDelete: "cascade" })
    .unique(),
  embedding: vector1536("embedding").notNull(),
  modelVersion: text("model_version")
    .notNull()
    .default("openai/text-embedding-3-small"),
  generatedAt: timestamp("generated_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// ---------------------------------------------------------------------------
// rate_limit_events — generic sliding-window rate-limit storage
// ---------------------------------------------------------------------------

export const rateLimitEvents = pgTable(
  "rate_limit_events",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    scope: text("scope").notNull(),
    key: text("key").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (t) => ({
    scopeKeyOccurredAtIdx: index(
      "rate_limit_events_scope_key_occurred_at_idx"
    ).on(t.scope, t.key, t.occurredAt.desc()),
  })
);

// ---------------------------------------------------------------------------
// invites — admin-issued, single-use, expiring signup links. The raw token
// is shown/emailed once; only its SHA-256 lands in the DB.
// ---------------------------------------------------------------------------

export const invites = pgTable("invites", {
  id: uuid("id").primaryKey().defaultRandom(),
  createdBy: uuid("created_by").notNull(),
  email: text("email").notNull(),
  tokenHash: text("token_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

// ---------------------------------------------------------------------------
// webhook_nonces — single-use nonces for outbound→inbound webhook callbacks
// (currently Deepgram). Verified-and-consumed atomically by the webhook
// route; replay attacks bounce off the consumed_at check.
// ---------------------------------------------------------------------------

export const webhookNonces = pgTable(
  "webhook_nonces",
  {
    nonce: text("nonce").primaryKey(),
    recordingId: uuid("recording_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => ({
    recordingIdIdx: index("webhook_nonces_recording_id_idx").on(t.recordingId),
    expiresAtIdx: index("webhook_nonces_expires_at_idx").on(t.expiresAt),
  })
);

// One reviewable action item. `ai_outputs.action_items` is the pipeline's raw
// output; these rows are what the owner approves, edits and finalizes.
export const actionItems = pgTable(
  "action_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mediaObjectId: uuid("media_object_id")
      .notNull()
      .references(() => mediaObjects.id, { onDelete: "cascade" }),
    ownerId: uuid("owner_id").notNull(),
    position: integer("position").notNull().default(0),
    text: text("text").notNull(),
    timestampSec: doublePrecision("timestamp_sec"),
    origin: text("origin").notNull().default("ai"), // ai | live | manual
    state: text("state").notNull().default("suggested"), // suggested | approved | rejected
    kind: text("kind"),
    assigneePersonId: uuid("assignee_person_id").references(() => people.id, { onDelete: "set null" }),
    assigneeLabel: text("assignee_label"),
    isMine: boolean("is_mine"),
    project: text("project"),
    dueOn: date("due_on"),
    // Set when the owner changes text, assignee, project or due date.
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // Written back by whatever created a task from this item. Loomola does
    // not know which task system that is.
    externalRef: text("external_ref"),
    externalUrl: text("external_url"),
    // Independent of the owner's suggested/approved/rejected review.
    externalStatus: text("external_status"),
    externalCheckedAt: timestamp("external_checked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => ({
    mediaIdx: index("action_items_media_idx").on(t.mediaObjectId, t.position),
  })
);

// Private prep is separate from recording data. A planned meeting has no audio,
// share URL, or processing jobs. Starting a note freezes the agenda in place.
export const meetingAgendas = pgTable("meeting_agendas", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").notNull(),
  eventKey: text("event_key"),
  title: text("title").notNull(),
  startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
  project: text("project").notNull(),
  preparedBy: text("prepared_by").notNull(),
  body: text("body").notNull(),
  ownerEdited: boolean("owner_edited").notNull().default(false),
  revision: integer("revision").notNull().default(1),
  mediaObjectId: uuid("media_object_id").references(() => mediaObjects.id, {onDelete:"cascade"}),
  updatedAt: timestamp("updated_at", {withTimezone:true}).notNull().defaultNow(),
}, t => ({
  occurrence: uniqueIndex("agenda_occurrence").on(t.ownerId, t.title, t.startsAt),
  provider: uniqueIndex("agenda_provider_event").on(t.ownerId, t.eventKey),
  recording: uniqueIndex("agenda_recording").on(t.mediaObjectId),
  upcoming: index("agenda_upcoming").on(t.ownerId, t.startsAt),
})).enableRLS();

import type { DeliverySettings, RenderResult } from "../lib/delivery/model";

export const deliveries = pgTable("client_deliveries", {
  libraryId: uuid("library_id"),
  id: uuid("id").primaryKey().defaultRandom(),
  recordingId: uuid("recording_id").notNull().references(() => mediaObjects.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  state: text("state").notNull().default("rendering"),
  recipient: text("recipient"),
  feedback: boolean("feedback").notNull(),
  settings: jsonb("settings").$type<DeliverySettings>().notNull(),
  result: jsonb("result").$type<RenderResult>(),
}, t => [index("library_members").on(t.libraryId).where(sql`${t.libraryId} is not null`), index("delivery_recording").on(t.recordingId,t.createdAt)]);

export const deliveryAccess = pgTable("delivery_access", {
  id: uuid("id").primaryKey().defaultRandom(),
  deliveryId: uuid("delivery_id").notNull().references(() => deliveries.id, { onDelete: "cascade" }),
  proof: text("proof").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  attempts: integer("attempts").notNull().default(0),
  verified: boolean("verified").notNull().default(false),
}, t => [index("delivery_access_idx").on(t.deliveryId,t.expiresAt)]);

export const deliveryMessages = pgTable("delivery_messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  deliveryId: uuid("delivery_id").notNull().references(() => deliveries.id, { onDelete: "cascade" }),
  parentId: uuid("parent_id").references(():AnyPgColumn => deliveryMessages.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  fromOwner: boolean("from_owner").notNull(),
  atSec: doublePrecision("at_sec").notNull(),
  body: text("body").notNull(),
}, t => [index("delivery_thread").on(t.deliveryId,t.createdAt)]);

export const playbackVisits = pgTable("playback_visits", {
  id: uuid("id").primaryKey(),
  recordingId: uuid("recording_id").notNull().references(() => mediaObjects.id, {onDelete:"cascade"}),
  deliveryId: uuid("delivery_id").references(() => deliveries.id, {onDelete:"cascade"}),
  viewer: text("viewer").notNull(),
  sequence: integer("sequence").notNull(),
  startedAt: timestamp("started_at",{withTimezone:true}).notNull().defaultNow(),
  updatedAt: timestamp("updated_at",{withTimezone:true}).notNull().defaultNow(),
  ranges: jsonb("ranges").$type<[number, number][]>().notNull(),
  start: doublePrecision("start_sec").notNull(),
  end: doublePrecision("end_sec").notNull(),
  position: doublePrecision("position").notNull(),
  seconds: doublePrecision("seconds").notNull(),
  elapsed: doublePrecision("elapsed").notNull(),
  clicks: integer("clicks").notNull(),
  completed: boolean("completed").notNull().default(false),
}, t => [
  index("visits_by_recording").on(t.recordingId,t.updatedAt),
  index("visits_by_copy").on(t.deliveryId,t.viewer),
]);
