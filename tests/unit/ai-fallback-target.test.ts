import { describe, expect, it } from "vitest";
import { fallbackTarget } from "@/lib/ai/client";

describe("fallbackTarget", () => {
  it("falls back to Anthropic direct when the primary is OpenRouter", () => {
    // An empty OpenRouter balance (402) must not also sink the fallback.
    expect(
      fallbackTarget({
        LLM_PROVIDER: "openrouter",
        OPENROUTER_API_KEY: "k",
        ANTHROPIC_API_KEY: "a",
      })
    ).toEqual({ provider: "anthropic", modelId: "claude-sonnet-5-5" });
  });

  it("falls back to OpenRouter when the primary is Anthropic", () => {
    expect(
      fallbackTarget({ LLM_PROVIDER: "anthropic", OPENROUTER_API_KEY: "k", ANTHROPIC_API_KEY: "a" })
    ).toEqual({ provider: "openrouter", modelId: "anthropic/claude-haiku-5.5" });
  });

  it("treats an unset LLM_PROVIDER as Anthropic", () => {
    expect(fallbackTarget({ OPENROUTER_API_KEY: "k" })).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-haiku-5.5",
    });
  });

  it("never defaults to the retired Gemini 2.5 Flash", () => {
    const t = fallbackTarget({ LLM_PROVIDER: "anthropic", OPENROUTER_API_KEY: "k" });
    expect(t?.modelId).not.toBe("google/gemini-2.5-flash");
  });

  it("uses the same provider only when the other one has no key", () => {
    expect(fallbackTarget({ LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "k" })).toEqual({
      provider: "openrouter",
      modelId: "anthropic/claude-haiku-5.5",
    });
  });

  it("honours LLM_FALLBACK_PROVIDER and LLM_FALLBACK_MODEL overrides", () => {
    expect(
      fallbackTarget({
        LLM_PROVIDER: "openrouter",
        OPENROUTER_API_KEY: "k",
        ANTHROPIC_API_KEY: "a",
        LLM_FALLBACK_PROVIDER: "openrouter",
        LLM_FALLBACK_MODEL: "google/gemini-3.6-flash",
      })
    ).toEqual({ provider: "openrouter", modelId: "google/gemini-3.6-flash" });
  });

  it("returns null when no key is available for any fallback", () => {
    expect(fallbackTarget({ LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "a" })).toBeNull();
  });
});
