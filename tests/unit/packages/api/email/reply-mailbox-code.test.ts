import { randomBytes } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  mailboxCodeDigest,
  mailboxCodeDigests,
  newMailboxCode,
  readMailboxCode,
  shownMailboxCode,
} from "../../../../../packages/api/src/email/reply-mailbox-code";

const CODE = "0123ABCDEFGHJKMN";

const OWNER = {
  tenantId: "0a000000-0000-4000-8000-000000000001",
  checkId: "0b000000-0000-4000-8000-000000000001",
  actorId: "0c000000-0000-4000-8000-000000000001",
};

const newKey = () => randomBytes(32).toString("base64url");

const useKeys = (current: string, previous = "") => {
  vi.stubEnv("RESEND_ENCRYPTION_KEY", current);
  vi.stubEnv("RESEND_ENCRYPTION_KEY_PREVIOUS", previous);
};

const isHeldFor = (owner: typeof OWNER, code: string) => {
  const { keyId, digest } = mailboxCodeDigest(OWNER, CODE);

  return mailboxCodeDigests(owner, code)[keyId] === digest.toString("hex");
};

beforeEach(() => {
  useKeys(newKey());
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a mailbox code", () => {
  it("has sixteen letters and digits that are hard to misread, and never comes twice", () => {
    const codes = Array.from({ length: 500 }, newMailboxCode);

    expect(new Set(codes).size).toBe(500);
    expect(codes.join("")).toMatch(/^[0-9A-HJKMNP-TV-Z]{8000}$/);
  });

  it("is shown in groups of four after our name", () => {
    expect(shownMailboxCode(CODE)).toBe("ASYM-0123-ABCD-EFGH-JKMN");
  });
});

describe("a typed code", () => {
  it.each([
    ["as shown", "ASYM-0123-ABCD-EFGH-JKMN"],
    ["in small letters", "asym-0123-abcd-efgh-jkmn"],
    ["without our name", "0123-ABCD-EFGH-JKMN"],
    ["in one piece", "0123ABCDEFGHJKMN"],
    ["with spaces and dashes", " ASYM 0123 – ABCD\u00A0EFGH\u2011JKMN\n"],
    [
      "with an O for a zero and an I or L for a one",
      "ASYM-Oi23-ABCD-EFGH-JKMN",
    ],
  ])("is read %s", (_name, typed) => {
    expect(readMailboxCode(typed)).toBe(CODE);
  });

  it.each([
    ["empty", ""],
    ["too short", "ASYM-0123-ABCD-EFGH-JKM"],
    ["too long", "ASYM-0123-ABCD-EFGH-JKMN-0"],
    ["with a letter that no code has", "ASYM-0123-ABCD-EFGH-JKMU"],
    ["with only our name in front of a short code", "ASYM-0123-ABCD-EFGH"],
    ["six digits", "123456"],
  ])("is no code when it is %s", (_name, typed) => {
    expect(readMailboxCode(typed)).toBeNull();
  });
});

describe("the digest of a code", () => {
  it("fits the same code, check, person and organization only", () => {
    const other = "0d000000-0000-4000-8000-000000000009";

    expect(isHeldFor(OWNER, CODE)).toBe(true);
    expect(isHeldFor(OWNER, CODE.replace("N", "P"))).toBe(false);
    expect(isHeldFor({ ...OWNER, tenantId: other }, CODE)).toBe(false);
    expect(isHeldFor({ ...OWNER, checkId: other }, CODE)).toBe(false);
    expect(isHeldFor({ ...OWNER, actorId: other }, CODE)).toBe(false);
  });

  it("still fits after the key was changed, and no longer once the old key is gone", () => {
    const [first, second, third] = [newKey(), newKey(), newKey()];
    useKeys(first);
    const { keyId, digest } = mailboxCodeDigest(OWNER, CODE);

    useKeys(second, first);
    expect(mailboxCodeDigests(OWNER, CODE)).toHaveProperty(
      keyId,
      digest.toString("hex"),
    );
    expect(mailboxCodeDigest(OWNER, CODE).keyId).not.toBe(keyId);

    useKeys(third, second);
    expect(mailboxCodeDigests(OWNER, CODE)).not.toHaveProperty(keyId);
  });
});
