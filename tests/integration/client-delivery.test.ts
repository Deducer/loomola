import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { deliveries, mediaObjects } from "@/db/schema";
import {
  GET as list,
  POST as create,
  PATCH as change,
} from "@/app/api/recordings/[id]/deliveries/route";
import { GET as read, POST as act } from "@/app/api/v/d/[key]/[action]/route";
import { access, cookieName } from "@/lib/delivery/access";
import { runDelivery } from "@/lib/delivery/job";

const mock = vi.hoisted(() => ({
  email: vi.fn(),
  session: new Map<string, string>(),
  user: "",
  files: vi.fn(),
  queue: vi.fn(async () => "queued"),
}));
vi.mock("@/lib/require-auth", () => ({
  requireAuth: async () => ({ id: mock.user }),
  getOptionalAuthUser: async () => (mock.user ? { id: mock.user } : null),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => ({ value: mock.session.get(name) }),
  }),
}));
vi.mock("@/lib/mail/mailgun", () => ({
  sendEmail: mock.email,
  isEmailConfigured: () => true,
}));
vi.mock("@/lib/queue/boss", () => ({
  getBoss: async () => ({ send: mock.queue }),
}));
vi.mock("@/lib/r2/presigned-get", () => ({
  presignGet: async (key: string) => "https://example.invalid/" + key,
}));
vi.mock("@/lib/r2/upload-bytes", () => ({ uploadFile: mock.files }));
vi.mock("@/lib/delivery/render", () => ({
  renderCut: async () => ({ duration: 4, checks: [] }),
}));
vi.mock("@/db/queries/user-preferences", () => ({
  getUserPreferences: async () => ({ notifyComments: false }),
}));

const url = process.env.DELIVERY_TEST_URL;
describe.skipIf(!url)("private copies on isolated Postgres", () => {
  const id = randomUUID(),
    slug = randomUUID(),
    ctx = { params: Promise.resolve({ id }) };
  let owner: string;
  const base = {
    cut: { start: 2, end: 4 },
    start: 1,
    end: 5,
    preset: "update",
    title: "New title",
    intro: "",
    button: null,
    generateText: false,
    days: 14,
    recipient: "reader@example.test",
    feedback: true,
  };
  const req = (body: unknown = {}) =>
    new Request("http://localhost", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const route = (key: string, action: string) => ({
    params: Promise.resolve({ key, action }),
  });
  beforeAll(async () => {
    vi.stubEnv("DATABASE_URL", url!);
    vi.stubEnv("VIEW_UNLOCK_SECRET", randomBytes(32).toString("hex"));
    vi.stubEnv("VISITOR_HASH_SALT", randomUUID());
    const [user] = await db.execute<{ id: string }>(
      sql`SELECT id FROM auth.users LIMIT 1`,
    );
    mock.user = owner = user.id;
    await db.insert(mediaObjects).values({
      id,
      slug,
      ownerId: owner,
      type: "video",
      status: "ready",
      title: "Original",
      r2CompositeKey: slug + "/original.mp4",
      durationSeconds: "10",
      trimStartSec: "1",
      trimEndSec: "5",
      clientFacing: true,
    });
  });
  afterAll(async () => {
    await db.delete(mediaObjects).where(eq(mediaObjects.id, id));
    vi.unstubAllEnvs();
  });
  async function draft(
    input: Omit<typeof base, "recipient"> & { recipient: string | null } = base,
  ) {
    mock.user = owner;
    const result = await create(req(input), ctx);
    expect(result.status).toBe(202);
    const { id: key } = await result.json();
    await runDelivery(key);
    expect((await access(key))?.copy.state).toBe("draft");
    return key as string;
  }
  it("isolates owners, rejects stale trims and leaves the original link intact", async () => {
    mock.user = randomUUID();
    expect((await create(req(base), ctx)).status).toBe(404);
    expect((await list(req(), ctx)).status).toBe(404);
    mock.user = owner;
    expect((await create(req({ ...base, end: 6 }), ctx)).status).toBe(409);
    const key = await draft();
    expect((await access(key))?.copy.settings).toMatchObject({
      start: 2,
      end: 4,
    });
    expect(mock.files.mock.calls[0][0]).toBe(
      slug + "/deliveries/" + key + "/view.mp4",
    );
    expect((await list(req(), ctx)).status).toBe(200);
    mock.user = randomUUID();
    expect(await access(key)).toBeNull();
    expect(
      (await change(req({ id: key, action: "publish" }), ctx)).status,
    ).toBe(404);
    const [original] = await db
      .select()
      .from(mediaObjects)
      .where(eq(mediaObjects.id, id));
    expect(original).toMatchObject({
      slug,
      title: "Original",
      clientFacing: true,
      trimStartSec: "1",
      trimEndSec: "5",
      r2CompositeKey: slug + "/original.mp4",
    });
  });
  it("gates media, verifies once, threads both ways and blocks a revoked session", async () => {
    const key = await draft();
    const publish = () => change(req({ id: key, action: "publish" }), ctx);
    expect((await publish()).status).toBe(200);
    mock.user = "";
    const post = (action: string, data: unknown) =>
      act(req(data), route(key, action));
    const readPart = (action: string) => read(req(), route(key, action));
    for (const part of ["movie", "poster", "comments"])
      expect((await readPart(part)).status).toBe(404);
    await post("request", { email: "wrong@example.test" });
    expect(mock.email).not.toHaveBeenCalled();
    const { challenge } = await (
      await post("request", { email: base.recipient })
    ).json();
    const code = mock.email.mock.calls[0][0].text.match(/\d{6}/)[0];
    expect((await post("verify", { challenge, code: "000000" })).status).toBe(
      403,
    );
    const verified = await post("verify", { challenge, code });
    expect(verified.status).toBe(200);
    expect((await post("verify", { challenge, code })).status).toBe(403);
    mock.session.set(
      cookieName(key),
      verified.headers.get("set-cookie")!.split(";")[0].split("=")[1],
    );
    expect((await access(key))?.allowed).toBe(true);
    const root = { atSec: 2, parentId: null, body: "What changed?" };
    const [message] = await (await post("comments", root)).json();
    expect(message).toMatchObject({ ...root, fromOwner: false });
    expect(
      (await post("comments", { ...root, parentId: randomUUID() })).status,
    ).toBe(400);
    mock.user = owner;
    const thread = await (
      await post("comments", {
        body: "The order",
        parentId: message.id,
        atSec: 0,
      })
    ).json();
    expect(thread[1]).toMatchObject({
      atSec: 2,
      fromOwner: true,
      parentId: message.id,
    });
    expect(JSON.stringify(thread)).not.toContain(base.recipient);
    await change(req({ id: key, action: "revoke" }), ctx);
    expect((await publish()).status).toBe(409);
    mock.user = "";
    expect(await access(key)).toBeNull();
    expect((await post("comments", root)).status).toBe(404);
  });
  it("turns off discussion on open links and honors expiry and trash", async () => {
    const key = await draft({ ...base, recipient: null, feedback: false });
    await change(req({ id: key, action: "publish" }), ctx);
    mock.user = "";
    expect((await access(key))?.allowed).toBe(true);
    expect((await read(req(), route(key, "comments"))).status).toBe(404);
    await db
      .update(deliveries)
      .set({ expiresAt: new Date(0) })
      .where(eq(deliveries.id, key));
    expect(await access(key)).toBeNull();
    const other = await draft();
    await db
      .update(mediaObjects)
      .set({ deletedAt: new Date() })
      .where(eq(mediaObjects.id, id));
    expect(await access(other)).toBeNull();
  });
});
