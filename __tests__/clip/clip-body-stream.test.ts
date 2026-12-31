import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import { readClipBody } from "../../src/clip/body-stream.js";

const LIMITS = { maxBodyBytes: 4_000_000, maxFileBytes: 1_000_000, maxFiles: 3, maxTextBytes: 200_000 };
type SentFile = { name?: string; base64: unknown };

async function* pieces(text: string, size: number) {
  const bytes = Buffer.from(text);
  for (let at = 0; at < bytes.length; at += size) yield bytes.subarray(at, at + size);
}
const read = (body: unknown, size = 1 << 16) => readClipBody(pieces(typeof body === "string" ? body : JSON.stringify(body), size), LIMITS);
async function bodyOf(text: unknown, size?: number): Promise<{ files: SentFile[] } & Record<string, unknown>> {
  const result = await read(text, size);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.body as { files: SentFile[] };
}
const bytesOf = (file: SentFile | undefined) => (Buffer.isBuffer(file?.base64) ? [...file.base64] : file?.base64);

describe("reading a clip request as it arrives", () => {
  const photo = randomBytes(100_003);
  const body = {
    squad: "s",
    title: 'A "quoted" {title} with a \\ and an é',
    markdown: 'line one\n{"files":[{"base64":"not a file"}]}',
    note: { base64: "stays text" },
    files: [
      { name: "a.png", mime: "image/png", base64: photo.toString("base64") },
      { base64: Buffer.from([1, 2, 3]).toString("base64"), name: "b.bin" },
      { name: "c.txt", base64: "" },
    ],
    ingest: false,
  };

  it("hands each file over as decoded bytes whatever the size of the pieces, and leaves every other value as it was sent", async () => {
    for (const size of [1, 7, 4096, 1 << 20]) {
      const { files, ...rest } = await bodyOf(body, size);
      expect(rest).toEqual({ squad: body.squad, title: body.title, markdown: body.markdown, note: body.note, ingest: false });
      expect(files.map((file) => file.name)).toEqual(["a.png", "b.bin", "c.txt"]);
      expect((files[0]!.base64 as Buffer).equals(photo)).toBe(true);
      expect(bytesOf(files[1])).toEqual([1, 2, 3]);
      expect(files[2]!.base64).toEqual(Buffer.alloc(0));
    }
  });

  it("decodes only the files of the request's own list, and reads a repeated or escaped key the way JSON does", async () => {
    const nested = await bodyOf('{ "files" : [ { "meta": {"base64":"AA=="}, "base64" : "AQ==" } ], "other": {"files":[{"base64":"Ag=="}]}, "list": [[{"base64":"Aw=="}]] }', 5);
    expect(bytesOf(nested.files[0])).toEqual([1]);
    expect(nested.files[0]).toMatchObject({ meta: { base64: "AA==" } });
    expect(nested).toMatchObject({ other: { files: [{ base64: "Ag==" }] }, list: [[{ base64: "Aw==" }]] });
    expect(bytesOf((await bodyOf('{"files":[{"base64":"AA==","base64":"AQ=="}]}')).files[0])).toEqual([1]);
    expect(bytesOf((await bodyOf('{"files":[{"base64":"AQ==","base64":5}]}')).files[0])).toBe(5);
    expect(bytesOf((await bodyOf('{"files":[{"base64":"AA=="},{"base64":"AA=="}],"files":[{"base64":"AQ=="}]}')).files[0])).toEqual([1]);
    expect((await bodyOf('{"files":[{"base64":"AA=="}],"files":"none"}')).files).toBe("none");
    expect(bytesOf((await bodyOf('{"\\u0066iles":[{"\\u0062ase64":"AQ=="}]}', 2)).files[0])).toEqual([1]);
    expect(await read('[{"files":[{"base64":"AQ=="}]}]')).toEqual({ ok: true, body: [{ files: [{ base64: "AQ==" }] }] });
  });

  it("takes an escaped slash or character in file data, and refuses data that is not base64", async () => {
    expect(bytesOf((await bodyOf('{"files":[{"name":"a","base64":"\\/\\/8="}]}', 1)).files[0])).toEqual([255, 255]);
    expect(bytesOf((await bodyOf('{"files":[{"name":"a","base64":"\\u0041Q\\u003d="}]}', 1)).files[0])).toEqual([1]);
    expect(bytesOf((await bodyOf('{"files":[{"name":"a","base64":"AAAAA"}]}')).files[0])).toEqual([0, 0, 0]);
    for (const bad of ['"AA=A"', '"A A="', '"AA==="', '"\\n"', '"é"', '"\\u00e9"', '"\\u00"']) {
      expect(await read('{"files":[{"name":"a","base64":' + bad + "}]}", 3)).toEqual({ ok: false, status: 400, errors: ["files[0].base64 is not valid base64"] });
    }
  });

  it("refuses a file over the limit at the limit whatever follows it, and takes the rest of the request off the connection", async () => {
    const over = { ok: false, status: 413, errors: ["files[1] is over the 1 MB limit"] };
    const head = '{"files":[{"name":"ok.bin","base64":"AA=="},{"name":"big.bin","base64":"' + "A".repeat(1_400_000);
    for (const tail of ['"}]}', " not base64 and not JSON", "A".repeat(3_000_000)]) expect(await read(head + tail, 100_000)).toEqual(over);
    let taken = 0;
    const counted = (async function* () {
      for await (const piece of pieces(head + '"}]}', 100_000)) {
        taken += 1;
        yield piece;
      }
    })();
    expect(await readClipBody(counted, LIMITS)).toEqual(over);
    expect(taken).toBe(Math.ceil((head.length + 4) / 100_000));
  });

  it("refuses too many files, a request over the size limit, too much text around the files, and text that is not JSON", async () => {
    const file = { name: "f", base64: "AA==" };
    expect(await read({ files: [file, file, file, file] })).toEqual({ ok: false, status: 413, errors: ["files allows at most 3 files"] });
    expect(await read({ markdown: "x".repeat(200_001) })).toEqual({ ok: false, status: 413, errors: ["body is over the size limit"] });
    const full = Buffer.alloc(999_999).toString("base64");
    expect(await read({ files: [{ name: "a", base64: full }, { name: "b", base64: full }, { name: "c", base64: full }], markdown: "x".repeat(100_000) })).toEqual({ ok: false, status: 413, errors: ["body is over the size limit"] });
    const most = Buffer.alloc(900_000).toString("base64");
    expect((await bodyOf({ files: [{ name: "a", base64: most }, { name: "b", base64: most }, { name: "c", base64: full }] })).files.map((sent) => (sent.base64 as Buffer).length)).toEqual([900_000, 900_000, 999_999]);
    expect(await read('{"squad": ')).toEqual({ ok: false, status: 400, errors: ["body is not JSON"] });
    expect(await read('{"files":[{"name":"a","base64":"AAAA')).toEqual({ ok: false, status: 400, errors: ["body is not JSON"] });
    expect(await read("")).toEqual({ ok: false, status: 400, errors: ["body is not JSON"] });
    expect(await read({ files: [{ name: "a.bin", base64: "AA=" }] })).toEqual({ ok: false, status: 400, errors: ["files[0].base64 is not valid base64"] });
    expect(await read({ files: [{ name: "a.bin", base64: "A=" }] })).toEqual({ ok: false, status: 400, errors: ["files[0].base64 is not valid base64"] });
  });
});
