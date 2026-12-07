/**
 * Compare MP4 and adaptive (HLS) playback in the real share-page player, on a
 * throttled link, in headless Chromium. Local only: it bundles VideoPlayer with
 * esbuild and serves it itself; the app, database and storage are not touched.
 *
 *   node scripts/measure-playback.mjs encode <clip.mp4> <dir>    # make a fixture with the repo's own encoder settings
 *   node scripts/measure-playback.mjs <dir | url> [...more] [--speeds 1.5,3,8] [--latency 150]
 *        [--runs 5] [--seconds 60] [--press early|ready|<seconds>] [--jobs 4] [--json out.json]
 *
 * A fixture holds playback.mp4, <name>.m3u8 and <name>.mp4 per rendition, and
 * info.json (written by `encode`). A URL is the folder those live in.
 *
 * Both variants get a fresh browser context (empty cache), with the throttle set
 * before navigation, so page, player and hls.js downloads count.
 *   early  play is pressed the moment the <video> is in the document
 *   ready  play is pressed when Plyr's controls are up
 *   <seconds>  play is pressed that long after navigation starts, so both have
 *              preloaded (the load event would differ: an MP4 preload delays it)
 * Startup: press to the first frame presented after it (requestVideoFrameCallback).
 * A video that had already painted its first frame must present a new one.
 * Moving: press until 0.1 s has played. Stalls: after that, for --seconds of
 * wall time, "waiting" events with the playhead frozen for over 100 ms. A wait
 * between the first frame and first movement isn't counted as a stall (it shows
 * as the gap between startup and moving). --seconds 0 measures startup only.
 * The verdict is strict: a gap within one 60 Hz frame is noted but still fails.
 *
 * Limits: CDP throttling adds the delay to each request and caps the page's
 * total rate. It has no packet loss, handshakes, TCP slow start, or other tabs.
 * The page here is lighter than the real one (no Next runtime, page CSS or
 * images), which flatters HLS a little: MP4 starts before any script, HLS after.
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { Readable } from "node:stream";

const ROOT = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(ROOT, "package.json"));
const esbuild = require("esbuild");

const APP = `
import * as React from "react";
import { VideoPlayer } from "@/components/viewer/video-player";
import { HlsBootFallback } from "@/components/viewer/hls-boot-fallback";
const none = () => {};
export function App({ opts }) {
  const onReady = React.useCallback(() => { window.__ready = performance.now(); }, []);
  return <><VideoPlayer slug="abc" chapters={[]} accentColor="#8b5cf6" onTimeUpdate={none} onPlayStateChange={none} onReady={onReady} fps={30} threads={[]} {...opts} />{opts.hls && <HlsBootFallback />}</>;
}`;

async function bundle(out) {
  const base = {
    bundle: true, absWorkingDir: ROOT, alias: { "@": path.join(ROOT, "src") }, jsx: "automatic",
    tsconfig: path.join(ROOT, "tsconfig.json"), logLevel: "error", legalComments: "none",
    define: { "process.env.NODE_ENV": '"production"' },
  };
  const app = path.join(out, "app.tsx");
  fs.writeFileSync(app, APP);
  const entry = path.join(out, "client.tsx");
  fs.writeFileSync(entry, `import { hydrateRoot } from "react-dom/client"; import { App } from "./app";
hydrateRoot(document.getElementById("root"), <App opts={window.__OPTS} />);`);
  const nodePaths = [path.join(ROOT, "node_modules")];
  const client = await esbuild.build({
    ...base, nodePaths, entryPoints: [entry], outdir: path.join(out, "js"), format: "esm", splitting: true,
    minify: true, metafile: true, chunkNames: "[name]-[hash]",
  });
  await esbuild.build({
    ...base, nodePaths, entryPoints: [app], outfile: path.join(out, "ssr.mjs"), format: "esm", platform: "node",
    external: ["react", "react-dom"], loader: { ".css": "empty" },
  });
  for (const name of ["playlists", "ladder"]) {
    await esbuild.build({ ...base, entryPoints: [path.join(ROOT, `src/lib/playback/${name}.ts`)], outfile: path.join(out, `${name}.mjs`), format: "esm" });
  }
  // Like Next: everything the page needs up front is announced in the HTML.
  const outputs = client.metafile.outputs;
  const rel = (f) => "/js/" + path.basename(f);
  const main = Object.keys(outputs).find((f) => f.endsWith("/client.js"));
  const preload = outputs[main].imports.filter((i) => i.kind === "import-statement").map((i) => rel(i.path));
  return { main: rel(main), preload };
}

/** React must come from the repo for the server render too. */
function linkModules(out) {
  fs.symlinkSync(path.join(ROOT, "node_modules"), path.join(out, "node_modules"));
}

async function encode(input, dir) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "measure-"));
  try {
    linkModules(work);
    await bundle(work);
    const { chooseLadder, hlsArgs, playlistBandwidth, codecsFor } = await import(pathToFileURL(path.join(work, "ladder.mjs")));
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(input, path.join(dir, "playback.mp4"));
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", input], { encoding: "utf8" }));
    const v = probe.streams.find((s) => s.codec_type === "video");
    const hasAudio = probe.streams.some((s) => s.codec_type === "audio");
    const [n, d] = v.r_frame_rate.split("/").map(Number);
    const renditions = [];
    for (const rung of chooseLadder(v.width, v.height)) {
      execFileSync("ffmpeg", hlsArgs({ input, outDir: dir, rung, fps: n / d, hasAudio, colorTagged: !["unknown", undefined].includes(v.color_space) }), { stdio: "inherit" });
      const b = playlistBandwidth(fs.readFileSync(path.join(dir, `${rung.name}.m3u8`), "utf8"));
      const init = fs.readFileSync(path.join(dir, `${rung.name}.mp4`)).subarray(0, b.initBytes);
      renditions.push({ name: rung.name, width: rung.width, height: rung.height, bandwidth: b.peak, averageBandwidth: b.average, codecs: codecsFor(init, hasAudio) });
    }
    fs.writeFileSync(path.join(dir, "info.json"), JSON.stringify({ durationSec: Number(probe.format.duration), renditions }, null, 1));
    console.log(dir, renditions.map((r) => `${r.name}: ${Math.round(r.averageBandwidth / 1000)}k avg, ${Math.round(r.bandwidth / 1000)}k peak`).join("; "), `mp4: ${Math.round(probe.format.bit_rate / 1000)}k`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Reads a fixture file from a folder or a URL, whole or by byte range. */
function fixture(at) {
  const url = /^https?:\/\//.test(at) ? at.replace(/\/?$/, "/") : null;
  return {
    async text(name) {
      if (!url) return fs.readFileSync(path.join(at, name), "utf8");
      const res = await fetch(url + name);
      if (!res.ok) throw new Error(`${name}: ${res.status}`);
      return res.text();
    },
    async send(name, range, res) {
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "range", "access-control-expose-headers": "content-range,content-length", "accept-ranges": "bytes", "content-type": "video/mp4" };
      if (url) {
        const up = await fetch(url + name, { headers: range ? { range } : {} });
        const headers = { ...cors };
        for (const h of ["content-length", "content-range"]) if (up.headers.get(h)) headers[h] = up.headers.get(h);
        res.writeHead(up.status, headers);
        const body = Readable.fromWeb(up.body);
        body.on("error", () => res.destroy());
        res.on("close", () => body.destroy());
        return void body.pipe(res);
      }
      const file = path.join(at, name);
      const { size } = fs.statSync(file);
      const m = range?.match(/bytes=(\d+)-(\d*)/);
      const start = m ? Number(m[1]) : 0;
      const end = m?.[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
      res.writeHead(m ? 206 : 200, { ...cors, "content-length": end - start + 1, ...(m ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
      const s = fs.createReadStream(file, { start, end });
      s.on("error", () => res.destroy());
      res.on("close", () => s.destroy());
      s.pipe(res);
    },
  };
}

const listen = (server) => new Promise((r) => server.listen(0, "127.0.0.1", () => r(server.address().port)));

async function serve(out, built, at) {
  const fx = fixture(at);
  const info = JSON.parse(await fx.text("info.json"));
  const { masterPlaylist, rewriteMediaPlaylist } = await import(pathToFileURL(path.join(out, "playlists.mjs")));
  const { App } = await import(pathToFileURL(path.join(out, "ssr.mjs")));
  const React = require("react");
  const { renderToString } = require("react-dom/server");

  // Media on its own origin, as R2 is.
  const media = http.createServer((rq, rs) => {
    if (rq.method === "OPTIONS") {
      rs.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "range" });
      return rs.end();
    }
    const name = new URL(rq.url, "http://x").pathname.slice(1);
    if (!/^[\w-]+\.mp4$/.test(name)) return void rs.writeHead(404).end();
    fx.send(name, rq.headers.range, rs).catch(() => rs.destroy());
  });
  const mediaPort = await listen(media);
  const mediaUrl = (f) => `http://127.0.0.1:${mediaPort}/${f}?sig=1`;

  const page = http.createServer(async (rq, rs) => {
    const u = new URL(rq.url, "http://x");
    const p = u.pathname;
    const text = (type, body, extra = {}) => {
      rs.writeHead(200, { "content-type": type, "content-encoding": "gzip", ...extra });
      rs.end(gzipSync(body));
    };
    const noStore = { "cache-control": "private, no-store" };
    try {
      if (p === "/") {
        const opts = {
          initialSignedUrl: mediaUrl("playback.mp4"), durationSec: info.durationSec ?? null,
          ...(u.searchParams.has("hls") ? { hls: { url: "/api/v/abc/hls/master.m3u8", names: info.renditions.map((r) => r.name) }, originalType: "video/mp4" } : {}),
        };
        const html = renderToString(React.createElement(App, { opts }));
        return text("text/html", `<!doctype html><link rel=stylesheet href=/js/client.css>${built.preload.map((f) => `<link rel=modulepreload href="${f}">`).join("")}<script type=module async src="${built.main}"></script><style>.plyr-wrapper{max-width:900px}video{width:100%}</style><script>window.__OPTS=${JSON.stringify(opts)}</script><div id=root>${html}</div>`);
      }
      if (p.startsWith("/js/")) return text(p.endsWith("css") ? "text/css" : "text/javascript", fs.readFileSync(path.join(out, p)));
      if (p === "/plyr.svg") return text("image/svg+xml", fs.readFileSync(path.join(ROOT, "node_modules/plyr/dist/plyr.svg")));
      const h = p.match(/\/hls\/(\w+)\.m3u8$/);
      if (h?.[1] === "master") return text("application/vnd.apple.mpegurl", masterPlaylist(info), noStore);
      if (h) return text("application/vnd.apple.mpegurl", rewriteMediaPlaylist(await fx.text(`${h[1]}.m3u8`), mediaUrl(`${h[1]}.mp4`)), noStore);
      if (p.endsWith("/refresh-url")) return text("application/json", JSON.stringify({ url: mediaUrl("playback.mp4") }), noStore);
      rs.writeHead(204).end();
    } catch {
      rs.writeHead(500).end();
    }
  });
  const port = await listen(page);
  return { origin: `http://127.0.0.1:${port}`, close: () => (page.close(), media.close(), page.closeAllConnections(), media.closeAllConnections()) };
}

/** Runs in the page before anything else. */
function probe({ press }) {
  const m = (window.__m = { press: null, frame: null, moving: null, stalls: [], rungs: [], bytes: 0, errors: [] });
  let v = null;
  let stallFrom = null;
  let lastTime = 0;
  // The last frame on screen before the press; only a different one is a start.
  let painted = null;
  const frame = (now, meta) => {
    if (m.press === null || meta.presentationTime < m.press) painted = meta.mediaTime;
    else if (meta.mediaTime !== painted) return void ((m.frame = meta.presentationTime), (m.painted = painted));
    v.requestVideoFrameCallback(frame);
  };
  const found = () => {
    v.requestVideoFrameCallback(frame);
    if (press === "early") return start();
    const wait = () => ((press === "ready" ? window.__ready : performance.now() >= press * 1000) ? start() : requestAnimationFrame(wait));
    wait();
  };
  const start = () => {
    m.press = performance.now();
    v.muted = true;
    const from = v.currentTime;
    let waiting = -1;
    v.addEventListener("waiting", () => (waiting = performance.now()));
    // A frozen playhead alone can be a busy machine; the browser must say so too.
    const waited = () => stallFrom !== null && waiting >= stallFrom - 100;
    v.play().catch((e) => m.errors.push(String(e)));
    const tick = () => {
      const now = performance.now();
      const t = v.currentTime;
      if (m.moving === null && t > from + 0.1) m.moving = now;
      if (m.moving !== null && !v.paused && !v.ended) {
        if (t !== lastTime) {
          if (waited() && now - stallFrom > 100) m.stalls.push([Math.round(stallFrom - m.press), Math.round(now - stallFrom), +t.toFixed(2)]);
          stallFrom = now;
        }
      } else stallFrom = null;
      lastTime = t;
      const h = v.videoHeight;
      if (h && m.rungs.at(-1)?.[1] !== h) m.rungs.push([+t.toFixed(1), h]);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    m.open = () => (waited() && !v.ended && performance.now() - stallFrom > 100 ? Math.round(performance.now() - stallFrom) : 0);
    m.state = () => ({ t: +v.currentTime.toFixed(2), paused: v.paused, src: v.currentSrc.slice(0, 60), h: v.videoHeight });
  };
  new MutationObserver((_, o) => {
    if ((v = document.querySelector("#root video"))) (o.disconnect(), found());
  }).observe(document, { childList: true, subtree: true });
}

async function measure(browser, origin, { hls, mbps, latency, seconds, press }) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await cdp.send("Network.enable");
    const bps = (mbps * 1e6) / 8;
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency, downloadThroughput: bps, uploadThroughput: bps });
    let bytes = 0;
    cdp.on("Network.dataReceived", (e) => (bytes += e.encodedDataLength || 0));
    await page.addInitScript(probe, { press });
    await page.goto(`${origin}/${hls ? "?hls" : ""}`, { waitUntil: "commit", timeout: 60_000 });
    await page.waitForFunction(() => window.__m?.frame != null && window.__m.moving != null, null, { timeout: 120_000 });
    if (seconds > 0) await page.waitForFunction((s) => performance.now() - window.__m.frame > s * 1000 || document.querySelector("#root video").ended, seconds, { timeout: (seconds + 30) * 1000, polling: 200 });
    return await page.evaluate((s) => {
      const m = window.__m;
      const open = m.open();
      const stalls = m.stalls.map((x) => x[1]).concat(open ? [open] : []);
      return { press: Math.round(m.press), preloaded: m.painted !== null, startup: Math.round(m.frame - m.press), moving: Math.round(m.moving - m.press), nav: Math.round(m.frame), stalls: stalls.length, stallMs: stalls.reduce((a, b) => a + b, 0), stallList: m.stalls, rungs: m.rungs, end: m.state(), errors: m.errors };
    }).then((r) => ({ ...r, bytes }));
  } finally {
    await context.close();
  }
}

const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];

async function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "encode") return encode(argv[1], argv[2]);
  const flag = (name, d) => {
    const i = argv.indexOf(`--${name}`);
    return i < 0 ? d : argv.splice(i, 2)[1];
  };
  const speeds = flag("speeds", "1.5,3,8").split(",").map(Number);
  const runs = Number(flag("runs", "5"));
  const seconds = Number(flag("seconds", "60"));
  const latency = Number(flag("latency", "150"));
  const pressArg = flag("press", "early");
  const press = /^\d+(\.\d+)?$/.test(pressArg) ? Number(pressArg) : pressArg;
  const jobs = Number(flag("jobs", "4"));
  const json = flag("json", null);
  if (!argv.length || argv.some((a) => a.startsWith("--")) || (typeof press !== "number" && !["early", "ready"].includes(press))) {
    console.error("usage: node scripts/measure-playback.mjs <fixture dir | url>... (see the file header)");
    process.exit(2);
  }
  const { chromium } = require("playwright");
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "measure-"));
  const results = [];
  const servers = [];
  try {
    linkModules(out);
    const built = await bundle(out);
    for (const at of argv) servers.push({ at, ...(await serve(out, built, at)) });
    const queue = [];
    for (let run = 0; run < runs; run++)
      for (const s of servers) for (const mbps of speeds) for (const hls of [false, true]) queue.push({ s, mbps, hls, run });
    await Promise.all(
      Array.from({ length: Math.min(jobs, queue.length) }, async () => {
        const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
        for (let q = queue.shift(); q; q = queue.shift()) {
          const { s, mbps, hls, run } = q;
          let r;
          try {
            r = await measure(browser, s.origin, { hls, mbps, latency, seconds, press });
          } catch (err) {
            r = { failed: String(err.message).split("\n")[0] };
          }
          results.push({ clip: s.at, mbps, hls, run, ...r });
          process.stderr.write(".");
        }
        await browser.close();
      })
    );
  } finally {
    for (const s of servers) s.close();
    fs.rmSync(out, { recursive: true, force: true });
  }
  process.stderr.write("\n");
  if (json) fs.writeFileSync(json, JSON.stringify(results, null, 1));

  console.log(`press=${press}${typeof press === "number" ? "s" : ""} latency=${latency}ms runs=${runs} window=${seconds}s (medians; stalls: median, max)`);
  console.log("| clip | Mbps | MP4 startup | HLS startup | MP4 moving | HLS moving | MP4 stalls (stalled s) | HLS stalls (stalled s) | HLS rungs | result |");
  console.log("|---|---|---|---|---|---|---|---|---|---|");
  let pass = true;
  for (const { at } of servers) {
    for (const mbps of speeds) {
      const pick = (hls) => results.filter((r) => r.clip === at && r.mbps === mbps && r.hls === hls);
      const [m, h] = [pick(false), pick(true)];
      const failed = [...m, ...h].filter((r) => r.failed);
      if (failed.length) {
        pass = false;
        console.log(`| ${path.basename(at)} | ${mbps} | ${failed.length} run(s) failed: ${failed[0].failed} |`);
        continue;
      }
      const med = (a, k) => median(a.map((r) => r[k]));
      const stall = (a) => seconds === 0 ? "not measured" : `${med(a, "stalls")}, ${Math.max(...a.map((r) => r.stalls))} (${(med(a, "stallMs") / 1000).toFixed(1)})`;
      const adaptive = h.every((r) => r.end.src.startsWith("blob:"));
      const ok = adaptive && h.every((r) => r.stalls === 0) && med(h, "startup") <= med(m, "startup");
      pass &&= ok && seconds > 0;
      const gap = med(h, "startup") - med(m, "startup");
      const near = gap > 0 && gap <= 17 ? ` (+${gap} ms, within one frame)` : "";
      const verdict = (ok ? (seconds > 0 ? "pass" : "startup ok") : "FAIL") + near;
      console.log(`| ${path.basename(at)} | ${mbps} | ${med(m, "startup")} | ${med(h, "startup")} | ${med(m, "moving")} | ${med(h, "moving")} | ${stall(m)} | ${stall(h)} | ${h[0].rungs.map(([t, x]) => `${x}@${t}`).join(" ")} | ${verdict}${adaptive ? "" : " (fell back to MP4)"} |`);
    }
  }
  if (seconds === 0) console.log("Startup only: stalls were not measured, so this run can't pass the release rule.");
  console.log(pass ? "PASS" : "FAIL: needs no HLS stalls after startup in any run, and median startup no slower than MP4");
  process.exitCode = pass ? 0 : 1;
}

await main();
