import { assert, describe, expect, it } from "vitest";

import {
  CLEAN_ENVIRONMENT,
  DocumentEnvironmentFixture,
  buildAssessmentInput,
} from "./document-cutover-test-fixture";
import {
  DOCUMENT_CUTOVER_VERIFIED_ENVIRONMENT_FIELDS,
  InMemoryDocumentCutoverProofStore,
  assessDocumentCutoverEnvironment,
  canonicalStringify,
  digestCanonicalValue,
  recordDocumentCutoverApproval,
  verifyDocumentCutoverEnvironmentProof,
} from "../../../../packages/api/src/document-cutover";

import type { DocumentCutoverEnvironmentProof } from "../../../../packages/api/src/document-cutover";

async function cleanProof(): Promise<DocumentCutoverEnvironmentProof> {
  const assessment = await assessDocumentCutoverEnvironment(
    buildAssessmentInput(new DocumentEnvironmentFixture()),
  );

  return await recordDocumentCutoverApproval({
    assessment,
    owner: { ownerId: "owner-blake", ownerRole: "platform_owner" },
    approval: {
      approvalStatement: "Approved for the exact plan digest.",
      decision: "go",
    },
    authorization: { owners: [{ id: "owner-blake", role: "platform_owner" }] },
    store: new InMemoryDocumentCutoverProofStore(),
  });
}

describe("canonical serialization and digests", () => {
  it("hashes all own data fields in either insertion order", async () => {
    const digest =
      "8684d572a9093f90fc2f6d4509ca44c9b711c0e883cad31350a94b55a4f398e5";

    await expect(
      digestCanonicalValue({ z: 1, ["__proto__"]: { z: 2, a: 1 }, a: 0 }),
    ).resolves.toBe(digest);
    await expect(
      digestCanonicalValue({ a: 0, ["__proto__"]: { a: 1, z: 2 }, z: 1 }),
    ).resolves.toBe(digest);
  });

  it("keeps non-finite numbers on the version 1 JSON path", async () => {
    await expect(digestCanonicalValue({ z: 1, a: Number.NaN })).resolves.toBe(
      "f05132fc58ca432244c4e24f194a2af06a656134dec4ff3a1e3cb60567466514",
    );
  });

  it("produces identical digests for logically identical values regardless of key order", async () => {
    const left = { b: 2, a: 1, nested: { y: [1, 2], x: "v" } };
    const right = { a: 1, nested: { x: "v", y: [1, 2] }, b: 2 };

    expect(canonicalStringify(left)).toBe(canonicalStringify(right));
    await expect(digestCanonicalValue(left)).resolves.toBe(
      await digestCanonicalValue(right),
    );
  });

  it("produces a different digest for any semantic change", async () => {
    const base = { a: 1, b: [1, 2, 3] };
    await expect(digestCanonicalValue(base)).resolves.not.toBe(
      await digestCanonicalValue({ a: 1, b: [1, 2, 4] }),
    );
    await expect(digestCanonicalValue(base)).resolves.not.toBe(
      await digestCanonicalValue({ a: 1, b: [1, 2, 3], c: null }),
    );
  });

  it("pins a deterministic digest vector so serializer changes are caught", async () => {
    await expect(
      digestCanonicalValue({ outcome: "clean_preproduction_proof" }),
    ).resolves.toBe(
      await digestCanonicalValue({ outcome: "clean_preproduction_proof" }),
    );
    // A stable, precomputed vector: sha256 of {"a":1}
    await expect(digestCanonicalValue({ a: 1 })).resolves.toBe(
      "015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862",
    );
  });
});

describe("verifyDocumentCutoverEnvironmentProof", () => {
  it("verifies an untouched proof", async () => {
    const proof = await cleanProof();
    await expect(verifyDocumentCutoverEnvironmentProof(proof)).resolves.toEqual(
      {
        valid: true,
        failures: [],
      },
    );
  });

  it("fails when one byte of the plan changes", async () => {
    const proof = structuredClone(await cleanProof());
    assert.isDefined(proof.plan.surfaces[0]);
    proof.plan.surfaces[0].surfaceId = `${proof.plan.surfaces[0].surfaceId}x`;

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "plan_digest_mismatch",
    );
  });

  it("fails when one byte of any evidence record changes", async () => {
    const proof = structuredClone(await cleanProof());
    assert.isDefined(proof.evidence[3]);
    proof.evidence[3].detectorQuery = `${proof.evidence[3].detectorQuery} `;

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "evidence_digest_mismatch",
    );
  });

  it("fails when the procedure references, owner, outcome, or approval change", async () => {
    const mutations: ((proof: DocumentCutoverEnvironmentProof) => void)[] = [
      (proof) => {
        proof.procedures.resetRebuild.pinnedVersion = "2";
      },
      (proof) => {
        proof.owner.ownerId = "someone-else";
      },
      (proof) => {
        proof.approval.approvalStatement = "reworded";
      },
      (proof) => {
        proof.recordedAt = new Date(0).toISOString();
      },
      (proof) => {
        proof.recordedBy = `${proof.recordedBy}x`;
      },
      (proof) => {
        proof.proofPath = `${proof.proofPath}x`;
      },
    ];

    for (const mutate of mutations) {
      const proof = structuredClone(await cleanProof());
      mutate(proof);
      const result = await verifyDocumentCutoverEnvironmentProof(proof);
      expect(result.valid).toBe(false);
      expect(result.failures.map((failure) => failure.code)).toContain(
        "proof_digest_mismatch",
      );
    }
  });

  it("rejects a forged clean proof whose digests are consistent but whose content is unsafe", async () => {
    const proof = structuredClone(await cleanProof());

    // Forge: inject reliance, then recompute every digest so byte checks pass.
    assert.isDefined(proof.evidence[0]);

    const forgedEvidenceBody = {
      surfaceKind: proof.evidence[0].surfaceKind,
      surfaceId: proof.evidence[0].surfaceId,
      detectorId: proof.evidence[0].detectorId,
      detectorVersion: proof.evidence[0].detectorVersion,
      completeness: proof.evidence[0].completeness,
      relianceCounts: { rows: 12, tenants: 3 },
      inventoryFindings: proof.evidence[0].inventoryFindings,
      externalReferenceSummaries: proof.evidence[0].externalReferenceSummaries,
      detectorQuery: proof.evidence[0].detectorQuery,
      failure: undefined,
    };

    proof.evidence[0] = {
      ...forgedEvidenceBody,
      evidenceDigest: await digestCanonicalValue(forgedEvidenceBody),
    };
    const { digest: _ignored, ...body } = proof;
    proof.digest = await digestCanonicalValue(body);

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "outcome_inconsistent",
    );
  });

  it("rejects unsupported proof schema versions", async () => {
    const proof = structuredClone(await cleanProof());
    proof.proofSchemaVersion = "999";

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "schema_version_unsupported",
    );
  });
});

describe("clean-proof coverage and freshness verification", () => {
  it("rejects a digest-consistent clean proof whose evidence was emptied", async () => {
    const proof = structuredClone(await cleanProof());
    proof.evidence = [];
    const { digest: _old, ...body } = proof;
    proof.digest = await digestCanonicalValue(body);

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "plan_coverage_mismatch",
    );
  });

  it("rejects an expired clean proof, a future-dated proof, and an invalid timestamp", async () => {
    const proof = await cleanProof();

    const expired = await verifyDocumentCutoverEnvironmentProof(proof, {
      now: () => new Date(Date.parse(proof.recordedAt) + 25 * 60 * 60 * 1000),
    });

    expect(expired.valid).toBe(false);
    expect(expired.failures.map((failure) => failure.code)).toContain(
      "proof_stale",
    );

    const futureDated = await verifyDocumentCutoverEnvironmentProof(proof, {
      now: () => new Date(Date.parse(proof.recordedAt) - 60 * 1000),
    });

    expect(futureDated.valid).toBe(false);
    expect(futureDated.failures.map((failure) => failure.code)).toContain(
      "proof_stale",
    );

    const invalid = structuredClone(proof);
    invalid.recordedAt = "garbage";
    const { digest: _old, ...body } = invalid;
    invalid.digest = await digestCanonicalValue(body);
    const invalidResult = await verifyDocumentCutoverEnvironmentProof(invalid);
    expect(invalidResult.valid).toBe(false);
    expect(invalidResult.failures.map((failure) => failure.code)).toContain(
      "proof_stale",
    );
  });

  it("keeps a fresh clean proof valid within the bounded window", async () => {
    const proof = await cleanProof();

    const result = await verifyDocumentCutoverEnvironmentProof(proof, {
      now: () => new Date(Date.parse(proof.recordedAt) + 60 * 1000),
    });

    expect(result).toEqual({ valid: true, failures: [] });
  });

  it("rejects a digest-consistent clean proof with an emptied plan", async () => {
    const proof = structuredClone(await cleanProof());
    proof.plan = {
      planId: "empty",
      planTitle: "empty",
      planVersion: "1",
      surfaces: [],
    };
    proof.planDigest = await digestCanonicalValue(proof.plan);
    proof.evidence = [];
    const { digest: _old, ...body } = proof;
    proof.digest = await digestCanonicalValue(body);

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "plan_invalid",
    );
  });

  it("rejects a digest-consistent clean proof with blank procedure digests", async () => {
    const proof = structuredClone(await cleanProof());
    proof.procedures.resetRebuild.digest = "";
    proof.procedures.rollbackBeforeFirstCanonicalWrite.digest = "";
    const { digest: _old, ...body } = proof;
    proof.digest = await digestCanonicalValue(body);

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "outcome_inconsistent",
    );
  });

  it("rejects a digest-consistent clean proof that hides reliance behind negative counts", async () => {
    const proof = structuredClone(await cleanProof());

    assert.isDefined(proof.evidence[0]);

    const forgedEvidenceBody = {
      surfaceKind: proof.evidence[0].surfaceKind,
      surfaceId: proof.evidence[0].surfaceId,
      detectorId: proof.evidence[0].detectorId,
      detectorVersion: proof.evidence[0].detectorVersion,
      completeness: proof.evidence[0].completeness,
      relianceCounts: { rows: -1 },
      inventoryFindings: proof.evidence[0].inventoryFindings,
      externalReferenceSummaries: proof.evidence[0].externalReferenceSummaries,
      detectorQuery: proof.evidence[0].detectorQuery,
      failure: undefined,
    };

    proof.evidence[0] = {
      ...forgedEvidenceBody,
      evidenceDigest: await digestCanonicalValue(forgedEvidenceBody),
    };
    const { digest: _old, ...body } = proof;
    proof.digest = await digestCanonicalValue(body);

    const result = await verifyDocumentCutoverEnvironmentProof(proof);
    expect(result.valid).toBe(false);
    expect(result.failures.map((failure) => failure.code)).toContain(
      "outcome_inconsistent",
    );
  });
});

async function resealed(
  proof: DocumentCutoverEnvironmentProof,
): Promise<DocumentCutoverEnvironmentProof> {
  const { digest: _old, ...body } = proof;

  return {
    ...body,
    digest: await digestCanonicalValue(body),
  };
}

describe("#2067 legacy attestation and target environment", () => {
  it.each(["attestation", "attestedBy", "attestationContext"])(
    "rejects a digest-consistent proof that carries a legacy %s field",
    async (field) => {
      const proof = await resealed({
        ...(await cleanProof()),
        [field]: "cli:operator",
      });

      const result = await verifyDocumentCutoverEnvironmentProof(proof);
      expect(result.valid).toBe(false);
      expect(result.failures.map((failure) => failure.code)).toEqual([
        "legacy_attestation",
      ]);
    },
  );

  it("accepts a proof whose recorded environment equals the current target", async () => {
    const result = await verifyDocumentCutoverEnvironmentProof(
      await cleanProof(),
      { currentTarget: CLEAN_ENVIRONMENT },
    );

    expect(result).toEqual({ valid: true, failures: [] });
  });

  it.each(DOCUMENT_CUTOVER_VERIFIED_ENVIRONMENT_FIELDS)(
    "fails with environment_mismatch when the target's %s differs",
    async (field) => {
      const result = await verifyDocumentCutoverEnvironmentProof(
        await cleanProof(),
        { currentTarget: { ...CLEAN_ENVIRONMENT, [field]: "other-target" } },
      );

      expect(result.valid).toBe(false);
      expect(result.failures.map((failure) => failure.code)).toEqual([
        "environment_mismatch",
      ]);
    },
  );
});

describe("canonicalization hardening", () => {
  it("keeps cutover leaves on the native JSON path in objects and arrays", () => {
    const marker = Symbol("extra");

    const raw = {
      z: [undefined, marker, () => 1, new Date(0)],
      [marker]: "ignored",
      a: { z: marker, a: 2, missing: undefined },
    };

    expect(canonicalStringify(raw)).toBe(
      '{"a":{"a":2},"z":[null,null,null,"1970-01-01T00:00:00.000Z"]}',
    );
    expect(() => canonicalStringify({ count: 1n })).toThrow(TypeError);
    expect(() => canonicalStringify(new Date(Number.NaN))).toThrow(RangeError);
  });

  it("canonicalizes Date values instead of silently losing them", async () => {
    const withDate = await digestCanonicalValue({
      at: new Date("2026-07-22T00:00:00.000Z"),
    });

    const withString = await digestCanonicalValue({
      at: "2026-07-22T00:00:00.000Z",
    });

    expect(withDate).toBe(withString);
  });

  it("refuses Map and Set values outright", async () => {
    await expect(
      digestCanonicalValue({ bad: new Map([["a", 1]]) }),
    ).rejects.toThrow(TypeError);
    await expect(digestCanonicalValue({ bad: new Set([1]) })).rejects.toThrow(
      TypeError,
    );
  });
});
