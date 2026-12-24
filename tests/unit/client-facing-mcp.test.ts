import { beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const s = vi.hoisted(() => ({
  inserted: [] as Array<Record<string, unknown>>,
  base: null as Record<string, unknown> | null,
  updated: [] as unknown[],
}));

vi.mock("@/db", () => ({
  db: {
    insert: () => ({
      values: (v: Record<string, unknown>) => {
        s.inserted.push(v);
        return { returning: async () => [{ id: "new-1" }] };
      },
    }),
    update: () => ({ set: () => ({ where: async () => [] }) }),
  },
}));
vi.mock("@/app/api/mcp/tools/owner", () => ({ getMcpOwnerId: async () => "owner-1" }));
vi.mock("@/app/api/mcp/tools/lookup", async (original) => ({
  ...(await original<typeof import("@/app/api/mcp/tools/lookup")>()),
  findOwnedMedia: async () => s.base,
}));
vi.mock("@/db/queries/recordings", async (original) => ({
  ...(await original<typeof import("@/db/queries/recordings")>()),
  updateRecordingClientFacing: async (p: unknown) => {
    s.updated.push(p);
    return s.base?.type === "video";
  },
}));
vi.mock("@/db/queries/versions", async (original) => ({
  ...(await original<typeof import("@/db/queries/versions")>()),
  addToStack: async () => ({ ok: true, groupId: "base-1", number: 2 }),
}));
vi.mock("@/lib/r2/multipart", () => ({
  createMultipartUpload: async () => "upload-1",
  presignUploadPart: async () => "https://signed.example/part",
  abortMultipartUpload: vi.fn(),
  completeMultipartUpload: vi.fn(),
}));

import { createLoomolaMcpServer } from "@/app/api/mcp/server";

async function call(name: string, args: Record<string, unknown>) {
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createLoomolaMcpServer().connect(b);
  await client.connect(a);
  const result = await client.callTool({ name, arguments: args });
  await client.close();
  return {
    isError: Boolean(result.isError),
    body: JSON.parse((result.content as Array<{ text: string }>)[0].text) as Record<string, unknown>,
  };
}

const video = (clientFacing: boolean) => ({
  id: "base-1",
  slug: "base",
  type: "video",
  title: "Walkthrough",
  brandProfileId: null,
  folderId: null,
  clientFacing,
});
const file = { filename: "a.mp4", sizeBytes: 1000 };

beforeEach(() => {
  s.inserted = [];
  s.updated = [];
  s.base = null;
});

describe("loomola_upload_begin clientFacing", () => {
  it.each([
    ["off by default", {}, null, false],
    ["on when asked", { clientFacing: true }, null, true],
    ["inherited by a new version", { versionOf: "base" }, true, true],
    ["off for a new version of an ordinary recording", { versionOf: "base" }, false, false],
    ["overridden for a new version", { versionOf: "base", clientFacing: false }, true, false],
  ])("is %s", async (_name, args, baseFlag, expected) => {
    s.base = baseFlag === null ? null : video(baseFlag);
    const { body } = await call("loomola_upload_begin", { ...file, ...args });
    expect(s.inserted[0].clientFacing).toBe(expected);
    expect(body.clientFacing).toBe(expected);
  });
});

describe("loomola_set_client_facing", () => {
  it("sets it and says what it is now", async () => {
    s.base = video(false);
    const { body } = await call("loomola_set_client_facing", { recording: "base", clientFacing: true });
    expect(body).toMatchObject({ ok: true, recordingId: "base-1", slug: "base", clientFacing: true });
    expect(s.updated).toEqual([{ id: "base-1", ownerId: "owner-1", clientFacing: true }]);
  });

  it("refuses an unknown recording and an audio note", async () => {
    const args = { recording: "nope", clientFacing: true };
    expect((await call("loomola_set_client_facing", args)).isError).toBe(true);
    s.base = { ...video(false), type: "audio" };
    expect((await call("loomola_set_client_facing", args)).isError).toBe(true);
  });
});
