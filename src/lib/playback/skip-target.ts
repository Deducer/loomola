/** Where a skip lands. Stays inside the video and inside the trim; a trim of
 *  null or 0 means none. Forward stops 0.05 s short of the trim end, where the
 *  player's own timeupdate guard parks the playhead. */
export function skipTarget(o: {
  current: number;
  delta: number;
  duration: number;
  trimStart: number | null;
  trimEnd: number | null;
}): number {
  const floor = o.trimStart && o.trimStart > 0 ? o.trimStart : 0;
  let ceiling = Infinity;
  if (Number.isFinite(o.duration) && o.duration > 0) ceiling = o.duration;
  if (o.trimEnd && o.trimEnd > 0) ceiling = Math.min(ceiling, o.trimEnd - 0.05);
  return Math.max(floor, Math.min(o.current + o.delta, ceiling));
}
