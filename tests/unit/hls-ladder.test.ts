import { afterEach, describe, expect, it } from "vitest";
import { chooseLadder, codecsFor, hlsArgs, playlistBandwidth } from "@/lib/playback/ladder";
import { enableHls } from "@/lib/feature-flags";

describe("chooseLadder", () => {
  it("encodes 540/720/1080 by short side and never upscales", () => {
    expect(chooseLadder(1920, 1080).map((x) => [x.name, x.width, x.height])).toEqual([["540", 960, 540], ["720", 1280, 720], ["1080", 1920, 1080]]);
    expect(chooseLadder(1080, 1920).map((x) => [x.width, x.height])).toEqual([[540, 960], [720, 1280], [1080, 1920]]);
    expect(chooseLadder(1280, 720).map((x) => x.name)).toEqual(["540", "720"]);
    expect(chooseLadder(1920, 1080).map((x) => x.maxrateK)).toEqual([900, 1800, 4000]);
  });

  it("keeps a small source at its own size, rounded to even", () => {
    expect(chooseLadder(641, 361)).toEqual([{ name: "540", width: 640, height: 360, maxrateK: 900 }]);
  });

  it("only uses even sizes inside the source", () => {
    expect(chooseLadder(1919, 1079).every((x) => x.width % 2 === 0 && x.height % 2 === 0)).toBe(true);
    expect(chooseLadder(1919, 1079).every((x) => x.width <= 1919 && x.height <= 1079)).toBe(true);
    expect(chooseLadder(541, 540)).toEqual([{ name: "540", width: 540, height: 540, maxrateK: 900 }]);
  });
});

describe("hlsArgs", () => {
  const rung = chooseLadder(1280, 720)[0];

  it("builds a silent single-file fMP4 encode", () => {
    const a = hlsArgs({ input: "in.mp4", outDir: "/o", rung, fps: 30, hasAudio: false }).join(" ");
    expect(a).toContain("-threads 2");
    expect(a).toContain("-hls_time 4");
    expect(a).toContain("single_file");
    expect(a).toContain("expr:gte(t,n_forced*4)");
    expect(a).not.toContain("-c:a");
    expect(a).not.toContain("-map 0:a");
    expect(a).not.toMatch(/(^|[ ,])fps=|-r /);
    expect(a).toContain("-maxrate 900k -bufsize 1800k");
    expect(a).toContain("-sc_threshold 0");
    expect(a).toContain("-profile:v high");
    expect(a).toContain("-pix_fmt yuv420p");
  });

  it("starts both tracks at zero so frames line up with the MP4", () => {
    const a = hlsArgs({ input: "in.mp4", outDir: "/o", rung, fps: 30, hasAudio: true }).join(" ");
    expect(a).toContain("-bf 0"); // no reorder delay in the first segment
    expect(a).toContain("atrim=start_sample=1024"); // AAC priming packet lands at 0, not -1024
    expect(a).toContain("-c:a aac -b:a 128k");
    expect(a).toContain("setpts=if(eq(N\\,0)\\,0\\,PTS)"); // late first frame: no empty edit
    expect(a).toContain("setts=duration="); // uneven frame times survive fragment boundaries
  });

  it("keeps uneven frame times and a level from the real size and rate", () => {
    const o = { input: "in.mp4", outDir: "/o", fps: 30, hasAudio: false };
    const at = (w: number, h: number, fps: number) => hlsArgs({ ...o, fps, rung: chooseLadder(w, h).at(-1)! }).join(" ");
    expect(at(1280, 720, 30)).toContain("-enc_time_base 1:720000");
    expect(at(1280, 720, 30)).toContain("-level:v 3.1 ");
    expect(at(1280, 720, 60)).toContain("-level:v 3.2 ");
    expect(at(1920, 1080, 30)).toContain("-level:v 4.0 ");
    expect(at(1080, 1920, 60)).toContain("-level:v 4.2 ");
    expect(at(2560, 1080, 60)).toContain("-level:v 5.1 ");
  });

  it("uses the source colour matrix when tagged, bt709 otherwise", () => {
    const o = { input: "in.mp4", outDir: "/o", rung, fps: 30, hasAudio: false };
    expect(hlsArgs(o).join(" ")).toContain("setparams=colorspace=bt709");
    expect(hlsArgs({ ...o, colorTagged: true }).join(" ")).not.toContain("setparams");
  });
});

describe("playlistBandwidth", () => {
  const playlist = (segments: Array<[number, number]>) => {
    let offset = 1000;
    const lines = ["#EXTM3U", "#EXT-X-TARGETDURATION:4", '#EXT-X-MAP:URI="720.mp4",BYTERANGE="1000@0"'];
    for (const [seconds, bytes] of segments) {
      lines.push(`#EXTINF:${seconds.toFixed(6)},`, `#EXT-X-BYTERANGE:${bytes}@${offset}`, "720.mp4");
      offset += bytes;
    }
    return lines.join("\n");
  };

  it("reports the peak and the average from segment byte ranges", () => {
    expect(playlistBandwidth(playlist([[4, 500_000], [4, 250_000]]))).toEqual({ peak: 1_000_000, average: 750_000, initBytes: 1000 });
  });

  it("does not let a tiny last segment set the peak", () => {
    expect(playlistBandwidth(playlist([[4, 500_000], [0.033333, 60_000]])).peak).toBeLessThan(1_200_000);
  });

  it("rejects a playlist without a map or byte ranges", () => {
    expect(() => playlistBandwidth("#EXTM3U\n#EXTINF:4,\nseg1.m4s")).toThrow(/playlist/);
    expect(() => playlistBandwidth(playlist([]))).toThrow(/playlist/);
  });
});

describe("codecsFor", () => {
  const init = Buffer.concat([Buffer.from("....avcC"), Buffer.from([1, 0x64, 0x00, 0x1f])]);
  it("reads profile and level from avcC", () => {
    expect(codecsFor(init, true)).toBe("avc1.64001f,mp4a.40.2");
    expect(codecsFor(init, false)).toBe("avc1.64001f");
    expect(() => codecsFor(Buffer.from("nope"), false)).toThrow(/avcC/);
  });
});

describe("enableHls", () => {
  afterEach(() => {
    delete process.env.ENABLE_HLS;
    delete process.env.HLS_ONLY_IDS;
  });
  it("is off by default, on for all, or on for listed ids", () => {
    expect(enableHls("a")).toBe(false);
    process.env.HLS_ONLY_IDS = "x, a";
    expect(enableHls("a")).toBe(true);
    expect(enableHls("b")).toBe(false);
    expect(enableHls("")).toBe(false);
    process.env.ENABLE_HLS = "true";
    expect(enableHls("b")).toBe(true);
  });
});
