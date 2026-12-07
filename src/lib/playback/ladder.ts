import type { HlsRendition } from "./hls-types";

export type LadderRung = {
  name: HlsRendition["name"];
  width: number;
  height: number;
  maxrateK: number;
};

const RUNGS: Array<{ name: HlsRendition["name"]; short: number; maxrateK: number }> = [
  { name: "540", short: 540, maxrateK: 900 },
  { name: "720", short: 720, maxrateK: 1800 },
  { name: "1080", short: 1080, maxrateK: 4000 },
];

const SEGMENT_SECONDS = 4;
/** One AAC frame: the encoder's priming, in samples. */
const AAC_PRIMING_SAMPLES = 1024;

const evenFloor = (n: number) => Math.max(2, Math.floor(n / 2) * 2);

/** Renditions by short side, never larger than the source. A source smaller
 *  than the lowest rung gets one rendition at its own (even) size. */
export function chooseLadder(width: number, height: number): LadderRung[] {
  const maxW = evenFloor(width);
  const maxH = evenFloor(height);
  const short = Math.min(width, height);
  const rungs = RUNGS.filter((r) => r.short <= short);
  if (rungs.length === 0) {
    return [{ name: "540", width: maxW, height: maxH, maxrateK: RUNGS[0].maxrateK }];
  }
  return rungs.map((r) => {
    const scaled = (side: number, max: number) =>
      Math.min(max, Math.max(2, Math.round((side * r.short) / short / 2) * 2));
    return {
      name: r.name,
      width: scaled(width, maxW),
      height: scaled(height, maxH),
      maxrateK: r.maxrateK,
    };
  });
}

/** Lowest H.264 level that fits. x264 would go by the container's nominal rate,
 *  which is 1000 for some variable-rate screen recordings (a level few devices
 *  decode). */
function levelFor(rung: LadderRung, fps: number): string {
  const frame = Math.ceil(rung.width / 16) * Math.ceil(rung.height / 16);
  const levels: Array<[string, number, number]> = [
    ["3.1", 3600, 108_000],
    ["3.2", 5120, 216_000],
    ["4.0", 8192, 245_760],
    ["4.2", 8704, 522_240],
    ["5.1", 36_864, 983_040],
  ];
  return levels.find(([, size, rate]) => frame <= size && frame * fps <= rate)?.[0] ?? "5.2";
}

/**
 * ffmpeg arguments for one rendition: `<outDir>/<name>.m3u8` (always the last
 * argument) plus one `<outDir>/<name>.mp4` addressed by byte range.
 *
 * Comment times must land on the same frame as in playback.mp4, so both tracks
 * start at exactly 0. B-frames (reorder delay) and AAC priming would otherwise
 * make the muxer shift the whole timeline and describe the shift in edit lists
 * that players treat differently. Hence no B-frames, and the first 1024 audio
 * samples are dropped so the encoder's priming frame sits at 0: audio from
 * 21 ms on keeps its exact place. Source frame times pass through unchanged (a
 * 1/720000 clock holds 23.976, 59.94 and millisecond times without rounding),
 * except that a late first frame is shown from 0 (no empty edit list).
 *
 * Screen recordings have uneven frame times. The muxer starts a fragment where
 * it thinks the previous one ended, so each packet's duration is set from the
 * next packet, or a frame after a pause would be shown early. After a long
 * pause, forced keyframes resume every 2 s instead of on consecutive frames.
 */
export function hlsArgs(o: {
  input: string;
  outDir: string;
  rung: LadderRung;
  fps: number;
  hasAudio: boolean;
  /** The source states its colour matrix. Untagged video is read as bt709. */
  colorTagged?: boolean;
}): string[] {
  const { rung } = o;
  const filters = [
    ...(o.colorTagged ? [] : ["setparams=colorspace=bt709"]),
    `scale=${rung.width}:${rung.height}:out_color_matrix=bt709:out_range=tv`,
    "setsar=1",
    "setpts=if(eq(N\\,0)\\,0\\,PTS)",
  ].join(",");
  const base = `${o.outDir}/${rung.name}`;
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error", "-y",
    "-threads", "2", "-filter_threads", "2",
    "-i", o.input,
    "-map", "0:v:0",
    ...(o.hasAudio ? ["-map", "0:a:0"] : []),
    "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1",
    "-vf", filters,
    "-fps_mode", "passthrough", "-enc_time_base", "1:720000",
    "-c:v", "libx264", "-threads", "2", "-preset", "veryfast",
    "-profile:v", "high", "-level:v", levelFor(rung, o.fps), "-pix_fmt", "yuv420p",
    "-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709",
    "-crf", "23", "-maxrate", `${rung.maxrateK}k`, "-bufsize", `${rung.maxrateK * 2}k`,
    "-bf", "0", "-sc_threshold", "0", "-g", String(Math.ceil(o.fps * SEGMENT_SECONDS)),
    "-force_key_frames", `expr:gte(t,n_forced*${SEGMENT_SECONDS})*(isnan(prev_forced_t)+gte(t,prev_forced_t+${SEGMENT_SECONDS / 2}))`,
    "-bsf:v", "setts=duration=if(isnan(NEXT_PTS)+eq(NEXT_PTS\\,NOPTS)\\,DURATION\\,NEXT_PTS-PTS)",
    ...(o.hasAudio
      ? [
          "-af", `aresample=48000:async=1:first_pts=0,atrim=start_sample=${AAC_PRIMING_SAMPLES}`,
          "-c:a", "aac", "-b:a", "128k", "-ac", "2",
        ]
      : []),
    "-f", "hls", "-hls_time", String(SEGMENT_SECONDS), "-hls_playlist_type", "vod",
    "-hls_segment_type", "fmp4", "-hls_flags", "single_file+independent_segments",
    "-hls_segment_filename", `${base}.mp4`,
    `${base}.m3u8`,
  ];
}

/** Peak and average bits per second from a single-file playlist's byte ranges.
 *  Peak follows the HLS rule: the highest rate over any contiguous run lasting
 *  0.5 to 1.5 target durations, so a sliver of a last segment doesn't count alone. */
export function playlistBandwidth(playlist: string): {
  peak: number;
  average: number;
  initBytes: number;
} {
  const map = playlist.match(/^#EXT-X-MAP:URI="[^"]+",BYTERANGE="(\d+)@0"/m);
  const target = Number(playlist.match(/^#EXT-X-TARGETDURATION:(\d+)/m)?.[1]);
  const segments: Array<{ seconds: number; bytes: number }> = [];
  let seconds = 0;
  for (const line of playlist.split(/\r?\n/)) {
    const inf = line.match(/^#EXTINF:([\d.]+)/);
    if (inf) seconds = Number(inf[1]);
    const range = line.match(/^#EXT-X-BYTERANGE:(\d+)@\d+/);
    if (range) segments.push({ seconds, bytes: Number(range[1]) });
  }
  const totalSeconds = segments.reduce((n, x) => n + x.seconds, 0);
  if (!map || !target || totalSeconds <= 0) {
    throw new Error("not a single-file fMP4 playlist (no map, byte ranges or duration)");
  }
  const rate = (bytes: number, secs: number) => Math.ceil((bytes * 8) / secs);
  const average = rate(segments.reduce((n, x) => n + x.bytes, 0), totalSeconds);
  let peak = average;
  for (let i = 0; i < segments.length; i++) {
    let secs = 0;
    let bytes = 0;
    for (let j = i; j < segments.length; j++) {
      secs += segments[j].seconds;
      bytes += segments[j].bytes;
      // A segment can itself exceed 1.5 targets only by rounding; still count it.
      if (j > i && secs > target * 1.5) break;
      if (secs >= target * 0.5) peak = Math.max(peak, rate(bytes, secs));
    }
  }
  return { peak, average, initBytes: Number(map[1]) };
}

/** RFC 6381 codec string from the encoded init segment's avcC box. */
export function codecsFor(init: Uint8Array, hasAudio: boolean): string {
  const hex = Array.from(init, (b) => b.toString(16).padStart(2, "0")).join("");
  // "avcC", configurationVersion 1, then profile, constraints, level.
  const match = hex.match(/^(?:..)*?6176634301(.{6})/);
  if (!match) throw new Error("no avcC box in the init segment");
  return `avc1.${match[1]}${hasAudio ? ",mp4a.40.2" : ""}`;
}
