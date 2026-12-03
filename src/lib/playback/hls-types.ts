// Types only: imported by the schema, the server and the player.

export type HlsRendition = {
  name: "540" | "720" | "1080";
  width: number;
  height: number;
  /** Peak bits per second (the playlist's BANDWIDTH). */
  bandwidth: number;
  /** Bits per second over the whole rendition (AVERAGE-BANDWIDTH). */
  averageBandwidth?: number;
  codecs: string;
  key: string;
  playlistKey: string;
};

/** Published adaptive renditions (media_objects.hls). `prefix` ends in "/". */
export type HlsInfo = {
  compositeKey: string;
  prefix: string;
  renditions: HlsRendition[];
};
