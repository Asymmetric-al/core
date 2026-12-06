import { describe, expect, it, vi } from "vitest";

import { eveRetentionIncompleteRunAnswerSchema } from "../../../../packages/api/src/eve/retention/answer";

import type { AuthenticatedContext } from "@asym/auth/context";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000001",
  profileId: "00000000-0000-4000-8000-000000000002",
  role: "admin",
  memberships: [],
  isAuthenticated: true,
} as AuthenticatedContext;

const superAdminAuth = {
  ...auth,
  role: "super_admin",
} as AuthenticatedContext;

describe("Eve retention controls", () => {
  const ARTIFACT = "00000000-0000-4000-8000-0000000000a1";
  const PENDING_PATH = `${auth.tenantId}/${auth.profileId}/${ARTIFACT}.json`;
  const EXPIRES = "2027-01-01T00:00:00.000Z";
  type Reply = { data: unknown; error: Record<string, unknown> | null };

  function callerRpc(...replies: Reply[]) {
    const rpc = vi.fn();
    for (const reply of replies) rpc.mockResolvedValueOnce(reply);
    return rpc;
  }
  const prepared = (storagePath = PENDING_PATH): Reply => ({
    data: { artifactId: ARTIFACT, storagePath, expiresAt: EXPIRES },
    error: null,
  });
  const completed: Reply = {
    data: { artifactId: ARTIFACT, completed: true },
    error: null,
  };
  const abandoned: Reply = {
    data: { artifactId: ARTIFACT, abandoned: true },
    error: null,
  };
  const checkFailed: Reply = {
    data: null,
    error: { code: "23514", message: "violates check constraint" },
  };

  it("redacts content before uploading it to the private path the database chose, and names no organization or actor", async () => {
    const rpc = callerRpc(prepared(), completed);
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn();
    const storageFrom = vi.fn(() => ({ upload, remove }));
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");
    const result = await storeEveReplayArtifact({
      artifactKind: "replay",
      content: JSON.stringify({
        email: "admin@example.com",
        detail: "Bearer secret",
        response: "private model response",
        messages: [
          { role: "user", content: "private user prompt" },
          {
            role: "assistant",
            content: [{ type: "text", text: "private assistant reply" }],
          },
        ],
      }),
      redactedSummary: "Failure for admin@example.com with Bearer secret",
      sessionClient: { rpc } as never,
      supabaseAdmin: {
        storage: { from: storageFrom },
      } as unknown as AdminSupabaseClient,
    });
    expect(rpc.mock.calls[0]?.[0]).toBe("prepare_eve_replay_artifact");
    const params = rpc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(Object.keys(params).sort()).toEqual([
      "p_artifact_kind",
      "p_redacted_summary",
      "p_run_id",
    ]);
    expect(params).toMatchObject({ p_artifact_kind: "replay", p_run_id: null });
    expect(params.p_redacted_summary).toContain("[redacted-email]");
    expect(params.p_redacted_summary).not.toContain("admin@example.com");
    expect(storageFrom).toHaveBeenCalledWith("eve-replay-artifacts");
    expect(upload.mock.calls[0]?.[0]).toBe(PENDING_PATH);
    const uploadedBody = upload.mock.calls[0]?.[1] as string;
    expect(uploadedBody).not.toContain("admin@example.com");
    expect(uploadedBody).not.toContain("Bearer secret");
    expect(uploadedBody).not.toContain("private model response");
    expect(uploadedBody).not.toContain("private user prompt");
    expect(uploadedBody).not.toContain("private assistant reply");
    expect(JSON.parse(uploadedBody)).toMatchObject({
      messages: [
        { role: "user", content: "[redacted]" },
        { role: "assistant", content: "[redacted]" },
      ],
    });
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(rpc).toHaveBeenNthCalledWith(2, "complete_eve_replay_artifact", {
      p_artifact_id: ARTIFACT,
      p_content_type: "application/json",
      p_byte_size: result.byteSize,
      p_sha256: result.sha256,
    });
    expect(result).toMatchObject({ artifactId: ARTIFACT, expiresAt: EXPIRES });
  });

  it("redacts labeled prompt, response, and transcript text in debug artifacts", async () => {
    const rpc = callerRpc(
      prepared(PENDING_PATH.replace(/\.json$/, ".txt")),
      completed,
    );
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await storeEveReplayArtifact({
      artifactKind: "debug",
      content: [
        "status: failed",
        "prompt:",
        "private model prompt",
        "with a multiline continuation",
        "response =",
        "private model response",
        "User: private transcript request",
        "private transcript continuation",
        "Assistant: private transcript reply",
      ].join("\n"),
      redactedSummary: "Safe debug artifact",
      sessionClient: { rpc } as never,
      supabaseAdmin: {
        storage: { from: () => ({ upload }) },
      } as unknown as AdminSupabaseClient,
    });

    const uploadedBody = upload.mock.calls[0]?.[1] as string;
    expect(uploadedBody).toContain("status: failed");
    expect(uploadedBody).not.toContain("private model prompt");
    expect(uploadedBody).not.toContain("multiline continuation");
    expect(uploadedBody).not.toContain("private model response");
    expect(uploadedBody).not.toContain("private transcript request");
    expect(uploadedBody).not.toContain("private transcript continuation");
    expect(uploadedBody).not.toContain("private transcript reply");
    expect(uploadedBody.match(/\[redacted\]/g)).toHaveLength(4);
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "complete_eve_replay_artifact",
      expect.objectContaining({ p_content_type: "text/plain" }),
    );
  });

  it("rejects gateway telemetry bodies before registering or uploading them", async () => {
    const rpc = vi.fn();
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "gateway_telemetry",
        content: JSON.stringify({ prompt: "private prompt" }),
        redactedSummary: "Gateway telemetry",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects replay artifacts associated with a run owned by another profile", async () => {
    const rpc = callerRpc({
      data: null,
      error: { code: "P0001", message: "eve_replay_run_owner_mismatch" },
    });
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Safe replay artifact",
        runId: "00000000-0000-4000-8000-000000000003",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).toHaveBeenCalledWith("prepare_eve_replay_artifact", {
      p_run_id: "00000000-0000-4000-8000-000000000003",
      p_artifact_kind: "replay",
      p_redacted_summary: "Safe replay artifact",
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects oversized encoded bodies before registering or uploading them", async () => {
    const rpc = vi.fn();
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "debug",
        content: "é".repeat(2_500_001),
        redactedSummary: "Oversized debug artifact",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("uploads nothing when the database's answer to prepare lacks the artifact's id or path", async () => {
    const rpc = callerRpc({ data: { expiresAt: EXPIRES }, error: null });
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Replay artifact",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toThrow("eve_retention_mutation_failed");
    expect(upload).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("abandons the pending artifact through the caller's own command when the upload fails, and says the upload failed", async () => {
    const rpc = callerRpc(prepared(), abandoned);
    const upload = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "storage unavailable" },
    });
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Replay artifact",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toThrow("storage unavailable");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, "abandon_eve_replay_artifact", {
      p_artifact_id: ARTIFACT,
    });
  });

  it("keeps pending metadata when completion and Storage cleanup both fail", async () => {
    const rpc = callerRpc(prepared(), checkFailed);
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "storage unavailable" },
    });
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Failed replay artifact",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload, remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toThrow("eve_replay_artifact_storage_cleanup_failed");

    expect(remove).toHaveBeenCalledWith([PENDING_PATH]);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("abandons pending metadata through the caller's own command only after failed completion cleanup succeeds", async () => {
    const rpc = callerRpc(prepared(), checkFailed, abandoned);
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Failed replay artifact",
        sessionClient: { rpc } as never,
        supabaseAdmin: {
          storage: { from: () => ({ upload, remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });

    expect(remove).toHaveBeenCalledWith([PENDING_PATH]);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenNthCalledWith(3, "abandon_eve_replay_artifact", {
      p_artifact_id: ARTIFACT,
    });
  });

  it("sets and clears a hold through the caller's own commands, naming the hold and no organization or actor", async () => {
    const HOLD = "00000000-0000-4000-8000-0000000000b1";
    const RUN = "00000000-0000-4000-8000-0000000000c1";
    const rpc = callerRpc(
      { data: { holdId: HOLD }, error: null },
      { data: { holdId: HOLD, cleared: true }, error: null },
    );
    const { clearEveRetentionHold, setEveRetentionHold } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      setEveRetentionHold({
        holdType: "legal",
        reason: "Kept for review",
        scopeType: "run_summary",
        sessionClient: { rpc } as never,
        targetId: RUN,
      }),
    ).resolves.toBe(HOLD);
    await clearEveRetentionHold({
      holdId: HOLD,
      reason: "Review finished",
      sessionClient: { rpc } as never,
    });
    expect(rpc.mock.calls).toEqual([
      [
        "set_eve_retention_hold",
        {
          p_hold_type: "legal",
          p_scope_type: "run_summary",
          p_target_id: RUN,
          p_reason: "Kept for review",
        },
      ],
      [
        "clear_eve_retention_hold",
        { p_hold_id: HOLD, p_reason: "Review finished" },
      ],
    ]);
  });

  it.each([
    ["an expired staff session", 401, "42501", "SESSION_EXPIRED"],
    ["a missing fresh proof", 403, "42501", "FRESH_PROOF_REQUIRED"],
    ["a missing capability", 403, "42501", undefined],
    ["a request with no organization", 403, "22004", undefined],
  ])(
    "a hold command refused for %s answers %i and writes nothing more",
    async (_name, status, code, hint) => {
      const rpc = callerRpc({
        data: null,
        error: { code, hint, message: "refused" },
      });
      const { setEveRetentionHold } =
        await import("../../../../packages/api/src/eve/retention/control");

      const refusal = await setEveRetentionHold({
        holdType: "legal",
        reason: "Kept",
        scopeType: "category",
        sessionClient: { rpc } as never,
        targetId: "audit_record",
      }).catch((error: unknown) => error);
      expect(refusal).toMatchObject({ status });
      if (hint) expect(refusal).toMatchObject({ code: hint });
      if (hint === "FRESH_PROOF_REQUIRED")
        expect(refusal).toMatchObject({
          headers: expect.objectContaining({
            "x-asym-fresh-proof": "required",
          }),
        });
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["missing_eve_retention_hold", 404, "P0002"],
    ["duplicate key value violates unique constraint", 409, "23505"],
    ["invalid_eve_retention_scope", 400, "22023"],
  ])("a hold command answered %s answers %i", async (message, status, code) => {
    const rpc = callerRpc({ data: null, error: { code, message } });
    const { clearEveRetentionHold } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      clearEveRetentionHold({
        holdId: "00000000-0000-4000-8000-0000000000b1",
        reason: "Done",
        sessionClient: { rpc } as never,
      }),
    ).rejects.toMatchObject({ status });
  });

  const ROUTE_BOUNDARIES = [
    "@asym/auth/context",
    "@asym/database/supabase/admin",
    "@asym/database/supabase/server",
    "@asym/lib/audit/logger",
  ] as const;

  async function retentionRoute(input: {
    auth: () => AuthenticatedContext;
    serviceKey: unknown;
    sessionClient: unknown;
  }) {
    vi.resetModules();
    const createClient = vi.fn(
      async (..._args: unknown[]) => input.sessionClient,
    );
    vi.doMock("@asym/auth/context", async () => {
      const actual =
        await vi.importActual<typeof import("@asym/auth/context")>(
          "@asym/auth/context",
        );
      return {
        ...actual,
        getAuthContext: vi.fn(async () => input.auth()),
      } satisfies typeof actual;
    });
    vi.doMock("@asym/database/supabase/admin", async () => {
      const actual = await vi.importActual<
        typeof import("@asym/database/supabase/admin")
      >("@asym/database/supabase/admin");
      return {
        ...actual,
        getAdminClient: () => ({
          client: input.serviceKey as AdminSupabaseClient,
          error: null,
        }),
      } satisfies typeof actual;
    });
    vi.doMock("@asym/database/supabase/server", async () => {
      const actual = await vi.importActual<
        typeof import("@asym/database/supabase/server")
      >("@asym/database/supabase/server");
      return {
        ...actual,
        createClient: createClient as unknown as typeof actual.createClient,
      } satisfies typeof actual;
    });
    vi.doMock("@asym/lib/audit/logger", async () => {
      const actual = await vi.importActual<
        typeof import("@asym/lib/audit/logger")
      >("@asym/lib/audit/logger");
      return {
        ...actual,
        createAuditLogger: vi.fn(
          () => ({}) as ReturnType<typeof actual.createAuditLogger>,
        ),
      } satisfies typeof actual;
    });
    const { POST } =
      await import("../../../../packages/api/src/eve/retention/route");
    return { POST, createClient };
  }

  function unmockRetentionRoute() {
    for (const specifier of ROUTE_BOUNDARIES) vi.doUnmock(specifier);
    vi.resetModules();
  }

  function retentionRequest(body: unknown, session: boolean) {
    return new Request("http://localhost/api/admin/eve/retention", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(session ? { cookie: "sb-127-auth-token=session" } : {}),
      },
      body: JSON.stringify(body),
    }) as never;
  }

  const administrator = {
    ...auth,
    memberships: [
      {
        tenantId: auth.tenantId,
        role: "staff",
        staffRole: "development",
        isActive: true,
        isTenantAdmin: true,
      },
    ],
    assignment: { tenantId: auth.tenantId, assignmentId: "asg-1" },
  } as unknown as AuthenticatedContext;

  const untouchableServiceKey = new Proxy(
    {},
    {
      get: (_target, key) => {
        throw new Error(`service-key client used: ${String(key)}`);
      },
    },
  );

  it("the route runs the artifact and hold commands as the caller's own session, and refuses a request with no session or no assignment before any command", async () => {
    let current: AuthenticatedContext = administrator;
    const sessionClient = {
      rpc: vi.fn(async () => ({ data: { holdId: "hold-1" }, error: null })),
    };
    try {
      const { POST, createClient } = await retentionRoute({
        auth: () => current,
        serviceKey: untouchableServiceKey,
        sessionClient,
      });
      const send = (session: boolean) =>
        POST(
          retentionRequest(
            {
              action: "set_hold",
              holdType: "legal",
              scopeType: "category",
              targetId: "audit_record",
              reason: "Kept for review",
            },
            session,
          ),
        );

      const noSession = await send(false);
      expect(noSession.status).toBe(401);
      expect(await noSession.json()).toMatchObject({
        code: "SESSION_REQUIRED",
      });

      current = {
        ...administrator,
        assignment: null,
      } as unknown as AuthenticatedContext;
      expect((await send(true)).status).toBe(403);
      expect(createClient).not.toHaveBeenCalled();
      expect(sessionClient.rpc).not.toHaveBeenCalled();

      current = administrator;
      const held = await send(true);
      expect(held.status).toBe(200);
      expect(await held.json()).toMatchObject({ result: { holdId: "hold-1" } });
      expect(createClient).toHaveBeenCalledOnce();
      expect(createClient.mock.calls[0]?.[0]).toEqual({
        tenantId: auth.tenantId,
        assignmentId: "asg-1",
      });
      expect(sessionClient.rpc).toHaveBeenCalledExactlyOnceWith(
        "set_eve_retention_hold",
        {
          p_hold_type: "legal",
          p_scope_type: "category",
          p_target_id: "audit_record",
          p_reason: "Kept for review",
        },
      );
    } finally {
      unmockRetentionRoute();
    }
  });

  const T = auth.tenantId;
  type Answer = (args: Record<string, unknown>) => unknown;

  function runRpc(answers: Record<string, Answer>) {
    return vi.fn(async (name: string, args: Record<string, unknown> = {}) => {
      const answer = answers[name];
      if (!answer)
        return { data: null, error: { message: `unexpected ${name}` } };
      const value = answer(args);
      return value instanceof Error
        ? {
            data: null,
            error: {
              message: value.message,
              code: (value as Error & { code?: string }).code,
            },
          }
        : { data: value, error: null };
    });
  }

  const quiet: Record<string, Answer> = {
    expired_eve_replay_artifacts: () => [],
    expired_eve_retention_records: () => [],
    expire_eve_unowned_retention_records: () => ({
      auditEvents: 0,
      runSummaries: 0,
      referenced: 0,
    }),
    expired_eve_notification_records: () => [],
    expired_eve_launch_manifests: () =>
      ["m1", "m2", "m3", "m4"].map((id) => ({ id, tenant_id: T })),
    expire_eve_launch_manifest: ({ p_manifest_id: id }) => ({
      tenant_id: T,
      manifest_id: id,
      removed: true,
    }),
  };

  async function runWith(
    rpc: ReturnType<typeof runRpc>,
    remove = vi.fn(async () => ({ data: [], error: null })),
    limit = 100,
  ) {
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");
    return runEveRetentionExpiry({
      auth: superAdminAuth,
      limit,
      platformOperator: true,
      supabaseAdmin: {
        rpc,
        storage: { from: () => ({ remove }) },
      } as unknown as AdminSupabaseClient,
    });
  }

  it("serves each listed artifact by itself: claimed and begun in one call, removed, then finalized; a failed removal is released; an artifact answered busy, held or gone is left, and what remains is said", async () => {
    const remove = vi.fn(async (paths: string[]) =>
      paths[0] === "b.json"
        ? { data: null, error: { message: "transient" } }
        : { data: [], error: null },
    );
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () =>
        ["a", "b", "busy", "held", "gone"].map((id) => ({ id, tenant_id: T })),
      claim_eve_replay_artifact_expiry: ({ p_artifact_id: id }) =>
        id === "gone"
          ? { outcome: "unknown_anchor", artifact_id: id }
          : id === "busy"
            ? { tenant_id: T, artifact_id: id, claimed: false, busy: true }
            : id === "held"
              ? { tenant_id: T, artifact_id: id, claimed: false }
              : {
                  tenant_id: T,
                  artifact_id: id,
                  claimed: true,
                  storage_bucket: "eve-replay-artifacts",
                  storage_path: `${String(id)}.json`,
                },
      release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        released: true,
      }),
      finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        expired: true,
      }),
    });

    const result = await runWith(rpc, remove);

    expect(result).toMatchObject({
      claimedArtifacts: 2,
      expiredArtifacts: 1,
      releasedArtifacts: 1,
      artifacts: { listed: 5, skipped: 3, failed: 0, remaining: true },
      failedSteps: [],
    });
    expect(rpc).toHaveBeenCalledWith("expired_eve_replay_artifacts", {
      p_limit: 101,
    });
    expect(remove).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledWith("finalize_eve_replay_artifact_expiry", {
      p_artifact_id: "a",
    });
    expect(rpc).toHaveBeenCalledWith("release_eve_replay_artifact_deletion", {
      p_artifact_id: "b",
    });
    expect(rpc).not.toHaveBeenCalledWith(
      "finalize_eve_replay_artifact_expiry",
      { p_artifact_id: "b" },
    );
  });

  it("expires each listed record by itself, counts what is referenced or busy, says truly whether records remain, and carries the unowned step's counts to the operator", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_retention_records: () => [
        { kind: "audit_event", id: "e1", tenant_id: T },
        { kind: "audit_event", id: "e2", tenant_id: T },
        { kind: "audit_event", id: "e3", tenant_id: T },
        { kind: "run_summary", id: "s1", tenant_id: T },
      ],
      expire_eve_audit_event: ({ p_audit_event_id: id }) =>
        id === "e2"
          ? {
              tenant_id: T,
              audit_event_id: id,
              expired: false,
              referenced: true,
            }
          : { tenant_id: T, audit_event_id: id, expired: true },
      expire_eve_run_summary: ({ p_run_summary_id: id }) => ({
        tenant_id: T,
        run_summary_id: id,
        expired: false,
        busy: true,
      }),
      expire_eve_unowned_retention_records: () => ({
        auditEvents: 2,
        runSummaries: 1,
        referenced: 1,
      }),
    });

    const result = await runWith(rpc, undefined, 2);

    expect(rpc).toHaveBeenCalledWith("expired_eve_retention_records", {
      p_limit: 3,
    });
    expect(result.records).toEqual({
      listed: 3,
      expired: 1,
      referenced: 1,
      skipped: 1,
      failed: 0,
      failures: [],
      remaining: true,
    });
    expect(rpc).not.toHaveBeenCalledWith("expire_eve_audit_event", {
      p_audit_event_id: "e3",
    });
    expect(rpc).toHaveBeenCalledWith("expire_eve_unowned_retention_records", {
      p_limit: 2,
    });
    expect(result.unowned).toEqual({
      auditEvents: 2,
      runSummaries: 1,
      referenced: 1,
    });
    expect(result.failedSteps).toEqual([]);
  });

  it("late item 4: a record answered for another organization than its listed one ends the record step with that cause, asks no further record, and the run goes on to the next steps", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_retention_records: () => [
        { kind: "audit_event", id: "e1", tenant_id: T },
        { kind: "audit_event", id: "e2", tenant_id: T },
      ],
      expire_eve_audit_event: ({ p_audit_event_id: id }) => ({
        tenant_id: id === "e1" ? "00000000-0000-4000-8000-0000000000ff" : T,
        audit_event_id: id,
        expired: true,
      }),
    });

    const result = await runWith(rpc);

    expect(result.records).toBeNull();
    expect(result.failedSteps).toEqual(["records"]);
    expect(result.stepErrors.records).toContain("another organization");
    expect(rpc).not.toHaveBeenCalledWith("expire_eve_audit_event", {
      p_audit_event_id: "e2",
    });
    expect(rpc).toHaveBeenCalledWith("expired_eve_launch_manifests", {
      p_limit: 100,
    });
  });

  it("late item 4: the cause of a failed step is kept in the result: a notification step refused for the whole run names its refusal", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_notification_records: () => [{ id: "n1", tenant_id: T }],
      expire_eve_notification_record: () =>
        Object.assign(
          new Error(
            "permission denied for function expire_eve_notification_record",
          ),
          { code: "42501" },
        ),
    });

    const result = await runWith(rpc);

    expect(result.failedSteps).toEqual(["notification_records"]);
    expect(result.stepErrors.notification_records).toContain(
      "permission denied",
    );
  });

  it("one step's error never ends the run: when the artifact list fails, a record fails twice and the unowned step fails, the notification and launch steps still run and the result names each failed step", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => new Error("connection reset"),
      expired_eve_retention_records: () => [
        { kind: "audit_event", id: "e1", tenant_id: T },
        { kind: "audit_event", id: "e2", tenant_id: T },
      ],
      expire_eve_audit_event: ({ p_audit_event_id: id }) =>
        id === "e1"
          ? new Error("connection reset")
          : { tenant_id: T, audit_event_id: id, expired: true },
      expire_eve_unowned_retention_records: () =>
        new Error("statement timeout"),
    });

    const result = await runWith(rpc);

    expect(
      rpc.mock.calls.filter(
        ([name, args]) =>
          name === "expire_eve_audit_event" && args?.p_audit_event_id === "e1",
      ),
    ).toHaveLength(2);
    expect(result).toMatchObject({
      records: { expired: 1, failed: 1, remaining: true },
      unowned: null,
      launchManifests: 4,
      failedSteps: ["artifacts", "records", "unowned_records"],
    });
    expect(rpc).toHaveBeenCalledWith("expired_eve_notification_records", {
      p_limit: 101,
    });
  });

  it("N3: audit events and run summaries take turns within one time budget, so a backlog of audit events does not starve the run summaries", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const rpc = runRpc({
        ...quiet,
        expired_eve_retention_records: () => [
          { kind: "audit_event", id: "e1", tenant_id: T },
          { kind: "audit_event", id: "e2", tenant_id: T },
          { kind: "audit_event", id: "e3", tenant_id: T },
          { kind: "run_summary", id: "s1", tenant_id: T },
          { kind: "run_summary", id: "s2", tenant_id: T },
        ],
        expire_eve_audit_event: ({ p_audit_event_id: id }) => {
          clock += 15_000;
          return { tenant_id: T, audit_event_id: id, expired: true };
        },
        expire_eve_run_summary: ({ p_run_summary_id: id }) => {
          clock += 15_000;
          return { tenant_id: T, run_summary_id: id, expired: true };
        },
      });

      const result = await runWith(rpc, undefined, 3);

      expect(
        rpc.mock.calls
          .filter(
            ([name]) =>
              name === "expire_eve_audit_event" ||
              name === "expire_eve_run_summary",
          )
          .map(([, args]) => args?.p_audit_event_id ?? args?.p_run_summary_id),
      ).toEqual(["e1", "s1"]);
      expect(result.records).toMatchObject({
        listed: 5,
        expired: 2,
        failed: 0,
        remaining: true,
      });
    } finally {
      now.mockRestore();
    }
  });

  const claimedArtifact: Answer = ({ p_artifact_id: id }) => ({
    tenant_id: T,
    artifact_id: id,
    claimed: true,
    storage_bucket: "eve-replay-artifacts",
    storage_path: `${String(id)}.json`,
  });

  it("N5: an artifact report answered for another artifact ends the artifact step with that cause, asks no further artifact, and the run goes on", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [
        { id: "a", tenant_id: T },
        { id: "b", tenant_id: T },
      ],
      claim_eve_replay_artifact_expiry: claimedArtifact,
      finalize_eve_replay_artifact_expiry: () => ({
        tenant_id: T,
        artifact_id: "another",
        expired: true,
      }),
    });

    const result = await runWith(rpc);

    expect(result.artifacts).toBeNull();
    expect(result.failedSteps).toEqual(["artifacts"]);
    expect(result.stepErrors.artifacts).toContain("another organization");
    expect(rpc).not.toHaveBeenCalledWith("claim_eve_replay_artifact_expiry", {
      p_artifact_id: "b",
    });
    expect(rpc).toHaveBeenCalledWith("expired_eve_launch_manifests", {
      p_limit: 100,
    });
  });

  const leftBehind: Array<{
    label: string;
    removeFails: boolean;
    answers: Record<string, Answer>;
  }> = [
    {
      label: "its finalize was answered busy",
      removeFails: false,
      answers: {
        finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
          tenant_id: T,
          artifact_id: id,
          expired: false,
          busy: true,
        }),
      },
    },
    {
      label: "its release did not release it",
      removeFails: true,
      answers: {
        release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => ({
          tenant_id: T,
          artifact_id: id,
          released: false,
        }),
      },
    },
  ];

  it.each(leftBehind)(
    "N5: an artifact left behind because $label is said to remain",
    async ({ removeFails, answers }) => {
      const remove = vi.fn(async (paths: string[]) =>
        removeFails && paths[0] === "a.json"
          ? { data: null, error: { message: "transient" } }
          : { data: [], error: null },
      );
      const rpc = runRpc({
        ...quiet,
        expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
        claim_eve_replay_artifact_expiry: claimedArtifact,
        ...answers,
      });

      const result = await runWith(rpc, remove);

      expect(result.artifacts).toMatchObject({
        listed: 1,
        failed: 0,
        remaining: true,
      });
      expect(result.failedSteps).toEqual([]);
    },
  );

  it("A1: a record or artifact that fails keeps its cause: the step names each failed row by its id with why it failed, and nothing of the row's content", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [
        { id: "a1", tenant_id: T },
        { id: "a2", tenant_id: T },
      ],
      claim_eve_replay_artifact_expiry: (args) =>
        args.p_artifact_id === "a1"
          ? new Error("connection reset")
          : claimedArtifact(args),
      finalize_eve_replay_artifact_expiry: () => ({
        unexpected: "the body of the artifact",
      }),
      expired_eve_retention_records: () => [
        { kind: "audit_event", id: "e1", tenant_id: T },
        { kind: "run_summary", id: "s1", tenant_id: T },
      ],
      expire_eve_audit_event: () => new Error("statement timeout"),
      expire_eve_run_summary: () => ({ summary: "the text of the run" }),
    });

    const result = await runWith(rpc);

    expect(result.failedSteps).toEqual(["artifacts", "records"]);
    expect(result.artifacts).toMatchObject({
      failed: 2,
      failures: [
        { artifactId: "a1", reason: "connection reset" },
        {
          artifactId: "a2",
          reason: "Retention artifact report answer was not readable.",
        },
      ],
    });
    expect(result.records).toMatchObject({
      failed: 2,
      failures: [
        { kind: "audit_event", id: "e1", reason: "statement timeout" },
        {
          kind: "run_summary",
          id: "s1",
          reason: "Retention record answer was not readable.",
        },
      ],
    });
    expect(JSON.stringify(result)).not.toMatch(
      /the body of the artifact|the text of the run/u,
    );
  });

  it.each([
    {
      label: "its list fails",
      list: () => new Error("connection reset"),
      record: () => undefined,
      notificationRecords: null,
    },
    {
      label: "one record fails twice",
      list: () => [{ id: "n1", tenant_id: T }],
      record: () => new Error("connection reset"),
      notificationRecords: expect.objectContaining({ listed: 1, failed: 1 }),
    },
  ])(
    "item 2: when the notification step fails ($label), the launch manifests still expire, and the result names the step that failed",
    async ({ list, record, notificationRecords }) => {
      const rpc = runRpc({
        ...quiet,
        expired_eve_notification_records: list,
        expire_eve_notification_record: record,
      });

      const result = await runWith(rpc);

      expect(rpc).toHaveBeenCalledWith("expired_eve_launch_manifests", {
        p_limit: 100,
      });
      expect(result).toMatchObject({
        launchManifests: 4,
        notificationRecords,
        failedSteps: ["notification_records"],
      });
    },
  );

  it("a failed launch step is named in the result like any other", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_launch_manifests: () => new Error("statement timeout"),
    });

    const result = await runWith(rpc);

    expect(result).toMatchObject({
      launchManifests: null,
      failedSteps: ["launch_manifests"],
    });
  });

  it("AL-2681 C: each listed launch manifest is removed by itself in its own organization; one held or gone is left and not counted", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_launch_manifests: () =>
        ["m1", "held", "gone"].map((id) => ({ id, tenant_id: T })),
      expire_eve_launch_manifest: ({ p_manifest_id: id }) =>
        id === "gone"
          ? { outcome: "unknown_anchor", manifest_id: id }
          : { tenant_id: T, manifest_id: id, removed: id === "m1" },
    });

    const result = await runWith(rpc);

    expect(result).toMatchObject({ launchManifests: 1, failedSteps: [] });
    for (const id of ["m1", "held", "gone"])
      expect(rpc).toHaveBeenCalledWith("expire_eve_launch_manifest", {
        p_manifest_id: id,
      });
    expect(rpc).not.toHaveBeenCalledWith(
      "expire_eve_launch_manifests",
      expect.anything(),
    );
  });

  it("AL-2681 C: a launch manifest answered for another organization stops the launch step and names it", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_launch_manifests: () => [
        { id: "m1", tenant_id: T },
        { id: "m2", tenant_id: T },
      ],
      expire_eve_launch_manifest: ({ p_manifest_id: id }) => ({
        tenant_id: "00000000-0000-4000-8000-0000000000ff",
        manifest_id: id,
        removed: true,
      }),
    });

    const result = await runWith(rpc);

    expect(result.launchManifests).toBeNull();
    expect(result.failedSteps).toEqual(["launch_manifests"]);
    expect(result.stepErrors.launch_manifests).toContain(
      "another organization",
    );
    expect(rpc).not.toHaveBeenCalledWith("expire_eve_launch_manifest", {
      p_manifest_id: "m2",
    });
  });

  it("the retention view lists the 100 newest lifecycle rows other than records.expired, and beside them how many records expired and when the newest did", async () => {
    const calls: Array<[string, string, unknown[]]> = [];
    const from = vi.fn((table: string) => {
      const own: Array<[string, unknown[]]> = [];
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "neq", "order", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          calls.push([table, method, args]);
          own.push([method, args]);
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => unknown) =>
        resolve(
          own.some(
            ([method, args]) =>
              method === "eq" &&
              args[0] === "action" &&
              args[1] === "records.expired",
          )
            ? {
                data: [{ created_at: "2026-12-01T00:00:00.000Z" }],
                count: 7,
                error: null,
              }
            : { data: [], error: null },
        );
      return builder;
    });
    const { loadEveRetentionAdminView } =
      await import("../../../../packages/api/src/eve/retention/store");

    const view = await loadEveRetentionAdminView({
      supabaseAdmin: { from } as unknown as AdminSupabaseClient,
      tenantId: T,
      ownerProfileId: auth.profileId,
    });

    const lifecycle = calls.filter(
      ([table]) => table === "eve_retention_lifecycle_events",
    );
    expect(lifecycle).toEqual(
      expect.arrayContaining([
        [
          "eve_retention_lifecycle_events",
          "neq",
          ["action", "records.expired"],
        ],
        ["eve_retention_lifecycle_events", "limit", [100]],
        ["eve_retention_lifecycle_events", "eq", ["action", "records.expired"]],
      ]),
    );
    expect(view.expiredRecords).toEqual({
      count: 7,
      newestAt: "2026-12-01T00:00:00.000Z",
    });
  });

  it("the retention view asks each query of an organization's table for the caller's organization alone, the lifecycle list and the expired count among them", async () => {
    const queries: Array<{ table: string; calls: Array<[string, unknown[]]> }> =
      [];
    const from = vi.fn((table: string) => {
      const query = { table, calls: [] as Array<[string, unknown[]]> };
      queries.push(query);
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "neq", "order", "limit"]) {
        builder[method] = (...args: unknown[]) => {
          query.calls.push([method, args]);
          return builder;
        };
      }
      builder.then = (resolve: (value: unknown) => unknown) =>
        resolve({ data: [], count: 0, error: null });
      return builder;
    });
    const { loadEveRetentionAdminView } =
      await import("../../../../packages/api/src/eve/retention/store");

    await loadEveRetentionAdminView({
      supabaseAdmin: { from } as unknown as AdminSupabaseClient,
      tenantId: T,
      ownerProfileId: auth.profileId,
    });

    const tenantFilters = (calls: Array<[string, unknown[]]>) =>
      calls.filter(
        ([method, args]) => method === "eq" && args[0] === "tenant_id",
      );
    const owned = queries.filter(
      (query) => query.table !== "eve_retention_categories",
    );
    expect(owned.map((query) => query.table).sort()).toEqual([
      "eve_replay_artifacts",
      "eve_retention_holds",
      "eve_retention_lifecycle_events",
      "eve_retention_lifecycle_events",
    ]);
    for (const query of owned) {
      expect(tenantFilters(query.calls)).toEqual([["eq", ["tenant_id", T]]]);
    }
  });

  it("item 2: the route answers a run with a failed step as an error the operator sees, with the result", async () => {
    const operator = {
      ...administrator,
      role: "super_admin",
    } as unknown as AuthenticatedContext;
    const sessionClient = {
      rpc: vi.fn(async (name: string) =>
        name === "platform_operator_session"
          ? { data: { operator_id: operator.userId }, error: null }
          : { data: null, error: { message: `unexpected ${name}` } },
      ),
    };
    const rpc = runRpc({
      ...quiet,
      expired_eve_notification_records: () => [{ id: "n1", tenant_id: T }],
      expire_eve_notification_record: () =>
        Object.assign(
          new Error(
            "permission denied for function expire_eve_notification_record",
          ),
          { code: "42501" },
        ),
    });
    try {
      const { POST } = await retentionRoute({
        auth: () => operator,
        serviceKey: {
          rpc,
          storage: {
            from: () => ({ remove: async () => ({ data: [], error: null }) }),
          },
        },
        sessionClient,
      });

      const response = await POST(
        retentionRequest({ action: "run_expiry", limit: 100 }, true),
      );

      expect(sessionClient.rpc).toHaveBeenCalledExactlyOnceWith(
        "platform_operator_session",
      );
      expect(response.status).toBe(500);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        error: expect.stringContaining("notification"),
        result: { launchManifests: 4, failedSteps: ["notification_records"] },
        requestId: expect.any(String),
      });
      expect(
        eveRetentionIncompleteRunAnswerSchema.safeParse(body).success,
      ).toBe(true);
    } finally {
      unmockRetentionRoute();
    }
  });

  it("rejects tenant admins before global expiry RPCs execute", async () => {
    const rpc = vi.fn();
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      runEveRetentionExpiry({
        auth,
        limit: 100,
        supabaseAdmin: { rpc } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).not.toHaveBeenCalled();
  });

  // AL-2675 (WP2c, part 1): the role name decides nothing; only the shared
  // operator check does.
  it("rejects a super_admin role name the operator check did not confirm before global expiry RPCs execute", async () => {
    const rpc = vi.fn();
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    for (const platformOperator of [undefined, false]) {
      await expect(
        runEveRetentionExpiry({
          auth: superAdminAuth,
          limit: 100,
          platformOperator,
          supabaseAdmin: { rpc } as unknown as AdminSupabaseClient,
        }),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(rpc).not.toHaveBeenCalled();
  });
});
