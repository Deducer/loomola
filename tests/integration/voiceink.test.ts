import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { POST } from "@/app/api/mcp/voiceink/route";
import { POST as live } from "@/app/api/transcribe/live-token/route";
import { vocabularyFor, importedDictionary } from "@/db/queries/vocabulary";
import {
  createDictionaryTerm,
  deleteDictionaryTerm,
} from "@/db/queries/dictionary-terms";
import { grantDeepgramLiveToken } from "@/lib/deepgram/live-token";

const account = vi.hoisted(() => ({ id: "" }));
vi.mock("@/lib/require-auth", () => ({ requireAuth: async () => account }));
vi.mock("@/lib/deepgram/live-token", () => ({
  grantDeepgramLiveToken: vi.fn(async () => ({
    accessToken: "fixture",
    expiresIn: 30,
  })),
}));

it.skipIf(!process.env.VOICEINK_TEST_URL)(
  "scopes imports and live vocabulary, keeps manual terms and does not write previews",
  async () => {
    const url = process.env.VOICEINK_TEST_URL!;
    expect(["localhost", "127.0.0.1"]).toContain(new URL(url).hostname);
    vi.stubEnv("DATABASE_URL", url);
    const [owner, other] = await db.execute<{ id: string }>(
      sql`insert into auth.users(id) values (${randomUUID()}),(${randomUUID()}) returning id`,
    );
    const token = randomUUID();
    vi.stubEnv("MCP_TOKEN", token);
    vi.stubEnv("MCP_OWNER_ID", owner.id);
    vi.stubEnv("ENABLE_GRANOLA", "true");
    const payload = {
      words: ["BrightCo"],
      corrections: [["Bright Co", "BrightCo"]],
      dryRun: false,
    };
    const send = (data: object, auth: string = token) => {
      const body = JSON.stringify(data);
      return POST(
        new Request("http://localhost/api/mcp/voiceink", {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(body)),
            authorization: "Bearer " + auth,
          },
        }),
      );
    };
    const getLive = () =>
      live(
        new Request("http://localhost/api/transcribe/live-token", {
          method: "POST",
          body: "{}",
        }),
      );
    const manual = await createDictionaryTerm(owner.id, "Example.test");
    try {
      expect((await send(payload, "invalid")).status).toBe(401);
      expect((await send({ ...payload, ownerId: other.id })).status).toBe(400);
      expect(
        await (await send({ ...payload, dryRun: true })).json(),
      ).toMatchObject({ changed: true, dryRun: true });
      expect(await importedDictionary(owner.id)).toBeUndefined();
      expect(await (await send(payload)).json()).toEqual({
        ok: true,
        changed: true,
        dryRun: false,
      });
      expect(await (await send(payload)).json()).toMatchObject({
        changed: false,
      });
      expect((await send({ ...payload, words: [] })).status).toBe(400);
      expect((await vocabularyFor(owner.id)).terms).toContain("BrightCo");
      expect((await vocabularyFor(other.id)).terms).not.toContain("BrightCo");
      account.id = owner.id;
      const result = await getLive();
      expect(result.headers.get("cache-control")).toBe("no-store");
      expect((await result.json()).vocabulary.corrections).toEqual({
        "bright co": "BrightCo",
      });
      account.id = other.id;
      expect(JSON.stringify(await (await getLive()).json())).not.toContain(
        "BrightCo",
      );
      expect(grantDeepgramLiveToken).toHaveBeenCalledTimes(2);
      expect(
        (await send({ ...payload, words: ["Blue"], corrections: [] })).status,
      ).toBe(200);
      expect((await vocabularyFor(owner.id)).terms).toContain(manual.term);
      expect((await vocabularyFor(owner.id)).replacements.size).toBe(0);
    } finally {
      await db.execute(
        sql`delete from voiceink_dictionaries where owner_id=${owner.id}`,
      );
      await deleteDictionaryTerm(manual.id, owner.id);
      await db.execute(
        sql`delete from auth.users where id in (${owner.id},${other.id})`,
      );
      vi.unstubAllEnvs();
    }
  },
);
