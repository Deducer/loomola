"use client";

import { useEffect, useRef } from "react";
import { spriteCrops } from "@/lib/viewer/trim-timeline";

// Draw the whole timeline once. Scrubbing moves overlays, never this canvas.
export function TrimFilmstrip({ src, thumbnails }: {
  src: string;
  thumbnails: string | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current!;
    const context = el.getContext("2d");
    if (!context) return;
    const ctx = context;
    const controller = new AbortController();
    const { signal } = controller;
    const cells = Math.max(4, Math.min(14, Math.round(el.clientWidth / (el.clientHeight * 16 / 9))));
    const width = 160, height = 90;
    el.width = width * cells;
    el.height = height;
    let sampler: HTMLVideoElement | undefined;

    // Short and older videos may have no sprite. Seek sequentially in a
    // separate muted element, leaving the interactive playhead untouched.
    function sampleVideo() {
      if (signal.aborted) return;
      const video = document.createElement("video");
      sampler = video;
      video.muted = true;
      video.playsInline = true;
      let index = 0;
      function sample() {
        video.currentTime = video.duration * (index + 0.5) / cells;
      }
      video.onloadedmetadata = () => {
        if (Number.isFinite(video.duration) && video.duration > 0) sample();
      };
      video.onseeked = () => {
        if (signal.aborted) return;
        const scale = Math.min(width / video.videoWidth, height / video.videoHeight);
        const w = scale * video.videoWidth, h = scale * video.videoHeight;
        ctx.drawImage(video, index * width + (width - w) / 2, (height - h) / 2, w, h);
        if (++index < cells) sample();
        else release();
      };
      video.src = src;
    }

    function release() {
      if (!sampler) return;
      sampler.onloadedmetadata = sampler.onseeked = null;
      sampler.removeAttribute("src");
      sampler.load();
      sampler = undefined;
    }

    async function draw() {
      if (!thumbnails) return sampleVideo();
      const response = await fetch(thumbnails, { signal });
      if (!response.ok) return sampleVideo();
      const crops = spriteCrops(await response.text());
      if (!crops.length) return sampleVideo();
      const image = new Image();
      image.src = crops[0].url;
      await image.decode();
      if (signal.aborted) return;
      for (let i = 0; i < cells; i++) {
        const crop = crops[Math.floor((i + 0.5) * crops.length / cells)];
        ctx.drawImage(image, crop.x, crop.y, crop.w, crop.h, i * width, 0, width, height);
      }
    }
    void draw().catch(sampleVideo);
    return () => {
      controller.abort();
      release();
    };
  }, [src, thumbnails]);

  return <canvas aria-hidden ref={canvas} className="block h-full w-full bg-black" />;
}
