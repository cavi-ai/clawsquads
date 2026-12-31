import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

// Resolve the packages from the SDK so these checks exercise the host's dependency tree.
const host = createRequire(createRequire(import.meta.url).resolve("openclaw/plugin-sdk/plugin-entry"));

describe("OpenClaw dependency overrides", () => {
  it("parses service policy XML with case-sensitive elements and encoded values", () => {
    const { DOMParser } = host("linkedom");
    const doc = new DOMParser().parseFromString("<Policy><Name>Research &amp; QA</Name></Policy>", "text/xml");
    expect(doc.documentElement.nodeName).toBe("Policy");
    expect(doc.querySelector("Name")?.textContent).toBe("Research & QA");
  });

  it("keeps bootstrap path globs and hidden file exclusions working", () => {
    const { Minimatch, minimatch } = host("minimatch");
    const matcher = new Minimatch("docs/**/*.md", { nocomment: true, nonegate: true, windowsPathsNoEscape: true });
    expect(matcher.match("docs/team/guide.md")).toBe(true);
    expect(matcher.match("other/guide.md")).toBe(false);
    expect(minimatch("docs/.local/note.md", "docs/**", { dot: true })).toBe(true);
  });

  it("reads preview fragments through the HTML tree adapter", () => {
    const { defaultTreeAdapter, parseFragment } = host("parse5");
    const fragment = parseFragment("<p>Research &amp; QA</p>");
    const paragraph = defaultTreeAdapter.getFirstChild(fragment);
    expect(defaultTreeAdapter.getTagName(paragraph)).toBe("p");
    expect(defaultTreeAdapter.getTextNodeContent(defaultTreeAdapter.getFirstChild(paragraph))).toBe("Research & QA");
  });

  it("resolves patched ws (>= 8.23.4) from the host dependency tree", () => {
    const wsPkg = host("ws/package.json") as { version: string };
    const [major = 0, minor = 0, patch = 0] = wsPkg.version.split(".").map(Number);
    expect(major > 8 || (major === 8 && (minor > 23 || (minor === 23 && patch >= 4)))).toBe(true);
    const WebSocket = host("ws");
    expect(typeof WebSocket).toBe("function");
  });
});
