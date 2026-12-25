import { describe, expect, it } from "vitest";

import { commandHttpError, runCommand } from "../../src/shared/command-rpc";
import { coerceString } from "../../src/shared/json-coerce";
import { parseRpcObject } from "../../src/shared/parse-rpc-object";

describe("reaction RPC result", () => {
  it("uses only the first entry and preserves objects even when applied is malformed", () => {
    const row = { applied: "true", detail: 3 };
    const nested = [{ applied: true }];

    expect(parseRpcObject(row)).toBe(row);
    expect(parseRpcObject([row, { applied: true }])).toBe(row);
    expect(parseRpcObject([nested])).toBe(nested);
    expect(parseRpcObject([null, row])).toBeNull();
    expect(parseRpcObject([true])).toBeNull();
    expect(parseRpcObject([])).toBeNull();
    expect(parseRpcObject(null)).toBeNull();
    expect(parseRpcObject("yes")).toBeNull();
  });
});

describe("untrusted text fields", () => {
  it("stringifies numeric values without coercing non-string wrappers", () => {
    expect(coerceString(Number.NaN)).toBe("NaN");
    expect(coerceString(-3)).toBe("-3");
    expect(coerceString({ value: false })).toBeNull();
    expect(coerceString({ value: { value: "nested" } })).toBeNull();
    expect(coerceString(1n)).toBeNull();
    expect(coerceString(Symbol("invalid"))).toBeNull();
  });
});

describe("command results", () => {
  const messages = { notFound: "Missing", fallback: "Save failed" };

  it("passes successful comment, location and deletion payloads through unchanged", async () => {
    const row = { user_id: 3, content: null };

    for (const data of [row, [row], false, null, undefined]) {
      await expect(
        runCommand(Promise.resolve({ data, error: null }), messages),
      ).resolves.toBe(data);
    }
  });

  it("answers a named refusal with the caller's sentence for it", () => {
    const hints = { not_linked: "Choose another record." };

    for (const [hint, message] of [
      ["not_linked", "Choose another record."],
      ["toString", "Save failed"],
      ["other", "Save failed"],
      [null, "Save failed"],
    ]) {
      expect(
        commandHttpError({ code: "22023", hint }, { ...messages, hints }),
      ).toMatchObject({ status: 400, code: "22023", message });
    }
  });

  it("retains known refusal codes while hiding unknown codes and raw messages", async () => {
    expect(commandHttpError({ code: "42501" }, messages)).toMatchObject({
      status: 403,
      code: "42501",
      message: "You do not have permission to perform this action.",
    });
    expect(commandHttpError({ code: "P0002" }, messages)).toMatchObject({
      status: 404,
      code: "P0002",
      message: "Missing",
    });
    expect(commandHttpError({ code: "22023" }, messages)).toMatchObject({
      status: 400,
      code: "22023",
      message: "Save failed",
    });
    expect(commandHttpError({ code: "" }, messages)).toMatchObject({
      status: 500,
      code: undefined,
      message: "Save failed",
    });
    await expect(
      runCommand(
        Promise.resolve({
          data: null,
          error: { code: "XX000", message: "private" },
        }),
        messages,
      ),
    ).rejects.toMatchObject({
      status: 500,
      code: undefined,
      message: "Save failed",
    });
  });
});
