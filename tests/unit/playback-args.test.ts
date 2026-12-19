import { describe, expect, it } from "vitest";
import { playbackArgs } from "@/lib/playback/ladder";

const o = { input: "in.mp4", output: "/o/playback.mp4" };
const at = (width: number, height: number, fps = 30) =>
  playbackArgs({ ...o, source: { width, height, fps } }).join(" ");

describe("playbackArgs", () => {
  it("brings a Retina screen recording down to 1080p with a bitrate ceiling", () => {
    const a = at(3456, 2234, 60);
    // Height for landscape, width for portrait: the filter sees the picture
    // after ffmpeg has applied any rotation, the probe does not.
    expect(a).toContain(
      "scale=w='if(gt(iw,ih),-2,trunc(min(1080,iw)/2)*2)':h='if(gt(iw,ih),trunc(min(1080,ih)/2)*2,-2)',"
    );
    // Rounding to even sizes leaves pixels a hair off square; real anamorphic
    // sources keep their shape.
    expect(a).toContain("setsar='if(lt(abs(sar-1),0.01),1,sar)'");
    expect(a).toContain("-maxrate 4000k -bufsize 8000k");
    expect(a).toContain("-crf 23");
    expect(a).toContain("-level:v 4.2 ");
  });

  it("gives a smaller source the ceiling and level of its own size", () => {
    // min() in the filter means a smaller picture is never enlarged.
    expect(at(1280, 720)).toContain("-maxrate 1800k -bufsize 3600k");
    expect(at(1280, 720)).toContain("-level:v 3.1 ");
    expect(at(1920, 1080)).toContain("-maxrate 4000k -bufsize 8000k");
    expect(at(1080, 1920, 60)).toContain("-level:v 4.2 ");
    expect(at(641, 361)).toContain("-maxrate 900k -bufsize 1800k");
  });

  it("goes by the size it will produce when that falls between rungs", () => {
    // These keep their size, so the rung below (720: 1800k, level 3.2) would
    // starve them and stamp a level the stream breaks.
    expect(at(1680, 1050, 60)).toContain("-maxrate 4000k -bufsize 8000k");
    expect(at(1680, 1050, 60)).toContain("-level:v 4.2 ");
    expect(at(1920, 1040)).toContain("-maxrate 4000k -bufsize 8000k");
    expect(at(1920, 1040)).toContain("-level:v 4.0 ");
    expect(at(1040, 1920)).toContain("-level:v 4.0 ");
    expect(at(1440, 900)).toContain("-level:v 4.0 "); // 90x57 macroblocks: just over 3.2
    expect(at(1000, 600)).toContain("-maxrate 1800k -bufsize 3600k");
    // Ultrawide: the long side decides the level once the short side is 1080.
    expect(at(3440, 1440, 60)).toContain("-level:v 5.1 ");
  });

  it("works the level out from the size ffmpeg will really produce", () => {
    // scale's -2 rounds to the nearest even number: 1094x1946 comes out
    // 1080x1922, two pixels (one macroblock row) more than rounding down.
    expect(at(1094, 1946)).toContain("-level:v 4.2 ");
    expect(at(1921, 1080)).toContain("-level:v 4.2 ");
    // A long thin strip: no level allows a side that long at 3.1.
    expect(at(3000, 300)).toContain("-level:v 3.2 ");
  });

  it("puts a keyframe every 4 seconds by the clock, so seeks start close by", () => {
    // The second factor stops a run of keyframes on consecutive frames after
    // a pause in the recording (a static screen delivers no frames).
    expect(at(1920, 1080, 30)).toContain(
      "-force_key_frames expr:gte(t,n_forced*4)*(isnan(prev_forced_t)+gte(t,prev_forced_t+2)) "
    );
    // -g is only the backstop, at twice the interval: equal to it, x264 adds
    // a keyframe on the frame before each forced one in noisy footage.
    expect(at(1920, 1080, 30)).toContain("-g 240 ");
    expect(at(1920, 1080, 60)).toContain("-g 480 ");
  });

  it("leaves frame times alone: review comments are stored by frame", () => {
    expect(at(3456, 2234, 60)).not.toMatch(/(^|[ ,])fps=|-r |-fps_mode|-bf /);
  });

  it("stays a progressive MP4 that starts before it has finished downloading", () => {
    const a = at(1920, 1080);
    expect(a).toContain("-movflags +faststart");
    expect(a).toContain("-pix_fmt yuv420p");
    expect(a).toContain("-map 0:v:0 -map 0:a:0? ");
    expect(a).toContain("-c:a aac -b:a 128k");
    expect(a.endsWith("-y /o/playback.mp4")).toBe(true);
  });

  it("still caps size and bitrate when the source could not be probed", () => {
    const a = playbackArgs({ ...o, source: null }).join(" ");
    expect(a).toContain("trunc(min(1080,ih)/2)*2");
    expect(a).toContain("-maxrate 4000k -bufsize 8000k");
    // Level and GOP length need the real size and rate: left to x264.
    expect(a).not.toContain("-level:v");
    expect(a).not.toContain("-g ");
    expect(a).toContain("-force_key_frames expr:gte(t,n_forced*4)*");
    expect(a).toContain("-movflags +faststart");
  });
});
