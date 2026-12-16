import { z } from "zod";

const key = z.string().regex(/^[A-Z0-9_]+$/);
const config = z.object({
  name: z.string().min(1),
  browse: z.string().url().regex(/^https:\/\/.+\/$/),
  since: z.string().datetime(),
  projects: z.array(key),
  folders: z.record(z.string(), key),
  excluded: z.array(z.string()),
  days: z.number().positive(),
  minutes: z.number().positive(),
});
export type Routing = z.infer<typeof config>;
export function routing(): Routing | null {
  const raw = process.env.ACTION_HANDOFF;
  if (!raw) return null;
  try {
    return config.parse(JSON.parse(raw));
  } catch {
    console.error("Invalid ACTION_HANDOFF configuration");
    return null;
  }
}

export const NOTE_ONLY = "Note only";
type Row = { state: string; project: string | null; externalRef: string | null };
export function handoff(cfg: Routing | null, created: Date, folder: string | null,
  finalized: Date | null, items: Row[], now = Date.now()) {
  if (!cfg || !items.length || created.getTime() < Date.parse(cfg.since)) return null;
  const { name, minutes } = cfg;
  const rows = items.filter(r => r.state === "approved");
  const linked = rows.filter(r => r.externalRef && r.externalRef !== NOTE_ONLY).length;
  const pending = rows.filter(r => !r.externalRef);
  const status = (message: string, state: "review" | "waiting" | "blocked" | "complete") =>
    ({ message, state });
  const counts = [linked && `${linked} in ${name}`, rows.length - pending.length - linked > 0 &&
    `${rows.length - pending.length - linked} note only`].filter(Boolean).join(" · ");
  if (items.some(r => r.externalRef) && !finalized)
    return status(`Reopened · Changes here won’t update ${name}.`, "review");
  if (finalized && !pending.length) return rows.length ? status(counts, "complete") : null;
  if (folder && cfg.excluded.includes(folder)) return status(`Separate workflow · No automatic ${name} sync`, "review");
  if (now - created.getTime() > cfg.days * 86400000)
    return status(`Outside the ${cfg.days}-day ${name} sync window`, "blocked");
  const targets = (rows.length ? pending : items).map(r => {
    const override = r.project?.trim().toUpperCase();
    return override && cfg.projects.includes(override) ? override :
      folder && Object.hasOwn(cfg.folders, folder) ? cfg.folders[folder] : null;
  });
  if (targets.includes(null)) return status(`${name} · Choose a linked project folder`, "blocked");
  const route = `${name} → ${[...new Set(targets)].join(", ")}`;
  if (!finalized) return status(`${route} · Finalize to queue your accepted work`, "review");
  const overdue = now - finalized.getTime() > (minutes + 10) * 60000;
  return status([counts, route, overdue ? `${pending.length} unconfirmed · Check sync` :
    `${pending.length} awaiting confirmation · Checks every ${minutes} min`].filter(Boolean).join(" · "),
    overdue ? "blocked" : "waiting");
}
