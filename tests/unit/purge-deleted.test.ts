import { afterEach, describe, expect, it, vi } from "vitest";

const r2 = vi.hoisted(() => ({ prefixes: [] as string[] }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: async () => [] }) }),
    delete: () => ({ where: async () => {} }),
  },
}));
vi.mock("@/lib/r2/client", () => ({
  r2BucketName: () => "test",
  getR2Client: () => ({
    send: async (c: { input: { Prefix?: string } }) => {
      r2.prefixes.push(c.input.Prefix ?? "");
      return {};
    },
  }),
}));


import { purgeMediaObject, trashRetentionDays } from "@/lib/queue/jobs/purge-deleted";
import { deleteObjectsByPrefix } from "@/lib/r2/delete-objects";

afterEach(() => {
  delete process.env.TRASH_RETENTION_DAYS;
});

describe("trashRetentionDays", () => {
  it("defaults to 30", () => {
    expect(trashRetentionDays()).toBe(30);
  });

  it("honors TRASH_RETENTION_DAYS", () => {
    process.env.TRASH_RETENTION_DAYS = "7";
    expect(trashRetentionDays()).toBe(7);
  });

  it("falls back to 30 on garbage / non-positive values", () => {
    process.env.TRASH_RETENTION_DAYS = "soon";
    expect(trashRetentionDays()).toBe(30);
    process.env.TRASH_RETENTION_DAYS = "0";
    expect(trashRetentionDays()).toBe(30);
    process.env.TRASH_RETENTION_DAYS = "-5";
    expect(trashRetentionDays()).toBe(30);
  });
});

describe("deleteObjectsByPrefix", () => {
  it("refuses prefixes that could enumerate the whole bucket", async () => {
    // Guard runs before any client/credential setup, so no mocking needed.
    await expect(deleteObjectsByPrefix("")).rejects.toThrow(/unsafe prefix/);
    await expect(deleteObjectsByPrefix("/")).rejects.toThrow(/unsafe prefix/);
    await expect(deleteObjectsByPrefix("slug-no-slash")).rejects.toThrow(
      /unsafe prefix/
    );
  });
});

describe("purgeMediaObject", () => {
  it("reclaims the whole slug prefix, which holds every HLS rendition", async () => {
    await purgeMediaObject({ id: "m1", slug: "slug1" });
    expect(r2.prefixes).toEqual(["slug1/"]);
    for (const key of ["slug1/hls/ab-cd/720.mp4", "slug1/edits/hls/ab-cd/720.m3u8"]) {
      expect(key.startsWith(r2.prefixes[0])).toBe(true);
    }
  });
});
