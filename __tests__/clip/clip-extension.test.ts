import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";

const dir = path.join(import.meta.dirname, "..", "..", "clawclip");
const context: Record<string, unknown> = { URL, fetch, btoa, AbortSignal };
vm.createContext(context);
vm.runInContext(readFileSync(path.join(dir, "md-core.js"), "utf8"), context);
const md = context.ClawClipMd as { htmlToMarkdown(node: unknown, base: string, skip?: (node: N) => boolean): string; resolveUrl(href: string, base: string): string };
vm.runInContext(readFileSync(path.join(dir, "attachments.js"), "utf8"), context);
const attachments = context.ClawClipAttachments as {
  readFile(response: Response): Promise<string | undefined>;
  attachFiles(chosen: Array<{ url: string; kind: string }>): Promise<{ files: Array<{ name: string; base64: string }>; media: unknown[] }>;
};

type N = { nodeType: number; tagName?: string; textContent: string; childNodes: N[]; getAttribute(name: string): string | null };
const text = (value: string): N => ({ nodeType: 3, textContent: value, childNodes: [], getAttribute: () => null });
function el(tagName: string, attrs: Record<string, string> = {}, ...children: Array<N | string>): N {
  const nodes = children.map((c) => (typeof c === "string" ? text(c) : c));
  return { nodeType: 1, tagName: tagName.toUpperCase(), textContent: nodes.map((n) => n.textContent).join(""), childNodes: nodes, getAttribute: (k) => attrs[k] ?? null };
}
const convert = (...nodes: N[]) => md.htmlToMarkdown(el("article", {}, ...nodes), "https://site.test/a/b/");

describe("ClawClip markdown conversion", () => {
  it("converts headings, paragraphs, emphasis, links and images with resolved URLs", () => {
    const out = convert(
      el("h2", {}, "Title"),
      el("p", {}, "Some ", el("em", {}, "slanted"), " and ", el("strong", {}, "bold"), " with ", el("a", { href: "../c" }, "a link"), "."),
      el("p", {}, el("img", { src: "/pic.png", alt: "A pic" })),
    );
    expect(out).toBe("## Title\n\nSome *slanted* and **bold** with [a link](https://site.test/a/c).\n\n![A pic](https://site.test/pic.png)");
  });

  it("nests ordered and unordered lists", () => {
    const out = convert(el("ul", {}, el("li", {}, "one", el("ol", {}, el("li", {}, "a"), el("li", {}, "b"))), el("li", {}, "two")));
    expect(out).toBe("- one\n  1. a\n  2. b\n- two");
  });

  it("converts blockquotes, inline code and fenced code with a language", () => {
    const out = convert(
      el("blockquote", {}, el("p", {}, "quoted")),
      el("p", {}, "use ", el("code", {}, "npm test")),
      el("pre", {}, el("code", { class: "language-ts" }, "const a = 1;\n")),
    );
    expect(out).toBe("> quoted\n\nuse `npm test`\n\n```ts\nconst a = 1;\n```");
  });

  it("converts a simple table and skips scripts and navigation", () => {
    const out = convert(
      el("nav", {}, "menu"),
      el("script", {}, "alert(1)"),
      el("table", {}, el("thead", {}, el("tr", {}, el("th", {}, "Name"), el("th", {}, "Qty"))), el("tbody", {}, el("tr", {}, el("td", {}, "x|y"), el("td", {}, "2")))),
    );
    expect(out).toBe("| Name | Qty |\n| --- | --- |\n| x\\|y | 2 |");
  });

  it("leaves out each element the skip test names, with its list items and table cells", () => {
    const off = { "data-off": "1" };
    const out = md.htmlToMarkdown(
      el("article", {},
        el("h2", {}, "Title", el("span", off, "[edit]")),
        el("div", off, el("p", {}, "closed menu")),
        el("ul", off, el("li", {}, "language")),
        el("ul", {}, el("li", {}, "kept", el("ul", off, el("li", {}, "inner"))), el("li", off, "dropped")),
        el("table", {}, "\n", el("tr", {}, el("th", {}, "A"), el("th", off, "B")), "\n", el("tr", {}, el("td", {}, "1"), "\n", el("td", off, "2")), el("tr", off, el("td", {}, "3"), el("td", {}, "4"))),
        el("p", {}, "Body ", el("span", off, "unseen "), "text."),
      ),
      "https://site.test/",
      (node) => {
        if (node.nodeType !== 1) throw new Error("skip test called with a text node");
        return node.getAttribute("data-off") === "1";
      },
    );
    expect(out).toBe("## Title\n\n- kept\n\n| A |\n| --- |\n| 1 |\n\nBody text.");
  });

  it("preserves visible code whitespace and leaves out hidden descendants", () => {
    const hidden = { "aria-hidden": "true" };
    const article = el("article", {},
      el("pre", {}, el("code", { class: "language-text" }, "first\n  ", el("span", hidden, "ignore"), "second\n")),
      el("p", {}, el("code", {}, "keep", el("b", hidden, "hidden"), " this")),
      el("pre", {}, el("code", hidden, "drop the whole block")),
    );
    expect(md.htmlToMarkdown(article, "https://site.test/", (node) => node.getAttribute("aria-hidden") === "true")).toBe(
      "```text\nfirst\n  second\n```\n\n`keep this`",
    );
  });

  it("drops javascript links and unresolvable URLs", () => {
    expect(convert(el("p", {}, el("a", { href: "javascript:void(0)" }, "plain")))).toBe("plain");
    expect(md.resolveUrl("", "https://site.test/")).toBe("");
  });
});

describe("ClawClip extension files", () => {
  it("rejects oversized declared and streamed bodies and preserves partial final base64 blocks", async () => {
    const max = 10 * 1024 * 1024;
    expect(await attachments.readFile(new Response("small", { headers: { "content-length": String(max + 1) } }))).toBeUndefined();
    const large = new Blob([new Uint8Array(max), "x"]);
    expect(await attachments.readFile(new Response(large.stream()))).toBeUndefined();
    const bytes = Buffer.alloc(98_305, 173);
    expect(await attachments.readFile(new Response(new Blob([bytes]).stream()))).toBe(bytes.toString("base64"));
  });

  it("keeps selected media in order and only attaches the first ten successful downloads", async () => {
    const chosen = Array.from({ length: 12 }, (_, index) => ({ kind: "file", url: "data:text/plain," + index }));
    const result = await attachments.attachFiles(chosen);
    expect(result.media).toHaveLength(12);
    expect(result.files.map(({ base64 }) => Buffer.from(base64, "base64").toString())).toEqual(chosen.slice(0, 10).map((_, i) => String(i)));
  });

  it("ships a manifest with only the declared permissions", () => {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8"));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(["activeTab", "scripting", "storage"]);
    expect(manifest.optional_host_permissions.length).toBeGreaterThan(0);
    expect(manifest.host_permissions).toBeUndefined();
  });

  it("parses every script", () => {
    for (const file of ["md-core.js", "extract.js", "attachments.js", "popup.js"]) {
      expect(() => new vm.Script(readFileSync(path.join(dir, file), "utf8"), { filename: file })).not.toThrow();
    }
  });

  it("submits different routing intents for Auto-route and a squad named auto", async () => {
    const { document, Event } = parseHTML(readFileSync(path.join(dir, "popup.html"), "utf8"));
    document.querySelector<HTMLElement>("#result")!.scrollIntoView = () => {};
    const page = { title: "Release notes", url: "https://site.test/notes", markdown: "Notes", media: [] };
    const submitted: unknown[] = [];
    const remember = vi.fn();
    vm.runInNewContext(readFileSync(path.join(dir, "popup.js"), "utf8"), {
      document,
      chrome: {
        storage: { local: { get: async () => ({ gateway: "https://gateway.test", token: "clip-token" }), set: remember } },
        tabs: { query: async () => [{ id: 1 }] },
        scripting: { executeScript: async () => [{ result: page }] },
      },
      ClawClipAttachments: attachments,
      fetch: async (url: string, options: RequestInit) => {
        if (url.endsWith("?squads=1")) return Response.json([{ id: "auto", name: "Automation" }]);
        submitted.push(JSON.parse(String(options.body)));
        return Response.json({ ok: true, relPath: "notes.md" });
      },
    });
    const button = document.querySelector<HTMLButtonElement>("#go")!;
    await vi.waitFor(() => expect(document.querySelector<HTMLInputElement>("#title")?.value).toBe(page.title));
    const [automatic, explicit] = [...document.querySelectorAll<HTMLOptionElement>("#squad option")];
    expect(automatic.value).toBeTruthy();
    expect(explicit.value).not.toBe(automatic.value);
    for (const option of [automatic, explicit]) {
      option.selected = true;
      document.querySelector("#clip")!.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(button.disabled).toBe(false));
    }
    expect(submitted).toMatchObject([
      { squad: "auto", autoRoute: true },
      { squad: "auto", autoRoute: false },
    ]);
    expect(remember).toHaveBeenNthCalledWith(1, expect.objectContaining({ squad: "" }));
    expect(remember).toHaveBeenNthCalledWith(2, expect.objectContaining({ squad: "auto" }));
  });

  it("ships valid PNG icons referenced by manifest.json and wires the #ingest toggle", () => {
    const manifest = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")) as {
      icons: Record<string, string>;
      action: { default_icon: Record<string, string> };
    };
    const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    for (const size of ["16", "48", "128"]) {
      const iconPath = manifest.icons[size]!;
      expect(manifest.action.default_icon[size]).toBe(iconPath);
      const data = readFileSync(path.join(dir, iconPath));
      expect(data.subarray(0, 8)).toEqual(pngSig);
      expect(data.readUInt32BE(16)).toBe(Number(size));
      expect(data.readUInt32BE(20)).toBe(Number(size));
    }
    const popupHtml = readFileSync(path.join(dir, "popup.html"), "utf8");
    const popupJs = readFileSync(path.join(dir, "popup.js"), "utf8");
    expect(popupHtml).toContain('id="ingest"');
    expect(popupHtml).toContain('<script src="attachments.js"></script>');
    expect(popupHtml).toContain("Create ingest card");
    expect(popupJs).toContain("ingest: $(\"ingest\").checked");
    expect(popupJs).toContain('autoOpt.value = "auto"');
    expect(popupJs).toContain('url.protocol !== "http:" && url.protocol !== "https:"');
    expect(popupJs).toContain('if (!page) { say("No page content available to clip.", true); return; }');
    expect(popupJs).toContain('$("go").disabled = true;');
  });
});
