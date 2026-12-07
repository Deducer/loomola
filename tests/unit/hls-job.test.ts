import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

type Row = { r2CompositeKey: string | null; playbackMp4Key: string | null };
const s = vi.hoisted(() => ({
  rows: [] as unknown[][],
  lastRow: [] as unknown[],
  events: [] as string[],
  wheres: [] as unknown[],
  selectWheres: [] as unknown[],
  sets: [] as Array<Record<string, unknown>>,
  updated: [{ id: "m1" }] as unknown[],
  updateError: null as Error | null,
  uploadFailOn: null as string | null,
  deleteError: null as Error | null,
  enqueueError: null as Error | null,
  enqueued: [] as unknown[],
}));

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (w: unknown) => ({
          limit: async () => {
            s.selectWheres.push(w);
            s.events.push("select");
            return s.rows.length > 1 ? s.rows.shift() : s.rows[0];
          },
        }),
      }),
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: (w: unknown) => {
          s.sets.push(values);
          s.wheres.push(w);
          s.events.push("publish");
          return {
            returning: async () => {
              if (s.updateError) throw s.updateError;
              return s.updated;
            },
          };
        },
      }),
    }),
  },
}));
vi.mock("@/lib/r2/presigned-get", () => ({
  presignGet: vi.fn(async (key: string) => {
    s.events.push(`presign ${key}`);
    return `https://r2.test/${key}`;
  }),
}));
vi.mock("@/lib/r2/upload-bytes", () => ({
  uploadFile: vi.fn(async (key: string) => {
    if (s.uploadFailOn && key.endsWith(s.uploadFailOn)) throw new Error("upload failed");
    s.events.push(`upload ${key}`);
  }),
}));
vi.mock("@/lib/r2/delete-objects", () => ({
  deleteObjectsByPrefix: vi.fn(async (prefix: string) => {
    s.events.push(`delete ${prefix}`);
    if (s.deleteError) throw s.deleteError;
    return 1;
  }),
}));
vi.mock("@/lib/queue/boss", () => ({
  enqueueHlsRenditions: vi.fn(async (d: unknown) => {
    if (s.enqueueError) throw s.enqueueError;
    s.enqueued.push(d);
  }),
}));

import { HLS_ENCODE_TIMEOUT_MS, HLS_JOB_OPTIONS, encodeCommand, runHlsRenditionsJob, runProcess, type HlsTools } from "@/lib/queue/jobs/hls-renditions";

const KEY = "slug1/edits/composite-1.mp4";
const DATA = { mediaObjectId: "3f0a7f4e-0000-4000-8000-000000000001", compositeKey: KEY };
const row = (o: Partial<Row> = {}): Row => ({ r2CompositeKey: KEY, playbackMp4Key: "slug1/edits/playback.mp4", ...o });
let dirs: string[];
let tools: HlsTools;

beforeEach(() => {
  process.env.ENABLE_HLS = "true";
  Object.assign(s, { rows: [[row()]], events: [], wheres: [], selectWheres: [], sets: [], updated: [{ id: "m1" }], updateError: null, uploadFailOn: null, deleteError: null, enqueueError: null, enqueued: [] });
  dirs = [];
  tools = {
    download: vi.fn(async (_url: string, path: string) => {
      s.events.push("download");
      await writeFile(path, "x");
    }),
    probe: vi.fn(async () => ({ width: 1280, height: 720, fps: 30, hasAudio: true, colorTagged: false, hdr: false })),
    encode: vi.fn(async (args: string[]) => {
      const out = args[args.length - 1];
      dirs.push(out.slice(0, out.lastIndexOf("/")));
      const name = out.split("/").pop()!.replace(".m3u8", "");
      s.events.push(`encode ${name}`);
      const init = Buffer.concat([Buffer.alloc(8), Buffer.from("avcC"), Buffer.from([1, 0x64, 0, 0x1f])]);
      await writeFile(out.replace(".m3u8", ".mp4"), Buffer.concat([init, Buffer.alloc(500)]));
      await writeFile(out, `#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="${name}.mp4",BYTERANGE="${init.length}@0"\n#EXTINF:4.0,\n#EXT-X-BYTERANGE:500@${init.length}\n${name}.mp4\n#EXT-X-ENDLIST\n`);
    }),
  };
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const d of dirs) expect(existsSync(d)).toBe(false); // temp dir always removed
  delete process.env.ENABLE_HLS;
  delete process.env.HLS_ONLY_IDS;
  vi.restoreAllMocks();
});
const run = () => runHlsRenditionsJob(DATA, { tools });

describe("runHlsRenditionsJob", () => {
  it("publishes only after every upload", async () => {
    await run();
    const uploads = s.events.filter((e) => e.startsWith("upload"));
    expect(uploads).toHaveLength(4);
    expect(s.events.at(-1)).toBe("publish");
    const hls = s.sets[0].hls as { compositeKey: string; prefix: string; renditions: Array<Record<string, unknown>> };
    expect(Object.keys(s.sets[0])).toEqual(["hls"]);
    expect(hls.compositeKey).toBe(KEY);
    expect(hls.prefix).toMatch(/^slug1\/edits\/hls\/[0-9a-f]{16}-[0-9a-f]{8}\/$/);
    expect(hls.renditions.map((r) => r.name)).toEqual(["540", "720"]);
    expect(hls.renditions[0]).toMatchObject({ width: 960, height: 540, bandwidth: 1000, averageBandwidth: 1000, codecs: "avc1.64001f,mp4a.40.2", key: `${hls.prefix}540.mp4`, playlistKey: `${hls.prefix}540.m3u8` });
    for (const r of hls.renditions) expect(uploads).toEqual(expect.arrayContaining([`upload ${r.key}`, `upload ${r.playlistKey}`]));
    expect(s.events.some((e) => e.startsWith("delete"))).toBe(false);
  });

  it("keeps every object under the recording's slug, so trash purge removes it", async () => {
    await run();
    const hls = s.sets[0].hls as { prefix: string };
    expect(hls.prefix.startsWith("slug1/")).toBe(true);
  });

  it("uses a new prefix on every run", async () => {
    await run();
    await run();
    const [a, b] = s.sets.map((x) => (x.hls as { prefix: string }).prefix);
    expect(a).not.toBe(b);
    expect(s.events.some((e) => e.startsWith("delete"))).toBe(false);
  });

  it("guards both the read and the publish by composite key and not deleted", async () => {
    await run();
    const q = new PgDialect().sqlToQuery(s.wheres[0] as SQL);
    expect(q.sql).toMatch(/"id" = \$1.*"r2_composite_key" = \$2.*"deleted_at" is null/);
    expect(q.sql).toMatch(/"playback_mp4_key" = \$3/);
    expect(q.params).toEqual([DATA.mediaObjectId, KEY, "slug1/edits/playback.mp4"]);
    expect(new PgDialect().sqlToQuery(s.selectWheres[0] as SQL).sql).toMatch(/"deleted_at" is null/);
  });

  it("deletes the new prefix when the row moved on before publish", async () => {
    s.updated = [];
    await run();
    const prefix = (s.sets[0].hls as { prefix: string }).prefix;
    expect(s.events.at(-1)).toBe(`delete ${prefix}`);
  });

  it("leaves hls alone and deletes the partial prefix when an upload fails", async () => {
    s.uploadFailOn = "720.mp4";
    await expect(run()).rejects.toThrow("upload failed");
    expect(s.sets).toEqual([]);
    expect(s.events.at(-1)).toMatch(/^delete slug1\/edits\/hls\/.+\/$/);
  });

  it("reports the upload error even if the cleanup fails too", async () => {
    s.uploadFailOn = "720.mp4";
    s.deleteError = new Error("r2 down");
    await expect(run()).rejects.toThrow("upload failed");
  });

  it("never deletes when the publish result is unknown", async () => {
    s.updateError = new Error("connection lost");
    await expect(run()).rejects.toThrow("connection lost");
    expect(s.events.some((e) => e.startsWith("delete"))).toBe(false);
  });

  it("does nothing with the flag off", async () => {
    delete process.env.ENABLE_HLS;
    await run();
    expect(s.events).toEqual([]);
  });

  it("does not presign or encode for a stale, missing or unready row, or a stale playback key", async () => {
    for (const rows of [[[row({ r2CompositeKey: "other.mp4" })]], [[]], [[row({ playbackMp4Key: null })]], [[row({ playbackMp4Key: "slug1/playback.mp4" })]]]) {
      s.rows = rows;
      await run();
    }
    expect(s.events.filter((e) => e !== "select")).toEqual([]);
  });

  it("checks again after the download, so an append in between is never encoded", async () => {
    s.rows = [[row()], [row({ r2CompositeKey: "slug1/edits/composite-2.mp4" })]];
    await run();
    expect(s.events).toEqual(["select", "presign slug1/edits/playback.mp4", "download", "select"]);
  });

  it("stops between rungs when the row moves on, without publishing", async () => {
    s.rows = [[row()], [row()], [row({ r2CompositeKey: "new" })]];
    await run();
    expect(s.events.filter((e) => e.startsWith("encode"))).toEqual(["encode 540"]);
    expect(s.sets).toEqual([]);
  });

  it("skips HDR sources: the MP4 keeps playing", async () => {
    tools.probe = vi.fn(async () => ({ width: 1280, height: 720, fps: 30, hasAudio: true, colorTagged: true, hdr: true }));
    await run();
    expect(s.events.some((e) => /encode|upload|publish/.test(e))).toBe(false);
  });

  it("uploads nothing when an encode fails", async () => {
    tools.encode = vi.fn(async () => {
      throw new Error("ffmpeg timed out");
    });
    await expect(run()).rejects.toThrow("timed out");
    expect(s.events.some((e) => /upload|publish|delete/.test(e))).toBe(false);
  });
});

describe("encode limits", () => {
  it("runs ffmpeg niced", () => {
    expect(encodeCommand(["-x"])).toEqual(["nice", ["-n", "15", "ffmpeg", "-x"]]);
  });
  it("a timeout kills the niced process itself", async () => {
    const started = Date.now();
    const [cmd, args] = ["nice", ["-n", "15", "sleep", "20"]] as const;
    await expect(runProcess(cmd, [...args], AbortSignal.timeout(100))).rejects.toThrow(/stopped/);
    expect(Date.now() - started).toBeLessThan(5000);
  });
  it("kills before pg-boss expires the job, with one retry", () => {
    expect(HLS_ENCODE_TIMEOUT_MS).toBe(90 * 60_000);
    expect(HLS_JOB_OPTIONS).toMatchObject({ retryLimit: 1, expireInSeconds: 7200 });
    expect(HLS_ENCODE_TIMEOUT_MS).toBeLessThan(HLS_JOB_OPTIONS.expireInSeconds * 1000);
  });
});
