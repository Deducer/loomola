import { z } from "zod";

export const presets = {
  prospect: {
    label: "Prospect demo",
    hint: "Show the benefit and offer a next step.",
    days: 7,
    feedback: false,
    named: false,
  },
  update: {
    label: "Client update",
    hint: "Explain what changed and invite questions.",
    days: 14,
    feedback: true,
    named: true,
  },
  training: {
    label: "Training",
    hint: "Give the team a guide they can revisit.",
    days: 90,
    feedback: true,
    named: true,
  },
} as const;

export const requestSchema = z
  .object({
    preset: z.enum(["prospect", "update", "training"]),
    title: z.string().trim().min(1).max(180),
    intro: z.string().trim().max(1500),
    cut: z
      .object({ start: z.number().nonnegative(), end: z.number().positive() })
      .refine((c) => c.start < c.end)
      .optional(),
    days: z.number().int().min(1).max(90),
    recipient: z.string().trim().email().max(254).toLowerCase().nullable(),
    feedback: z.boolean(),
    library: z.boolean().optional(),
    generateText: z.boolean(),
    button: z
      .object({
        label: z.string().trim().min(1).max(50),
        url: z
          .string()
          .url()
          .max(1500)
          .regex(/^https:\/\//i),
      })
      .nullable(),
    start: z.number().nonnegative().finite(),
    end: z.number().positive().finite(),
  })
  .strict()
  .refine(
    (v) => v.start < v.end && (!!v.recipient || (!v.feedback && !v.library)),
  );

export type DeliverySettings = Omit<
  z.infer<typeof requestSchema>,
  "recipient" | "feedback" | "days" | "cut" | "library"
> & {
  source: string;
  brandId?: string;
  brand: {
    name: string;
    accent: string;
    logo: string | null;
    logoKey: string | null;
    darkKey: string | null;
  } | null;
};
export type Finding = { at: number; detail: string };
export type RenderResult = {
  key: string;
  poster: string;
  duration: number;
  checks: Finding[];
  privacy?: { findings: Finding[]; samples: number; partial: boolean };
  transcript: string;
  summary: string;
};
export type Reply = {
  createdAt: string;
  id: string;
  parentId: string | null;
  body: string;
  atSec: number;
  fromOwner: boolean;
};
export function time(sec: number) {
  const t = Math.max(0, Math.floor(sec));
  return Math.floor(t / 60) + ":" + String(t % 60).padStart(2, "0");
}
export function visible(
  state: string,
  expiresAt: Date,
  owner: boolean,
  now = Date.now(),
) {
  return (
    expiresAt.getTime() > now &&
    (state === "live" || (owner && state === "draft"))
  );
}
