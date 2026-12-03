import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HlsInfo, HlsRendition } from "@/lib/playback/hls-types";
import { masterPlaylist, rewriteMediaPlaylist, signedUrlTtl } from "@/lib/playback/playlists";

const getSignedUrl = vi.hoisted(() => vi.fn());
vi.mock("@aws-sdk/s3-request-presigner", () => ({ getSignedUrl }));
vi.mock("@/lib/r2/client", () => ({
  getPresignClient: () => ({}),
  r2BucketName: () => "bucket",
}));
import { presignGet } from "@/lib/r2/presigned-get";

function rung(name: HlsRendition["name"], over: Partial<HlsRendition> = {}): HlsRendition {
  const height = Number(name);
  return {
    name,
    width: Math.round((height * 16) / 9 / 2) * 2,
    height,
    bandwidth: height * 2000,
    averageBandwidth: height * 1500,
    codecs: "avc1.64001f,mp4a.40.2",
    key: `abc/hls/h-1/${name}.mp4`,
    playlistKey: `abc/hls/h-1/${name}.m3u8`,
    ...over,
  };
}

function info(...renditions: HlsRendition[]): HlsInfo {
  return { compositeKey: "abc/composite.mp4", prefix: "abc/hls/h-1/", renditions };
}

describe("signedUrlTtl", () => {
  it("keeps an hour for short or unknown videos", () => {
    expect(signedUrlTtl(null)).toBe(3600);
    expect(signedUrlTtl(600)).toBe(3600);
    expect(signedUrlTtl(0)).toBe(3600);
    expect(signedUrlTtl(Number.NaN)).toBe(3600);
  });

  it("outlasts the video: twice the duration plus half an hour", () => {
    expect(signedUrlTtl(7200)).toBe(16200);
    expect(signedUrlTtl(1500.2)).toBe(4801);
  });

  it("is capped at 12 hours, far under the 7-day presign maximum", () => {
    expect(signedUrlTtl(40000)).toBe(43200);
    expect(signedUrlTtl(10_000_000)).toBe(43200);
    expect(signedUrlTtl(10_000_000)).toBeLessThanOrEqual(7 * 24 * 3600);
  });
});

describe("masterPlaylist", () => {
  it("describes every rung with bandwidth, average, resolution and codecs", () => {
    const text = masterPlaylist(info(rung("540"), rung("720"), rung("1080")));
    expect(text.startsWith("#EXTM3U\n")).toBe(true);
    expect(text).toContain("#EXT-X-VERSION:7");
    expect(text).toContain("#EXT-X-INDEPENDENT-SEGMENTS");
    const variants = text.split("\n").filter((l) => l.startsWith("#EXT-X-STREAM-INF:"));
    expect(variants).toHaveLength(3);
    for (const v of variants) {
      expect(v).toMatch(/BANDWIDTH=\d+/);
      expect(v).toMatch(/AVERAGE-BANDWIDTH=\d+/);
      expect(v).toMatch(/RESOLUTION=\d+x\d+/);
      expect(v).toContain('CODECS="avc1.64001f,mp4a.40.2"');
    }
    expect(text).toContain(
      '#EXT-X-STREAM-INF:BANDWIDTH=1440000,AVERAGE-BANDWIDTH=1080000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"\n720.m3u8\n'
    );
  });

  it("uses relative URIs and lists 720 first, then the rest ascending", () => {
    const text = masterPlaylist(info(rung("1080"), rung("540"), rung("720")));
    const uris = text.split("\n").filter((l) => l.endsWith(".m3u8"));
    expect(uris).toEqual(["720.m3u8", "540.m3u8", "1080.m3u8"]);
  });

  it("starts with the lowest rung when there is no 720", () => {
    const text = masterPlaylist(info(rung("1080"), rung("540")));
    expect(text.split("\n").filter((l) => l.endsWith(".m3u8"))).toEqual(["540.m3u8", "1080.m3u8"]);
    expect(masterPlaylist(info(rung("540"))).split("\n").filter((l) => l.endsWith(".m3u8"))).toEqual([
      "540.m3u8",
    ]);
  });

  it("omits AVERAGE-BANDWIDTH for a rung that has none", () => {
    const text = masterPlaylist(info(rung("720", { averageBandwidth: undefined })));
    expect(text).not.toContain("AVERAGE-BANDWIDTH");
    expect(text).toContain("BANDWIDTH=1440000,RESOLUTION=1280x720");
  });

  it("does not mutate the stored renditions", () => {
    const stored = info(rung("1080"), rung("540"), rung("720"));
    masterPlaylist(stored);
    expect(stored.renditions.map((r) => r.name)).toEqual(["1080", "540", "720"]);
  });
});

describe("rewriteMediaPlaylist", () => {
  const stored =
    '#EXTM3U\n#EXT-X-MAP:URI="x.m4s",BYTERANGE="809@0"\n#EXT-X-BYTERANGE:10@809\nx.m4s\n#EXT-X-ENDLIST\n';
  const signed = "https://s/x?a=1&b=2";

  it("points the map and every segment at the signed URL and keeps byte ranges", () => {
    const out = rewriteMediaPlaylist(stored, signed);
    expect(out).not.toContain("x.m4s");
    expect(out.match(/https:\/\/s\/x\?a=1&b=2/g)).toHaveLength(2);
    expect(out).toContain(`#EXT-X-MAP:URI="${signed}",BYTERANGE="809@0"`);
    expect(out).toContain(`#EXT-X-BYTERANGE:10@809\n${signed}\n`);
    expect(out).toContain("#EXT-X-ENDLIST");
  });

  it("rewrites every segment of a real single-file playlist", () => {
    const text = [
      "#EXTM3U",
      "#EXT-X-VERSION:7",
      "#EXT-X-TARGETDURATION:4",
      "#EXT-X-MEDIA-SEQUENCE:0",
      "#EXT-X-PLAYLIST-TYPE:VOD",
      "#EXT-X-INDEPENDENT-SEGMENTS",
      '#EXT-X-MAP:URI="720.mp4",BYTERANGE="809@0"',
      "#EXTINF:4.000000,",
      "#EXT-X-BYTERANGE:1000@809",
      "720.mp4",
      "#EXTINF:3.500000,",
      "#EXT-X-BYTERANGE:900@1809",
      "720.mp4",
      "#EXT-X-ENDLIST",
      "",
    ].join("\r\n");
    const out = rewriteMediaPlaylist(text, signed);
    expect(out).not.toContain("720.mp4");
    expect(out).not.toContain("\r");
    expect(out.match(/https:\/\/s\/x\?a=1&b=2/g)).toHaveLength(3);
    expect(out).toContain("#EXTINF:4.000000,");
  });

  it("inserts the URL literally, so $ patterns in a signature cannot corrupt it", () => {
    const tricky = "https://s/x?sig=a$&b$1$$c$`d$'e";
    const out = rewriteMediaPlaylist(stored, tricky);
    expect(out).toContain(`#EXT-X-MAP:URI="${tricky}",BYTERANGE="809@0"`);
    expect(out.split(tricky)).toHaveLength(3);
  });

  it("keeps the quoted map URI valid when the URL holds a quote", () => {
    const out = rewriteMediaPlaylist(stored, 'https://s/x?a="1"');
    const map = out.split("\n").find((l) => l.startsWith("#EXT-X-MAP:"))!;
    expect(map).toBe('#EXT-X-MAP:URI="https://s/x?a=%221%22",BYTERANGE="809@0"');
    expect(out).toContain("\nhttps://s/x?a=%221%22\n");
  });

  it("refuses a URL that would break a playlist line", () => {
    expect(() => rewriteMediaPlaylist(stored, "https://s/x\n#EXT-X-ENDLIST")).toThrow();
    expect(() => rewriteMediaPlaylist(stored, "https://s/x y")).toThrow();
  });

  it("refuses text that is not a playlist", () => {
    expect(() => rewriteMediaPlaylist("<html>nope</html>", signed)).toThrow();
    expect(() => rewriteMediaPlaylist("", signed)).toThrow();
  });
});

describe("presignGet expiry", () => {
  beforeEach(() => {
    getSignedUrl.mockReset();
    getSignedUrl.mockResolvedValue("https://signed.example/x");
  });

  it("defaults to an hour", async () => {
    await presignGet("abc/x.mp4");
    expect(getSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 3600 });
  });

  it("takes a longer lifetime", async () => {
    await presignGet("abc/x.mp4", { expiresIn: 16200 });
    expect(getSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 16200 });
  });

  it("never asks for more than the 7-day presign maximum, or less than a second", async () => {
    await presignGet("abc/x.mp4", { expiresIn: 30 * 24 * 3600 });
    expect(getSignedUrl.mock.calls[0][2]).toEqual({ expiresIn: 604800 });
    await presignGet("abc/x.mp4", { expiresIn: 0 });
    expect(getSignedUrl.mock.calls[1][2]).toEqual({ expiresIn: 1 });
    await presignGet("abc/x.mp4", { expiresIn: Number.NaN });
    expect(getSignedUrl.mock.calls[2][2]).toEqual({ expiresIn: 3600 });
  });
});
