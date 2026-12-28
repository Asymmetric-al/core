import { assert, describe, expect, it, vi } from "vitest";

import { eveSession } from "../../helpers/eve-session";
import { requestEvePolicyApprovalSchema } from "../../../../packages/api/src/eve/approval-budget/schema";
import { createServiceEveSessionIdentity } from "../../../../packages/api/src/eve/session-ownership/identity";
import {
  readEveSharedContext,
  resolveEveSharedContextConflict,
  writeEveSharedContext,
} from "../../../../packages/api/src/eve/shared-context/control";
import {
  EveSharedContextValidationError,
  hasBlockingEveSharedContextConflict,
  prepareEveSharedContextClaim,
} from "../../../../packages/api/src/eve/shared-context/validation";

import type { EveAuditStore } from "../../../../packages/api/src/eve/audit";
import type {
  EveSharedContextClaim,
  EveSharedContextStore,
} from "../../../../packages/api/src/eve/shared-context/types";
import type { Json } from "@asym/database/types";

const rootSessionId = eveSession().id;
const sessionId = eveSession(1).id;
const tenantId = "00000000-0000-4000-8000-000000000001";

function unexpected(name: string) {
  return async (): Promise<never> => {
    throw new Error(`unexpected shared-context store call: ${name}`);
  };
}

function validWrite(overrides: Record<string, Json> = {}) {
  return {
    schemaVersion: 1,
    category: "finding",
    fieldPath: "review.authorization",
    value: { summary: "The route checks the verified current admin." },
    provenance: {
      kind: "repository",
      reference: "packages/api/src/eve/session-ownership/route-auth.ts:40",
    },
    confidenceBps: 9500,
    risk: "medium",
    evidence: [
      {
        kind: "repository",
        reference: "packages/api/src/eve/session-ownership/route-auth.ts:40",
      },
    ],
    relationship: "independent",
    relatedClaimIds: [],
    ...overrides,
  };
}

function prepare(write: unknown, existingClaims: EveSharedContextClaim[] = []) {
  return prepareEveSharedContextClaim({
    accountableRunId: rootSessionId,
    existingClaims,
    now: new Date("2026-07-18T00:00:00.000Z"),
    rootSessionId,
    sessionId,
    tenantId,
    write,
    writerSubagentId: "security-review",
  });
}

describe("Eve shared run context", () => {
  it("accepts a completely attributed, JSON-safe claim", () => {
    const { claim, conflict } = prepare(validWrite());

    expect(conflict).toBeUndefined();
    expect(claim).toMatchObject({
      tenantId,
      rootSessionId,
      sessionId,
      accountableRunId: rootSessionId,
      writerSubagentId: "security-review",
      confidenceBps: 9500,
      risk: "medium",
      createdAt: "2026-07-18T00:00:00.000Z",
    });
  });

  it.each([
    ["missing evidence", validWrite({ evidence: [] })],
    ["missing provenance", { ...validWrite(), provenance: undefined }],
    ["invalid confidence", validWrite({ confidenceBps: 10_001 })],
    [
      "unattributed relationship",
      validWrite({ relationship: "supports", relatedClaimIds: [] }),
    ],
  ])("rejects malformed attribution: %s", (_label, write) => {
    expect(() => prepare(write)).toThrow(EveSharedContextValidationError);
  });

  it.each([
    ["email PII", { contact: "person@example.org" }],
    ["private key", "-----BEGIN PRIVATE KEY-----"],
    ["payment number", "4111 1111 1111 1111"],
    ["UUID-shaped payment number", "41111111-1111-4111-8111-111111111111"],
    ["secret-shaped key", { access_token: "redacted-but-still-forbidden" }],
    ["one-time code", "OTP: 123456"],
    // The contract also forbids sensitive tenant facts, raw production
    // records and unredacted logs, not only secrets and PII.
    ["tenant fact", { tenantId: "00000000-0000-4000-8000-000000000001" }],
    ["nested tenant fact", { context: { tenantPlan: "enterprise" } }],
    ["production record", { productionRecord: { id: 42 } }],
    ["production row", { production_row: { amount: 1000 } }],
    ["raw log", { rawLog: "2026-07-18 GET /api/admin 200" }],
    ["raw record", { raw_record: { id: 7 } }],
    ["unredacted payload", { unredactedPayload: "anything" }],
  ])(
    "rejects forbidden sensitive content before persistence: %s",
    (_label, value) => {
      expect(() => prepare(validWrite({ value }))).toThrow(
        expect.objectContaining({ code: "forbidden_sensitive_content" }),
      );
    },
  );

  it("does not treat related claim UUIDs as payment card numbers", () => {
    const first = prepare(validWrite()).claim;
    const digitHeavyId = "01234567-8910-4111-8123-456789012345";
    const related = { ...first, id: digitHeavyId };

    expect(() =>
      prepare(
        validWrite({
          relationship: "supports",
          relatedClaimIds: [digitHeavyId],
        }),
        [related],
      ),
    ).not.toThrow();
  });

  it("preserves both claims inside an explicit disagreement", () => {
    const first = prepare(validWrite()).claim;

    const second = prepare(
      validWrite({
        value: { summary: "The route does not verify the current admin." },
        risk: "high",
        relationship: "contradicts",
        relatedClaimIds: [first.id],
      }),
      [first],
    );

    expect(second.conflict).toMatchObject({
      fieldPath: first.fieldPath,
      claimIds: [first.id, second.claim.id],
      risk: "high",
    });
    expect(first.value).not.toEqual(second.claim.value);
  });

  it("rejects cross-run or cross-tenant disagreement references", () => {
    const first = prepare(validWrite()).claim;
    const foreign = { ...first, tenantId: crypto.randomUUID() };

    expect(() =>
      prepare(
        validWrite({
          relationship: "contradicts",
          relatedClaimIds: [foreign.id],
        }),
        [foreign],
      ),
    ).toThrow(EveSharedContextValidationError);
  });

  it("blocks unresolved high-risk conflicts but not resolved or low-risk ones", () => {
    const base = {
      id: crypto.randomUUID(),
      tenantId,
      rootSessionId,
      fieldPath: "review.authorization",
      claimIds: [crypto.randomUUID(), crypto.randomUUID()],
      createdAt: "2026-07-18T00:00:00.000Z",
    };

    expect(
      hasBlockingEveSharedContextConflict({
        fieldPaths: [base.fieldPath],
        conflicts: [{ ...base, risk: "high" }],
      }),
    ).toBe(true);
    expect(
      hasBlockingEveSharedContextConflict({
        fieldPaths: [base.fieldPath],
        conflicts: [
          {
            ...base,
            risk: "protected",
            resolution: { id: crypto.randomUUID() },
          },
        ],
      }),
    ).toBe(false);
    expect(
      hasBlockingEveSharedContextConflict({
        fieldPaths: [base.fieldPath],
        conflicts: [{ ...base, risk: "low" }],
      }),
    ).toBe(false);
  });

  it("derives read scope from verified identity rather than caller input", async () => {
    const loadSnapshot = vi.fn().mockResolvedValue({
      rootSessionId,
      claims: [],
      conflicts: [],
    });

    const identity = createServiceEveSessionIdentity({
      initiatorId: "verified-initiator",
      initiatorType: "system",
      serviceId: "eve-service",
      tenantId,
    });

    await readEveSharedContext({
      identity,
      rootSessionId,
      store: {
        appendClaim: unexpected("appendClaim"),
        appendResolution: unexpected("appendResolution"),
        loadConflict: unexpected("loadConflict"),
        loadSnapshot,
      },
    });

    expect(loadSnapshot).toHaveBeenCalledWith({
      rootSessionId,
      tenantId,
    });
  });

  it("audits sensitive rejection without persisting or copying the value", async () => {
    const append = vi.fn().mockResolvedValue(undefined);
    const appendClaim = vi.fn();
    const authorize = vi.fn();

    const identity = createServiceEveSessionIdentity({
      initiatorId: "verified-initiator",
      initiatorType: "system",
      serviceId: "eve-service",
      tenantId,
    });

    const store: EveSharedContextStore = {
      appendClaim,
      appendResolution: unexpected("appendResolution"),
      loadConflict: unexpected("loadConflict"),
      loadSnapshot: vi.fn().mockResolvedValue({
        rootSessionId,
        claims: [],
        conflicts: [],
      }),
    };

    await expect(
      writeEveSharedContext({
        accountableRunId: rootSessionId,
        auditStore: { append },
        authorize,
        identity,
        rootSessionId,
        sessionId,
        store,
        write: validWrite({ value: { email: "secret@example.org" } }),
        writerSubagentId: "security-review",
      }),
    ).rejects.toMatchObject({ code: "forbidden_sensitive_content" });

    expect(authorize).not.toHaveBeenCalled();
    expect(appendClaim).not.toHaveBeenCalled();
    expect(JSON.stringify(append.mock.calls)).not.toContain(
      "secret@example.org",
    );
  });

  it("asks the policy with one key it accepts for each field path", async () => {
    const targetKeyFor = async (fieldPath: string) => {
      let asked = "";

      await expect(
        writeEveSharedContext({
          accountableRunId: rootSessionId,
          auditStore: { append: vi.fn() },
          authorize: async ({ targetKey }) => {
            asked = targetKey;

            return {
              actionId: "engineering.shared_context.write",
              decision: "deny",
              reason: "policy_denied",
              trustZone: "engineering",
              writeClass: "operational",
            };
          },
          identity: createServiceEveSessionIdentity({
            initiatorId: "verified-initiator",
            initiatorType: "system",
            serviceId: "eve-service",
            tenantId,
          }),
          rootSessionId,
          sessionId,
          store: {
            appendClaim: unexpected("appendClaim"),
            appendResolution: unexpected("appendResolution"),
            loadConflict: unexpected("loadConflict"),
            loadSnapshot: vi.fn().mockResolvedValue({
              rootSessionId,
              claims: [],
              conflicts: [],
            }),
          },
          write: validWrite({ fieldPath }),
          writerSubagentId: "security-review",
        }),
      ).rejects.toThrow("policy_denied");

      return asked;
    };

    const dotted = await targetKeyFor("review.docs");
    const underscored = await targetKeyFor("review_docs");
    const longest = await targetKeyFor("r".repeat(200));

    for (const targetKey of [dotted, underscored, longest]) {
      expect(
        requestEvePolicyApprovalSchema.safeParse({
          action: "request_approval",
          actionId: "engineering.shared_context.write",
          targetKey,
        }),
      ).toMatchObject({ success: true });
    }

    expect(new Set([dotted, underscored, longest]).size).toBe(3);
    await expect(targetKeyFor("review.docs")).resolves.toBe(dotted);
  });

  function resolveDisagreement(auditStore: EveAuditStore) {
    const first = prepare(validWrite()).claim;

    const second = prepare(
      validWrite({
        value: { summary: "Competing conclusion." },
        risk: "high",
        relationship: "contradicts",
        relatedClaimIds: [first.id],
      }),
      [first],
    );

    const { conflict } = second;
    assert.isDefined(conflict);
    const appendResolution = vi.fn().mockResolvedValue(undefined);

    const store: EveSharedContextStore = {
      appendClaim: unexpected("appendClaim"),
      appendResolution,
      loadConflict: vi.fn().mockResolvedValue(conflict),
      loadSnapshot: unexpected("loadSnapshot"),
    };

    const resolving = resolveEveSharedContextConflict({
      accountableRunId: rootSessionId,
      auditStore,
      authorize: vi.fn().mockResolvedValue({
        actionId: "engineering.shared_context.resolve",
        decision: "allow",
        reason: "operational_policy_allowed",
        trustZone: "engineering",
        writeClass: "operational",
      }),
      identity: createServiceEveSessionIdentity({
        initiatorId: "verified-initiator",
        initiatorType: "system",
        serviceId: "eve-service",
        tenantId,
      }),
      resolution: {
        conflictId: conflict.id,
        evidence: [
          {
            kind: "repository",
            reference: "packages/api/src/eve/shared-context/control.ts:1",
          },
        ],
        outcome: "The first claim remains the supported conclusion.",
        policyId: "eve-shared-context-v1",
        selectedClaimIds: [first.id],
      },
      store,
    });

    return { appendResolution, conflict, first, resolving, second };
  }

  it("records a governed resolution without deleting competing claims", async () => {
    const append = vi.fn().mockResolvedValue(undefined);

    const { appendResolution, conflict, first, resolving, second } =
      resolveDisagreement({ append });

    const resolution = await resolving;

    expect(resolution.selectedClaimIds).toEqual([first.id]);
    expect(appendResolution).toHaveBeenCalledWith(resolution);
    expect(conflict.claimIds).toEqual([first.id, second.claim.id]);
    expect(append).toHaveBeenCalledOnce();
  });

  it("says that a resolution is stored when only its audit fails", async () => {
    const { appendResolution, resolving } = resolveDisagreement({
      append: vi.fn().mockRejectedValue(new Error("audit unavailable")),
    });

    await expect(resolving).rejects.toThrow(
      "resolution was stored but not audited",
    );
    expect(appendResolution).toHaveBeenCalledOnce();
  });
});
