import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error: plain .mjs script, no type declarations
import { CSS_PATH, SWIFT_PATH, loadTokens, renderCss, renderSwift } from "../../scripts/generate-tokens.mjs";

// design/tokens.json is the one source for both apps' colours, radii and
// spacing. If either check fails, run `npm run tokens` and commit the result.
describe("design tokens", () => {
  const tokens = loadTokens();

  it("web tokens.css matches design/tokens.json", () => {
    expect(readFileSync(CSS_PATH, "utf8")).toBe(renderCss(tokens));
  });

  it("desktop DSTokens.generated.swift matches design/tokens.json", () => {
    expect(readFileSync(SWIFT_PATH, "utf8")).toBe(renderSwift(tokens));
  });

  it("every colour has a CSS name and two hex values", () => {
    const names = new Set<string>();
    for (const [key, value] of Object.entries(tokens.color) as [string, { css: string; light: string; dark: string }][]) {
      expect(value.light, key).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(value.dark, key).toMatch(/^#[0-9A-Fa-f]{6}$/);
      expect(names.has(value.css), `duplicate css name ${value.css}`).toBe(false);
      names.add(value.css);
    }
  });
});
