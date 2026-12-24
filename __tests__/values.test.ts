import path from "node:path";

import { describe, expect, it } from "vitest";

import { asRecord, asString, clipText, expandHome, fail, failureText, handlerError, kebab, modelProvider, recordOrEmpty, trimmedString } from "../src/values.js";

describe("shared value helpers", () => {
  it("reads a plain object as a record and nothing else", () => {
    const value = { a: 1 };
    expect(asRecord(value)).toBe(value);
    for (const other of [null, undefined, 0, "", "text", [1], true]) {
      expect(asRecord(other)).toBeUndefined();
      expect(recordOrEmpty(other)).toEqual({});
    }
  });

  it("keeps a string, and trims one that is not blank", () => {
    expect(asString("  kept  ")).toBe("  kept  ");
    expect(asString(7)).toBeUndefined();
    expect(trimmedString("  kept  ")).toBe("kept");
    expect(trimmedString("   ")).toBeUndefined();
    expect(trimmedString(7)).toBeUndefined();
  });

  it("expands a leading tilde only", () => {
    expect(expandHome("~", "/home/op")).toBe("/home/op");
    expect(expandHome("~/vault/notes", "/home/op")).toBe(path.join("/home/op", "vault/notes"));
    expect(expandHome("/srv/~/notes", "/home/op")).toBe("/srv/~/notes");
    expect(expandHome("~other/notes", "/home/op")).toBe("~other/notes");
  });

  it("clips text to at most max characters, ending a cut one in an ellipsis", () => {
    expect(clipText("short", 5)).toBe("short");
    expect(clipText("longer text", 6)).toBe("longe…");
    expect(clipText("longer text", 1)).toBe("…");
    expect(clipText("longer text", 0)).toBe("…");
  });

  it("kebabs any text and names a model key's provider in lower case", () => {
    expect(kebab("  Field Ops / Team_2 ")).toBe("field-ops-team-2");
    expect(kebab("***")).toBe("");
    expect(modelProvider("OpenAI/gpt-5")).toBe("openai");
    expect(modelProvider("plain-model")).toBe("default");
    expect(modelProvider("/odd")).toBe("default");
  });

  it("carries every reason of a failure in order and joins them into one line", () => {
    expect(fail("first")).toEqual({ ok: false, errors: ["first"] });
    const failure = fail("first", "second");
    expect(failure.errors).toEqual(["first", "second"]);
    expect(failureText(failure)).toBe("first; second");
    expect(failureText({ errors: [] })).toBe("");
  });

  it.each([
    [Object.assign(new Error("write failed"), { code: "ENOSPC" }), "the disk is full"],
    [new Error("EACCES: permission denied, mkdir '/Users/x/.openclaw'"), "the host refused access to a file"],
    [new Error("ENOENT: no such file or directory, open '/Users/x/secret.json'"), "a file or folder it needs is missing"],
    [new Error("connect ECONNREFUSED 127.0.0.1:18789"), "the host can't be reached right now"],
    [new Error("timed out after 10000ms"), "the host took too long to answer"],
    ["boom", "an internal error stopped it"],
  ])("answers a thrown %s with the kind of cause and no path or port", (error, cause) => {
    expect(handlerError("The squad was not saved", error)).toBe(`The squad was not saved: ${cause}. The gateway log has the detail.`);
  });
});
