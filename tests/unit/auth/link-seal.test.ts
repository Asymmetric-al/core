import { createHash, randomBytes, randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  isLinkSecret,
  landingDigest,
  newLandingId,
  newLinkSecrets,
  openWithLanding,
  openWithVerifier,
  sealWithLanding,
  sealWithVerifier,
  verifierDigest,
  VERIFIER_DIGEST_VERSION,
} from "../../../packages/api/src/auth/link-seal";
import type { LinkContext } from "../../../packages/api/src/auth/link-seal";

const TOKEN = "pkce_3f0c0b1e9a2d4c5b8e7f6a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f";

function contextFor(selector: string): LinkContext {
  return {
    tenantId: randomUUID(),
    nameGeneration: 7,
    surface: "staff",
    kind: "recovery",
    selector,
  };
}

function elsewhere(context: LinkContext): LinkContext[] {
  return [
    { ...context, tenantId: randomUUID() },
    { ...context, nameGeneration: context.nameGeneration + 1 },
    { ...context, surface: "missionary" },
    { ...context, surface: "donor_account" },
    { ...context, kind: "registration" },
    { ...context, selector: newLinkSecrets().selector },
  ];
}

describe("AL-2671 N4 2a: a protected link's secrets, digest and sealed credential", () => {
  it("makes a selector and a verifier of 256 random bits each, in the closed form the doorway accepts", () => {
    const { selector, verifier } = newLinkSecrets();

    for (const value of [selector, verifier]) {
      expect(isLinkSecret(value)).toBe(true);
      expect(Buffer.from(value, "base64url")).toHaveLength(32);
    }

    expect(selector).not.toBe(verifier);
    expect(isLinkSecret(`${selector}=`)).toBe(false);
    expect(isLinkSecret(selector.slice(1))).toBe(false);
    expect(isLinkSecret(`${"a".repeat(42)}+`)).toBe(false);
  });

  it("stores only a versioned 32-byte digest of the verifier, bound to its selector", () => {
    const { selector, verifier } = newLinkSecrets();
    const digest = verifierDigest(selector, verifier);
    expect(VERIFIER_DIGEST_VERSION).toBe(1);
    expect(digest).toHaveLength(32);
    expect(digest.equals(verifierDigest(selector, verifier))).toBe(true);
    expect(
      digest.equals(verifierDigest(newLinkSecrets().selector, verifier)),
    ).toBe(false);
    expect(digest.equals(createHash("sha256").update(verifier).digest())).toBe(
      false,
    );
    expect(digest.indexOf(Buffer.from(verifier, "base64url"))).toBe(-1);
  });

  it("opens the sealed credential with the link's verifier alone, and never with another or after tampering", () => {
    const { selector, verifier } = newLinkSecrets();
    const context = contextFor(selector);
    const sealed = sealWithVerifier(TOKEN, verifier, context);
    expect(sealed.indexOf(Buffer.from(TOKEN))).toBe(-1);
    expect(openWithVerifier(sealed, verifier, context)).toBe(TOKEN);
    expect(
      openWithVerifier(sealed, newLinkSecrets().verifier, context),
    ).toBeNull();
    const tampered = Buffer.from(sealed);
    const last = tampered.length - 1;
    tampered.writeUInt8(tampered.readUInt8(last) ^ 1, last);
    expect(openWithVerifier(tampered, verifier, context)).toBeNull();
    expect(openWithVerifier(Buffer.alloc(3), verifier, context)).toBeNull();
    expect(sealWithVerifier(TOKEN, verifier, context).equals(sealed)).toBe(
      false,
    );
  });

  it("binds each sealed credential to its link: another organization, generation, surface, kind or selector opens nothing, with the right secret (fix round F2)", () => {
    const { selector, verifier } = newLinkSecrets();
    const landing = newLandingId();
    const context = contextFor(selector);
    const byVerifier = sealWithVerifier(TOKEN, verifier, context);
    const byLanding = sealWithLanding(TOKEN, landing, context);
    expect(openWithVerifier(byVerifier, verifier, context)).toBe(TOKEN);
    expect(openWithLanding(byLanding, landing, context)).toBe(TOKEN);

    for (const other of elsewhere(context)) {
      const label = JSON.stringify(other);
      expect(openWithVerifier(byVerifier, verifier, other), label).toBeNull();
      expect(openWithLanding(byLanding, landing, other), label).toBeNull();
    }
  });

  it("reseals the credential under the landing session's random id, whose digest alone is stored", () => {
    const landing = newLandingId();
    expect(isLinkSecret(landing)).toBe(true);
    const digest = landingDigest(landing);
    expect(digest).toHaveLength(32);
    expect(digest.equals(landingDigest(landing))).toBe(true);
    const { selector, verifier } = newLinkSecrets();
    const context = contextFor(selector);
    const sealed = sealWithLanding(TOKEN, landing, context);
    expect(openWithLanding(sealed, landing, context)).toBe(TOKEN);
    expect(openWithLanding(sealed, newLandingId(), context)).toBeNull();
    expect(
      openWithVerifier(
        sealWithVerifier(TOKEN, verifier, context),
        landing,
        context,
      ),
    ).toBeNull();
  });

  it("the table alone: a stored row's digests and sealed bytes, with every server secret, open no credential", () => {
    const { selector, verifier } = newLinkSecrets();
    const landing = newLandingId();
    const context = contextFor(selector);

    const row = {
      selector,
      verifier_digest: verifierDigest(selector, verifier),
      sealed_credential: sealWithVerifier(TOKEN, verifier, context),
      landing_digest: landingDigest(landing),
      landing_sealed: sealWithLanding(TOKEN, landing, context),
    };

    const secrets = [
      "fixture-anon-key",
      "sb_secret_fixture-secret-key-for-the-table-alone",
      "fixture-service-role-key",
      "front-stamp-key-fixture-thirty-two-bytes!!",
      randomBytes(32).toString("base64url"),
    ];

    const candidates = [
      ...secrets,
      row.verifier_digest.toString("base64url"),
      row.landing_digest.toString("base64url"),
      row.selector,
    ];

    for (const candidate of candidates) {
      expect(
        openWithVerifier(row.sealed_credential, candidate, context),
      ).toBeNull();
      expect(
        openWithLanding(row.landing_sealed, candidate, context),
      ).toBeNull();
    }

    for (const column of [
      row.verifier_digest,
      row.sealed_credential,
      row.landing_digest,
      row.landing_sealed,
    ]) {
      expect(column.indexOf(Buffer.from(TOKEN))).toBe(-1);
      expect(column.indexOf(Buffer.from(verifier, "base64url"))).toBe(-1);
      expect(column.indexOf(Buffer.from(landing, "base64url"))).toBe(-1);
    }
  });
});
