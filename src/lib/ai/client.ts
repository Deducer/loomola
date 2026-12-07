import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import type { LanguageModel } from "ai";

let cachedPrimary: LanguageModel | null = null;
let cachedFallback: LanguageModel | null = null;
let cachedClassifier: LanguageModel | null = null;

/** Default primary model when LLM_MODEL / LLM_MODEL_ID are unset (Anthropic id). */
export const DEFAULT_LLM_MODEL_ID = "claude-sonnet-5-5";

/** The configured primary model id, also recorded on ai_outputs rows. */
export function llmModelId(): string {
  return process.env.LLM_MODEL ?? process.env.LLM_MODEL_ID ?? DEFAULT_LLM_MODEL_ID;
}

/**
 * Returns a cached LanguageModel configured from env. Defaults to
 * claude-sonnet-5-5 on the Anthropic provider. Swapping providers/models
 * is a config change — set LLM_PROVIDER + LLM_MODEL_ID in Doppler.
 */
export function getLlm(): LanguageModel {
  if (cachedPrimary) return cachedPrimary;
  const provider = process.env.LLM_PROVIDER ?? "anthropic";
  const modelId = llmModelId();

  if (provider === "anthropic") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    const anthropic = createAnthropic({ apiKey });
    cachedPrimary = anthropic(modelId);
    return cachedPrimary;
  }

  if (provider === "openrouter") {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
    const openrouter = createOpenRouter({ apiKey });
    cachedPrimary = openrouter(modelId);
    return cachedPrimary;
  }

  throw new Error(`Unsupported LLM_PROVIDER: ${provider}`);
}

/**
 * Returns a cached LanguageModel for classification-style tasks (folder
 * suggestion, etc.) — defaults to Haiku 5.5 because classification is
 * latency- and cost-sensitive and Sonnet's reasoning isn't required.
 * Override with LLM_CLASSIFIER_MODEL in Doppler.
 */
export function getClassifierLlm(): LanguageModel {
  if (cachedClassifier) return cachedClassifier;
  const provider = process.env.LLM_CLASSIFIER_PROVIDER ?? process.env.LLM_PROVIDER ?? "anthropic";
  const modelId =
    process.env.LLM_CLASSIFIER_MODEL ?? "claude-haiku-5-5";

  if (provider === "anthropic") {
    const apiKey = process.env.ANTHROPIC_API_KEY;
    if (!apiKey) throw new Error("ANTHROPIC_API_KEY is not set");
    const anthropic = createAnthropic({ apiKey });
    cachedClassifier = anthropic(modelId);
    return cachedClassifier;
  }

  if (provider === "openrouter") {
    const apiKey = process.env.OPENROUTER_API_KEY;
    if (!apiKey) throw new Error("OPENROUTER_API_KEY is not set");
    const openrouter = createOpenRouter({ apiKey });
    cachedClassifier = openrouter(modelId);
    return cachedClassifier;
  }

  throw new Error(`Unsupported LLM_CLASSIFIER_PROVIDER: ${provider}`);
}

type FallbackTarget = { provider: "anthropic" | "openrouter"; modelId: string };

/**
 * Where the fallback goes. It prefers the provider the primary is NOT on:
 * fallbacks exist for credit, auth and hard rate-limit errors, and those hit
 * a whole account, so a same-provider fallback fails with the primary
 * (2026-12-07: an empty OpenRouter balance plus a retired fallback model
 * stopped every video's AI step for five days). Override with
 * LLM_FALLBACK_PROVIDER / LLM_FALLBACK_MODEL.
 */
export function fallbackTarget(env: Record<string, string | undefined>): FallbackTarget | null {
  const primary = env.LLM_PROVIDER ?? "anthropic";
  const keys = { anthropic: env.ANTHROPIC_API_KEY, openrouter: env.OPENROUTER_API_KEY };
  const preferred = env.LLM_FALLBACK_PROVIDER as FallbackTarget["provider"] | undefined;
  const order: FallbackTarget["provider"][] = preferred
    ? [preferred]
    : primary === "openrouter"
      ? ["anthropic", "openrouter"]
      : ["openrouter"];
  const provider = order.find((p) => keys[p]);
  if (!provider) return null;
  const defaultModel = provider === "anthropic" ? DEFAULT_LLM_MODEL_ID : "anthropic/claude-haiku-5.5";
  return { provider, modelId: env.LLM_FALLBACK_MODEL ?? defaultModel };
}

/** Cached fallback model, or null when no fallback key is set. Used by
 * `generateObjectWithFallback` after a non-retryable primary error. */
export function getFallbackLlm(): LanguageModel | null {
  if (cachedFallback) return cachedFallback;
  const target = fallbackTarget(process.env);
  if (!target) return null;
  cachedFallback =
    target.provider === "anthropic"
      ? createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY! })(target.modelId)
      : createOpenRouter({ apiKey: process.env.OPENROUTER_API_KEY! })(target.modelId);
  return cachedFallback;
}
