import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerUploadTools } from "@/app/api/mcp/tools/upload";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { brandProfiles, folders, mediaObjects } from "@/db/schema";
import {
  addRecordingToFolder, createFolder, getFolderOwned, moveRecordingToFolder,
  removeRecordingFromFolder, updateFolder,
} from "@/db/queries/folders";
import { PATCH } from "@/app/api/folders/[id]/route";
import { POST } from "@/app/api/folders/route";

let ownerId: string;
let caller: string;
vi.mock("@/lib/require-auth", () => ({ requireAuth: async () => ({ id: caller }) }));

vi.mock("@/app/api/mcp/tools/owner", () => ({ getMcpOwnerId: async () => ownerId }));
vi.mock("@/lib/r2/multipart", () => ({
  createMultipartUpload: async () => "local-upload",
  presignUploadPart: async () => "https://example.test/part",
  abortMultipartUpload: vi.fn(),
  completeMultipartUpload: vi.fn(),
}));

const videos: string[] = [];
const directories: string[] = [];
const brands: string[] = [];

async function brand() {
  const [row] = await db.insert(brandProfiles).values({
    ownerId, name: randomUUID(), accentColor: "#0077aa",
  }).returning();
  brands.push(row.id);
  return row.id;
}

async function folder(defaultBrandProfileId?: string, user = ownerId) {
  const row = await createFolder({
    ownerId: user, name: randomUUID(), parentId: null, defaultBrandProfileId,
  });
  directories.push(row.id);
  return row.id;
}

async function media(options: {
  type?: "audio" | "video"; clientFacing?: boolean; brandProfileId?: string; folderId?: string;
} = {}) {
  const [row] = await db.insert(mediaObjects).values({
    ownerId, slug: randomUUID(), type: "video", status: "ready", ...options,
  }).returning();
  videos.push(row.id);
  return row.id;
}

async function read(id: string) {
  const [row] = await db.select().from(mediaObjects).where(eq(mediaObjects.id, id));
  return row;
}

function change(id: string, defaultBrandProfileId: string | null) {
  return PATCH(new Request("https://example.test", {
    method: "PATCH", body: JSON.stringify({ defaultBrandProfileId }),
  }), { params: Promise.resolve({ id }) });
}

describe.skipIf(!process.env.DATABASE_URL)("folder default brands", () => {
  beforeAll(async () => {
    const email = process.env.TEST_CREATOR_EMAIL ?? "test-owner@example.com";
    const [user] = await db.execute<{ id: string }>(sql`SELECT id FROM auth.users WHERE email = ${email}`);
    ownerId = user.id;
  });
  beforeEach(() => { caller = ownerId; });
  afterEach(async () => {
    await db.delete(mediaObjects).where(inArray(mediaObjects.id, videos.splice(0)));
    await db.delete(folders).where(inArray(folders.id, directories.splice(0)));
    await db.delete(brandProfiles).where(inArray(brandProfiles.id, brands.splice(0)));
  });

  it("clears the default on brand deletion and leaves the folder usable", async () => {
    const id = await brand();
    const folderId = await folder(id);
    await db.delete(brandProfiles).where(eq(brandProfiles.id, id));
    expect((await getFolderOwned(folderId, ownerId))?.defaultBrandProfileId).toBeNull();
    const recordingId = await media({ folderId });
    expect((await read(recordingId)).brandProfileId).toBeNull();
  });

  it("brands only the unbranded video on a desktop move, preserving both sharing choices", async () => {
    const [first, second] = [await brand(), await brand()];
    const folderId = await folder(first);
    const plain = await media();
    const branded = await media({ brandProfileId: second, clientFacing: true });
    for (const recordingId of [plain, branded]) {
      await moveRecordingToFolder({ ownerId, recordingId, folderId });
    }
    expect(await read(plain)).toMatchObject({ brandProfileId: first, clientFacing: false });
    expect(await read(branded)).toMatchObject({ brandProfileId: second, clientFacing: true });
  });

  it("keeps the first assigned brand across additional memberships and removal", async () => {
    const first = await brand();
    const a = await folder(first);
    const b = await folder(await brand());
    const recordingId = await media();
    const args = { recordingId, ownerId };
    await addRecordingToFolder({ ...args, folderId: a });
    await addRecordingToFolder({ ...args, folderId: b });
    await removeRecordingFromFolder({ ...args, folderId: a });
    expect((await read(recordingId)).brandProfileId).toBe(first);
    await moveRecordingToFolder({ ...args, folderId: null });
    expect((await read(recordingId)).brandProfileId).toBe(first);
  });

  it("supports legacy inserts and updates without applying a default to notes", async () => {
    const id = await brand();
    const folderId = await folder(id);
    expect((await read(await media({ folderId }))).brandProfileId).toBe(id);
    const video = await media();
    await db.update(mediaObjects).set({ folderId }).where(eq(mediaObjects.id, video));
    expect((await read(video)).brandProfileId).toBe(id);
    const note = await media({ type: "audio" });
    await moveRecordingToFolder({ recordingId: note, ownerId, folderId });
    expect((await read(note)).brandProfileId).toBeNull();
  });

  it("does not backfill on setting a default, retrying, or promoting a membership", async () => {
    const folderId = await folder();
    const recordingId = await media();
    const args = { ownerId, recordingId, folderId };
    await addRecordingToFolder(args);
    expect((await change(folderId, await brand())).status).toBe(200);
    await addRecordingToFolder(args);
    await moveRecordingToFolder(args);
    await moveRecordingToFolder(args);
    expect((await read(recordingId)).brandProfileId).toBeNull();
    expect((await change(folderId, null)).status).toBe(200);
    expect((await getFolderOwned(folderId, ownerId))?.defaultBrandProfileId).toBeNull();
  });

  it("applies the folder default on upload unless a brand is supplied", async () => {
    const first = await brand();
    const second = await brand();
    const folderId = await folder(first);
    const server = new McpServer({ name: "test", version: "1" });
    registerUploadTools(server);
    const client = new Client({ name: "test", version: "1" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    await client.connect(a);
    try {
      for (const explicit of [undefined, second]) {
        const result = await client.callTool({
          name: "loomola_upload_begin",
          arguments: { filename: "sample.mp4", sizeBytes: 1000, folderId, brand: explicit },
        });
        const body = JSON.parse((result.content as { text: string }[])[0].text);
        expect(result.isError).toBeFalsy();
        videos.push(body.recordingId);
        expect(body.brand.id).toBe(explicit ?? first);
        expect(await read(body.recordingId)).toMatchObject({ folderId, brandProfileId: explicit ?? first });
      }
    } finally {
      await client.close();
    }
  });

  it("requires the same owner for caller, folder and brand on create and update", async () => {
    const id = await brand();
    const email = process.env.TEST_OTHER_EMAIL ?? "other@example.com";
    const [other] = await db.execute<{ id: string }>(sql`SELECT id FROM auth.users WHERE email = ${email}`);
    if (!other || other.id === ownerId) throw new Error("Seed a second test user via TEST_OTHER_EMAIL");
    const foreign = other.id;
    const folderId = await folder(undefined, foreign);
    expect((await change(folderId, id)).status).toBe(404);
    caller = foreign;
    expect((await change(folderId, id)).status).toBe(404);
    expect((await POST(new Request("https://example.test", {
      method: "POST", body: JSON.stringify({ name: randomUUID(), defaultBrandProfileId: id }),
    }))).status).toBe(404);
    await expect(updateFolder({ id: folderId, ownerId: foreign, defaultBrandProfileId: id })).rejects.toThrow();
    expect((await getFolderOwned(folderId, foreign))?.defaultBrandProfileId).toBeNull();
  });
});
