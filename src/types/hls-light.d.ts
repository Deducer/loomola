// hls.js ships types only for the full build; the light build (no subtitles,
// alternate audio or DRM, about 65 kB smaller over the wire) has the same API.
declare module "hls.js/light" {
  export * from "hls.js";
  export { default } from "hls.js";
}
