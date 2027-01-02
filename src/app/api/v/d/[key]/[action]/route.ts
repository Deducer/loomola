import { recordActivity } from "@/lib/activity/record";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deliveryAccess as tokens,
  deliveryMessages as notes,
} from "@/db/schema";
import {
  access,
  cookieName,
  digest,
  messages,
  proof,
} from "@/lib/delivery/access";
import { presignGet } from "@/lib/r2/presigned-get";
import { checkRateLimit } from "@/lib/rate-limit/check";
import { hashVisitorIp } from "@/lib/viewer/visitor-id";
import { isEmailConfigured, sendEmail } from "@/lib/mail/mailgun";
import { getSupabaseService } from "@/lib/supabase/service";
import { getUserPreferences } from "@/db/queries/user-preferences";

type Params = { params: Promise<{ key: string; action: string }> };
const headers = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
};
function deny(status = 404) {
  return new Response(null, { status, headers });
}
function json(data: unknown) {
  return NextResponse.json(data, { headers });
}

export async function GET(req: Request, ctx: Params) {
  const { key, action } = await ctx.params;
  const a = await access(key);
  if (!a?.allowed || !a.copy.result) return deny();
  const { copy } = a;
  if (action === "comments" && copy.feedback && copy.state === "live")
    return json(await messages(key));
  if (action !== "movie" && action !== "poster") return deny();
  const range = req.headers.get("range");
  if (range && !/^bytes=(?:\d+-\d*|-\d+)$/.test(range)) return deny(416);
  // Proxy instead of redirecting. Never disclose the storage path or a
  // reusable download URL. Every seek checks expiry and revocation again.
  const url = await presignGet(
    action === "movie" ? a.copy.result.key : a.copy.result.poster,
    { expiresIn: 60 },
  );
  const response = await fetch(url, {
    headers: range ? { Range: range } : {},
    cache: "no-store",
    signal: req.signal,
  });
  if (!response.ok) return deny(response.status === 416 ? 416 : 503);
  const out = new Headers(headers);
  out.set("Content-Type", action === "movie" ? "video/mp4" : "image/jpeg");
  for (const name of ["content-length", "content-range", "accept-ranges"]) {
    const value = response.headers.get(name);
    if (value) out.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers: out });
}

async function notifyOwner(owner: string, key: string) {
  if (!(await getUserPreferences(owner)).notifyComments) return;
  const { data } = await getSupabaseService().auth.admin.getUserById(owner);
  if (!data.user?.email) return;
  const url = process.env.NEXT_PUBLIC_APP_URL + "/v/d/" + key;
  await sendEmail({
    to: data.user.email,
    subject: "New feedback on your video",
    text: "Open the conversation at " + url,
    html: '<p><a href="' + url + '">Open the conversation</a></p>',
  });
}

export async function POST(req: Request, ctx: Params) {
  const { key, action } = await ctx.params;
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return deny(415);
  if (!["request", "verify", "comments", "progress"].includes(action))
    return deny();
  const a = await access(key);
  if (action === "progress") {
    if (!a?.allowed || a.isOwner || a.copy.state !== "live" || !a.copy.result)
      return deny();
    return recordActivity(req, await req.json().catch(() => null), {
      title: a.copy.settings.title,
      recordingId: a.copy.recordingId,
      deliveryId: key,
      owner: a.owner,
      verified: !!a.copy.recipient,
      start: 0,
      end: a.copy.result.duration,
    });
  }
  if (!a || a.copy.state !== "live" || !a.copy.recipient || !a.copy.result)
    return deny();
  const input = await req.json().catch(() => null);
  const limited = async (scope: string, k: string, max: number) =>
    !(
      await checkRateLimit({
        scope: "delivery:" + scope,
        key: k,
        max,
        windowSec: 600,
      })
    ).allowed;
  if (await limited(action, hashVisitorIp(req), action === "request" ? 6 : 20))
    return deny(429);
  if (action === "request") {
    const parsed = z
      .object({ email: z.string().trim().email().max(254).toLowerCase() })
      .safeParse(input);
    if (!parsed.success) return deny(400);
    const challenge = randomUUID();
    if (parsed.data.email === a.copy.recipient) {
      if (!isEmailConfigured()) return deny(503);
      if (await limited("mail", digest(a.copy.recipient), 4)) return deny(429);
      const code = String(randomInt(100000, 1000000));
      await db
        .delete(tokens)
        .where(
          and(eq(tokens.deliveryId, key), lt(tokens.expiresAt, new Date())),
        );
      await db.insert(tokens).values({
        id: challenge,
        deliveryId: key,
        proof: proof(key, challenge, code),
        expiresAt: new Date(Date.now() + 600000),
      });
      const text =
        "Your video access code is " +
        code +
        ". It expires in 10 minutes. If you did not request it, ignore this email.";
      try {
        await sendEmail({
          to: a.copy.recipient,
          subject: "Your video access code",
          text,
          html: "<p>" + text + "</p>",
        });
      } catch {
        return deny(503);
      }
    }
    return json({ challenge });
  }
  if (action === "verify") {
    const parsed = z
      .object({ challenge: z.uuid(), code: z.string().regex(/^\d{6}$/) })
      .safeParse(input);
    if (!parsed.success) return deny(400);
    const { challenge, code } = parsed.data;
    const secret = randomBytes(32).toString("hex");
    // Single conditional UPDATE consumes an attempt even on a wrong code.
    const ok = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(tokens)
        .set({ attempts: sql`attempts+1` })
        .where(
          and(
            eq(tokens.deliveryId, key),
            eq(tokens.id, challenge),
            eq(tokens.verified, false),
            lt(tokens.attempts, 5),
            gt(tokens.expiresAt, new Date()),
          ),
        )
        .returning({ proof: tokens.proof });
      if (!row || row.proof !== proof(key, challenge, code)) return false;
      await tx
        .update(tokens)
        .set({
          verified: true,
          proof: digest(secret),
          expiresAt: new Date(Date.now() + 86400000),
        })
        .where(eq(tokens.id, challenge));
      return true;
    });
    if (!ok) return deny(403);
    const res = json({ ok });
    res.cookies.set(cookieName(a.copy.libraryId ?? key), secret, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 86400,
    });
    return res;
  }
  if (!a.allowed || !a.copy.feedback) return deny();
  const parsed = z
    .object({
      atSec: z
        .number()
        .finite()
        .min(0)
        .max(a.copy.result.duration + 0.1),
      body: z.string().trim().min(1).max(2000),
      parentId: z.uuid().nullable(),
    })
    .safeParse(input);
  if (!parsed.success) return deny(400);
  const { parentId, body, atSec } = parsed.data;
  let at = atSec;
  if (parentId) {
    const [root] = await db
      .select({ at: notes.atSec, parent: notes.parentId })
      .from(notes)
      .where(and(eq(notes.id, parentId), eq(notes.deliveryId, key)));
    if (!root || root.parent) return deny(400);
    at = root.at;
  }
  await db.insert(notes).values({
    deliveryId: key,
    body,
    atSec: at,
    fromOwner: a.isOwner,
    parentId,
  });
  if (!a.isOwner)
    void notifyOwner(a.owner, key).catch(() =>
      console.warn("Feedback notification unavailable"),
    );
  return json(await messages(key));
}
