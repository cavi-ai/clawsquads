import { describe, expect, it } from "vitest";
import { parseNoticeBlocks } from "../../src/workboard/notice-format.js";

describe("parseNoticeBlocks", () => {
  it("parses inline fenced code without hanging and preserves surrounding text", () => {
    const blocks = parseNoticeBlocks(["Before", "```inline code```", "After"].join("\n"));
    expect(blocks).toEqual([
      { type: "paragraph", text: "Before ```inline code``` After" },
    ]);
  });

  it("handles a standalone inline backtick fence without hanging", () => {
    expect(parseNoticeBlocks("```token```")).toEqual([
      { type: "paragraph", text: "```token```" },
    ]);
  });

  it("parses opening fences with spaces or punctuation in the info string", () => {
    const blocks = parseNoticeBlocks([
      "Intro",
      "```ts src/app.ts",
      "const ok = true;",
      "```",
      "``` {js}",
      "return 1;",
      "```",
      "Done",
    ].join("\n"));
    expect(blocks).toEqual([
      { type: "paragraph", text: "Intro" },
      { type: "code", lang: "ts", text: "const ok = true;" },
      { type: "code", text: "return 1;" },
      { type: "paragraph", text: "Done" },
    ]);
  });

  it("keeps fenced code with backticks in the info string from stalling the parser", () => {
    const blocks = parseNoticeBlocks(["```foo`bar", "next line"].join("\n"));
    expect(blocks).toEqual([
      { type: "paragraph", text: "```foo`bar next line" },
    ]);
  });

  it("does not treat bare horizontal rules or column-mismatched rules as table separators", () => {
    expect(parseNoticeBlocks("Foo | Bar\n---")).toEqual([
      { type: "paragraph", text: "Foo | Bar ---" },
    ]);
    expect(parseNoticeBlocks("Foo | Bar\n| --- |")).toEqual([
      { type: "paragraph", text: "Foo | Bar | --- |" },
    ]);
    expect(parseNoticeBlocks("| Header |\n| --- |\n| Value |")).toEqual([
      { type: "table", headers: ["Header"], rows: [["Value"]] },
    ]);
    expect(parseNoticeBlocks("| A | B |\n| --- | --- |\n| 1 | 2 |")).toEqual([
      { type: "table", headers: ["A", "B"], rows: [["1", "2"]] },
    ]);
  });
});
