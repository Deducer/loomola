import { afterAll, beforeAll, describe, it, expect, vi } from "vitest";
import { randomUUID, randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { searchRecordings } from "@/db/queries/search";
import { deliveries, mediaObjects } from "@/db/schema";
import {
  GET as list,
  POST as create,
  PATCH as change,
} from "@/app/api/recordings/[id]/deliveries/route";
import { GET as read, POST as act } from "@/app/api/v/d/[key]/[action]/route";
import { access, cookieName } from "@/lib/delivery/access";
import { library } from "@/lib/delivery/library";
import { GET as activity } from "@/app/api/recordings/[id]/activity/route";
import { POST as progress } from "@/app/api/v/[slug]/progress/route";
import { views } from "@/db/schema";
import { runDelivery } from "@/lib/delivery/job";

const mock = vi.hoisted(() => ({
  transcribe: vi.fn(async (_options: unknown) => ({
    results: {
      channels: [{ alternatives: [{ transcript: "Meet Blue Moon!" }] }],
    },
  })),
  summarize: vi.fn(async (_options: unknown) => ({ text: "Summary" })),
  email: vi.fn(),
  alerts: false,
  session: new Map<string, string>(),
  user: "",
  files: vi.fn(),
  queue: vi.fn(async () => "queued"),
}));
vi.mock("@/lib/deepgram/client", () => ({
  getDeepgramClient: () => ({
    listen: { v1: { media: { transcribeUrl: mock.transcribe } } },
  }),
}));
vi.mock("@/lib/ai/with-fallback", () => ({
  generateTextWithFallback: mock.summarize,
}));
vi.mock("@/db/queries/vocabulary", () => ({
  vocabularyFor: async (id: string) => {
    if (id !== mock.user) throw Error("wrong dictionary owner");
    return {
      terms: ["BluMoon", "UnrelatedName"],
      replacements: new Map([["blue moon", "BluMoon"]]),
    };
  },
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
vi.mock("@/lib/delivery/privacy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/delivery/privacy")>()),
  screenCheck: async () => ({ samples: 2, partial: false, findings: [] }),
}));
vi.mock("@/lib/delivery/render", () => ({
  renderCut: async () => ({ duration: 4, checks: [] }),
}));
vi.mock("@/db/queries/user-preferences", () => ({
  getUserPreferences: async () => ({
    notifyComments: false,
    notifyFirstView: mock.alerts,
    notifyCompletion: mock.alerts,
  }),
}));
vi.mock("@/lib/supabase/service", () => ({
  getSupabaseService: () => ({
    auth: {
      admin: {
        getUserById: async () => ({
          data: { user: { email: "owner@example.test" } },
        }),
      },
    },
  }),
}));

const url = process.env.DELIVERY_TEST_URL;
describe.skipIf(!url)("private copies on isolated Postgres", () => {
  const id = randomUUID(),
    slug = randomUUID(),
    ctx = { params: Promise.resolve({ id }) };
  let owner: string;
  const base = {
    library: false,
    cut: { start: 2, end: 4 },
    start: 1,
    end: 5,
    preset: "update",
    title: "New title",
    intro: "",
    button: null,
    generateText: false,
    days: 14,
    recipient: `reader-${randomUUID()}@example.test`,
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
  it("uses the owner dictionary only when fresh client text is requested", async () => {
    await draft();
    expect(mock.transcribe).not.toHaveBeenCalled();
    const key = await draft({ ...base, generateText: true });
    const result = (await access(key))!.copy.result;
    expect(mock.transcribe).toHaveBeenCalledWith(
      expect.objectContaining({
        keywords: ["BluMoon", "UnrelatedName"],
        url: expect.stringContaining("/deliveries/"),
      }),
    );
    expect(result?.transcript).toBe("Meet BluMoon!");
    expect(mock.summarize).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "Meet BluMoon!" }),
    );
    expect(JSON.stringify(result)).not.toContain("UnrelatedName");
  });
  it("isolates owners, rejects stale trims and leaves the original link intact", async () => {
    mock.files.mockClear();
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
    expect(Date.parse(thread[0].createdAt)).toBeGreaterThan(0);
    mock.user = "";
    const reaction = { atSec: 1.25, body: "👍", parentId: null };
    const reacted = await (await post("comments", reaction)).json();
    expect(reacted[2]).toMatchObject({ ...reaction, fromOwner: false });
    expect(JSON.stringify(reacted)).not.toContain(base.recipient);
    mock.user = owner;
    await change(req({ id: key, action: "revoke" }), ctx);
    expect((await publish()).status).toBe(409);
    mock.user = "";
    expect(await access(key)).toBeNull();
    expect((await post("comments", root)).status).toBe(404);
    expect((await post("comments", reaction)).status).toBe(404);
  });
  it("requires explicit review of flagged text before publication", async () => {
    const key = await draft({ ...base, intro: "Contact demo@example.test" });
    const attempt = (reviewed: boolean) =>
      change(req({ id: key, action: "publish", reviewed }), ctx);
    expect((await attempt(false)).status).toBe(409);
    expect((await attempt(true)).status).toBe(200);
  });
  it("tracks replay and clips coverage to the saved interval without double counting retries", async () => {
    const visit = randomUUID();
    const event = {
      id: visit,
      sequence: 2,
      position: 4,
      seconds: 5,
      elapsed: 4,
      clicks: 1,
      ranges: [
        [0, 2],
        [3, 4],
      ],
    };
    const post = (data: unknown) =>
      progress(req(data), { params: Promise.resolve({ slug }) });
    mock.user = owner;
    await post(event);
    expect((await (await activity(req(), ctx)).json()).rows).toHaveLength(0);
    mock.user = "";
    await Promise.all([post(event), post(event)]);
    await post({ ...event, sequence: 1, seconds: 1, elapsed: 1, position: 2 });
    const [v] = await db
      .select()
      .from(views)
      .where(eq(views.mediaObjectId, id));
    expect(Number(v.watchedSeconds)).toBe(4);
    await post({
      ...event,
      id: randomUUID(),
      sequence: 1,
      ranges: [[2, 5]],
      seconds: 3,
      elapsed: 3,
      position: 5,
      clicks: 0,
    });
    mock.user = randomUUID();
    expect((await activity(req(), ctx)).status).toBe(404);
    mock.user = owner;
    const [row] = (await (await activity(req(), ctx)).json()).rows;
    expect(row).toMatchObject({
      recipient: null,
      completed: true,
      coverage: [[1, 5]],
      seconds: 8,
    });
    expect(row.visits).toHaveLength(2);
    expect(row.visits[1]).toMatchObject({ position: 4, elapsed: 4, clicks: 1 });
  });
  it("notifies only the owner once at first play and completion and respects opt-out", async () => {
    const notifications = () =>
      mock.email.mock.calls
        .map(([m]) => m)
        .filter((m) => m.to === "owner@example.test")
        .map((m) => m.subject);
    expect(notifications()).toEqual([]);
    const send = async (alerts: boolean) => {
      const key = await draft({ ...base, recipient: null, feedback: false });
      expect(
        (await change(req({ id: key, action: "publish" }), ctx)).status,
      ).toBe(200);
      mock.user = "";
      mock.alerts = alerts;
      const visit = randomUUID();
      for (const t of [1, 1, 4, 4]) {
        const body = {
          id: visit,
          sequence: t,
          position: t,
          elapsed: t,
          seconds: t,
          clicks: 0,
          ranges: [[0, t]],
        };
        expect((await act(req(body), route(key, "progress"))).status).toBe(204);
      }
    };
    await send(false);
    expect(notifications()).toEqual([]);
    try {
      await send(true);
      await vi.waitFor(() =>
        expect(notifications().sort()).toEqual([
          "A viewer finished “New title”",
          "A viewer started “New title”",
        ]),
      );
    } finally {
      mock.alerts = false;
    }
  });
  it("shares a verified session only across live copies for the same recipient in the same library", async () => {
    const input = { ...base, library: true };
    const first = await draft(input),
      second = await draft(input),
      hidden = await draft(input);
    const other = await draft({
      ...input,
      recipient: "different@example.test",
    });
    const separate = await draft();
    for (const key of [first, second, other, separate])
      expect(
        (await change(req({ id: key, action: "publish" }), ctx)).status,
      ).toBe(200);
    const group = (await access(first))!.copy.libraryId!;
    expect((await access(other))?.copy.libraryId).not.toBe(group);
    expect((await access(separate))?.copy.libraryId).toBeNull();
    const event = {
      id: randomUUID(),
      sequence: 1,
      position: 2,
      seconds: 2,
      elapsed: 2,
      clicks: 0,
      ranges: [[0, 2]],
    };
    const record = () => act(req(event), route(second, "progress"));
    expect((await record()).status).toBe(404);
    mock.user = "";
    expect(await library(group)).toHaveProperty("verify");
    expect((await record()).status).toBe(404);
    const post = (action: string, data: unknown) =>
      act(req(data), route(first, action));
    const { challenge } = await (
      await post("request", { email: input.recipient })
    ).json();
    const code = mock.email.mock.calls.at(-1)![0].text.match(/\d{6}/)[0];
    const res = await post("verify", { code, challenge });
    mock.session.set(
      cookieName(group),
      res.headers.get("set-cookie")!.split(";")[0].split("=")[1],
    );
    const found = await library(group);
    expect(found?.items?.map((item) => item.id).sort()).toEqual(
      [first, second].sort(),
    );
    expect((await access(other))?.allowed).toBe(false);
    expect((await access(separate))?.allowed).toBe(false);
    expect(await access(hidden)).toBeNull();
    expect((await record()).status).toBe(204);
    mock.user = owner;
    const dashboard = async (ownerId: string) =>
      (await searchRecordings({ ownerId, type: "video" })).find(
        (r) => r.id === id,
      );
    const card = await dashboard(owner);
    expect(card?.liveCopies).toBeGreaterThanOrEqual(4);
    expect(card?.clientVisits).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(card)).not.toContain(input.recipient);
    expect(card).not.toHaveProperty("passwordHash");
    expect(await dashboard(randomUUID())).toBeUndefined();
    const rows = (await (await activity(req(), ctx)).json()).rows;
    expect(
      rows.find((r: { deliveryId: string }) => r.deliveryId === second)
        .recipient,
    ).toBe(input.recipient);
    await change(req({ id: first, action: "revoke" }), ctx);
    expect((await dashboard(owner))?.liveCopies).toBe(card!.liveCopies! - 1);
    mock.user = "";
    expect((await access(second))?.allowed).toBe(false);
    expect((await record()).status).toBe(404);
    expect(await access(first)).toBeNull();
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
