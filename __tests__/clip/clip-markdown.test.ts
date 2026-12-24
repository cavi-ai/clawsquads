import { describe, expect, it } from "vitest";

import { clipHash, safeFileName, slugify, type Clip } from "../../src/clip/markdown.js";
import { buildClipDocument } from "../../src/clip/note.js";

const clip: Clip = { squad: "s", url: "https://e.com/x", title: "T", markdown: "body", tags: [], media: [], files: [], ingest: true };

describe("clip markdown helpers", () => {
  it("reduces file names to a safe base name and refuses escapes", () => {
    expect(safeFileName("photos/My Pic (1).PNG")).toBe("My_Pic_1_.PNG");
    expect(safeFileName("..\\x.png")).toBeUndefined();
    expect(safeFileName("../x.png")).toBeUndefined();
    expect(safeFileName(".hidden")).toBe("hidden");
    expect(safeFileName("   ")).toBeUndefined();
  });

  it("slugifies titles", () => {
    expect(slugify("Crème Brûlée: the Guide!")).toBe("creme-brulee-the-guide");
    expect(slugify("???")).toBe("clip");
  });

  it("hashes content, not title or tags", () => {
    expect(clipHash({ ...clip, title: "Other", tags: ["a"] })).toBe(clipHash(clip));
    expect(clipHash({ ...clip, markdown: "body2" })).not.toBe(clipHash(clip));
  });

  it("renders empty-media front matter and a blank-line-preserving blockquote", () => {
    const doc = buildClipDocument({ ...clip, selection: "a\n\nb" }, "2026-01-02T00:00:00.000Z", "h", "media/x");
    expect(doc).toContain("tags: []\nmedia: []\n---\n\n> a\n>\n> b\n\nbody\n");
  });
});
