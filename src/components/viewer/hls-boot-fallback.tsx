/**
 * With adaptive renditions the server sends a <video> without a src; the player
 * code picks one. If that code never runs (a chunk failed to load), this plain
 * script puts the MP4 in, so the video still plays as it would have without HLS.
 * Server-rendered only: on a client navigation the code is already there.
 */
const SCRIPT = `setTimeout(function(){var v=document.querySelector("video[data-fallback-src]");
if(v&&!v.dataset.hlsStarted&&!v.currentSrc){v.dataset.fallbackUsed="1";v.src=v.dataset.fallbackSrc}},10000)`;

export function HlsBootFallback() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT }} />;
}
