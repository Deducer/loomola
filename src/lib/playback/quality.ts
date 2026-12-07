/** Quality menu values (Plyr's are numbers): 0 = Auto, 9999 = the source file. */
export const AUTO = 0;
export const ORIGINAL = 9999;

/**
 * Menu entries, largest first. Native HLS (Safari without MSE) picks its own
 * rendition, so only Auto and Original make sense there.
 */
export function qualityOptions(o: {
  names: string[];
  original: boolean;
  native: boolean;
}): number[] {
  const rungs = o.native ? [] : o.names.map(Number).sort((a, b) => b - a);
  return [...(o.original ? [ORIGINAL] : []), ...rungs, AUTO];
}
