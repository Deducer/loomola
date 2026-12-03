import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";

const s = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  published: new Set<string>(),
  wheres: [] as unknown[],
  running: 0,
  maxRunning: 0,
  jobs: [] as Array<{ mediaObjectId: string; compositeKey: string }>,
  failOn: null as string | null,
  publishes: true,
  lastId: "",
}));

vi.mock("@/db", () => ({
  db: {
    select: () => ({
      from: () => ({
        where: (w: unknown) => {
          s.wheres.push(w);
          return {
            orderBy: async () => s.rows,
            limit: async () => [{ hls: s.published.has(s.lastId) ? {} : null }],
          };
        },
      }),
    }),
  },
}));
vi.mock("@/lib/queue/jobs/hls-renditions", () => ({
  runHlsRenditionsJob: vi.fn(async (d: { mediaObjectId: string; compositeKey: string }) => {
    s.maxRunning = Math.max(s.maxRunning, ++s.running);
    await new Promise((r) => setTimeout(r, 1));
    s.running--;
    s.jobs.push(d);
    s.lastId = d.mediaObjectId;
    if (s.failOn === d.mediaObjectId) throw new Error("encode failed");
    if (s.publishes) s.published.add(d.mediaObjectId);
  }),
}));

import { backfill, parseArgs } from "../../scripts/backfill-hls";

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  slug: `slug-${id}`,
  r2CompositeKey: `${id}/composite.mp4`,
  playbackMp4Key: `${id}/playback.mp4`,
  ...o,
});
let lines: string[];

beforeEach(() => {
  vi.stubEnv("ENABLE_HLS", "true");
  vi.stubEnv("HLS_ONLY_IDS", "");
  Object.assign(s, { rows: [row("a"), row("b"), row("c")], published: new Set(), wheres: [], running: 0, maxRunning: 0, jobs: [], failOn: null, publishes: true, lastId: "" });
  lines = [];
  vi.spyOn(console, "log").mockImplementation((m) => void lines.push(String(m)));
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const dry = { execute: false, id: null, limit: null };
const run = { execute: true, id: null, limit: null };

describe("backfill-hls arguments", () => {
  it("defaults to a dry run", () => expect(parseArgs([])).toEqual(dry));
  it("reads --execute, --id and --limit", () =>
    expect(parseArgs(["--execute", "--id", "x", "--limit", "3"])).toEqual({ execute: true, id: "x", limit: 3 }));
  it.each([["--limit", "0"], ["--limit", "two"], ["--limit"], ["--id"], ["--id", "--execute"], ["--exceute"]])(
    "refuses %s %s",
    (...argv) => expect(() => parseArgs(argv)).toThrow()
  );
});

describe("backfill-hls", () => {
  it("encodes nothing in a dry run", async () => {
    expect(await backfill(dry)).toBe(0);
    expect(s.jobs).toEqual([]);
    expect(lines.filter((l) => l.includes("would encode"))).toHaveLength(3);
  });

  it("selects undeleted videos without renditions, and --id narrows it", async () => {
    await backfill({ ...dry, id: "3f0a7f4e-0000-4000-8000-000000000001" });
    const { sql, params } = new PgDialect().sqlToQuery(s.wheres[0] as SQL);
    expect(sql).toContain('"deleted_at" is null');
    expect(sql).toContain('"hls" is null');
    expect(sql).toMatch(/"type" = \$\d/);
    expect(params).toEqual(expect.arrayContaining(["video", "3f0a7f4e-0000-4000-8000-000000000001"]));
  });

  it("leaves out a playback file that isn't the current composite's", async () => {
    s.rows = [row("a"), row("b", { r2CompositeKey: "b/edits/composite-9.mp4" }), row("c", { playbackMp4Key: null })];
    await backfill(run);
    expect(s.jobs).toEqual([{ mediaObjectId: "a", compositeKey: "a/composite.mp4" }]);
  });

  it("runs the job one video at a time, up to the limit", async () => {
    await backfill({ ...run, limit: 2 });
    expect(s.jobs.map((j) => j.mediaObjectId)).toEqual(["a", "b"]);
    expect(s.maxRunning).toBe(1);
  });

  it("never overrides the flag", async () => {
    vi.stubEnv("ENABLE_HLS", "");
    vi.stubEnv("HLS_ONLY_IDS", "b");
    await backfill({ ...run, limit: 1 });
    expect(s.jobs.map((j) => j.mediaObjectId)).toEqual(["b"]);
    expect(lines.filter((l) => l.includes("flag off"))).toHaveLength(3); // a, c and the total
  });

  it("goes on after a failure and reports it", async () => {
    s.failOn = "a";
    expect(await backfill(run)).toBe(1);
    expect(s.jobs).toHaveLength(3);
    expect(lines.at(-1)).toContain("2 published, 0 not published, 1 failed");
  });

  it("does not call a quiet skip published", async () => {
    s.publishes = false;
    await backfill(run);
    expect(lines.at(-1)).toContain("0 published, 3 not published");
  });

  it("stops when interrupted", async () => {
    await backfill(run, AbortSignal.abort());
    expect(s.jobs).toEqual([]);
  });
});
