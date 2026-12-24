import { describe, expect, it } from "vitest";

import {
  BIND_ALLOWLIST_KEY,
  createBindAllowlistProbe,
  schemaAcceptsAgentDockerKey,
} from "../../src/host/host-config-schema.js";

/** The shape `openclaw config schema --json` prints for agents.entries.<id>.sandbox.docker (verified upstream). */
function hostSchema(dockerKeys: string[], additionalProperties: unknown = false) {
  const properties = Object.fromEntries(dockerKeys.map((key) => [key, { type: "array" }]));
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    properties: {
      agents: {
        type: "object",
        properties: {
          entries: {
            type: "object",
            additionalProperties: {
              type: "object",
              properties: {
                sandbox: {
                  type: "object",
                  properties: { docker: { type: "object", properties, additionalProperties } },
                },
              },
            },
          },
        },
      },
    },
  };
}

describe("schemaAcceptsAgentDockerKey", () => {
  it("accepts the bind allowlist when the host lists it under an agent entry's docker block", () => {
    expect(
      schemaAcceptsAgentDockerKey(hostSchema(["binds", "allowedBindSources"]), BIND_ALLOWLIST_KEY),
    ).toBe(true);
  });

  it("refuses it on a strict docker block that does not list it (upstream without openclaw#116175)", () => {
    expect(schemaAcceptsAgentDockerKey(hostSchema(["binds", "image"]), BIND_ALLOWLIST_KEY)).toBe(false);
  });

  it("accepts any key when the docker block is open", () => {
    expect(schemaAcceptsAgentDockerKey(hostSchema(["binds"], true), BIND_ALLOWLIST_KEY)).toBe(true);
  });

  it("refuses on a schema without the agent-entry docker shape, and on no schema at all", () => {
    expect(schemaAcceptsAgentDockerKey({ properties: { agents: {} } }, BIND_ALLOWLIST_KEY)).toBe(false);
    expect(schemaAcceptsAgentDockerKey(undefined, BIND_ALLOWLIST_KEY)).toBe(false);
    expect(schemaAcceptsAgentDockerKey("not a schema", BIND_ALLOWLIST_KEY)).toBe(false);
  });

  it("does not mistake an inherited property name for a listed key", () => {
    expect(schemaAcceptsAgentDockerKey(hostSchema(["binds"]), "constructor")).toBe(false);
  });
});

describe("createBindAllowlistProbe", () => {
  it("shares a targeted lookup, retries an unavailable schema and expires on host change", async () => {
    let source = {};
    let attempts = 0;
    const probe = createBindAllowlistProbe(async () => { throw new Error("unexpected CLI"); }, async (method, params) => {
      attempts++;
      expect(method).toBe("config.schema.lookup");
      expect(params?.path).toBe("agents.entries.*.sandbox.docker");
      if (attempts === 1) throw new Error("offline");
      return { path: params?.path, children: attempts === 2 ? [{ key: BIND_ALLOWLIST_KEY }] : [] } as never;
    }, () => source);
    expect(await Promise.all([probe(), probe()])).toEqual([false, false]);
    expect(await probe()).toBe(true);
    expect(await probe()).toBe(true);
    source = {};
    expect(await probe()).toBe(false);
    expect(attempts).toBe(3);
  });

  it("asks the host schema once and caches the answer", async () => {
    const calls: string[][] = [];
    const probe = createBindAllowlistProbe(async (args) => {
      calls.push(args);
      return {
        code: 0,
        stdout: `[openclaw] notice before the document\n${JSON.stringify(hostSchema(["binds", "allowedBindSources"]))}`,
        stderr: "",
      };
    });
    expect(await probe()).toBe(true);
    expect(await probe()).toBe(true);
    expect(calls).toEqual([["config", "schema", "--json"]]);
  });

  it("answers false when the schema command fails or prints no JSON", async () => {
    expect(await createBindAllowlistProbe(async () => ({ code: 1, stdout: "", stderr: "boom" }))()).toBe(
      false,
    );
    expect(
      await createBindAllowlistProbe(async () => ({ code: 0, stdout: "no json here", stderr: "" }))(),
    ).toBe(false);
  });
});
