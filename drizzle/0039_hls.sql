-- Adaptive playback: the published HLS renditions (prefix, sizes, codecs,
-- bandwidths). Null = none; the share page plays the MP4.
ALTER TABLE "media_objects" ADD COLUMN IF NOT EXISTS "hls" jsonb;
