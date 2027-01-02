// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { Player } from "@/app/v/d/[key]/viewer";

const playback = vi.hoisted(() => ({
  update: null as null | (() => void),
  destroy: vi.fn(),
}));

vi.mock("@/components/viewer/tracking", () => ({ Tracking: () => null }));
vi.mock("plyr", () => ({
  default: class {
    currentTime = 3.5;
    destroy = playback.destroy;
    on(name: string, callback: () => void) {
      if (name === "timeupdate") playback.update = callback;
    }
  },
}));

it("keeps the private player alive when playback updates the reaction time", async () => {
  const container = document.createElement("main");
  const root = createRoot(container);
  try {
    flushSync(() => root.render(createElement(Player, {
      duration: 12, id: "example", accent: "#345678", draft: false,
      feedback: true, isOwner: false, initial: [], admin: null,
    })));
    await vi.waitFor(() => expect(playback.update).toBeTypeOf("function"));
    flushSync(() => playback.update!());
    expect(container.textContent).toContain("React at 0:03");
    expect(playback.destroy).not.toHaveBeenCalled();
  } finally {
    root.unmount();
  }
  expect(playback.destroy).toHaveBeenCalledOnce();
});
