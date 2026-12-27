import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  EVE_LAUNCH_COMPOSITION_CHECK_IDS,
  EVE_LAUNCH_REVERSAL_CHECK_IDS,
  EVE_LAUNCH_RUNBOOK_IDS,
  EVE_LAUNCH_RUNBOOKS,
  EVE_LAUNCH_SLICE_IDS,
  eveLaunchManifestDocumentSchema,
  eveLaunchStoredManifestDocumentSchema,
  evaluateEveLaunchReadiness,
  createEveLaunchManifestRecord,
  expireEveLaunchCanaries,
  hashEveLaunchManifest,
  loadEveLaunchAdminView,
  resolveEveLaunchRuntimeTarget,
} from "@asym/api/eve/launch-readiness";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type {
  EveLaunchEvidence,
  EveLaunchManifestDocument,
  EveLaunchTarget,
} from "@asym/api/eve/launch-readiness";

const target: EveLaunchTarget = {
  deploymentId: "dpl_verified",
  environment: "production",
  evalConfigRevision: "e".repeat(64),
  governanceStateVersion: 12,
  migrationVersion: "20260718102000_eve_final_launch_verification",
  modelPolicyRevision: "d".repeat(64),
  policyVersion: 4,
  revision: "a".repeat(40),
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

function evidence(reference: string): EveLaunchEvidence {
  return {
    digest: "b".repeat(64),
    expiresAt: "2026-07-18T12:00:00.000Z",
    kind: "test_report",
    observedAt: "2026-07-18T10:00:00.000Z",
    reference,
    result: "passed",
    summary: "Verified against the exact immutable launch target.",
    target,
  };
}

function validManifest(): EveLaunchManifestDocument {
  return {
    composition: EVE_LAUNCH_COMPOSITION_CHECK_IDS.map((checkId) => ({
      checkId,
      evidence: evidence(`composition:${checkId}`),
    })),
    expiresAt: "2026-07-18T12:00:00.000Z",
    generatedAt: "2026-07-18T10:00:00.000Z",
    observations: ["No unresolved launch blockers."],
    reversal: EVE_LAUNCH_REVERSAL_CHECK_IDS.map((checkId) => ({
      checkId,
      evidence: evidence(`reversal:${checkId}`),
    })),
    runbooks: EVE_LAUNCH_RUNBOOK_IDS.map((runbookId) => ({
      evidence: evidence(`runbook:${runbookId}`),
      owner: "Eve platform owner",
      path: EVE_LAUNCH_RUNBOOKS[runbookId],
      runbookId,
    })),
    schemaVersion: "eve-launch-manifest-v1",
    slices: EVE_LAUNCH_SLICE_IDS.map((sliceId) => ({
      acceptanceEvidence: evidence(`slice:${sliceId}:acceptance`),
      implementationRevision: target.revision,
      operationalEvidence: evidence(`slice:${sliceId}:operations`),
      responsibleReviewer: `Owner for slice ${sliceId}`,
      runbookId: "activation",
      sliceId,
      status: "implemented",
    })),
    target,
  };
}

function launchAdminSupabase(input: {
  reviews?: Record<string, string>[];
  manifestRows: {
    id: string;
    tenant_id: string;
    document: EveLaunchManifestDocument;
  }[];
}) {
  const tables = strictTableClient({
    eve_launch_manifests: input.manifestRows.map((row) =>
      z.record(z.string(), z.json()).parse(row),
    ),
    eve_launch_permission_grants: [],
    eve_launch_records: [],
    eve_launch_reviews: input.reviews ?? [],
  });

  return createFakeSupabaseClient(async (request) => {
    const { pathname, searchParams } = postgrestRequestUrl(request);
    const table = pathname.replace("/rest/v1/", "");
    const select = z.string().parse(searchParams.get("select"));

    const tenant = z
      .string()
      .startsWith("eq.")
      .parse(searchParams.get("tenant_id"))
      .slice(3);

    const query = tables.from(table).select(select).eq("tenant_id", tenant);

    if (table === "eve_launch_permission_grants") {
      query
        .eq(
          "profile_id",
          z
            .string()
            .startsWith("eq.")
            .parse(searchParams.get("profile_id"))
            .slice(3),
        )
        .eq(
          "permission",
          z
            .string()
            .startsWith("eq.")
            .parse(searchParams.get("permission"))
            .slice(3),
        )
        .eq(
          "is_active",
          z
            .enum(["eq.true", "eq.false"])
            .parse(searchParams.get("is_active")) === "eq.true",
        );
    } else {
      for (const order of z
        .string()
        .parse(searchParams.get("order"))
        .split(",")) {
        const [column, direction] = order.split(".");
        query.order(z.string().parse(column), {
          ascending: direction === "asc",
        });
      }

      const manifestIds = searchParams.get("manifest_id");

      if (manifestIds) {
        query.in("manifest_id", manifestIds.slice(4, -1).split(","));
      }

      const offset = Number(searchParams.get("offset"));

      const limit = z.coerce
        .number()
        .int()
        .positive()
        .parse(searchParams.get("limit"));

      query.range(offset, offset + limit - 1);
    }

    return Response.json((await query).data);
  });
}

function launchRpcClient(
  rpc: (name: string, args: unknown) => Promise<{ data: unknown; error: null }>,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const name = postgrestRequestUrl(input).pathname.replace(
      "/rest/v1/rpc/",
      "",
    );

    const args = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    const result = await rpc(name, args);

    return Response.json(result.data);
  });
}

describe("Eve final launch readiness", () => {
  it("accepts complete, fresh evidence bound to the exact target", () => {
    const result = evaluateEveLaunchReadiness({
      document: validManifest(),
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    expect(result).toMatchObject({
      blockers: [],
      evidenceCount: 72,
      ready: true,
    });
  });

  it("fails closed for missing implementation slices", () => {
    const document = validManifest();
    document.slices = document.slices.filter(
      ({ sliceId }) => sliceId !== "436",
    );

    const result = evaluateEveLaunchReadiness({
      document,
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    expect(result.ready).toBe(false);
    expect(result.blockers).toContain("slice_missing:436");
  });

  it("rejects stale evidence and evidence for a different deployment", () => {
    const document = validManifest();
    const composition1 = document.composition[0];
    assert.isDefined(composition1);
    composition1.evidence.expiresAt = "2026-07-18T10:10:00.000Z";
    const reversal1 = document.reversal[0];
    assert.isDefined(reversal1);
    reversal1.evidence.target = {
      ...target,
      deploymentId: "dpl_other",
    };

    const result = evaluateEveLaunchReadiness({
      document,
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    expect(result.ready).toBe(false);
    const composition2 = document.composition[0];
    assert.isDefined(composition2);
    expect(result.blockers).toContain(
      `composition:${composition2.checkId}_stale`,
    );
    const reversal2 = document.reversal[0];
    assert.isDefined(reversal2);
    expect(result.blockers).toContain(
      `reversal:${reversal2.checkId}_target_mismatch`,
    );
  });

  it("rejects operator-defined evidence freshness that is too permissive", () => {
    const document = validManifest();
    const composition3 = document.composition[0];
    assert.isDefined(composition3);
    composition3.evidence.observedAt = "2026-07-16T10:00:00.000Z";

    const result = evaluateEveLaunchReadiness({
      document,
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    const composition4 = document.composition[0];
    assert.isDefined(composition4);
    expect(result.blockers).toContain(
      `composition:${composition4.checkId}_observation_stale`,
    );
    const composition5 = document.composition[0];
    assert.isDefined(composition5);
    expect(result.blockers).toContain(
      `composition:${composition5.checkId}_freshness_window_too_long`,
    );
  });

  it("rejects draft-only work and revision drift", () => {
    const document = validManifest();
    const slice1 = document.slices[0];
    assert.isDefined(slice1);
    slice1.status = "draft_only";
    const slice2 = document.slices[1];
    assert.isDefined(slice2);
    slice2.implementationRevision = "c".repeat(40);

    const result = evaluateEveLaunchReadiness({
      document,
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    expect(result.blockers).toContain("slice_not_implemented:417");
    expect(result.blockers).toContain("slice_revision_mismatch:418");
  });

  it("hashes semantically identical manifests deterministically", () => {
    const first = validManifest();
    const second = validManifest();
    second.slices.reverse();
    second.composition.reverse();
    second.reversal.reverse();
    second.runbooks.reverse();
    expect(hashEveLaunchManifest(second)).toBe(hashEveLaunchManifest(first));
  });

  it("creates the manifest and audit through one human command on the caller's session, naming no organization or actor", async () => {
    const document = validManifest();

    const evaluation = evaluateEveLaunchReadiness({
      document,
      now: new Date("2026-07-18T10:30:00.000Z"),
    });

    const rpc = vi.fn(async (_name: string, _args: unknown) => ({
      data: {
        audit_id: "43700000-0000-4000-8000-000000000010",
        content_hash: "c".repeat(64),
        created_at: "2026-07-18T10:30:00.000Z",
        created_by_profile_id: "43700000-0000-4000-8000-000000000002",
        document,
        evaluation,
        id: "43700000-0000-4000-8000-000000000006",
        status: "evidence_passed",
        tenant_id: "43700000-0000-4000-8000-000000000001",
      },
      error: null,
    }));

    await createEveLaunchManifestRecord({
      contentHash: "c".repeat(64),
      document,
      sessionClient: launchRpcClient(rpc),
    });

    const manifestId: unknown = expect.any(String);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("create_eve_launch_manifest", {
      p_content_hash: "c".repeat(64),
      p_document: document,
      p_manifest_id: manifestId,
    });
    const firstCall = rpc.mock.calls[0];
    assert.isDefined(firstCall);
    expect(firstCall[1]).not.toHaveProperty("p_evaluation");
  });

  it("expires each due canary through the worker command of its own launch, and counts only what the database expired in the listed organization", async () => {
    const A = "43700000-0000-4000-8000-0000000000a1";
    const B = "43700000-0000-4000-8000-0000000000b1";

    const answers = new Map([
      [
        "43700000-0000-4000-8000-00000000000a",
        {
          tenant_id: A,
          launch_id: "43700000-0000-4000-8000-00000000000a",
          expired: true,
        },
      ],
      [
        "43700000-0000-4000-8000-00000000000b",
        {
          tenant_id: B,
          launch_id: "43700000-0000-4000-8000-00000000000b",
          expired: false,
        },
      ],
      [
        "43700000-0000-4000-8000-00000000000c",
        {
          outcome: "unknown_anchor",
          launch_id: "43700000-0000-4000-8000-00000000000c",
        },
      ],
    ]);

    const rpc = vi.fn(async (name: string, args: unknown) =>
      name === "due_eve_launch_canaries"
        ? {
            data: [
              { id: "43700000-0000-4000-8000-00000000000a", tenant_id: A },
              { id: "43700000-0000-4000-8000-00000000000b", tenant_id: B },
              { id: "43700000-0000-4000-8000-00000000000c", tenant_id: A },
            ],
            error: null,
          }
        : {
            data: answers.get(
              z.object({ p_launch_id: z.string() }).parse(args).p_launch_id,
            ),
            error: null,
          },
    );

    await expect(
      expireEveLaunchCanaries({
        supabaseAdmin: launchRpcClient(rpc),
      }),
    ).resolves.toBe(1);
    expect(rpc.mock.calls.map((call) => call[0])).toEqual([
      "due_eve_launch_canaries",
      "expire_eve_launch_canary",
      "expire_eve_launch_canary",
      "expire_eve_launch_canary",
    ]);
    expect(rpc).not.toHaveBeenCalledWith(
      "expire_eve_launch_canaries",
      expect.anything(),
    );
  });

  it("stops the watchdog when an answer names another organization than the launch it listed", async () => {
    const rpc = vi.fn(async (name: string) =>
      name === "due_eve_launch_canaries"
        ? {
            data: [
              {
                id: "43700000-0000-4000-8000-00000000000a",
                tenant_id: "43700000-0000-4000-8000-0000000000a1",
              },
            ],
            error: null,
          }
        : {
            data: {
              tenant_id: "43700000-0000-4000-8000-0000000000b1",
              launch_id: "43700000-0000-4000-8000-00000000000a",
              expired: true,
            },
            error: null,
          },
    );

    await expect(
      expireEveLaunchCanaries({
        supabaseAdmin: launchRpcClient(rpc),
      }),
    ).rejects.toThrow("another organization");
  });

  it("can reach an earlier ready manifest with its reviews beyond twenty newer imports in this organization", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-18T10:30:00.000Z"));
    const tenantId = "43700000-0000-4000-8000-000000000001";
    const profileId = "43700000-0000-4000-8000-000000000002";
    const document = validManifest();

    const manifestRows = Array.from({ length: 22 }, (_, index) => ({
      audit_id: "43700000-0000-4000-8000-000000000010",
      content_hash: index.toString().padStart(64, "0"),
      created_at:
        index >= 20 ? "2026-07-18T10:00:00.000Z" : "2026-07-18T10:12:00.000Z",
      created_by_profile_id: profileId,
      document,
      evaluation: evaluateEveLaunchReadiness({ document }),
      id: `43700000-0000-4000-8000-0000000000${String(index).padStart(2, "0")}`,
      status: index === 21 ? "ready" : "not_ready",
      tenant_id:
        index === 0 ? "43700000-0000-4000-8000-000000000099" : tenantId,
    }));

    const olderId = "43700000-0000-4000-8000-000000000021";

    const review = {
      created_at: "2026-07-18T10:01:00.000Z",
      decision: "approved",
      manifest_id: olderId,
      reviewer_profile_id: "43700000-0000-4000-8000-000000000003",
      reviewer_role: "security",
      summary: "Security review complete",
      tenant_id: tenantId,
    };

    const supabaseAdmin = launchAdminSupabase({
      manifestRows,
      reviews: [
        ...Array.from({ length: 100 }, (_, index) => ({
          ...review,
          manifest_id: profileId,
          reviewer_profile_id: `43700000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
          created_at: "2026-07-18T10:15:00.000Z",
        })),
        review,
      ],
    });

    const input = { profileId, supabaseAdmin, tenantId };
    const first = await loadEveLaunchAdminView(input);
    expect(first.manifests).toHaveLength(20);
    expect(first.manifests.every((item) => item.status === "not_ready")).toBe(
      true,
    );
    expect(first.hasOlderManifests).toBe(true);
    const next = await loadEveLaunchAdminView({ ...input, manifestPage: 1 });
    expect(next.hasOlderManifests).toBe(false);
    expect(next.manifests).toMatchObject([
      {
        id: olderId,
        status: "ready",
        reviews: [{ summary: review.summary }],
      },
    ]);
  });

  it("re-evaluates stored manifests so expired evidence never reads as ready", async () => {
    const document = validManifest();

    const manifestRow = {
      audit_id: "43700000-0000-4000-8000-000000000010",
      content_hash: hashEveLaunchManifest(document),
      created_at: "2026-07-18T10:30:00.000Z",
      created_by_profile_id: "43700000-0000-4000-8000-000000000002",
      document,
      evaluation: evaluateEveLaunchReadiness({
        document,
        now: new Date("2026-07-18T10:30:00.000Z"),
      }),
      id: "43700000-0000-4000-8000-000000000006",
      status: "ready",
      tenant_id: "43700000-0000-4000-8000-000000000001",
    };

    const loadAdminView = () =>
      loadEveLaunchAdminView({
        profileId: "43700000-0000-4000-8000-000000000002",
        supabaseAdmin: launchAdminSupabase({ manifestRows: [manifestRow] }),
        tenantId: "43700000-0000-4000-8000-000000000001",
      });

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-07-18T10:30:00.000Z"));
    const fresh = await loadAdminView();
    expect(fresh.manifests[0]?.status).toBe("ready");
    expect(fresh.manifests[0]?.evaluation.ready).toBe(true);

    vi.setSystemTime(new Date("2026-07-18T13:00:00.000Z"));
    const stale = await loadAdminView();
    expect(stale.manifests[0]?.status).toBe("expired");
    expect(stale.manifests[0]?.evaluation.ready).toBe(false);
    expect(stale.manifests[0]?.evaluation.blockers).toContain(
      "manifest_expired",
    );
  });

  it("loads the view when an older stored manifest carries a token in a runbook path, withholding that path", async () => {
    const token = [`eyJ${"a".repeat(12)}`, "b".repeat(12), "c".repeat(12)].join(
      ".",
    );

    const row = (id: string, document: EveLaunchManifestDocument) => ({
      audit_id: "43700000-0000-4000-8000-000000000010",
      content_hash: "f".repeat(64),
      created_at: "2026-07-18T10:30:00.000Z",
      created_by_profile_id: "43700000-0000-4000-8000-000000000002",
      document,
      evaluation: {
        blockers: [],
        evaluatedAt: "2026-07-18T10:30:00.000Z",
        evidenceCount: 0,
        ready: false,
      },
      id,
      status: "not_ready",
      tenant_id: "43700000-0000-4000-8000-000000000001",
    });

    const legacy = validManifest();
    const runbook = legacy.runbooks[0];
    assert.isDefined(runbook);
    runbook.path = `docs/guides/operations/eve-launch.md?t=${token}`;
    const valid = validManifest();

    const view = await loadEveLaunchAdminView({
      profileId: "43700000-0000-4000-8000-000000000002",
      supabaseAdmin: launchAdminSupabase({
        manifestRows: [
          {
            ...row("43700000-0000-4000-8000-000000000008", valid),
            tenant_id: "43700000-0000-4000-8000-000000000099",
          },
          row("43700000-0000-4000-8000-000000000006", legacy),
          row("43700000-0000-4000-8000-000000000007", valid),
        ],
      }),
      tenantId: "43700000-0000-4000-8000-000000000001",
    });

    expect(view.manifests.map((manifest) => manifest.id)).toEqual([
      "43700000-0000-4000-8000-000000000006",
      "43700000-0000-4000-8000-000000000007",
    ]);
    expect(view.manifests[1]?.document).toEqual(valid);
    expect(view.manifests[0]?.document.runbooks.slice(1)).toEqual(
      legacy.runbooks.slice(1),
    );
    expect(JSON.stringify(view)).not.toContain(token);
    expect(
      eveLaunchManifestDocumentSchema.safeParse(view.manifests[0]?.document)
        .success,
    ).toBe(true);
  });

  it("allows safe control descriptions but rejects embedded credential values", () => {
    const safeDocument = validManifest();
    const composition6 = safeDocument.composition[0];
    assert.isDefined(composition6);
    composition6.evidence.summary =
      "Secret scanning passed without retaining any matched value.";
    expect(
      eveLaunchManifestDocumentSchema.safeParse(safeDocument).success,
    ).toBe(true);

    const unsafeDocument = validManifest();
    const composition7 = unsafeDocument.composition[0];
    assert.isDefined(composition7);
    composition7.evidence.summary = "api_key=example-sensitive-value";
    expect(
      eveLaunchManifestDocumentSchema.safeParse(unsafeDocument).success,
    ).toBe(false);
  });

  it.each([" ", "\t\n", "\u00A0"])(
    "rejects a whitespace-only runbook path at submission (%j)",
    (path) => {
      const document = validManifest();
      const runbook1 = document.runbooks[0];
      assert.isDefined(runbook1);
      runbook1.path = path;
      const result = eveLaunchManifestDocumentSchema.safeParse(document);
      expect(result.success).toBe(false);
      assert(!result.success);
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
        "runbooks",
        0,
        "path",
      ]);

      const projected = eveLaunchStoredManifestDocumentSchema.parse(document);
      expect(projected.runbooks[0]?.path).toBe("withheld");
      expect(eveLaunchManifestDocumentSchema.safeParse(projected).success).toBe(
        true,
      );
    },
  );

  it("rejects a runbook path that carries a compact token", () => {
    const tokenPath = validManifest();
    const runbook2 = tokenPath.runbooks[0];
    assert.isDefined(runbook2);
    runbook2.path = `docs/guides/operations/eve-launch.md?t=${[
      `eyJ${"a".repeat(12)}`,
      "b".repeat(12),
      "c".repeat(12),
    ].join(".")}`;
    expect(eveLaunchManifestDocumentSchema.safeParse(tokenPath).success).toBe(
      false,
    );
  });

  it("resolves only a configured target bound to the active evaluated model policy", () => {
    vi.stubEnv("EVE_LAUNCH_DEPLOYMENT_ID", target.deploymentId);
    vi.stubEnv("EVE_LAUNCH_ENVIRONMENT", target.environment);
    vi.stubEnv("EVE_LAUNCH_EVAL_CONFIG_REVISION", target.evalConfigRevision);
    vi.stubEnv("EVE_LAUNCH_MIGRATION_VERSION", target.migrationVersion);
    vi.stubEnv("EVE_LAUNCH_MODEL_POLICY_REVISION", target.modelPolicyRevision);
    vi.stubEnv("EVE_LAUNCH_POLICY_VERSION", String(target.policyVersion));
    vi.stubEnv("EVE_LAUNCH_REVISION", target.revision);

    expect(
      resolveEveLaunchRuntimeTarget({
        activeModelPolicy: {
          revision: target.modelPolicyRevision,
          version: target.policyVersion,
        },
        governanceStateVersion: target.governanceStateVersion,
      }),
    ).toEqual(target);
    expect(
      resolveEveLaunchRuntimeTarget({
        activeModelPolicy: {
          revision: "f".repeat(64),
          version: target.policyVersion,
        },
        governanceStateVersion: target.governanceStateVersion,
      }),
    ).toBeUndefined();
  });
});
