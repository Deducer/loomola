import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({
  rows: [] as unknown[][],
  updates: [] as Array<{ set: Record<string, unknown>; where: unknown }>,
}));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => s.rows.shift() ?? [] }) }) }),
    update: () => ({
      set: (set: Record<string, unknown>) => ({
        where: async (where: unknown) => {
          s.updates.push({ set, where });
        },
      }),
    }),
  },
}));
vi.mock("@/db/queries/action-item-rows", () => ({ syncGeneratedActionItems: async () => {} }));

import { flipToReadyIfComplete } from "@/db/queries/ai-outputs";

const AI = { titleSuggested: "T", summary: "S", chapters: [], actionItems: [] };
const VIDEO = { type: "video", thumb: "a/thumbnail.jpg", playback: "a/playback.mp4" };
const where = (i = 0) => new PgDialect().sqlToQuery(s.updates[i].where as SQL);

beforeEach(() => {
  s.rows = [];
  s.updates = [];
});

describe("flipToReadyIfComplete", () => {
  it("marks a video ready once the AI outputs, thumbnail and playback.mp4 all exist", async () => {
    s.rows = [[AI], [VIDEO]];
    await flipToReadyIfComplete("m1");
    expect(s.updates).toHaveLength(1);
    expect(s.updates[0].set).toMatchObject({ status: "ready", failureReason: null });
    expect(where().params).toEqual(["m1"]);
  });

  it("leaves a video where it is while playback.mp4 is missing", async () => {
    // Ready is what lets a visitor be served the raw composite.
    s.rows = [[AI], [{ ...VIDEO, playback: null }]];
    await flipToReadyIfComplete("m1");
    expect(s.updates.map((u) => u.set)).toEqual([{ failureReason: null }]);
  });

  it("clears a stale AI failure message while it waits, but never on a failed recording", async () => {
    // The AI jobs record a reason on each failed attempt and count on the
    // flip to clear it. Left in place, the watchdog would report it as why
    // the playable copy never arrived.
    s.rows = [[AI], [{ ...VIDEO, playback: null }]];
    await flipToReadyIfComplete("m1");
    expect(where().sql).toMatch(/"id" = \$1 and .*"status" <> \$2/);
    expect(where().params).toEqual(["m1", "failed"]);
  });

  it("changes nothing while the AI outputs or the thumbnail are missing", async () => {
    s.rows = [[{ ...AI, chapters: null }], [VIDEO]];
    await flipToReadyIfComplete("m1");
    s.rows = [[{ ...AI, titleSuggested: null }], [{ ...VIDEO, playback: null }]];
    await flipToReadyIfComplete("m1");
    s.rows = [[]];
    await flipToReadyIfComplete("m1");
    expect(s.updates).toEqual([]);
    s.rows = [[AI], [{ ...VIDEO, thumb: null }]];
    await flipToReadyIfComplete("m1");
    expect(s.updates.map((u) => u.set)).toEqual([{ failureReason: null }]);
  });

  it("flips only from the statuses the caller allows", async () => {
    s.rows = [[AI], [VIDEO]];
    await flipToReadyIfComplete("m1", { from: ["processing", "failed"] });
    expect(s.updates[0].set).toMatchObject({ status: "ready" });
    expect(where().sql).toMatch(/"id" = \$1 and .*"status" in \(\$2, \$3\)/);
    expect(where().params).toEqual(["m1", "processing", "failed"]);
  });

  it("leaves a recording an append holds, when told the append queue's name", async () => {
    // The append's lock is 'processing' with every output still in place.
    s.rows = [[AI], [VIDEO]];
    await flipToReadyIfComplete("m1", { from: ["processing", "failed"], appendJob: "append_clip" });
    const q = where();
    expect(q.sql).toMatch(/not exists \(select 1 from pgboss\.job a where a\.name = \$4/);
    // Qualified: pgboss.job has an id column of its own.
    expect(q.sql).toMatch(/a\.data->>'targetId' = "media_objects"\.id::text/);
    expect(q.params).toEqual(["m1", "processing", "failed", "append_clip"]);
  });

  it("asks nothing about playback of an audio note", async () => {
    s.rows = [[AI], [{ type: "audio", thumb: "a/t.jpg", playback: null }]];
    await flipToReadyIfComplete("m1");
    expect(s.updates[0].set).toMatchObject({ status: "ready" });
  });
});
