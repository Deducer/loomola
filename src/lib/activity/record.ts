import { z } from "zod";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { playbackVisits as visits, views } from "@/db/schema";
import { getUserPreferences } from "@/db/queries/user-preferences";
import { getSupabaseService } from "@/lib/supabase/service";
import { sendEmail } from "@/lib/mail/mailgun";
import { hashVisitorIp, hashVisitor } from "@/lib/viewer/visitor-id";
import { checkRateLimit } from "@/lib/rate-limit/check";
import { complete, lengthOf, merge } from "./coverage";

const seconds = z.number().finite().nonnegative().max(604800);
const beacon = z
  .object({
    id: z.uuid(),
    sequence: z.number().int().positive().max(1000000),
    position: seconds,
    seconds,
    elapsed: seconds,
    clicks: z.number().int().min(0).max(10000),
    ranges: z.array(z.tuple([seconds, seconds])).max(256),
  })
  .strict();

type Target = {
  owner: string;
  title: string;
  recordingId: string;
  deliveryId: string | null;
  verified: boolean;
  start: number;
  end: number;
};

async function notify(
  target: Target,
  first: boolean,
  finished: boolean,
  ip: string,
) {
  const prefs = await getUserPreferences(target.owner);
  const completion = finished && prefs.notifyCompletion;
  if (!completion && !(first && prefs.notifyFirstView)) return;
  // Share the original notification budget with pre-upgrade tabs.
  if (
    !(
      await checkRateLimit({
        scope: "view:ip",
        key: ip,
        max: 60,
        windowSec: 300,
      })
    ).allowed
  )
    return;
  const { data } = await getSupabaseService().auth.admin.getUserById(
    target.owner,
  );
  if (!data.user?.email) return;
  const url =
    process.env.NEXT_PUBLIC_APP_URL +
    "/recordings/" +
    target.recordingId +
    "/edit#activity";
  const label =
    target.title.replace(/\s+/g, " ").trim().slice(0, 90) || "Untitled video";
  const subject =
    (completion ? "A viewer finished " : "A viewer started ") +
    "“" +
    label +
    "”";
  const safeSubject = subject
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  await sendEmail({
    to: data.user.email,
    subject,
    text: subject + ". View activity at " + url,
    html:
      "<p>" +
      safeSubject +
      '.</p><p><a href="' +
      url +
      '">View activity</a></p>',
  });
}

export async function recordActivity(
  request: Request,
  body: unknown,
  target: Target,
) {
  const input = beacon.safeParse(body);
  const { recordingId, deliveryId, start, end } = target;
  const empty = (status = 204) => new Response(null, { status });
  if (!input.success || !(end > start)) return empty(400);
  const rate = await checkRateLimit({
    scope: "video-activity",
    key: hashVisitorIp(request),
    max: 180,
    windowSec: 300,
  });
  if (!rate.allowed) return empty(429);
  const event = input.data;
  const viewer =
    target.verified && deliveryId
      ? "verified:" + deliveryId
      : hashVisitor(request);
  const ranges = merge(event.ranges, start, end);
  const coverage = lengthOf(ranges);
  if (!coverage && !event.clicks) return empty();
  const seconds = Math.max(coverage, event.seconds);
  const result = await db.transaction(async (tx) => {
    // Serialize only this viewer and link, including concurrent tabs.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${(deliveryId ?? recordingId) + viewer},0))`,
    );
    const history = await tx
      .select({
        id: visits.id,
        sequence: visits.sequence,
        ranges: visits.ranges,
        elapsed: visits.elapsed,
        completed: visits.completed,
        clicks: visits.clicks,
        seconds: visits.seconds,
      })
      .from(visits)
      .where(
        and(
          eq(visits.recordingId, recordingId),
          deliveryId
            ? eq(visits.deliveryId, deliveryId)
            : isNull(visits.deliveryId),
          eq(visits.viewer, viewer),
          eq(visits.start, start),
          eq(visits.end, end),
        ),
      );
    const old = history.find((x) => x.id === event.id);
    if (old && event.sequence <= old.sequence) return;
    const previous = history.flatMap((x) => x.ranges);
    const total = merge([...previous, ...ranges], start, end);
    const completed = complete(total, end - start, end);
    const elapsed = Math.max(
      old?.elapsed ?? 0,
      Math.min(event.elapsed, seconds * 4),
    );
    const changes = {
      sequence: event.sequence,
      position: Math.min(end, Math.max(start, event.position)),
      seconds: Math.max(old?.seconds ?? 0, seconds),
      elapsed,
      clicks: Math.max(event.clicks, old?.clicks ?? 0),
      ranges: merge([...(old?.ranges ?? []), ...ranges]),
      completed,
    };
    if (old)
      await tx
        .update(visits)
        .set({ ...changes, updatedAt: sql`now()` })
        .where(eq(visits.id, old.id));
    else {
      const [inserted] = await tx
        .insert(visits)
        .values({
          id: event.id,
          recordingId,
          deliveryId,
          viewer,
          start,
          end,
          ...changes,
        })
        .onConflictDoNothing()
        .returning({ id: visits.id });
      if (!inserted) return;
    }
    if (!coverage) return;
    let first = previous.length === 0;
    if (!deliveryId) {
      const delta = String(elapsed - (old?.elapsed ?? 0));
      const max = String(ranges.at(-1)![1]);
      const [row] = await tx
        .insert(views)
        .values({
          mediaObjectId: recordingId,
          viewerIpHash: viewer,
          watchedSeconds: delta,
          maxWatchedSec: max,
        })
        .onConflictDoUpdate({
          target: [views.mediaObjectId, views.viewerIpHash],
          set: {
            watchedSeconds: sql`coalesce(${views.watchedSeconds},0) + ${delta}::numeric`,
            maxWatchedSec: sql`greatest(${views.maxWatchedSec},${max}::numeric)`,
            updatedAt: sql`now()`,
          },
        })
        .returning({
          created: sql<boolean>`${views.createdAt}=${views.updatedAt}`,
        });
      first = first && row.created;
    }
    return { first, finished: completed && !history.some((x) => x.completed) };
  });
  if (result && (result.first || result.finished))
    void notify(
      target,
      result.first,
      result.finished,
      hashVisitorIp(request),
    ).catch(() => console.warn("Playback notification unavailable"));
  return empty();
}
