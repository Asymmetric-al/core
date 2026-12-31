import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addressMailLeaseKey,
  codeAccountKey,
  codeLimitKey,
  issuanceLeaseKey,
  issuanceLimitKeys,
  passwordLimitKey,
  signInMailKeys,
} from "../../../packages/api/src/auth/issuance-keys";

const A = "1f1e2d3c-4b5a-4968-8776-655443322110";
const B = "2f1e2d3c-4b5a-4968-8776-655443322110";
const EMAIL = "donor@example.test";
const VISITOR = "2001:db8:1:2::/64";

beforeEach(() => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("what the limits of a mailed link count by", () => {
  it("counts by address and visitor alone where no organization's address was asked", () => {
    expect(
      issuanceLimitKeys(null, ` ${EMAIL.toUpperCase()} `, VISITOR),
    ).toEqual([EMAIL, VISITOR]);
  });

  it.each([
    ["on the shared address", null],
    ["on an organization's address", A],
  ])(
    "counts every spelling of one mailbox together %s, and other mailboxes apart",
    (_label, tenant) => {
      const accountOf = (email: string) =>
        issuanceLimitKeys(tenant, email, VISITOR)[0];

      for (const same of [
        "donor\uFF20example.test",
        "\uFF24\uFF2F\uFF2E\uFF2F\uFF32@example.test",
        "\u3000Donor@Example.test\u00A0",
        "\u{1D403}onor@example.test",
      ]) {
        expect(accountOf(same), same).toBe(accountOf(EMAIL));
      }

      for (const other of ["do.nor@example.test", "donor+1@example.test"]) {
        expect(accountOf(other), other).not.toBe(accountOf(EMAIL));
      }
    },
  );

  it("counts each organization's address for itself", () => {
    const keys = [A, B, null].map((tenant) =>
      issuanceLimitKeys(tenant, EMAIL, VISITOR),
    );

    expect(new Set(keys.map(([account]) => account)).size).toBe(3);
    expect(new Set(keys.map(([, visitor]) => visitor)).size).toBe(3);
    expect(issuanceLimitKeys(A, ` ${EMAIL.toUpperCase()} `, VISITOR)).toEqual(
      issuanceLimitKeys(A, EMAIL, VISITOR),
    );
  });

  it("stays within what the store takes, for the longest address too, and names no address", () => {
    const longest = `${"a".repeat(308)}@example.test`;
    const [account, visitor] = issuanceLimitKeys(A, longest, VISITOR);

    expect(account.length).toBeLessThanOrEqual(320);
    expect(visitor.length).toBeLessThanOrEqual(100);
    expect(account).not.toContain("@");
  });
});

describe("what the limits of a sign-in count by (AL-2671 FR-59)", () => {
  it("adds sign-in mails to the mailbox's other mails, and counts a visitor's by themselves", () => {
    const [account, visitor] = signInMailKeys(A, EMAIL, VISITOR);
    const [otherAccount, otherVisitor] = issuanceLimitKeys(A, EMAIL, VISITOR);
    expect(account).toBe(otherAccount);
    expect(visitor).not.toBe(otherVisitor);
    expect(visitor).not.toBe(signInMailKeys(B, EMAIL, VISITOR)[1]);
    expect(visitor.length).toBeLessThanOrEqual(100);
  });

  it("counts passwords as before where no organization's address was asked, and for each organization there", () => {
    expect(passwordLimitKey(null, ` ${EMAIL.toUpperCase()}`, VISITOR)).toEqual({
      account: EMAIL,
      address: VISITOR,
    });

    const a = passwordLimitKey(A, EMAIL, VISITOR);
    const b = passwordLimitKey(B, EMAIL, VISITOR);
    expect(a.account).not.toBe(b.account);
    expect(a.address).not.toBe(b.address);
  });

  it("counts codes apart from passwords, for each organization and address", () => {
    const code = codeLimitKey(A, codeAccountKey(A, EMAIL), VISITOR);

    for (const other of [
      passwordLimitKey(A, EMAIL, VISITOR).account,
      codeAccountKey(B, EMAIL),
      codeAccountKey(A, "other@example.test"),
    ]) {
      expect(code.account).not.toBe(other);
    }

    expect(codeAccountKey(A, ` ${EMAIL.toUpperCase()} `)).toBe(code.account);
    expect(code.address).toBe(passwordLimitKey(A, EMAIL, VISITOR).address);
  });
});

describe("what a send lease holds", () => {
  it("holds one address at one organization for a donor account, wherever it was asked", () => {
    const key = issuanceLeaseKey("donor_account", A, EMAIL);

    expect(issuanceLeaseKey("donor_account", B, EMAIL)).not.toBe(key);
    expect(issuanceLeaseKey("donor_account", A, "other@example.test")).not.toBe(
      key,
    );
    expect(issuanceLeaseKey("donor_account", A, " DONOR@example.test")).toBe(
      key,
    );
  });

  it("holds one mailbox for a whole request for the address of an account, apart from every organization", () => {
    const key = addressMailLeaseKey(EMAIL);

    expect(addressMailLeaseKey(" \uFF24onor@example.test")).toBe(key);
    expect(addressMailLeaseKey("other@example.test")).not.toBe(key);
    expect([EMAIL, issuanceLeaseKey("donor_account", A, EMAIL)]).not.toContain(
      key,
    );
    expect(key).not.toContain("@");
  });

  it("holds the address alone for staff and missionaries, and while no organization has its own address", () => {
    expect(issuanceLeaseKey("staff", A, EMAIL)).toBe(EMAIL);
    expect(issuanceLeaseKey("missionary", A, EMAIL)).toBe(EMAIL);

    vi.stubEnv("DONOR_ACCOUNT_ZONE", undefined);
    expect(issuanceLeaseKey("donor_account", A, EMAIL)).toBe(EMAIL);
  });
});
