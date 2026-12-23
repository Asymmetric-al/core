import {
  emptyAdminClient,
  offlineEveFetch,
  stubEveSession,
} from "./eve-route-fixture";
import { administrator, callerFetch } from "./admin/organization-funds-fixture";
import type { Caller } from "./admin/organization-funds-fixture";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, test, vi } from "vitest";

import { hashEveLaunchManifest } from "../../../../packages/api/src/eve/launch-readiness/manifest-hash";
import {
  EVE_LAUNCH_CANARY_IDS,
  EVE_LAUNCH_COMPOSITION_CHECK_IDS,
  EVE_LAUNCH_REVERSAL_CHECK_IDS,
  EVE_LAUNCH_RUNBOOK_IDS,
  EVE_LAUNCH_RUNBOOKS,
  EVE_LAUNCH_SLICE_IDS,
} from "../../../../packages/api/src/eve/launch-readiness/types";

import type { Json } from "@asym/database/types";
import type {
  EveLaunchEvidence,
  EveLaunchManifestDocument,
  EveLaunchTarget,
} from "../../../../packages/api/src/eve/launch-readiness/types";
import {
  GET,
  POST,
} from "../../../../packages/api/src/eve/launch-readiness/route";

const { confirmed, governance, loadManifest, rpc, sessionRpc } = vi.hoisted(
  () => ({
    confirmed: vi.fn<() => Promise<boolean>>(),
    governance: vi.fn(),
    loadManifest: vi.fn(),
    rpc: vi.fn<
      (
        name: string,
        params: LaunchFields,
      ) => Promise<{ data: unknown; error: unknown }>
    >(),
    sessionRpc:
      vi.fn<
        (
          name: string,
          params: LaunchFields,
        ) => Promise<{ data: unknown; error: unknown }>
      >(),
  }),
);

interface LaunchFields {
  readonly [field: string]: EveLaunchManifestDocument | Json | undefined;
}

const NO_ORGANIZATION_OR_ACTOR = [
  "p_tenant_id",
  "p_actor_id",
  "p_actor_profile_id",
  "p_actor_role",
  "p_initiator_id",
  "p_initiator_type",
  "p_audit_id",
];

const TARGET: EveLaunchTarget = {
  deploymentId: "dpl_verified",
  environment: "production",
  evalConfigRevision: "e".repeat(64),
  governanceStateVersion: 7,
  migrationVersion: "20260718102000_eve_final_launch_verification",
  modelPolicyRevision: "d".repeat(64),
  policyVersion: 4,
  revision: "a".repeat(40),
};

const READY = {
  blockers: [],
  evaluatedAt: "2026-07-18T10:30:00.000Z",
  evidenceCount: 72,
  ready: true,
};

const operator = {
  ...administrator,
  email: "operator@example.test",
  staffRole: "development",
} satisfies Caller;

const MANIFEST_ID = "43700000-0000-4000-8000-000000000006";
const LAUNCH_ID = "43700000-0000-4000-8000-000000000007";
const GRANTEE = "43700000-0000-4000-8000-000000000009";
const REQUEST_ID = "43700000-0000-4000-8000-000000000012";

const NOT_AN_OPERATOR =
  "Forbidden: requires a platform operator whose session passed a second factor";

const ATTESTATION = "43700000-0000-4000-8000-000000000011";

function evidence(reference: string): EveLaunchEvidence {
  return {
    digest: "b".repeat(64),
    expiresAt: "2026-07-18T12:00:00.000Z",
    kind: "test_report",
    observedAt: "2026-07-18T10:00:00.000Z",
    reference,
    result: "passed",
    summary: "Verified against the exact immutable launch target.",
    target: TARGET,
  };
}

function manifest(): EveLaunchManifestDocument {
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
      implementationRevision: TARGET.revision,
      operationalEvidence: evidence(`slice:${sliceId}:operations`),
      responsibleReviewer: `Owner for slice ${sliceId}`,
      runbookId: "activation",
      sliceId,
      status: "implemented",
    })),
    target: TARGET,
  };
}

/** What each launch RPC answers when it succeeds. */
function rpcResult(fn: string, params: LaunchFields) {
  switch (fn) {
    case "create_eve_launch_manifest": {
      return {
        audit_id: "43700000-0000-4000-8000-000000000010",
        content_hash: params.p_content_hash,
        created_at: "2026-07-18T10:30:00.000Z",
        created_by_profile_id: "43700000-0000-4000-8000-000000000002",
        document: params.p_document,
        evaluation: READY,
        id: MANIFEST_ID,
        status: "evidence_passed",
        tenant_id: "43700000-0000-4000-8000-000000000001",
      };
    }

    case "review_eve_launch_manifest": {
      return {
        createdAt: "2026-07-18T10:30:00.000Z",
        decision: "approved",
        manifestId: MANIFEST_ID,
        reviewerProfileId: "43700000-0000-4000-8000-000000000002",
        reviewerRole: "release",
        summary: "Release review passed.",
      };
    }

    case "activate_eve_launch_manifest": {
      return { launchId: LAUNCH_ID, stateVersion: 8 };
    }

    case "engage_eve_emergency_off":
    case "set_eve_release_control": {
      return { stateVersion: 8 };
    }

    case "grant_eve_launch_permission":
    case "close_eve_launch_canary": {
      return null;
    }

    default: {
      throw new Error(`Unexpected launch command ${fn}`);
    }
  }
}

function post(body: LaunchFields) {
  const supabaseAdmin = createFakeSupabaseClient(
    offlineEveFetch(async (input, init) => {
      const call = new Request(input, init);

      if (
        call.method !== "POST" ||
        call.url !==
          "https://example.supabase.co/rest/v1/rpc/attest_eve_launch_runtime"
      ) {
        throw new Error("Unexpected privileged launch request");
      }

      const params = z.record(z.string(), z.json()).parse(await call.json());
      const { data, error } = await rpc("attest_eve_launch_runtime", params);

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    }),
  );

  return runWithOperationResources(
    {
      createAuditLogger,
      getAdminClient: () => ({ client: supabaseAdmin, error: null }),
    },
    () =>
      POST(
        // Typed as the browser sends it: the shared JSON reader refuses an
        // untyped or text/plain body (AL-2677, fix check G1).
        new NextRequest("https://example.test/api/admin/eve/launch-readiness", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer launch-fixture",
            "x-asym-role-class": "staff",
          },
          body: JSON.stringify(body),
        }),
      ),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(READY.evaluatedAt));
  vi.stubEnv("EVE_LAUNCH_DEPLOYMENT_ID", TARGET.deploymentId);
  vi.stubEnv("EVE_LAUNCH_ENVIRONMENT", TARGET.environment);
  vi.stubEnv("EVE_LAUNCH_EVAL_CONFIG_REVISION", TARGET.evalConfigRevision);
  vi.stubEnv("EVE_LAUNCH_MIGRATION_VERSION", TARGET.migrationVersion);
  vi.stubEnv("EVE_LAUNCH_MODEL_POLICY_REVISION", TARGET.modelPolicyRevision);
  vi.stubEnv("EVE_LAUNCH_POLICY_VERSION", String(TARGET.policyVersion));
  vi.stubEnv("EVE_LAUNCH_REVISION", TARGET.revision);

  const requestIds = vi.spyOn(crypto, "randomUUID").mockReturnValue(REQUEST_ID);

  const launchSession = async (url: URL, request: Request) => {
    if (
      url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
      request.headers.get("authorization") !== "Bearer launch-fixture" ||
      request.headers.get("x-asym-tenant") !== operator.tenantId ||
      request.headers.get("x-asym-assignment") !== operator.assignmentId
    ) {
      throw new Error("Unexpected launch client");
    }

    if (request.method === "GET") {
      if (url.searchParams.get("tenant_id") !== `eq.${operator.tenantId}`) {
        throw new Error("Wrong launch tenant");
      }

      if (
        url.pathname === "/rest/v1/eve_launch_manifests" &&
        (url.searchParams.get("id") === `eq.${MANIFEST_ID}` ||
          url.searchParams.get("offset") === "20")
      ) {
        loadManifest();
        const document = manifest();

        return Response.json([
          {
            audit_id: "43700000-0000-4000-8000-000000000010",
            content_hash: hashEveLaunchManifest(document),
            created_at: READY.evaluatedAt,
            created_by_profile_id: "43700000-0000-4000-8000-000000000002",
            document,
            evaluation: READY,
            id: MANIFEST_ID,
            status: "ready",
            tenant_id: "43700000-0000-4000-8000-000000000001",
          },
        ]);
      }

      if (
        [
          "/rest/v1/eve_launch_manifests",
          "/rest/v1/eve_launch_records",
          "/rest/v1/eve_launch_reviews",
          "/rest/v1/eve_launch_permission_grants",
        ].includes(url.pathname)
      ) {
        return Response.json([]);
      }

      throw new Error("Unexpected launch query");
    }

    if (
      request.method !== "POST" ||
      !url.pathname.startsWith("/rest/v1/rpc/")
    ) {
      throw new Error("Unexpected launch command");
    }

    const name = url.pathname.slice("/rest/v1/rpc/".length);
    const params = z.record(z.string(), z.json()).parse(await request.json());

    if (name === "platform_operator_session") {
      z.strictObject({}).parse(params);

      return (await confirmed())
        ? Response.json({ operator_id: operator.userId })
        : Response.json({ code: "42501", message: "refused" }, { status: 403 });
    }

    if (name === "read_eve_governance_snapshot_for_session") {
      governance(params);

      return Response.json({
        release_enabled: true,
        emergency_off: false,
        kill_switch_state: {
          all_automation: false,
          active_runs: false,
          github_actions: false,
          production_writes: false,
          sandbox_networking: false,
          dynamic_workflows: false,
          model_policy_changes: false,
          force_approval: false,
        },
        policy_status: "ready",
        policy_summary: null,
        state_version: 7,
        updated_at: READY.evaluatedAt,
      });
    }

    if (name === "read_eve_model_policy_catalog") {
      return Response.json({
        policies: [
          {
            status: "active",
            eval_status: "passed",
            policy_hash: TARGET.modelPolicyRevision,
            version: TARGET.policyVersion,
          },
        ],
      });
    }

    if (
      ![
        "grant_eve_launch_permission",
        "close_eve_launch_canary",
        "review_eve_launch_manifest",
        "activate_eve_launch_manifest",
        "create_eve_launch_manifest",
        "engage_eve_emergency_off",
        "set_eve_release_control",
      ].includes(name)
    ) {
      throw new Error("Unexpected launch mutation");
    }

    const { data, error } = await sessionRpc(name, params);

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  };

  const transport = vi.fn<typeof fetch>(
    callerFetch(operator, launchSession, "launch-fixture"),
  );

  vi.stubGlobal("fetch", transport);

  sessionRpc.mockImplementation(async (fn: string, params: LaunchFields) => ({
    data: rpcResult(fn, params),
    error: null,
  }));
  rpc.mockImplementation(async (fn: string) =>
    fn === "attest_eve_launch_runtime"
      ? { data: ATTESTATION, error: null }
      : { data: null, error: { message: `unexpected ${fn}` } },
  );

  return () => {
    requestIds.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.useRealTimers();

    for (const result of transport.mock.settledResults) {
      if (result.type !== "fulfilled") {
        throw new Error("Unexpected launch RPC", { cause: result.value });
      }
    }
  };
});

describe("launch manifest pages", () => {
  function getPage(page: string) {
    return GET(
      new NextRequest(
        `https://example.test/api/admin/eve/launch-readiness?manifestPage=${page}`,
        {
          headers: {
            authorization: "Bearer launch-fixture",
            "x-asym-role-class": "staff",
          },
        },
      ),
    );
  }

  it("loads older evidence on the operator's session and refuses invalid pages", async () => {
    confirmed.mockResolvedValue(true);
    const response = await getPage("1");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      manifests: [{ id: MANIFEST_ID, status: "ready" }],
    });
    await expect(getPage("-1")).resolves.toHaveProperty("status", 400);
    confirmed.mockResolvedValue(false);
    await expect(getPage("1")).resolves.toHaveProperty("status", 403);
  });
});

describe("launch safety control authority", () => {
  it.each([
    ["tenant administrator", false],
    ["listed operator at aal1", false],
    ["listed operator at aal2", true],
  ] as const)("checks each safety mode for a %s", async (_actor, passed) => {
    confirmed.mockResolvedValue(passed);

    for (const mode of ["emergency_off", "disable", "clear_emergency"]) {
      confirmed.mockClear();
      rpc.mockClear();
      sessionRpc.mockClear();

      const response = await post({
        kind: "safety_control",
        mode,
        expectedStateVersion: 1,
        reason: "Release safety review",
      });

      const needsOperator = mode !== "emergency_off";
      expect(confirmed).toHaveBeenCalledOnce();
      expect(rpc).not.toHaveBeenCalled();

      expect(response.status).toBe(passed ? 200 : 403);
      expect(sessionRpc.mock.calls).toEqual(
        passed
          ? [
              [
                needsOperator
                  ? "set_eve_release_control"
                  : "engage_eve_emergency_off",
                needsOperator
                  ? {
                      p_mode: mode,
                      p_expected_state_version: 1,
                      p_reason: "Release safety review",
                    }
                  : {
                      p_expected_state_version: 1,
                      p_reason: "Release safety review",
                    },
              ],
            ]
          : [],
      );
    }
  });
});

/**
 * Review 4650094344 on #2741 (AL-2675 WP2c). Eve's SQL, called with the
 * service key, accepts its platform actor (`super_admin`) by the operator list
 * and a live row in the tenant alone: it cannot see the session's second
 * factor. The shared operator check is the only place that does, so every
 * launch step of the platform is refused at the route, before any control or
 * RPC runs, unless that check passed. ADR-0241: a tenant administrator gets
 * no exemption, neither a manifest nor emergency off.
 */
describe("the launch steps of the platform need the shared operator check", () => {
  const steps: [string, LaunchFields, string, LaunchFields][] = [
    [
      "a launch review",
      {
        kind: "review",
        decision: "approved",
        manifestId: MANIFEST_ID,
        reviewerRole: "release",
        summary: "Release review passed.",
      },
      "review_eve_launch_manifest",
      { p_decision: "approved" },
    ],
    [
      "a launch permission grant",
      {
        kind: "permission",
        enabled: true,
        permission: "release.review",
        profileId: GRANTEE,
        reason: "Release reviewer for the canary",
      },
      "grant_eve_launch_permission",
      { p_permission: "release.review" },
    ],
    [
      "an activation",
      {
        kind: "activate",
        expectedStateVersion: 7,
        justification: "Every readiness check passed.",
        manifestId: MANIFEST_ID,
      },
      "activate_eve_launch_manifest",
      { p_attestation_id: ATTESTATION },
    ],
    [
      "a canary close",
      {
        kind: "canary",
        launchId: LAUNCH_ID,
        reason: "Canary observed for the full window.",
        results: Object.fromEntries(
          EVE_LAUNCH_CANARY_IDS.map((id) => [id, true]),
        ),
        status: "completed",
      },
      "close_eve_launch_canary",
      { p_launch_id: LAUNCH_ID },
    ],
    [
      "disabling release",
      {
        kind: "safety_control",
        mode: "disable",
        expectedStateVersion: 7,
        reason: "Release safety review",
      },
      "set_eve_release_control",
      { p_mode: "disable" },
    ],
    [
      "clearing emergency off",
      {
        kind: "safety_control",
        mode: "clear_emergency",
        expectedStateVersion: 7,
        reason: "Release safety review",
      },
      "set_eve_release_control",
      { p_mode: "clear_emergency" },
    ],
    [
      "a manifest submission",
      { kind: "manifest", document: manifest() },
      "create_eve_launch_manifest",
      { p_content_hash: hashEveLaunchManifest(manifest()) },
    ],
    [
      "engaging emergency off",
      {
        kind: "safety_control",
        mode: "emergency_off",
        expectedStateVersion: 7,
        reason: "Release safety review",
      },
      "engage_eve_emergency_off",
      { p_reason: "Release safety review" },
    ],
  ];

  it.each(steps)(
    "refuses %s from a listed operator at aal1 with 403, before any control or RPC runs",
    async (_step, body) => {
      confirmed.mockResolvedValue(false);
      const response = await post(body);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error: NOT_AN_OPERATOR,
        requestId: REQUEST_ID,
      });
      expect(confirmed).toHaveBeenCalledOnce();
      expect(rpc).not.toHaveBeenCalled();
      expect(sessionRpc).not.toHaveBeenCalled();
      expect(governance).not.toHaveBeenCalled();
      expect(loadManifest).not.toHaveBeenCalled();
    },
  );

  it.each(steps)(
    "lets a listed operator at aal2 reach %s's platform command on the caller's own session, naming no organization or actor",
    async (_step, body, fn, expectedParams) => {
      confirmed.mockResolvedValue(true);
      const response = await post(body);
      expect(response.status).toBe(200);
      expect(confirmed).toHaveBeenCalledOnce();

      const activation = fn === "activate_eve_launch_manifest";

      const attestation = [
        "attest_eve_launch_runtime",
        {
          p_tenant_id: operator.tenantId,
          p_manifest_id: MANIFEST_ID,
          p_operator_id: operator.userId,
          p_target: TARGET,
        },
      ];

      expect(rpc.mock.calls).toEqual(activation ? [attestation] : []);
      expect(sessionRpc).toHaveBeenCalledOnce();
      const firstCall = sessionRpc.mock.calls[0];
      assert.isDefined(firstCall);
      expect(firstCall[0]).toBe(fn);

      for (const key of NO_ORGANIZATION_OR_ACTOR) {
        expect(firstCall[1]).not.toHaveProperty(key);
      }

      expect(firstCall[1]).toMatchObject(expectedParams);
      expect(firstCall[1]).not.toHaveProperty("p_deployment_id");
    },
  );

  it("does not activate when the server cannot attest its deployment", async () => {
    confirmed.mockResolvedValue(true);
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "refused" },
    });
    const step = steps[2];
    assert.isDefined(step);
    const response = await post(step[1]);
    expect(response.status).toBe(500);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "attest_eve_launch_runtime",
      expect.anything(),
    );
    expect(sessionRpc).not.toHaveBeenCalled();
  });

  it("answers a launch record that already exists (23505) with 409", async () => {
    confirmed.mockResolvedValue(true);
    sessionRpc.mockResolvedValue({
      data: null,
      error: { code: "23505", message: "eve_launch_manifest_exists" },
    });
    const response = await post({ kind: "manifest", document: manifest() });
    expect(response.status).toBe(409);
  });

  it("answers an operator whose staff session has ended with 401 SESSION_EXPIRED", async () => {
    confirmed.mockResolvedValue(true);
    sessionRpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        hint: "SESSION_EXPIRED",
        message: "Staff verification required.",
      },
    });
    const step1 = steps[0];
    assert.isDefined(step1);
    const response = await post(step1[1]);
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toMatchObject({
      code: "SESSION_EXPIRED",
    });
  });

  it("refuses a tenant administrator a manifest and emergency off (ADR-0241)", async () => {
    confirmed.mockResolvedValue(false);

    for (const body of [
      { kind: "manifest", document: manifest() },
      {
        kind: "safety_control",
        mode: "emergency_off",
        expectedStateVersion: 7,
        reason: "Release safety review",
      },
    ]) {
      const refused = await post(body);
      expect(refused.status).toBe(403);
      await expect(refused.json()).resolves.toEqual({
        error: NOT_AN_OPERATOR,
        requestId: REQUEST_ID,
      });
    }

    expect(sessionRpc).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
    expect(confirmed).toHaveBeenCalledTimes(2);
  });

  it("lets a confirmed operator submit a manifest and engage emergency off on the caller's own session", async () => {
    confirmed.mockResolvedValue(true);
    const submitted = await post({ kind: "manifest", document: manifest() });
    expect(submitted.status).toBe(200);
    const manifestId: unknown = expect.any(String);
    expect(sessionRpc).toHaveBeenCalledWith(
      "create_eve_launch_manifest",
      expect.objectContaining({
        p_content_hash: hashEveLaunchManifest(manifest()),
        p_manifest_id: manifestId,
      }),
    );

    for (const key of NO_ORGANIZATION_OR_ACTOR) {
      const firstCall6 = sessionRpc.mock.calls[0];
      assert.isDefined(firstCall6);
      expect(firstCall6[1]).not.toHaveProperty(key);
    }

    const engaged = await post({
      kind: "safety_control",
      mode: "emergency_off",
      expectedStateVersion: 7,
      reason: "Release safety review",
    });

    expect(engaged.status).toBe(200);
    expect(sessionRpc).toHaveBeenCalledWith("engage_eve_emergency_off", {
      p_expected_state_version: 7,
      p_reason: "Release safety review",
    });
    expect(rpc).not.toHaveBeenCalled();
    expect(confirmed).toHaveBeenCalledTimes(2);
  });
});

test("gates the deployed launch POST before opening the attestation client", async () => {
  const getAdminClient = vi.fn(() => ({
    client: emptyAdminClient(),
    error: null,
  }));

  const run = () =>
    runWithOperationResources({ createAuditLogger, getAdminClient }, () =>
      POST(
        new NextRequest("https://example.test/api/admin/eve/launch-readiness", {
          method: "POST",
          headers: {
            authorization: "Bearer session",
            "x-asym-role-class": "staff",
            "content-type": "application/json",
          },
          body: JSON.stringify({}),
        }),
      ),
    );

  let allowed = false;

  const check = vi.fn(async (url: URL, request: Request) => {
    if (url.pathname !== "/rest/v1/rpc/platform_operator_session") {
      throw new Error("Unexpected launch gate request");
    }

    z.strictObject({}).parse(await request.json());

    return allowed
      ? Response.json({ operator_id: administrator.userId })
      : Response.json({ code: "42501", message: "refused" }, { status: 403 });
  });

  stubEveSession(administrator, check);
  expect((await run()).status).toBe(403);
  expect(getAdminClient).not.toHaveBeenCalled();
  allowed = true;
  expect((await run()).status).toBe(400);
  expect(getAdminClient).toHaveBeenCalledOnce();
  expect(check).toHaveBeenCalledTimes(2);
});
