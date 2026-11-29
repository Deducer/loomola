/**
 * Fill media_objects.fps for videos processed before Stage 25, so their
 * share pages show m:ss:ff timecodes and step real frames.
 *
 *   doppler run --project dissonance-cloud --config prd_loom -- npx tsx scripts/backfill-fps.ts            # report only
 *   doppler run --project dissonance-cloud --config prd_loom -- npx tsx scripts/backfill-fps.ts --execute  # write
 *
 * Probes the playback MP4 when there is one (the composite otherwise) over a
 * signed URL; ffprobe reads only the header. Needs ffprobe on PATH. Rows the
 * probe can't read stay null (the page falls back to m:ss).
 */
import postgres from "postgres";
import { presignGet } from "../src/lib/r2/presigned-get";
import { probeFps } from "../src/lib/review/probe-fps";

async function main() {
  const execute = process.argv.includes("--execute");
  const sql = postgres(process.env.DATABASE_URL!, { max: 1, prepare: false });

  const rows = await sql<{ id: string; slug: string; key: string }[]>`
    select id, slug, coalesce(playback_mp4_key, r2_composite_key) as key
    from media_objects
    where type = 'video' and fps is null and deleted_at is null and status = 'ready'
      and coalesce(playback_mp4_key, r2_composite_key) is not null
    order by created_at desc`;

  let found = 0;
  let missing = 0;
  for (const row of rows) {
    const fps = await probeFps(await presignGet(row.key)).catch(() => null);
    if (fps == null) {
      missing++;
      console.log(`${row.slug}  no usable frame rate`);
      continue;
    }
    found++;
    console.log(`${row.slug}  ${fps} fps${execute ? "" : " (dry run)"}`);
    if (execute) await sql`update media_objects set fps = ${String(fps)} where id = ${row.id} and fps is null`;
  }
  console.log(`\n${rows.length} videos without fps: ${found} probed, ${missing} unreadable.${execute ? "" : " Re-run with --execute to write."}`);
  await sql.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
