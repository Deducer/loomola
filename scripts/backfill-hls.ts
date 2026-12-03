/**
 * Encode adaptive renditions for videos published before adaptive playback.
 * Runs the same job the worker runs (src/lib/queue/jobs/hls-renditions.ts) in
 * this process, one video at a time, so the server isn't loaded: run it on
 * another machine. Needs ffmpeg 5.1+ and ffprobe on PATH.
 *
 *   doppler run --project dissonance-cloud --config prd_loom -- npx tsx scripts/backfill-hls.ts            # list only
 *   ... npx tsx scripts/backfill-hls.ts --execute [--id <recording id>] [--limit N]                        # encode and publish
 *
 * Takes undeleted videos with no renditions whose playback.mp4 belongs to the
 * current composite. The flag rule is the job's own and is never overridden: a
 * video is only encoded if ENABLE_HLS or HLS_ONLY_IDS, in the environment this
 * script runs in, turns it on. The rest are listed as "flag off". The publish
 * guard is the job's too (nothing is written if the video changed meanwhile).
 * Re-running is safe: finished videos are no longer selected.
 */
import { pathToFileURL } from "node:url";
import { and, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { mediaObjects } from "@/db/schema";
import { enableHls } from "@/lib/feature-flags";
import { runHlsRenditionsJob } from "@/lib/queue/jobs/hls-renditions";
import { playbackKeyForComposite } from "@/lib/recordings/artifact-keys";

export type BackfillArgs = { execute: boolean; id: string | null; limit: number | null };

export function parseArgs(argv: string[]): BackfillArgs {
  const out: BackfillArgs = { execute: false, id: null, limit: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--execute") out.execute = true;
    else if (a === "--id") {
      const id = argv[++i];
      if (!id || id.startsWith("--")) throw new Error("--id needs a recording id");
      out.id = id;
    } else if (a === "--limit") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) throw new Error("--limit needs a whole number above 0");
      out.limit = n;
    } else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

async function candidates(id: string | null) {
  const rows = await db
    .select({
      id: mediaObjects.id,
      slug: mediaObjects.slug,
      r2CompositeKey: mediaObjects.r2CompositeKey,
      playbackMp4Key: mediaObjects.playbackMp4Key,
    })
    .from(mediaObjects)
    .where(
      and(
        eq(mediaObjects.type, "video"),
        isNull(mediaObjects.deletedAt),
        isNull(mediaObjects.hls),
        isNotNull(mediaObjects.r2CompositeKey),
        isNotNull(mediaObjects.playbackMp4Key),
        id ? eq(mediaObjects.id, id) : undefined
      )
    )
    .orderBy(desc(mediaObjects.createdAt));
  return rows.flatMap((r) =>
    r.r2CompositeKey && r.playbackMp4Key === playbackKeyForComposite(r.r2CompositeKey)
      ? [{ id: r.id, slug: r.slug, compositeKey: r.r2CompositeKey }]
      : []
  );
}

async function isPublished(id: string): Promise<boolean> {
  const [row] = await db
    .select({ hls: mediaObjects.hls })
    .from(mediaObjects)
    .where(eq(mediaObjects.id, id))
    .limit(1);
  return row?.hls != null;
}

/** Number of videos that failed. */
export async function backfill(args: BackfillArgs, signal?: AbortSignal): Promise<number> {
  const all = await candidates(args.id);
  const on = all.filter((r) => enableHls(r.id));
  const todo = on.slice(0, args.limit ?? on.length);
  const picked = new Set(todo.map((r) => r.id));
  let published = 0;
  let skipped = 0;
  let failed = 0;

  for (const r of all) {
    const label = `${r.slug}  ${r.id}`;
    if (!enableHls(r.id)) console.log(`${label}  flag off`);
    else if (!args.execute && picked.has(r.id)) console.log(`${label}  would encode (dry run)`);
  }
  if (args.execute) {
    for (const r of todo) {
      if (signal?.aborted) break;
      const label = `${r.slug}  ${r.id}`;
      try {
        await runHlsRenditionsJob({ mediaObjectId: r.id, compositeKey: r.compositeKey }, { signal });
        // The job returns quietly when it has nothing to publish (HDR, replaced).
        if (await isPublished(r.id)) {
          published++;
          console.log(`${label}  published`);
        } else {
          skipped++;
          console.log(`${label}  not published (see the line above)`);
        }
      } catch (err) {
        failed++;
        console.error(`${label}  failed:`, err);
      }
    }
  }
  console.log(
    `\n${all.length} without renditions: ${all.length - on.length} flag off, ${on.length - todo.length} over the limit, ${todo.length} selected.` +
      (args.execute
        ? ` ${published} published, ${skipped} not published, ${failed} failed.`
        : " Dry run: nothing was encoded. Re-run with --execute.")
  );
  return failed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Ctrl-C ends the running ffmpeg and removes what it had uploaded.
  const abort = new AbortController();
  process.once("SIGINT", () => abort.abort(new Error("interrupted")));
  Promise.resolve()
    .then(() => backfill(parseArgs(process.argv.slice(2)), abort.signal))
    .then((failed) => process.exit(failed || abort.signal.aborted ? 1 : 0))
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
