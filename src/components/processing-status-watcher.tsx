"use client";

import { useRouter } from "next/navigation";
import { useStatusPoll } from "@/lib/hooks/use-status-poll";

const NON_TERMINAL = new Set(["uploading", "transcribing", "processing"]);

// A video is not ready until its playable copy exists, which can take as long
// as the watchdog allows (PLAYBACK_WAIT_MS, 3 h) before the status turns
// terminal. Keep asking that long, at a gentler pace than the hook's default.
const POLL = { maxMs: 30_000, maxTotalMs: 200 * 60_000 };

/**
 * Watches a set of the owner's recordings that are still in the pipeline and
 * router.refresh()es when any of them reaches a new state, so dashboard cards
 * and the edit page move uploading → transcribing → processing → ready
 * without a manual reload. Renders nothing.
 */
export function ProcessingStatusWatcher({
  items,
}: {
  items: { id: string; status: string }[];
}) {
  const router = useRouter();
  const pending = items.filter((item) => NON_TERMINAL.has(item.status));

  useStatusPoll(
    pending.length > 0,
    async () => {
      const ids = pending.map((item) => item.id).join(",");
      const res = await fetch(`/api/recordings/status?ids=${ids}`);
      if (!res.ok) return;
      const data = (await res.json()) as {
        items: { id: string; status: string }[];
      };
      const byId = new Map(data.items.map((item) => [item.id, item.status]));
      const changed = pending.some(
        (item) => byId.get(item.id) !== undefined && byId.get(item.id) !== item.status
      );
      // A refresh re-renders the server component with fresh statuses, which
      // re-renders this watcher with the new `items` — the poll stops by itself
      // once nothing is pending.
      if (changed) router.refresh();
    },
    POLL
  );

  return null;
}

/**
 * Same idea for the public share page, mounted beside the player (or the
 * not-ready placeholder) while the recording is still in the pipeline: polls
 * the slim status route and refreshes when the status moves on or the video
 * becomes watchable. The player keeps its first signed URL, so a refresh
 * brings in new transcript and AI content without reloading the video.
 */
export function ShareStatusWatcher({
  slug,
  status,
  watchable,
}: {
  slug: string;
  status: string;
  watchable: boolean;
}) {
  const router = useRouter();

  useStatusPoll(
    NON_TERMINAL.has(status),
    async () => {
      const res = await fetch(`/api/v/${slug}/status`);
      // Trashed while someone waited: show them that, and stop asking.
      if (res.status === 404) return router.refresh();
      if (!res.ok) return;
      const data = (await res.json()) as { status: string; watchable?: boolean };
      if (data.status !== status || (data.watchable ?? watchable) !== watchable) {
        router.refresh();
      }
    },
    // The page tells a waiting visitor the video will appear on its own.
    POLL
  );

  return null;
}
