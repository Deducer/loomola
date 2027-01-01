export type Cut = { start: number; end: number };
export type TrimTarget = keyof Cut | "playhead";

export function formatTrimTime(seconds: number) {
  const total = Math.round(Math.max(seconds, 0) * 100);
  const padded = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(total / 360000);
  const minutes = Math.floor(total / 6000) % 60;
  const prefix = hours ? `${hours}:${padded(minutes)}` : String(minutes);
  return `${prefix}:${padded(Math.floor(total / 100) % 60)}.${padded(total % 100)}`;
}

export function trimBounds(target: TrimTarget, cut: Cut, duration: number, frame: number) {
  if (target === "start") return [0, Math.max(0, cut.end - frame)];
  if (target === "end") return [Math.min(duration, cut.start + frame), duration];
  return [cut.start, cut.end];
}

export function trimPosition(
  target: TrimTarget, requested: number, cut: Cut, duration: number, frame: number
) {
  const [min, max] = trimBounds(target, cut, duration, frame);
  return Math.min(max, Math.max(min, requested));
}

// The preview endpoint serves one sprite with a uniform grid of timed crops.
export function spriteCrops(vtt: string) {
  return Array.from(vtt.matchAll(/^(.+)#xywh=(\d+),(\d+),(\d+),(\d+)\r?$/gm),
    ([, url, x, y, w, h]) => ({ url, x: +x, y: +y, w: +w, h: +h }));
}
