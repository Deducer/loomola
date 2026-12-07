import { describe, expect, it } from "vitest";
import { zodSchema } from "ai";
import * as schemas from "@/lib/ai/schemas";
import { speakerAttributionSchema } from "@/lib/speaker-suggestion/attribute-llm";

// Anthropic's native structured output rejects number bounds
// ("For 'number' type, property 'minimum' is not supported"), so a schema
// with one works through OpenRouter and fails the moment the fallback sends
// it to Anthropic direct. Same for array maxItems. Clamp or filter in code
// after the call instead.
const NUMBER_BOUNDS = ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf"];

function numberBounds(node: unknown, path = "$"): string[] {
  if (!node || typeof node !== "object") return [];
  const n = node as Record<string, unknown>;
  const found: string[] = [];
  if (n.type === "number" || n.type === "integer") {
    for (const k of NUMBER_BOUNDS) if (k in n) found.push(`${path}.${k}`);
  }
  if (n.type === "array" && "maxItems" in n) found.push(`${path}.maxItems`);
  for (const [k, v] of Object.entries(n)) found.push(...numberBounds(v, `${path}.${k}`));
  return found;
}

const all = {
  ...Object.fromEntries(
    Object.entries(schemas).filter(([, v]) => typeof (v as { safeParse?: unknown }).safeParse === "function")
  ),
  speakerAttributionSchema,
};

describe("AI schemas sent to the model", () => {
  for (const [name, schema] of Object.entries(all)) {
    it(`${name} has no bounds Anthropic rejects`, async () => {
      const json = await zodSchema(schema as never).jsonSchema;
      expect(numberBounds(json)).toEqual([]);
    });
  }
});
