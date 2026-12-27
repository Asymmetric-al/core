import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  isChallenge,
  s256Challenge,
} from "../../../../../packages/api/src/agent-access/pkce";
import {
  makeSecret,
  secretDigest,
} from "../../../../../packages/api/src/agent-access/secrets";

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

describe("PKCE with S256 only", () => {
  it("gives the challenge of RFC 7636, appendix B", () => {
    expect(s256Challenge(VERIFIER)).toBe(CHALLENGE);
  });

  it("gives another challenge for another verifier", () => {
    expect(s256Challenge(`${VERIFIER}x`)).not.toBe(CHALLENGE);
  });

  it.each([
    ["42 characters", "a".repeat(42), false],
    ["43 characters", "a".repeat(43), true],
    ["128 characters", "a".repeat(128), true],
    ["129 characters", "a".repeat(129), false],
    ["every allowed sign", `${"a".repeat(43)}-._~`, true],
    ["a plus sign", `${"a".repeat(43)}+`, false],
    ["a line end", `${"a".repeat(43)}\n`, false],
    ["a letter outside ASCII", `${"a".repeat(43)}é`, false],
  ])("checks the form of a verifier: %s", (_name, verifier, good) => {
    expect(s256Challenge(verifier) !== null).toBe(good);
  });

  it.each([
    ["the right form", CHALLENGE, true],
    ["one sign too few", CHALLENGE.slice(1), false],
    ["one sign too many", `${CHALLENGE}A`, false],
    ["padding", `${CHALLENGE}=`, false],
    ["a last sign that no 32 bytes give", `${CHALLENGE.slice(0, 42)}N`, false],
  ])("checks the form of a challenge: %s", (_name, challenge, good) => {
    expect(isChallenge(challenge)).toBe(good);
  });
});

describe("codes and tokens", () => {
  it.each([
    ["code", "asymc_"],
    ["access", "asyma_"],
    ["refresh", "asymr_"],
  ] as const)("makes a %s with its prefix and 256 bits", (kind, prefix) => {
    const made = makeSecret(kind);
    const body = made.value.slice(prefix.length);

    expect(made.value.startsWith(prefix)).toBe(true);
    expect(Buffer.from(body, "base64url")).toHaveLength(32);
    expect(made.digest).toEqual(
      createHash("sha256").update(made.value, "utf-8").digest(),
    );
    expect(secretDigest(kind, made.value)).toEqual(made.digest);
  });

  it("never makes the same value twice", () => {
    const values = Array.from({ length: 200 }, () => makeSecret("code").value);

    expect(new Set(values).size).toBe(200);
  });

  it("never reads one kind as another", () => {
    expect(secretDigest("refresh", makeSecret("access").value)).toBeNull();
    expect(secretDigest("access", makeSecret("code").value)).toBeNull();
  });

  it("refuses every other form", () => {
    const { value } = makeSecret("refresh");

    for (const wrong of [
      "",
      "asymr_",
      value.slice(0, -1),
      `${value}A`,
      `${value}\n`,
      ` ${value}`,
      value.toUpperCase(),
      `${value.slice(0, -1)}B`,
    ]) {
      expect(secretDigest("refresh", wrong), wrong).toBeNull();
    }
  });
});
