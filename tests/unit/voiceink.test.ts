import { expect, it } from "vitest";
import {
  syncPayload,
  mergeVocabulary,
  speechHints,
} from "@/lib/dictionary/vocabulary";
import { collapseDictionaryVariants } from "@/lib/dictionary/transcript-rewrite";

it("prioritizes manual rules, rejects cascades and keeps attendee hints first", () => {
  const v = mergeVocabulary(
    [
      { id: "1", term: "BrightCo", variantOf: null },
      { id: "2", term: "Bright Co", variantOf: "1" },
    ],
    {
      words: ["brightco", "Bright Co", "Other"],
      corrections: [
        ["bright co", "Other"],
        ["brightco", "Other"],
        ["brite", "brightco"],
      ],
    },
  );
  expect(v.terms).toEqual(["BrightCo", "Other"]);
  expect([...v.replacements]).toEqual([
    ["bright co", "BrightCo"],
    ["brite", "BrightCo"],
  ]);
  const hints = speechHints(
    [...v.terms, ...Array.from({ length: 200 }, (_, i) => "entry" + i)],
    ["Attendee", "other"],
  );
  expect(hints.slice(0, 3)).toEqual(["Attendee", "other", "BrightCo"]);
  expect(hints.length).toBe(100);
});
it("never imports snippets, ambiguous chains, empty snapshots or caller-selected owners", () => {
  const data = {
    words: ["Studio.ai"],
    corrections: [["Bright Co", "BrightCo"]],
    dryRun: false,
  };
  expect(syncPayload.safeParse(data).success).toBe(true);
  for (const patch of [
    { ownerId: "123" },
    { words: [] },
    { words: ["foo@example.com"] },
    { words: ["https://example.test"] },
    { corrections: [["mail", "a.test"]] },
    {
      corrections: [
        ["FOO", "Bar"],
        ["foo", "Baz"],
      ],
    },
    {
      corrections: [
        ["foo", "Bar"],
        ["Bar", "Baz"],
      ],
    },
    { corrections: [["this", "multi\nline"]] },
  ]) {
    expect(syncPayload.safeParse({ ...data, ...patch }).success).toBe(false);
  }
});
it("rewrites the longest phrase once and preserves punctuation, speaker and timing", () => {
  const rules = new Map([
    ["blue moon", "BluMoon"],
    ["blue", "Bleu"],
    ["blumoon", "Other"],
  ]);
  const words = [
    { word: "“Blue", start: 1, end: 1.2, speaker: 1 },
    { word: "Moon!”", start: 1.3, end: 2, speaker: 1 },
  ];
  const result = collapseDictionaryVariants(
    "“Blue Moon!” Blueprint.",
    words,
    rules,
  );
  expect(result.fullText).toBe("“BluMoon!” Blueprint.");
  expect(result.words).toEqual([
    { word: "“BluMoon!”", start: 1, end: 2, speaker: 1 },
  ]);
  const split = collapseDictionaryVariants(
    "“Blue Moon!”",
    [words[0], { ...words[1], speaker: 2 }],
    rules,
  );
  expect(split.words).toHaveLength(2);
  expect(split.fullText).toBe("“Bleu Moon!”");
});
