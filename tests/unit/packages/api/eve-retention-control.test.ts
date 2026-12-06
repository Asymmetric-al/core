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
  it("redacts content before uploading it to the verified private path", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: "2027-01-01T00:00:00.000Z",
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn();
    const storageFrom = vi.fn(() => ({ upload, remove }));
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");
    const result = await storeEveReplayArtifact({
      artifactKind: "replay",
      auth,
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
      supabaseAdmin: {
        rpc,
        storage: { from: storageFrom },
      } as unknown as AdminSupabaseClient,
    });
    const params = rpc.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(params.p_storage_path).toMatch(
      new RegExp(`^${auth.tenantId}/${auth.profileId}/[0-9a-f-]{36}\\.json$`),
    );
    expect(params.p_redacted_summary).toContain("[redacted-email]");
    expect(params.p_redacted_summary).not.toContain("admin@example.com");
    expect(storageFrom).toHaveBeenCalledWith("eve-replay-artifacts");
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
    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "complete_eve_replay_artifact",
      expect.objectContaining({ p_sha256: result.sha256 }),
    );
  });

  it("redacts labeled prompt, response, and transcript text in debug artifacts", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: "2027-01-01T00:00:00.000Z",
        error: null,
      })
      .mockResolvedValueOnce({ data: null, error: null });
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await storeEveReplayArtifact({
      artifactKind: "debug",
      auth,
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
      supabaseAdmin: {
        rpc,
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
  });

  it("rejects gateway telemetry bodies before registering or uploading them", async () => {
    const rpc = vi.fn();
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "gateway_telemetry",
        auth,
        content: JSON.stringify({ prompt: "private prompt" }),
        redactedSummary: "Gateway telemetry",
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects replay artifacts associated with a run owned by another profile", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "eve_replay_run_owner_mismatch" },
    });
    const upload = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        auth,
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Safe replay artifact",
        runId: "00000000-0000-4000-8000-000000000003",
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 403 });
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
        auth,
        content: "é".repeat(2_500_001),
        redactedSummary: "Oversized debug artifact",
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ upload }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("keeps pending metadata when completion and Storage cleanup both fail", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: "2027-01-01T00:00:00.000Z",
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "violates check constraint" },
      });
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "storage unavailable" },
    });
    const from = vi.fn();
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        auth,
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Failed replay artifact",
        supabaseAdmin: {
          from,
          rpc,
          storage: { from: () => ({ upload, remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toThrow("eve_replay_artifact_storage_cleanup_failed");

    expect(remove).toHaveBeenCalledOnce();
    expect(from).not.toHaveBeenCalled();
  });

  it("removes pending metadata only after failed completion cleanup succeeds", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: "2027-01-01T00:00:00.000Z",
        error: null,
      })
      .mockResolvedValueOnce({
        data: null,
        error: { message: "violates check constraint" },
      });
    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });
    const eq = vi.fn();
    const pendingDelete = { delete: vi.fn(), eq };
    pendingDelete.delete.mockReturnValue(pendingDelete);
    eq.mockReturnValueOnce(pendingDelete);
    eq.mockReturnValueOnce(pendingDelete);
    eq.mockReturnValueOnce(pendingDelete);
    eq.mockResolvedValueOnce({ data: null, error: null });
    const from = vi.fn(() => pendingDelete);
    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        auth,
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Failed replay artifact",
        supabaseAdmin: {
          from,
          rpc,
          storage: { from: () => ({ upload, remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).rejects.toMatchObject({ status: 400 });

    expect(remove).toHaveBeenCalledOnce();
    expect(from).toHaveBeenCalledWith("eve_replay_artifacts");
    expect(pendingDelete.delete).toHaveBeenCalledOnce();
    expect(eq).toHaveBeenNthCalledWith(4, "status", "upload_pending");
  });

  it("finalizes only storage objects that were actually deleted", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            id: "a",
            storage_bucket: "eve-replay-artifacts",
            storage_path: "a",
          },
          {
            id: "b",
            storage_bucket: "eve-replay-artifacts",
            storage_path: "b",
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: 1, error: null })
      .mockResolvedValueOnce({
        data: { auditRecords: 2, runSummaries: 1 },
        error: null,
      })
      .mockResolvedValueOnce({
        data: [
          { id: "n1", tenant_id: auth.tenantId },
          { id: "n2", tenant_id: auth.tenantId },
          { id: "n3", tenant_id: auth.tenantId },
        ],
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          tenant_id: auth.tenantId,
          notification_id: "n1",
          expired: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          tenant_id: auth.tenantId,
          notification_id: "n2",
          expired: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          tenant_id: auth.tenantId,
          notification_id: "n3",
          expired: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({ data: 4, error: null });
    const remove = vi
      .fn()
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: "transient" } });
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");
    await expect(
      runEveRetentionExpiry({
        auth: superAdminAuth,
        limit: 100,
        // AL-2675 (WP2c): the shared operator check's result, which replaced
        // the super_admin role name as global expiry's gate.
        platformOperator: true,
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).resolves.toMatchObject({
      claimedArtifacts: 2,
      expiredArtifacts: 1,
      notificationRecords: { listed: 3, expired: 3, remaining: false },
      launchManifests: 4,
      failedSteps: [],
    });
    expect(rpc).toHaveBeenNthCalledWith(7, "expired_eve_notification_records", {
      p_limit: 101,
    });
    expect(rpc).toHaveBeenNthCalledWith(8, "expire_eve_notification_record", {
      p_notification_id: "n1",
    });
    expect(rpc).toHaveBeenNthCalledWith(11, "expire_eve_launch_manifests", {
      p_limit: 100,
    });
    expect(rpc).toHaveBeenNthCalledWith(
      5,
      "finalize_eve_replay_artifact_expiry",
      {
        p_ids: ["a"],
      },
    );
    expect(rpc).toHaveBeenNthCalledWith(
      4,
      "release_eve_replay_artifact_deletion",
      { p_id: "b" },
    );
  });

  it("skips storage deletion when a hold wins after the initial claim", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [
          {
            id: "held",
            storage_bucket: "eve-replay-artifacts",
            storage_path: "held.json",
          },
        ],
        error: null,
      })
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({
        data: { auditRecords: 0, runSummaries: 0 },
        error: null,
      })
      .mockResolvedValueOnce({ data: [], error: null })
      .mockResolvedValueOnce({ data: 0, error: null });
    const remove = vi.fn();
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      runEveRetentionExpiry({
        auth: superAdminAuth,
        limit: 100,
        // AL-2675 (WP2c): the shared operator check's result, which replaced
        // the super_admin role name as global expiry's gate.
        platformOperator: true,
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ remove }) },
        } as unknown as AdminSupabaseClient,
      }),
    ).resolves.toMatchObject({ claimedArtifacts: 1, expiredArtifacts: 0 });

    expect(rpc).toHaveBeenNthCalledWith(
      2,
      "begin_eve_replay_artifact_deletion",
      { p_id: "held" },
    );
    expect(remove).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalledWith(
      "finalize_eve_replay_artifact_expiry",
      expect.anything(),
    );
  });

  it.each([
    {
      label: "its list fails",
      list: { data: null, error: { message: "connection reset" } },
      record: undefined,
      notificationRecords: null,
    },
    {
      label: "one record fails twice",
      list: { data: [{ id: "n1", tenant_id: auth.tenantId }], error: null },
      record: { data: null, error: { message: "connection reset" } },
      notificationRecords: expect.objectContaining({ listed: 1, failed: 1 }),
    },
  ])(
    "item 2: when the notification step fails ($label), the launch manifests still expire, and the result names the step that failed",
    async ({ list, record, notificationRecords }) => {
      const rpc = vi.fn(async (name: string) => {
        switch (name) {
          case "claim_eve_replay_artifact_expiry":
            return { data: [], error: null };
          case "expire_eve_retention_records":
            return { data: { auditRecords: 0, runSummaries: 0 }, error: null };
          case "expired_eve_notification_records":
            return list;
          case "expire_eve_notification_record":
            return record;
          case "expire_eve_launch_manifests":
            return { data: 4, error: null };
          default:
            return { data: null, error: { message: `unexpected ${name}` } };
        }
      });
      const { runEveRetentionExpiry } =
        await import("../../../../packages/api/src/eve/retention/control");

      const result = await runEveRetentionExpiry({
        auth: superAdminAuth,
        limit: 100,
        platformOperator: true,
        supabaseAdmin: {
          rpc,
          storage: { from: () => ({ remove: vi.fn() }) },
        } as unknown as AdminSupabaseClient,
      });

      expect(rpc).toHaveBeenCalledWith("expire_eve_launch_manifests", {
        p_limit: 100,
      });
      expect(result).toMatchObject({
        launchManifests: 4,
        notificationRecords,
        failedSteps: ["notification_records"],
      });
    },
  );

  it("item 2: the route answers a run with a failed step as an error the operator sees, with the result", async () => {
    vi.resetModules();
    vi.doMock("../../../../packages/api/src/shared/with-operation", () => ({
      withPlatformOperation:
        (handler: (context: Record<string, unknown>) => Promise<Response>) =>
        (request: Request) =>
          handler({
            auth: superAdminAuth,
            request,
            requestId: "req-1",
            supabaseAdmin: {},
            isPlatformOperator: async () => true,
          }),
    }));
    vi.doMock("../../../../packages/api/src/eve/retention/control", () => ({
      clearEveRetentionHold: vi.fn(),
      createEveReplayDownload: vi.fn(),
      setEveRetentionHold: vi.fn(),
      storeEveReplayArtifact: vi.fn(),
      runEveRetentionExpiry: vi.fn(async () => ({
        claimedArtifacts: 0,
        expiredArtifacts: 0,
        records: { auditRecords: 0, runSummaries: 0 },
        notificationRecords: null,
        launchManifests: 4,
        failedSteps: ["notification_records"],
      })),
    }));
    try {
      const { POST } =
        await import("../../../../packages/api/src/eve/retention/route");

      const response = await POST(
        new Request("https://admin.example.test/api/admin/eve/retention", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "run_expiry", limit: 100 }),
        }) as never,
      );

      expect(response.status).toBe(500);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        error: expect.stringContaining("notification"),
        result: { launchManifests: 4, failedSteps: ["notification_records"] },
        requestId: "req-1",
      });
      expect(
        eveRetentionIncompleteRunAnswerSchema.safeParse(body).success,
      ).toBe(true);
    } finally {
      vi.doUnmock("../../../../packages/api/src/shared/with-operation");
      vi.doUnmock("../../../../packages/api/src/eve/retention/control");
      vi.resetModules();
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
