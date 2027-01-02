// Half-open media-time intervals. A seek never contributes the skipped gap.
export type Span = [number, number];
export function merge(ranges: Span[], start = 0, end = Infinity) {
  const result: Span[] = [];
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    const left = Math.max(start, a),
      right = Math.min(end, b);
    if (!(right > left)) continue;
    const last = result.at(-1);
    if (last && last[1] >= left) last[1] = Math.max(last[1], right);
    else result.push([left, right]);
  }
  return result;
}
export const lengthOf = (spans: Span[]) =>
  spans.reduce((n, [a, b]) => n + b - a, 0);
export function complete(spans: Span[], duration: number, end: number) {
  return (
    duration > 0 &&
    lengthOf(spans) >= duration * 0.95 &&
    (spans.at(-1)?.[1] ?? 0) >= end - Math.min(1, duration * 0.02)
  );
}
export type ActivityRow = {
  title: string;
  deliveryId: string | null;
  recipient: string | null;
  available: boolean;
  visits: {
    when: string;
    position: number;
    elapsed: number;
    clicks: number;
    played: boolean;
  }[];
  start: number;
  end: number;
  coverage: Span[];
  seconds: number;
  completed: boolean;
};
