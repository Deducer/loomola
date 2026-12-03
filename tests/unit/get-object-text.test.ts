import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getR2Client } from "@/lib/r2/client";
import { getObjectText } from "@/lib/r2/get-object-text";

vi.mock("@/lib/r2/client", () => ({ getR2Client: vi.fn(), r2BucketName: () => "bucket" }));

const send = vi.fn();
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  send.mockReset();
  vi.mocked(getR2Client).mockReturnValue({ send } as never);
});
afterEach(() => vi.useRealTimers());

describe("getObjectText", () => {
  it("returns the text and leaves no timer behind", async () => {
    send.mockResolvedValue({ Body: { transformToString: async () => "#EXTM3U" } });
    expect(await getObjectText("k")).toBe("#EXTM3U");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts a request that has not answered in 5 s", async () => {
    send.mockImplementation(never);
    const failed = expect(getObjectText("k")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(4999);
    const signal = send.mock.calls[0][1].abortSignal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await failed;
    expect(signal.aborted).toBe(true);
  });

  it("gives up on, and closes, a body that stops arriving", async () => {
    const destroy = vi.fn();
    send.mockResolvedValue({ Body: { transformToString: never, destroy } });
    const failed = expect(getObjectText("k")).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(destroy).toHaveBeenCalled();
  });

  it("fails on an empty body", async () => {
    send.mockResolvedValue({});
    await expect(getObjectText("k")).rejects.toThrow("empty body");
  });
});
