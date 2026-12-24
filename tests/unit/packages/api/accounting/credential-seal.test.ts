import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  loginDigest,
  openCredentials,
  sealCredentials,
} from "../../../../../packages/api/src/admin/accounting/credential-seal";

const OLD = "o".repeat(32);
const NEW = "n".repeat(32);

const context = {
  provider: "quickbooks_online",
  clientId: "client",
  environment: "production",
  tenantId: "tenant-a",
  grantId: "grant-a",
  generation: 1,
  companyId: "9130347",
};

const tokens = { accessToken: "access-secret", refreshToken: "refresh-secret" };

const credentials = {
  ...tokens,
  accessExpiresAt: new Date(0),
  refreshExpiresAt: new Date(0),
  refreshHardExpiresAt: null,
};

const seal = (current = OLD) =>
  sealCredentials(credentials, context, { current });

describe("the encrypted credentials of an accounting provider", () => {
  it("open again with the key that sealed them, and are never the same twice", () => {
    const stored = seal();
    expect(openCredentials(stored, context, { current: OLD })).toEqual(tokens);
    expect(seal().sealed).not.toBe(stored.sealed);
    expect(seal().keyId).toBe(stored.keyId);
  });

  it("hold no secret that can be read, and a key id that isn't the key", () => {
    const { sealed, keyId } = seal();
    const bytes = Buffer.from(sealed, "base64url").toString("latin1");
    expect(bytes).not.toMatch(/access-secret|refresh-secret/u);
    expect(keyId).not.toContain(OLD.slice(0, 8));
  });

  it("open through a change of key, until the old key is gone", () => {
    const stored = seal();
    const changing = { current: NEW, previous: OLD };
    expect(openCredentials(stored, context, changing)).toEqual(tokens);
    expect(seal(NEW).keyId).not.toBe(stored.keyId);
    expect(openCredentials(seal(NEW), context, changing)).toEqual(tokens);
    expect(openCredentials(stored, context, { current: NEW })).toBeNull();
  });

  it.each([
    ["provider", { provider: "xero" }],
    ["app", { clientId: "other" }],
    ["environment", { environment: "sandbox" }],
    ["organization", { tenantId: "tenant-b" }],
    ["grant", { grantId: "grant-b" }],
    ["generation", { generation: 2 }],
    ["company", { companyId: "9130348" }],
  ])("don't open for another %s", (_label, other) => {
    expect(
      openCredentials(seal(), { ...context, ...other }, { current: OLD }),
    ).toBeNull();
  });

  it("don't open after a change to any part of them", () => {
    const { sealed, keyId } = seal();
    const whole = Buffer.from(sealed, "base64url");

    for (const at of [0, 12, whole.length - 1]) {
      const changed = Buffer.from(whole);
      changed.writeUInt8(changed.readUInt8(at) ^ 1, at);
      expect(
        openCredentials(
          { sealed: changed.toString("base64url"), keyId },
          context,
          { current: OLD },
        ),
      ).toBeNull();
    }

    expect(
      openCredentials({ sealed: "", keyId }, context, { current: OLD }),
    ).toBeNull();
  });
});

describe("the digest of an accounting provider's login", () => {
  const app = { provider: "xero", clientId: "client" } as const;
  const login = "1a2b3c4d-0000-4000-8000-000000000001";

  it("is one value for one login of one app, whatever the credential key", () => {
    const digest = loginDigest(app, login);
    expect(digest).toMatch(/^[0-9a-f]{64}$/u);
    expect(loginDigest(app, login)).toBe(digest);
    expect(loginDigest({ ...app, clientId: "other" }, login)).not.toBe(digest);
    expect(loginDigest(app, login.replace("1a", "2a"))).not.toBe(digest);
  });

  it("isn't the plain digest of the login", () => {
    expect(loginDigest(app, login)).not.toBe(
      createHash("sha256").update(login).digest("hex"),
    );
  });
});
