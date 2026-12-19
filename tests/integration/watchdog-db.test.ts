// Real-Postgres check for the stuck-recording watchdog. The mocked unit
// tests can't see SQL type errors: from 2026-11-06 every production run
// failed because the abandoned-resume UPDATE wrote a text CASE into the
// media_object_status enum column (42804). This runs the actual job against
// a throwaway database:
//
//   WATCHDOG_DB_TEST_URL=postgres://postgres@127.0.0.1:55440/postgres npx vitest run tests/integration/watchdog-db.test.ts
//
// Skipped without WATCHDOG_DB_TEST_URL. Tables are created in a dedicated
// schema and dropped afterwards, plus a stand-in pgboss.job table (the
// playback recovery query reads the queue by its real name), which is why it
// refuses to run where a pgboss schema already exists. Never point this at a
// real database.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import postgres from "postgres";

const url = process.env.WATCHDOG_DB_TEST_URL;
const SCHEMA = "watchdog_test";

const mail = vi.hoisted(() => ({ sent: [] as { to: string; subject: string }[] }));
vi.mock("@/lib/mail/mailgun", () => ({
  isEmailConfigured: () => true,
  sendEmail: vi.fn(async (msg: { to: string; subject: string }) => {
    mail.sent.push(msg);
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  getSupabaseService: () => ({
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "owner@example.com" } } }) } },
  }),
}));

const OWNER = "00000000-0000-4000-8000-000000000001";
const RESUME_READY = "00000000-0000-4000-8000-0000000000a1";
const RESUME_FAILED = "00000000-0000-4000-8000-0000000000a2";
const UPLOAD_STUCK = "00000000-0000-4000-8000-0000000000a3";
const TRANSCRIBE_STUCK = "00000000-0000-4000-8000-0000000000a4";
const FRESH = "00000000-0000-4000-8000-0000000000a5";
const JOBS = { transcode: "transcode_playback", append: "append_clip" };
const VIDEO = (n: number) => `00000000-0000-4000-8000-0000000000b${n}`;

describe.skipIf(!url)("watchdog against Postgres", () => {
  let admin: postgres.Sql;
  let user: postgres.Sql;
  let runWatchdogJob: typeof import("@/lib/queue/jobs/watchdog").runWatchdogJob;
  let listVideosMissingPlayback: typeof import("@/lib/queue/jobs/watchdog").listVideosMissingPlayback;

  beforeAll(async () => {
    const scoped = `${url}${url!.includes("?") ? "&" : "?"}options=-c%20search_path%3D${SCHEMA}`;
    process.env.DATABASE_URL = scoped;
    admin = postgres(url!, { onnotice: () => {} });
    const [{ exists }] = await admin`SELECT to_regnamespace('pgboss') IS NOT NULL AS exists`;
    if (exists) throw new Error("a pgboss schema exists here: this is not a throwaway database");
    await admin.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; CREATE SCHEMA ${SCHEMA};`);
    await admin.unsafe(`
      SET search_path = ${SCHEMA};
      CREATE TYPE media_object_status AS ENUM ('uploading', 'transcribing', 'processing', 'ready', 'failed');
      CREATE TABLE media_objects (id uuid PRIMARY KEY, owner_id uuid NOT NULL, type text NOT NULL,
        slug text NOT NULL UNIQUE, title text, status media_object_status NOT NULL, failure_reason text,
        upload_metadata jsonb, deleted_at timestamptz, updated_at timestamptz NOT NULL DEFAULT now(),
        r2_composite_key text, playback_mp4_key text);
      CREATE SCHEMA pgboss;
      CREATE TABLE pgboss.job (id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL, state text NOT NULL,
        data jsonb, started_on timestamptz);
      CREATE TABLE webhook_nonces (nonce text PRIMARY KEY,
        recording_id uuid NOT NULL REFERENCES media_objects(id) ON DELETE CASCADE,
        provider text NOT NULL, issued_at timestamptz NOT NULL DEFAULT now(), consumed_at timestamptz,
        expires_at timestamptz NOT NULL);
    `);
    user = postgres(scoped, { onnotice: () => {} });
    ({ runWatchdogJob, listVideosMissingPlayback } = await import("@/lib/queue/jobs/watchdog"));
  });

  afterAll(async () => {
    await user?.end();
    await admin?.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE; DROP SCHEMA IF EXISTS pgboss CASCADE`);
    await admin?.end();
  });

  beforeEach(async () => {
    mail.sent.length = 0;
    await user`DELETE FROM webhook_nonces`;
    await user`DELETE FROM media_objects`;
    await user`DELETE FROM pgboss.job`;
  });

  const insert = (id: string, status: string, ageHours: number, uploadMetadata: unknown = null) =>
    user`INSERT INTO media_objects (id, owner_id, type, slug, title, status, upload_metadata, updated_at)
      VALUES (${id}, ${OWNER}, 'audio', ${id}, 'Note', ${status}::media_object_status,
        ${uploadMetadata === null ? null : user.json(uploadMetadata as never)}, now() - make_interval(hours => ${ageHours}))`;

  const statusOf = async (id: string) =>
    (await user<{ status: string; upload_metadata: unknown }[]>`
      SELECT status, upload_metadata FROM media_objects WHERE id = ${id}`)[0];

  it("restores abandoned resumes, fails stuck rows, emails once and prunes nonces", async () => {
    await insert(RESUME_READY, "uploading", 30, { resumeSegment: { previousStatus: "ready" } });
    await insert(RESUME_FAILED, "uploading", 30, { resumeSegment: { previousStatus: "failed" } });
    await insert(UPLOAD_STUCK, "uploading", 30);
    await insert(TRANSCRIBE_STUCK, "transcribing", 3);
    await insert(FRESH, "uploading", 1, { resumeSegment: { previousStatus: "ready" } });
    await user`INSERT INTO webhook_nonces (nonce, recording_id, provider, expires_at) VALUES
      ('old', ${FRESH}, 'deepgram', now() - interval '1 day'), ('live', ${FRESH}, 'deepgram', now() + interval '1 day')`;

    const total = await runWatchdogJob();

    expect(total).toBe(4);
    expect(await statusOf(RESUME_READY)).toEqual({ status: "ready", upload_metadata: null });
    expect(await statusOf(RESUME_FAILED)).toEqual({ status: "failed", upload_metadata: null });
    expect((await statusOf(UPLOAD_STUCK)).status).toBe("failed");
    expect((await statusOf(TRANSCRIBE_STUCK)).status).toBe("failed");
    expect((await statusOf(FRESH)).status).toBe("uploading");
    expect(mail.sent).toHaveLength(1);
    expect((await user`SELECT nonce FROM webhook_nonces`).map((r) => r.nonce)).toEqual(["live"]);
  });

  it("completes when nothing is stuck", async () => {
    await insert(FRESH, "ready", 48);
    await expect(runWatchdogJob()).resolves.toBe(0);
    expect(mail.sent).toHaveLength(0);
  });

  const insertVideo = (
    n: number,
    o: { status?: string; ageMin?: number; playback?: string | null; composite?: string | null; type?: string; deleted?: boolean } = {}
  ) =>
    user`INSERT INTO media_objects (id, owner_id, type, slug, title, status, updated_at, r2_composite_key, playback_mp4_key, deleted_at)
      VALUES (${VIDEO(n)}, ${OWNER}, ${o.type ?? "video"}, ${VIDEO(n)}, 'Video', ${o.status ?? "processing"}::media_object_status,
        now() - make_interval(mins => ${o.ageMin ?? 20}),
        ${o.composite === undefined ? `v${n}/composite.mp4` : o.composite}, ${o.playback ?? null},
        ${o.deleted ? user`now()` : null})`;
  const job = (n: number, state: string, startedMinAgo: number | null = null, name = "transcode_playback") =>
    user`INSERT INTO pgboss.job (name, state, data, started_on) VALUES (${name}, ${state},
      ${user.json({ mediaObjectId: VIDEO(n), compositeKey: `v${n}/composite.mp4` })},
      ${startedMinAgo === null ? null : user`now() - make_interval(mins => ${startedMinAgo})`})`;
  const row = async (n: number) =>
    (await user<{ status: string; failure_reason: string | null }[]>`
      SELECT status, failure_reason FROM media_objects WHERE id = ${VIDEO(n)}`)[0];
  const missing = async () =>
    (await listVideosMissingPlayback(JOBS, 20)).map((v) => v.mediaObjectId).sort();

  it("finds videos whose playback.mp4 never arrived and nobody is making", async () => {
    await insertVideo(1); // every transcode attempt failed
    await insertVideo(2, { status: "transcribing" });
    await insertVideo(3);
    await job(3, "failed"); // out of retries
    await insertVideo(4);
    await job(4, "active", 45); // killed with its container, still marked active
    await insertVideo(5);
    await job(5, "completed");
    await job(5, "created", null, "thumbnail"); // another queue's job is not a transcode

    expect(await missing()).toEqual([1, 2, 3, 4, 5].map(VIDEO));
    expect((await listVideosMissingPlayback(JOBS, 20))[0].compositeKey).toMatch(/^v\d\/composite\.mp4$/);
    expect(await listVideosMissingPlayback(JOBS, 2)).toHaveLength(2);
  });

  it("leaves alone what is fine, fresh, in hand or not its business", async () => {
    await insertVideo(1, { playback: "v1/playback.mp4" });
    await insertVideo(2, { ageMin: 5 }); // the ordinary transcode still has its chance
    await insertVideo(3);
    await job(3, "created");
    await insertVideo(4);
    await job(4, "retry");
    await insertVideo(5);
    await job(5, "active", 10);
    await insertVideo(6, { status: "ready" }); // recordings from before playback.mp4 existed
    await insertVideo(7, { status: "failed" }); // the owner's Retry button handles these
    await insertVideo(8, { status: "uploading", composite: null });
    await insertVideo(9, { type: "audio" });
    await user`INSERT INTO media_objects (id, owner_id, type, slug, status, updated_at, r2_composite_key, deleted_at)
      VALUES (${FRESH}, ${OWNER}, 'video', 'trashed', 'processing', now() - interval '20 minutes', 'x/composite.mp4', now())`;
    // An append has this one: 'processing' is its lock, its composite is about to go.
    await insertVideo(0);
    await user`INSERT INTO pgboss.job (name, state, data) VALUES ('append_clip', 'active',
      ${user.json({ targetId: VIDEO(0), clipId: VIDEO(9), ownerId: OWNER })})`;

    expect(await missing()).toEqual([]);
  });

  it("gives a video three hours for its playable copy, and says so when that runs out", async () => {
    await insertVideo(1, { ageMin: 90 }); // a long encode, or one a deploy killed, still has time
    await insertVideo(2, { ageMin: 90, playback: "v2/playback.mp4" }); // only the AI step is late
    await insertVideo(3, { ageMin: 150, status: "transcribing" });
    await insertVideo(4, { ageMin: 200 });
    await insertVideo(5, { ageMin: 90, type: "audio" });

    expect(await runWatchdogJob()).toBe(4);
    expect(await row(1)).toEqual({ status: "processing", failure_reason: null });
    expect((await row(2)).failure_reason).toMatch(/AI processing/);
    expect((await row(3)).failure_reason).toMatch(/Transcription/);
    expect((await row(4)).failure_reason).toMatch(/playable copy/);
    expect((await row(5)).failure_reason).toMatch(/AI processing/);
  });

  it("does not fail a video past three hours while its transcode is queued or running", async () => {
    // A backlog: the queue runs one encode at a time.
    await insertVideo(1, { ageMin: 200 });
    await job(1, "created");
    await insertVideo(2, { ageMin: 200 });
    await job(2, "active", 20);
    await insertVideo(3, { ageMin: 200 });
    await job(3, "active", 150); // died with its container: not proof of work
    await insertVideo(4, { ageMin: 200 });
    await job(4, "failed");
    await insertVideo(5, { ageMin: 25 * 60 });
    await job(5, "created"); // a day is the limit whatever the queue says
    await insertVideo(6, { ageMin: 200 });
    await job(1, "created", null, "thumbnail");

    expect(await runWatchdogJob(new Date(), { transcode: "transcode_playback" })).toBe(4);
    expect((await row(1)).status).toBe("processing");
    expect((await row(2)).status).toBe("processing");
    for (const n of [3, 4, 5, 6]) {
      expect(await row(n)).toMatchObject({ status: "failed", failure_reason: expect.stringMatching(/playable copy/) });
    }
  });
});
