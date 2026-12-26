import {
  eveCookie,
  eveRequest,
  offlineEveFetch,
  stubEveSession,
  adminClient,
} from "./eve-route-fixture";
import { createEveRetentionPost } from "../../../../packages/api/src/eve/retention/route";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import { AuthClient } from "@supabase/supabase-js";

import { eveRpcClient } from "./eve-rpc-client";
import type { EveRpcReply } from "./eve-rpc-client";

import { isNumber } from "../../../../packages/api/src/eve/value-guards";
import { ApiHttpError } from "../../../../packages/api/src/shared/api-http-error";

import { eveRetentionIncompleteRunAnswerSchema } from "../../../../packages/api/src/eve/retention/answer";
import { entryAt } from "../../../../packages/api/tests/fixtures/defined";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

import type { AuthenticatedContext } from "@asym/auth/context";

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000001",
  profileId: "00000000-0000-4000-8000-000000000002",
  role: "admin",
  memberships: [],
  isAuthenticated: true,
} satisfies AuthenticatedContext;

const superAdminAuth = {
  ...auth,
  role: "super_admin",
} satisfies AuthenticatedContext;

type StorageReply = { error: { message: string } | null };

function replayClient(
  upload: (path: string, content: string) => Promise<StorageReply>,
  remove?: (paths: string[]) => Promise<StorageReply>,
  storageFrom?: (bucket: string) => void,
) {
  return createFakeSupabaseClient(async (input, init) => {
    const { pathname } = postgrestRequestUrl(input);

    const [bucket, ...path] = pathname
      .slice("/storage/v1/object/".length)
      .split("/");

    if (!bucket || !pathname.startsWith("/storage/v1/object/")) {
      throw new Error(`Unexpected storage request ${pathname}`);
    }

    storageFrom?.(bucket);

    if (init?.method === "DELETE" && remove) {
      const { prefixes } = await parsePostgrestJsonBody(
        init,
        z.object({ prefixes: z.array(z.string()) }),
      );

      const { error } = await remove(prefixes);

      return error ? Response.json(error, { status: 400 }) : Response.json([]);
    }

    if (init?.method !== "POST") {
      throw new Error(`Unexpected storage method ${init?.method}`);
    }

    const key = path.join("/");
    const { error } = await upload(key, await new Response(init.body).text());

    return error
      ? Response.json(error, { status: 400 })
      : Response.json({ Key: key });
  });
}

describe("Eve retention controls", () => {
  const ARTIFACT = "00000000-0000-4000-8000-0000000000a1";
  const PENDING_PATH = `${auth.tenantId}/${auth.profileId}/${ARTIFACT}.json`;
  const EXPIRES = "2027-01-01T00:00:00.000Z";

  const prepared = (storagePath = PENDING_PATH): EveRpcReply => ({
    data: { artifactId: ARTIFACT, storagePath, expiresAt: EXPIRES },
    error: null,
  });

  const completed: EveRpcReply = {
    data: { artifactId: ARTIFACT, completed: true },
    error: null,
  };

  const abandoned: EveRpcReply = {
    data: { artifactId: ARTIFACT, abandoned: true },
    error: null,
  };

  const checkFailed: EveRpcReply = {
    data: null,
    error: { code: "23514", message: "violates check constraint" },
  };

  it("redacts content before uploading it to the private path the database chose, and names no organization or actor", async () => {
    const rpc = vi.fn((name: string, _args: JsonObject) =>
      name === "prepare_eve_replay_artifact" ? prepared() : completed,
    );

    const sessionClient = createFakeSupabaseClient(async (input, init) => {
      const { pathname } = postgrestRequestUrl(input);
      const args = await parsePostgrestJsonBody(init, jsonObjectSchema);
      const reply = rpc(pathname.slice("/rest/v1/rpc/".length), args);

      return Response.json(reply.data);
    });

    const upload = vi.fn(async (_path: string, _content: string) => ({
      data: {},
      error: null,
    }));

    const remove = vi.fn();
    const storageFrom = vi.fn((_bucket: string) => undefined);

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
      sessionClient,
      supabaseAdmin: replayClient(upload, remove, storageFrom),
    });

    expect(rpc.mock.calls[0]?.[0]).toBe("prepare_eve_replay_artifact");
    const params = rpc.mock.calls[0]?.[1];
    assert(params !== undefined && "p_redacted_summary" in params);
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
    const uploadedBody = entryAt(upload.mock.calls, 0)[1];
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
    const { client: sessionClient, rpc } = eveRpcClient(
      prepared(PENDING_PATH.replace(/\.json$/, ".txt")),
      completed,
    );

    const upload = vi.fn(async (_path: string, _content: string) => ({
      data: {},
      error: null,
    }));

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
      sessionClient,
      supabaseAdmin: replayClient(upload),
    });

    const uploadedBody = entryAt(upload.mock.calls, 0)[1];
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
    const { client: sessionClient, rpc } = eveRpcClient();
    const upload = vi.fn();

    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "gateway_telemetry",
        content: JSON.stringify({ prompt: "private prompt" }),
        redactedSummary: "Gateway telemetry",
        sessionClient,
        supabaseAdmin: replayClient(upload),
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects replay artifacts associated with a run owned by another profile", async () => {
    const { client: sessionClient, rpc } = eveRpcClient({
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
        sessionClient,
        supabaseAdmin: replayClient(upload),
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
    const { client: sessionClient, rpc } = eveRpcClient();
    const upload = vi.fn();

    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "debug",
        content: "é".repeat(2_500_001),
        redactedSummary: "Oversized debug artifact",
        sessionClient,
        supabaseAdmin: replayClient(upload),
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });

  it.each([
    ["without the artifact's id or path", { expiresAt: EXPIRES }],
    ["missing", null],
    ["a list instead of the artifact", [prepared().data]],
    ["an empty storage path", prepared("").data],
    [
      "a numeric artifact id",
      { artifactId: 7, storagePath: PENDING_PATH, expiresAt: EXPIRES },
    ],
    [
      "an empty expiry",
      { artifactId: ARTIFACT, storagePath: PENDING_PATH, expiresAt: "" },
    ],
  ])(
    "uploads nothing when the database's answer to prepare is %s",
    async (_answer, data) => {
      const { client: sessionClient, rpc } = eveRpcClient({
        data,
        error: null,
      });

      const upload = vi.fn();

      const { storeEveReplayArtifact } =
        await import("../../../../packages/api/src/eve/retention/control");

      await expect(
        storeEveReplayArtifact({
          artifactKind: "replay",
          content: JSON.stringify({ status: "failed" }),
          redactedSummary: "Replay artifact",
          sessionClient,
          supabaseAdmin: replayClient(upload),
        }),
      ).rejects.toThrow("eve_retention_mutation_failed");
      expect(upload).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["missing", null],
    ["an empty hold id", { holdId: "" }],
    ["a numeric hold id", { holdId: 42 }],
    [
      "the hold id under another name",
      { id: "00000000-0000-4000-8000-0000000000b1" },
    ],
  ])(
    "names no hold when the database's answer to setting one is %s",
    async (_answer, data) => {
      const { client: sessionClient, rpc } = eveRpcClient({
        data,
        error: null,
      });

      const { setEveRetentionHold } =
        await import("../../../../packages/api/src/eve/retention/control");

      await expect(
        setEveRetentionHold({
          holdType: "legal",
          reason: "Kept for review",
          scopeType: "run_summary",
          sessionClient,
          targetId: "00000000-0000-4000-8000-0000000000c1",
        }),
      ).rejects.toThrow("eve_retention_mutation_failed");
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it("abandons the pending artifact through the caller's own command when the upload fails, and says the upload failed", async () => {
    const { client: sessionClient, rpc } = eveRpcClient(prepared(), abandoned);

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
        sessionClient,
        supabaseAdmin: replayClient(upload),
      }),
    ).rejects.toThrow("storage unavailable");
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, "abandon_eve_replay_artifact", {
      p_artifact_id: ARTIFACT,
    });
  });

  it("abandons the pending artifact and preserves 503 when the storage adapter throws a pre-upload ApiHttpError", async () => {
    const { client: sessionClient, rpc } = eveRpcClient(prepared(), abandoned);

    const upload = vi
      .fn()
      .mockRejectedValue(new ApiHttpError(503, "Media storage unavailable"));

    const remove = vi.fn();

    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Replay artifact",
        sessionClient,
        storage: { upload, remove },
      }),
    ).rejects.toMatchObject({
      status: 503,
      message: "Media storage unavailable",
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(2, "abandon_eve_replay_artifact", {
      p_artifact_id: ARTIFACT,
    });
  });

  it("does not abandon the pending artifact on an uncertain transport error during storage upload", async () => {
    const { client: sessionClient, rpc } = eveRpcClient(prepared());
    const upload = vi.fn().mockRejectedValue(new Error("socket hang up"));
    const remove = vi.fn();

    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Replay artifact",
        sessionClient,
        storage: { upload, remove },
      }),
    ).rejects.toThrow("socket hang up");
    expect(rpc).toHaveBeenCalledOnce();
  });

  it("keeps pending metadata when completion and Storage cleanup both fail", async () => {
    const { client: sessionClient, rpc } = eveRpcClient(
      prepared(),
      checkFailed,
    );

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
        sessionClient,
        supabaseAdmin: replayClient(upload, remove),
      }),
    ).rejects.toThrow("eve_replay_artifact_storage_cleanup_failed");

    expect(remove).toHaveBeenCalledWith([PENDING_PATH]);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("abandons pending metadata through the caller's own command only after failed completion cleanup succeeds", async () => {
    const { client: sessionClient, rpc } = eveRpcClient(
      prepared(),
      checkFailed,
      abandoned,
    );

    const upload = vi.fn().mockResolvedValue({ data: {}, error: null });
    const remove = vi.fn().mockResolvedValue({ data: [], error: null });

    const { storeEveReplayArtifact } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      storeEveReplayArtifact({
        artifactKind: "replay",
        content: JSON.stringify({ status: "failed" }),
        redactedSummary: "Failed replay artifact",
        sessionClient,
        supabaseAdmin: replayClient(upload, remove),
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

    const { client: sessionClient, rpc } = eveRpcClient(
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
        sessionClient,
        targetId: RUN,
      }),
    ).resolves.toBe(HOLD);
    await clearEveRetentionHold({
      holdId: HOLD,
      reason: "Review finished",
      sessionClient,
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenNthCalledWith(1, "set_eve_retention_hold", {
      p_hold_type: "legal",
      p_scope_type: "run_summary",
      p_target_id: RUN,
      p_reason: "Kept for review",
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "clear_eve_retention_hold", {
      p_hold_id: HOLD,
      p_reason: "Review finished",
    });
  });

  it.each([
    ["an expired staff session", 401, "42501", "SESSION_EXPIRED"],
    ["a missing fresh proof", 403, "42501", "FRESH_PROOF_REQUIRED"],
    ["a missing capability", 403, "42501", undefined],
    ["a request with no organization", 403, "22004", undefined],
  ])(
    "a hold command refused for %s answers %i and writes nothing more",
    async (_name, status, code, hint) => {
      const { client: sessionClient, rpc } = eveRpcClient({
        data: null,
        error: { code, hint, message: "refused" },
      });

      const { setEveRetentionHold } =
        await import("../../../../packages/api/src/eve/retention/control");

      const refusal = await setEveRetentionHold({
        holdType: "legal",
        reason: "Kept",
        scopeType: "category",
        sessionClient,
        targetId: "audit_record",
      }).catch((error: unknown) => error);

      const proofChallenge: unknown = expect.objectContaining({
        "x-asym-fresh-proof": "required",
      });

      type RefusalDetails = { code?: string; headers?: unknown };

      const expected: RefusalDetails = {};

      if (hint) {
        expected.code = hint;
      }

      if (hint === "FRESH_PROOF_REQUIRED") {
        expected.headers = proofChallenge;
      }

      expect(refusal).toMatchObject({ status });
      expect(refusal).toMatchObject(expected);
      expect(rpc).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["missing_eve_retention_hold", 404, "P0002"],
    ["duplicate key value violates unique constraint", 409, "23505"],
    ["invalid_eve_retention_scope", 400, "22023"],
  ])("a hold command answered %s answers %i", async (message, status, code) => {
    const { client: sessionClient } = eveRpcClient({
      data: null,
      error: { code, message },
    });

    const { clearEveRetentionHold } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      clearEveRetentionHold({
        holdId: "00000000-0000-4000-8000-0000000000b1",
        reason: "Done",
        sessionClient,
      }),
    ).rejects.toMatchObject({ status });
  });

  it("a hold on a category that does not exist answers 404 in plain words", async () => {
    const { client: sessionClient } = eveRpcClient({
      data: null,
      error: { code: "P0001", message: "missing_eve_retention_category" },
    });

    const { setEveRetentionHold } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      setEveRetentionHold({
        holdType: "legal",
        reason: "Kept",
        scopeType: "category",
        sessionClient,
        targetId: "unknown_category",
      }),
    ).rejects.toMatchObject({
      status: 404,
      message: "Retention category was not found.",
    });
  });

  function retentionRoute(input: {
    auth: () => AuthenticatedContext;
    rpc: (
      name: string,
      args?: JsonObject,
    ) => Promise<{ data: unknown; error: unknown }>;
  }) {
    const sessions = vi.spyOn(AuthClient.prototype, "onAuthStateChange");
    onTestFinished(() => {
      sessions.mockRestore();
    });

    function scopes() {
      return [...new Set(sessions.mock.contexts)].map((client) => {
        const { headers } = z
          .object({ headers: z.record(z.string(), z.string()) })
          .parse(client);

        const tenantId = headers["x-asym-tenant"];
        const assignmentId = headers["x-asym-assignment"];

        if (tenantId === undefined && assignmentId === undefined) {
          return null;
        }

        if (!tenantId || !assignmentId) {
          throw new Error("Incomplete caller scope");
        }

        return { tenantId, assignmentId };
      });
    }

    const POST = createEveRetentionPost(async () => input.auth());
    stubEveSession(
      {
        userId: auth.userId,
        profileId: auth.profileId,
        tenantId: auth.tenantId,
        email: auth.email,
        role: "staff",
        staffRole: "development",
        revision: "1",
        assignmentId: "asg-1",
        isTenantAdmin: true,
      },
      async (url, request) => {
        if (request.method !== "POST" || url.search) {
          throw new Error("Unexpected retention request");
        }

        const name = url.pathname.slice("/rest/v1/rpc/".length);
        const args = jsonObjectSchema.parse(await request.json());

        if (name === "platform_operator_session") {
          z.strictObject({}).parse(args);
        }

        const { data, error } =
          name === "platform_operator_session"
            ? await input.rpc(name)
            : await input.rpc(name, args);

        if (error instanceof Error) {
          return Response.json(
            {
              message: error.message,
              code: "code" in error ? error.code : undefined,
            },
            { status: 403 },
          );
        }

        return Response.json(error ?? data, {
          status: error === null ? 200 : 400,
        });
      },
      () => Boolean(input.auth().assignment),
    );

    return {
      POST: (request: NextRequest) => eveRequest(request, POST),
      scopes,
      sessions,
    };
  }

  function retentionRequest(body: unknown, session: boolean) {
    const headers = new Headers({ "content-type": "application/json" });

    if (session) {
      headers.set("cookie", eveCookie(auth.userId, false));
    }

    return new NextRequest("http://localhost/api/admin/eve/retention", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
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
    assignment: {
      tenantId: auth.tenantId,
      assignmentId: "asg-1",
      userId: auth.userId,
      membershipRole: "staff",
      staffRole: "development",
      isTenantAdmin: true,
      revision: "1",
    },
  } satisfies AuthenticatedContext;

  it("the route runs the artifact and hold commands as the caller's own session, and refuses a request with no session, no assignment or no operator session before any command", async () => {
    let current: AuthenticatedContext = administrator;
    let operator = true;

    const sessionClient = {
      rpc: vi.fn(async (fn: string, _args?: JsonObject) => {
        if (fn === "set_eve_retention_hold") {
          return { data: { holdId: "hold-1" }, error: null };
        }

        if (fn !== "platform_operator_session") {
          throw new Error(`Unexpected hold RPC ${fn}`);
        }

        return operator
          ? { data: { operator_id: administrator.userId }, error: null }
          : { data: null, error: { code: "42501", message: "refused" } };
      }),
    };

    const commands = () =>
      sessionClient.rpc.mock.calls.filter(
        ([fn]) => fn !== "platform_operator_session",
      );

    const { POST, scopes, sessions } = retentionRoute({
      auth: () => current,
      rpc: sessionClient.rpc,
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
    expect(noSession.status).toBe(403);
    expect(scopes()).toEqual([]);

    operator = false;
    expect((await send(true)).status).toBe(403);
    expect(commands()).toEqual([]);
    operator = true;
    sessions.mockClear();

    current = {
      ...administrator,
      assignment: null,
    };
    expect((await send(true)).status).toBe(403);
    expect(scopes()).toEqual([null]);
    expect(commands()).toEqual([]);

    current = administrator;
    sessions.mockClear();
    const held = await send(true);
    expect(held.status).toBe(200);
    await expect(held.json()).resolves.toMatchObject({
      result: { holdId: "hold-1" },
    });
    expect(scopes()).toEqual([
      { tenantId: auth.tenantId, assignmentId: "asg-1" },
      { tenantId: auth.tenantId, assignmentId: "asg-1" },
    ]);
    expect(commands()).toEqual([
      [
        "set_eve_retention_hold",
        {
          p_hold_type: "legal",
          p_scope_type: "category",
          p_target_id: "audit_record",
          p_reason: "Kept for review",
        },
      ],
    ]);
    expect(adminClient).not.toHaveBeenCalled();
  });

  const T = auth.tenantId;
  const STARTED = "2026-12-06T10:00:00.123456+00:00";

  const STORAGE_REFUSED = {
    message: "Forbidden",
    status: 403,
    statusCode: "403",
  };

  type ExpiryArgs = {
    p_artifact_id?: string;
    p_deletion_started_at?: string;
    p_manifest_id?: string;
    p_limit?: number;
    p_run_summary_id?: string;
    p_audit_event_id?: string;
  };

  type Answer = (args: ExpiryArgs) => object | undefined;

  function runRpc(answers: Partial<Record<string, Answer>>) {
    return vi.fn(async (name: string, args: ExpiryArgs = {}) => {
      const answer = answers[name];

      if (!answer) {
        throw new Error(`unexpected ${name}`);
      }

      const value = answer(args);

      return value instanceof Error
        ? {
            data: null,
            error: {
              message: value.message,
              code: "code" in value ? value.code : undefined,
            },
          }
        : { data: value, error: null };
    });
  }

  const quiet = {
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
  } satisfies Partial<Record<string, Answer>>;

  async function runWith(
    rpc: ReturnType<typeof runRpc>,
    remove: (paths: string[]) => Promise<{
      data: unknown;
      error: { message: string; status?: number; statusCode?: string } | null;
    }> = vi.fn(async () => ({ data: [], error: null })),
    limit = 100,
  ) {
    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    return await runEveRetentionExpiry({
      auth: superAdminAuth,
      limit,
      platformOperator: true,
      supabaseAdmin: createFakeSupabaseClient(
        offlineEveFetch(async (input, init) => {
          const { pathname, search } = postgrestRequestUrl(input);

          if (
            init?.method !== "POST" ||
            search ||
            !pathname.startsWith("/rest/v1/rpc/")
          ) {
            throw new Error(`Unexpected expiry request ${pathname}`);
          }

          const args = await parsePostgrestJsonBody(
            init,
            z.strictObject({
              p_artifact_id: z.string().optional(),
              p_deletion_started_at: z.string().optional(),
              p_manifest_id: z.string().optional(),
              p_limit: z.number().optional(),
              p_run_summary_id: z.string().optional(),
              p_audit_event_id: z.string().optional(),
              p_notification_id: z.string().optional(),
            }),
          );

          const { data, error } = await rpc(
            pathname.slice("/rest/v1/rpc/".length),
            args,
          );

          return Response.json(error ?? data, { status: error ? 400 : 200 });
        }),
      ),
      removeStorageObject: (bucket, path) => {
        if (bucket !== "eve-replay-artifacts") {
          throw new Error("Unexpected replay bucket");
        }

        return remove([path]);
      },
    });
  }

  const claimedArtifact = ({ p_artifact_id: id }: ExpiryArgs) => ({
    tenant_id: T,
    artifact_id: id,
    claimed: true,
    storage_bucket: "eve-replay-artifacts",
    storage_path: `${String(id)}.json`,
    deletion_started_at: STARTED,
  });

  it("serves each listed artifact by itself: claimed and begun in one call, removed, then finalized; a failed removal is released; an artifact answered busy, held or gone is left, and what remains is said", async () => {
    const remove = vi.fn(async (paths: string[]) =>
      paths[0] === "b.json"
        ? { data: null, error: STORAGE_REFUSED }
        : { data: [], error: null },
    );

    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () =>
        ["a", "b", "busy", "held", "gone"].map((id) => ({ id, tenant_id: T })),
      claim_eve_replay_artifact_expiry: (args) => {
        const id = args.p_artifact_id;

        if (id === "gone") {
          return { outcome: "unknown_anchor", artifact_id: id };
        }

        if (id === "busy") {
          return { tenant_id: T, artifact_id: id, claimed: false, busy: true };
        }

        if (id === "held") {
          return { tenant_id: T, artifact_id: id, claimed: false };
        }

        return claimedArtifact(args);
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
      artifacts: { listed: 5, skipped: 3, failed: 1, remaining: true },
      failedSteps: ["artifacts"],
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
      p_deletion_started_at: STARTED,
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

    expect(result.records).toEqual({
      listed: 2,
      expired: 0,
      referenced: 0,
      skipped: 0,
      failed: 1,
      failures: [
        {
          kind: "audit_event",
          id: "e1",
          reason: "Retention record expiry answered for another organization.",
        },
      ],
      remaining: true,
      refusal: "Retention record expiry answered for another organization.",
    });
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

    expect(result).toMatchObject({
      claimedArtifacts: 1,
      expiredArtifacts: 0,
      artifacts: {
        listed: 2,
        failed: 1,
        failures: [
          {
            artifactId: "a",
            reason:
              "Retention artifact report answered for another organization.",
          },
        ],
        remaining: true,
      },
    });
    expect(result.failedSteps).toEqual(["artifacts"]);
    expect(result.stepErrors.artifacts).toContain("another organization");
    expect(rpc).not.toHaveBeenCalledWith("claim_eve_replay_artifact_expiry", {
      p_artifact_id: "b",
    });
    expect(rpc).toHaveBeenCalledWith("expired_eve_launch_manifests", {
      p_limit: 100,
    });
  });

  const leftBehind: {
    label: string;
    removeFails: boolean;
    failed: number;
    answers: Partial<Record<string, Answer>>;
  }[] = [
    {
      label: "its finalize was answered busy",
      removeFails: false,
      failed: 0,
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
      label:
        "its finalize found a hold set after its claim (AL-2681 late finding 10)",
      removeFails: false,
      failed: 0,
      answers: {
        finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
          tenant_id: T,
          artifact_id: id,
          expired: false,
          held: true,
        }),
      },
    },
    {
      label: "its release did not release it",
      removeFails: true,
      failed: 1,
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
    async ({ removeFails, failed, answers }) => {
      const remove = vi.fn(async (paths: string[]) =>
        removeFails && paths[0] === "a.json"
          ? { data: null, error: STORAGE_REFUSED }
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
        failed,
        remaining: true,
      });
      expect(result.failedSteps).toEqual(failed ? ["artifacts"] : []);
    },
  );

  it("AL-2681 late finding 7 and review blocking 1: an object Storage definitely refused to remove (401 or 403) is released at once for a later run and reported with its artifact and a cause that names no path and no Storage message", async () => {
    for (const remove of [
      vi.fn(async () => ({
        data: null,
        error: {
          message: "Object a.json in tenant/secret-path not removed",
          status: 403,
          statusCode: "403",
        },
      })),
      vi.fn(async () => ({
        data: null,
        error: {
          message: "Unauthorized for tenant/secret-path/a.json",
          status: 401,
          statusCode: "401",
        },
      })),
    ]) {
      const rpc = runRpc({
        ...quiet,
        expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
        claim_eve_replay_artifact_expiry: claimedArtifact,
        release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => ({
          tenant_id: T,
          artifact_id: id,
          released: true,
        }),
      });

      const result = await runWith(rpc, remove);

      expect(result).toMatchObject({
        claimedArtifacts: 1,
        releasedArtifacts: 1,
        artifacts: {
          failed: 1,
          failures: [
            {
              artifactId: "a",
              reason: "Storage did not remove the artifact's object.",
            },
          ],
          remaining: true,
        },
        failedSteps: ["artifacts"],
      });
      expect(JSON.stringify(result)).not.toMatch(/secret-path|a\.json|socket/u);
    }
  });

  it.each([
    {
      label: "the call throws (a socket closed after the request was sent)",
      remove: async () => {
        throw new Error("socket closed reading tenant/secret-path/a.json");
      },
    },
    {
      label: "Storage answers 500",
      remove: async () => ({
        data: null,
        error: {
          message: "tenant/secret-path",
          status: 500,
          statusCode: "500",
        },
      }),
    },
    {
      label: "Storage answers 503",
      remove: async () => ({
        data: null,
        error: {
          message: "tenant/secret-path",
          status: 503,
          statusCode: "503",
        },
      }),
    },
    {
      label: "Storage answers 429",
      remove: async () => ({
        data: null,
        error: {
          message: "tenant/secret-path",
          status: 429,
          statusCode: "429",
        },
      }),
    },
    {
      label: "Storage answers an error with no status (a fetch that failed)",
      remove: async () => ({
        data: null,
        error: { message: "fetch failed for tenant/secret-path" },
      }),
    },
  ])(
    "AL-2681 review blocking 1: when Storage's outcome is unknown because $label, the artifact is not released: its claim's start stays, so no hold is acknowledged while Storage may still be deleting, and it is reported failed with no path and said to remain",
    async ({ remove }) => {
      const rpc = runRpc({
        ...quiet,
        expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
        claim_eve_replay_artifact_expiry: claimedArtifact,
        release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => ({
          tenant_id: T,
          artifact_id: id,
          released: true,
        }),
      });

      const result = await runWith(rpc, vi.fn(remove));

      expect(
        rpc.mock.calls
          .map(([name]) => name)
          .filter((name) => name.includes("replay_artifact")),
      ).toEqual([
        "expired_eve_replay_artifacts",
        "claim_eve_replay_artifact_expiry",
      ]);
      expect(result).toMatchObject({
        claimedArtifacts: 1,
        expiredArtifacts: 0,
        releasedArtifacts: 0,
        artifacts: {
          failed: 1,
          failures: [
            {
              artifactId: "a",
              reason: "Storage did not remove the artifact's object.",
            },
          ],
          remaining: true,
        },
        failedSteps: ["artifacts"],
      });
      expect(JSON.stringify(result)).not.toMatch(/secret-path|a\.json|socket/u);
    },
  );

  it("AL-2681 review blocking 1: a definite refusal for an artifact its claim took over from an earlier attempt (reclaimed) is not released either, since that earlier removal's outcome is unknown", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
      claim_eve_replay_artifact_expiry: (args) => ({
        ...claimedArtifact(args),
        reclaimed: true,
      }),
      release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        released: true,
      }),
    });

    const result = await runWith(
      rpc,
      vi.fn(async () => ({ data: null, error: STORAGE_REFUSED })),
    );

    expect(rpc).not.toHaveBeenCalledWith(
      "release_eve_replay_artifact_deletion",
      expect.anything(),
    );
    expect(result).toMatchObject({
      releasedArtifacts: 0,
      artifacts: { failed: 1, remaining: true },
    });
  });

  it("AL-2681 review note 1: an artifact whose removal Storage refused and whose release then failed is one failed artifact, with both causes kept", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [
        { id: "a", tenant_id: T },
        { id: "b", tenant_id: T },
      ],
      claim_eve_replay_artifact_expiry: claimedArtifact,
      release_eve_replay_artifact_deletion: () => new Error("connection reset"),
      finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        expired: true,
      }),
    });

    const result = await runWith(
      rpc,
      vi.fn(async (paths: string[]) =>
        paths[0] === "a.json"
          ? { data: null, error: STORAGE_REFUSED }
          : { data: [], error: null },
      ),
    );

    expect(result.artifacts).toMatchObject({
      failed: 1,
      failures: [
        {
          artifactId: "a",
          reason: "Storage did not remove the artifact's object.",
        },
        { artifactId: "a", reason: "connection reset" },
      ],
    });
    expect(result.expiredArtifacts).toBe(1);
  });

  it("AL-2681 late finding 8: an artifact another worker holds does not take the only place of a page: the next listed artifact is claimed in its place, and no more than the page is claimed", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: (args) =>
        ["held-by-another", "a", "b"]
          .map((id) => ({ id, tenant_id: T }))
          .slice(0, Number(args.p_limit)),
      claim_eve_replay_artifact_expiry: (args) =>
        args.p_artifact_id === "held-by-another"
          ? {
              tenant_id: T,
              artifact_id: args.p_artifact_id,
              claimed: false,
              busy: true,
            }
          : claimedArtifact(args),
      finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        expired: true,
      }),
    });

    const result = await runWith(rpc, undefined, 1);

    expect(
      rpc.mock.calls
        .filter(([name]) => name === "claim_eve_replay_artifact_expiry")
        .map(([, args]) => args?.p_artifact_id),
    ).toEqual(["held-by-another", "a"]);
    expect(result).toMatchObject({
      claimedArtifacts: 1,
      expiredArtifacts: 1,
      artifacts: { listed: 2, skipped: 1, failed: 0, remaining: true },
      failedSteps: [],
    });
  });

  it("AL-2681 late finding 11: a refusal of the whole run ends a step but keeps what the step did: the artifact expired before, the artifact that failed with its cause, and the refusal as the step's error; the next steps still run", async () => {
    const rpc = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [
        { id: "a1", tenant_id: T },
        { id: "a2", tenant_id: T },
        { id: "a3", tenant_id: T },
        { id: "a4", tenant_id: T },
      ],
      claim_eve_replay_artifact_expiry: (args) => {
        if (args.p_artifact_id === "a2") {
          return new Error("connection reset");
        }

        return args.p_artifact_id === "a3"
          ? Object.assign(
              new Error(
                "permission denied for function claim_eve_replay_artifact_expiry",
              ),
              { code: "42501" },
            )
          : claimedArtifact(args);
      },
      finalize_eve_replay_artifact_expiry: ({ p_artifact_id: id }) => ({
        tenant_id: T,
        artifact_id: id,
        expired: true,
      }),
    });

    const result = await runWith(rpc);

    expect(result).toMatchObject({
      claimedArtifacts: 1,
      expiredArtifacts: 1,
      artifacts: {
        listed: 4,
        failed: 1,
        failures: [{ artifactId: "a2", reason: "connection reset" }],
        remaining: true,
      },
      failedSteps: ["artifacts"],
      stepErrors: {
        artifacts:
          "permission denied for function claim_eve_replay_artifact_expiry",
      },
      launchManifests: 4,
    });
    expect(rpc).not.toHaveBeenCalledWith("claim_eve_replay_artifact_expiry", {
      p_artifact_id: "a4",
    });
  });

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

  const failedNotification: unknown = expect.objectContaining({
    listed: 1,
    failed: 1,
  });

  it.each([
    {
      label: "its list fails",
      list: () => new Error("connection reset"),
      record: (): undefined => undefined,
      notificationRecords: null,
    },
    {
      label: "one record fails twice",
      list: () => [{ id: "n1", tenant_id: T }],
      record: () => new Error("connection reset"),
      notificationRecords: failedNotification,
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
        ["busy", "m1", "held", "gone"].map((id) => ({ id, tenant_id: T })),
      expire_eve_launch_manifest: ({ p_manifest_id: id }) => {
        if (id === "gone") {
          return { outcome: "unknown_anchor", manifest_id: id };
        }

        const result = { tenant_id: T, manifest_id: id, removed: id === "m1" };

        return id === "busy" ? { ...result, busy: true } : result;
      },
    });

    const result = await runWith(rpc);

    expect(result).toMatchObject({ launchManifests: 1, failedSteps: [] });

    for (const id of ["busy", "m1", "held", "gone"]) {
      expect(rpc).toHaveBeenCalledWith("expire_eve_launch_manifest", {
        p_manifest_id: id,
      });
    }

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

  const T2 = "00000000-0000-4000-8000-0000000000ff";
  const OTHER_OWNER = "00000000-0000-4000-8000-0000000000fe";

  const at = (day: number) =>
    `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`;

  const uuid = (n: number) =>
    `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

  function viewTables() {
    const artifact = (
      n: number,
      tenant: string,
      owner: string,
      created: number,
      extra?:
        | { status: "available"; expires_at: string }
        | {
            status: "upload_pending";
            expires_at: string;
            content_type: null;
            byte_size: null;
            sha256: null;
          },
    ) => ({
      id: uuid(n),
      tenant_id: tenant,
      owner_profile_id: owner,
      run_id: null,
      category: "replay",
      artifact_kind: "replay",
      redacted_summary: "Replay.",
      content_type: "application/json",
      byte_size: 10,
      sha256: "a".repeat(64),
      status: "available",
      expires_at: "2099-01-01T00:00:00.000Z",
      created_at: at(created),
      ...extra,
    });

    const event = (
      n: number,
      tenant: string,
      action: string,
      created: number | string | boolean,
    ) => ({
      id: uuid(n),
      tenant_id: tenant,
      action,
      target_type: "artifact",
      target_id: uuid(n),
      detail: {},
      created_at: isNumber(created) ? at(created) : created,
    });

    const rows = {
      eve_retention_categories: [
        {
          category: "replay",
          retention_days: 30,
          metadata_only: false,
          description: "Replay artifacts.",
        },
      ],
      eve_replay_artifacts: [
        artifact(1, T, auth.profileId, 2),
        artifact(2, T, auth.profileId, 3),
        artifact(3, T, OTHER_OWNER, 4),
        artifact(4, T2, auth.profileId, 5),
      ],
      eve_retention_holds: [
        {
          id: uuid(11),
          tenant_id: T,
          hold_type: "legal",
          scope_type: "category",
          target_id: "replay",
          reason: "Kept.",
          status: "active",
          created_at: at(1),
          cleared_at: null,
        },
        {
          id: uuid(13),
          tenant_id: T,
          hold_type: "legal",
          scope_type: "artifact",
          target_id: uuid(1),
          reason: "Kept for review.",
          status: "cleared",
          created_at: at(3),
          cleared_at: at(4),
        },
        {
          id: uuid(12),
          tenant_id: T2,
          hold_type: "legal",
          scope_type: "category",
          target_id: "replay",
          reason: "Kept elsewhere.",
          status: "active",
          created_at: at(2),
          cleared_at: null,
        },
        {
          id: uuid(14),
          tenant_id: T2,
          hold_type: "legal",
          scope_type: "artifact",
          target_id: uuid(4),
          reason: "Cleared elsewhere.",
          status: "cleared",
          created_at: at(6),
          cleared_at: at(7),
        },
      ],
      eve_retention_lifecycle_events: [
        event(21, T, "hold.set", 1),
        event(22, T, "artifact.expired", 2),
        event(23, T, "records.expired", 3),
        event(24, T, "records.expired", 5),
        event(25, T2, "records.expired", 9),
        event(26, T2, "hold.set", 8),
      ],
    };

    const foreignHolds = rows.eve_retention_holds.filter(
      (row) => row.tenant_id === T2,
    );

    return { rows, event, artifact, foreignHolds };
  }

  async function loadView(
    rows: Parameters<typeof strictTableClient>[0],
    options: Parameters<typeof strictTableClient>[1] & {
      beforeRead?: (table: string, searchParams: URLSearchParams) => void;
    } = {},
  ) {
    const tables = strictTableClient(rows, options);

    const supabaseAdmin = createFakeSupabaseClient(async (input, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      const table = pathname.slice("/rest/v1/".length);

      options.beforeRead?.(table, searchParams);

      const query = tables.from(table);

      const counted = new Headers(init?.headers)
        .get("prefer")
        ?.includes("count=exact");

      for (const [column, value] of searchParams) {
        if (column === "select") {
          query.select(value, counted ? { count: "exact" } : undefined);
        } else if (column === "order") {
          for (const term of value.split(",")) {
            const [key, direction] = term.split(".");

            if (!key) {
              throw new Error("Missing retention order column");
            }

            query.order(key, { ascending: direction !== "desc" });
          }
        } else if (column === "limit") {
          query.limit(Number(value));
        } else if (value.startsWith("eq.")) {
          query.eq(column, value.slice(3));
        } else if (value.startsWith("neq.")) {
          query.neq(column, value.slice(4));
        } else if (value.startsWith("gt.")) {
          query.gt(column, value.slice(3));
        } else {
          throw new Error(`Unexpected retention filter ${column}`);
        }
      }

      const { data, error, count } = await query;

      if (error) {
        return Response.json(error, { status: 400 });
      }

      const headers = new Headers();

      if (count !== undefined) {
        headers.set("content-range", `0-0/${count}`);
      }

      return Response.json(data, { headers });
    });

    const { loadEveRetentionAdminView } =
      await import("../../../../packages/api/src/eve/retention/store");

    return await loadEveRetentionAdminView({
      supabaseAdmin,
      tenantId: T,
      ownerProfileId: auth.profileId,
    });
  }

  it("AL-2681 late finding 21: the retention view, read from two organizations' rows, shows the caller's own artifacts, the organization's active holds before its cleared ones, and its lifecycle rows, newest first, with the lifecycle list leaving out records.expired, and beside it how many records expired and when the newest did", async () => {
    const view = await loadView(viewTables().rows);

    expect(view.artifacts.map((row) => row.id)).toEqual([uuid(2), uuid(1)]);
    expect(view.holds.map((row) => row.id)).toEqual([uuid(11), uuid(13)]);
    expect(view.lifecycle.map((row) => row.id)).toEqual([uuid(22), uuid(21)]);
    expect(view.expiredRecords).toEqual({ count: 2, newestAt: at(5) });
  });

  it("ISM-46: an active hold older than 50 cleared ones stays listed, so it can still be cleared, and the cleared history keeps its newest 50", async () => {
    const { rows, foreignHolds } = viewTables();
    const active = rows.eve_retention_holds[0];

    if (!active) {
      throw new Error("Missing active hold fixture");
    }

    const minute = (n: number) =>
      new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString();

    const cleared = Array.from({ length: 60 }, (_, n) => ({
      ...active,
      id: uuid(200 + n),
      status: "cleared",
      created_at: minute(n),
      cleared_at: minute(n),
    }));

    const view = await loadView({
      ...rows,
      eve_retention_holds: [active, ...cleared, ...foreignHolds],
    });

    expect(
      view.holds.filter((row) => row.status === "active").map((row) => row.id),
    ).toEqual([uuid(11)]);
    expect(view.holds[0]?.id).toBe(uuid(11));
    expect(view.holds.filter((row) => row.status === "cleared")).toHaveLength(
      50,
    );
    expect(view.holds.at(-1)?.id).toBe(uuid(210));
  });

  function activeHolds(
    count: number,
  ): ReturnType<typeof viewTables>["rows"]["eve_retention_holds"] {
    const minute = (n: number) =>
      new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString();

    return Array.from({ length: count }, (_, n) => {
      const id = uuid(300_000 + ((n * 7919) % 100_000));

      return {
        id,
        tenant_id: T,
        hold_type: "incident",
        scope_type: "artifact",
        target_id: id,
        reason: `Kept ${n}.`,
        status: "active",
        created_at: minute(Math.floor(n / 2)),
        cleared_at: null,
      };
    });
  }

  function newestFirst(rows: { id: string; created_at: string }[]) {
    return rows
      .toSorted(
        (a, b) =>
          b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id),
      )
      .map((row) => row.id);
  }

  it("ISM-46: with more active holds than the Data API returns at once, every one is listed exactly once, newest first with the ID breaking ties", async () => {
    const { rows } = viewTables();
    const active = activeHolds(1201);
    const reads: string[] = [];

    const view = await loadView(
      {
        ...rows,
        eve_retention_holds: [...rows.eve_retention_holds, ...active],
      },
      {
        cap: 1000,
        beforeRead: (table, searchParams) => {
          if (
            table === "eve_retention_holds" &&
            searchParams.get("status") === "eq.active"
          ) {
            reads.push(searchParams.get("id") ?? "first");
          }
        },
      },
    );

    const listed = view.holds
      .filter((row) => row.status === "active")
      .map((row) => row.id);

    expect(listed).toEqual(
      newestFirst([...active, ...rows.eve_retention_holds.slice(0, 1)]),
    );
    expect(new Set(view.holds.map((row) => row.id)).size).toBe(
      view.holds.length,
    );
    expect(view.holds.at(-1)?.id).toBe(uuid(13));
    expect(view.holds.some((row) => row.id === uuid(12))).toBe(false);
    expect(reads.length).toBeGreaterThan(2);
    expect(reads[0]).toBe("first");
    expect(reads.slice(1).every((bound) => bound.startsWith("gt."))).toBe(true);
  });

  it("ISM-46: a Data API that returns fewer rows than a page asks for still yields every active hold", async () => {
    const { rows, foreignHolds } = viewTables();
    const active = activeHolds(10);

    const view = await loadView(
      { ...rows, eve_retention_holds: [...active, ...foreignHolds] },
      { cap: 3 },
    );

    expect(view.holds.map((row) => row.id)).toEqual(newestFirst(active));
  });

  it("ISM-46: a hold cleared while the active holds are paged neither hides a later active hold nor is listed twice", async () => {
    const { rows, foreignHolds } = viewTables();
    const active = activeHolds(9);
    let pages = 0;

    const view = await loadView(
      { ...rows, eve_retention_holds: [...active, ...foreignHolds] },
      {
        cap: 3,
        beforeRead: (table, searchParams) => {
          if (
            table !== "eve_retention_holds" ||
            searchParams.get("status") !== "eq.active"
          ) {
            return;
          }

          pages += 1;

          if (pages === 2) {
            const byKey = active.toSorted((a, b) => a.id.localeCompare(b.id));
            const first = byKey[0];

            if (!first) {
              throw new Error("Missing hold");
            }

            first.status = "cleared";
            first.cleared_at = first.created_at;
          }
        },
      },
    );

    const cleared = active.filter((row) => row.status === "cleared");

    expect(cleared).toHaveLength(1);
    expect(
      view.holds.filter((row) => row.status === "active").map((row) => row.id),
    ).toEqual(newestFirst(active.filter((row) => row.status === "active")));
    expect(view.holds.filter((row) => row.status === "cleared")).toEqual([
      expect.objectContaining({ id: cleared[0]?.id, status: "cleared" }),
    ]);
    expect(new Set(view.holds.map((row) => row.id)).size).toBe(
      view.holds.length,
    );
  });

  it("ISM-46: a hold cleared after the active holds were read is listed once, as cleared", async () => {
    const { rows, foreignHolds } = viewTables();
    const active = activeHolds(4);
    const target = active[2];

    if (!target) {
      throw new Error("Missing hold");
    }

    const view = await loadView(
      { ...rows, eve_retention_holds: [...active, ...foreignHolds] },
      {
        beforeRead: (table, searchParams) => {
          if (
            table === "eve_retention_holds" &&
            searchParams.get("status") === "eq.cleared"
          ) {
            target.status = "cleared";
            target.cleared_at = target.created_at;
          }
        },
      },
    );

    expect(view.holds.filter((row) => row.id === target.id)).toEqual([
      expect.objectContaining({ status: "cleared" }),
    ]);
    expect(view.holds.map((row) => row.id)).toEqual([
      ...newestFirst(active.filter((row) => row !== target)),
      target.id,
    ]);
  });

  it("ISM-46: a failed hold read fails the view instead of showing a partial list", async () => {
    const { rows } = viewTables();

    await expect(
      loadView(rows, {
        failures: {
          eve_retention_holds: { message: "holds read failed" },
        },
      }),
    ).rejects.toThrow("holds read failed");
  });

  it("AL-2681 review note 4: with 101 lifecycle rows of the organization to show, the view shows the newest 100 and leaves out the oldest", async () => {
    const { rows, event } = viewTables();

    const minute = (n: number) =>
      new Date(Date.UTC(2026, 9, 1) + n * 60_000).toISOString();

    const shown = Array.from({ length: 101 }, (_, n) =>
      event(100 + n, T, "hold.set", minute(n)),
    );

    const view = await loadView({
      ...rows,
      eve_retention_lifecycle_events: [
        ...shown,
        event(300, T, "records.expired", minute(500)),
        event(301, T2, "hold.set", minute(600)),
      ],
    });

    expect(view.lifecycle.map((row) => row.id)).toEqual(
      shown
        .slice(1)
        .reverse()
        .map((row) => row.id),
    );
  });

  it("AL-2681 late finding 12: the newest expiry's time is parsed like every other row: a row whose time is not text is refused, and none is null", async () => {
    const { rows, event } = viewTables();

    const broken = {
      ...rows,
      eve_retention_lifecycle_events: [event(23, T, "records.expired", true)],
    };

    await expect(loadView(broken)).rejects.toThrow("created_at");

    const none = { ...rows, eve_retention_lifecycle_events: [] };
    await expect(loadView(none)).resolves.toMatchObject({
      expiredRecords: { count: 0, newestAt: null },
    });
  });

  it("AL-2681 late finding 23: the page never shows an artifact as waiting for its upload once its expiry has passed (an abandoned upload): it shows it expired; one whose upload time is still running stays pending", async () => {
    const { rows, artifact } = viewTables();

    const view = await loadView({
      ...rows,
      eve_replay_artifacts: [
        artifact(1, T, auth.profileId, 2, {
          status: "upload_pending",
          expires_at: "2020-01-01T00:00:00.000Z",
          content_type: null,
          byte_size: null,
          sha256: null,
        }),
        artifact(2, T, auth.profileId, 3, {
          status: "upload_pending",
          expires_at: "2099-01-01T00:00:00.000Z",
          content_type: null,
          byte_size: null,
          sha256: null,
        }),
      ],
    });

    expect(view.artifacts.map((row) => [row.id, row.status])).toEqual([
      [uuid(2), "upload_pending"],
      [uuid(1), "expired"],
    ]);
  });

  it("ISM-22: an available artifact past its expiry is still answered as available, because its file remains and a hold on it still stops the deletion", async () => {
    const { rows, artifact } = viewTables();

    const view = await loadView({
      ...rows,
      eve_replay_artifacts: [
        artifact(1, T, auth.profileId, 2, {
          status: "available",
          expires_at: "2020-01-01T00:00:00.000Z",
        }),
        artifact(2, T, auth.profileId, 3, {
          status: "available",
          expires_at: "2099-01-01T00:00:00.000Z",
        }),
      ],
    });

    expect(view.artifacts.map((row) => [row.id, row.status])).toEqual([
      [uuid(2), "available"],
      [uuid(1), "available"],
    ]);
  });

  it("item 2: the route answers a run with a failed step as an error the operator sees, with the result", async () => {
    const operator = {
      ...administrator,
      role: "super_admin",
    } satisfies AuthenticatedContext;

    const sessionClient = {
      rpc: vi.fn(async (name: string, args: JsonObject = {}) => {
        switch (name) {
          case "platform_operator_session": {
            return { data: { operator_id: operator.userId }, error: null };
          }

          case "platform_eve_retention_list_expired_artifacts":
          case "platform_eve_retention_list_expired_records": {
            return { data: [], error: null };
          }

          case "platform_eve_retention_expire_unowned": {
            return {
              data: {
                auditEvents: 0,
                runSummaries: 0,
                referenced: 0,
              },
              error: null,
            };
          }

          case "platform_eve_retention_list_expired_notifications": {
            return { data: [{ id: "n1", tenant_id: T }], error: null };
          }

          case "platform_eve_retention_expire_notification": {
            return {
              data: null,
              error: Object.assign(
                new Error(
                  "permission denied for function expire_eve_notification_record",
                ),
                { code: "42501" },
              ),
            };
          }

          case "platform_eve_retention_list_expired_manifests": {
            return {
              data: [
                { id: "m1", tenant_id: T },
                { id: "m2", tenant_id: T },
                { id: "m3", tenant_id: T },
                { id: "m4", tenant_id: T },
              ],
              error: null,
            };
          }

          case "platform_eve_retention_expire_manifest": {
            return {
              data: {
                tenant_id: T,
                manifest_id: args.p_manifest_id,
                removed: true,
              },
              error: null,
            };
          }

          default: {
            throw new Error(`unexpected ${name}`);
          }
        }
      }),
    };

    const { POST } = retentionRoute({
      auth: () => operator,
      rpc: sessionClient.rpc,
    });

    const response = await POST(
      retentionRequest({ action: "run_expiry", limit: 100 }, true),
    );

    expect(adminClient).not.toHaveBeenCalled();
    expect(sessionClient.rpc).toHaveBeenCalledWith("platform_operator_session");
    expect(response.status).toBe(500);
    const body: unknown = await response.json();

    const notificationError: unknown = expect.stringContaining("notification");

    const requestId: unknown = expect.any(String);

    expect(body).toMatchObject({
      error: notificationError,
      result: { launchManifests: 4, failedSteps: ["notification_records"] },
      requestId,
    });
    expect(eveRetentionIncompleteRunAnswerSchema.safeParse(body).success).toBe(
      true,
    );
    expect(adminClient).not.toHaveBeenCalled();
  });

  it("rejects tenant admins before global expiry RPCs execute", async () => {
    const { client: supabaseAdmin, rpc } = eveRpcClient();

    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    await expect(
      runEveRetentionExpiry({
        auth,
        limit: 100,
        supabaseAdmin,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).not.toHaveBeenCalled();
  });

  // AL-2675 (WP2c, part 1): the role name decides nothing; only the shared
  // operator check does.
  it("rejects a super_admin role name the operator check did not confirm before global expiry RPCs execute", async () => {
    const { client: supabaseAdmin, rpc } = eveRpcClient();

    const { runEveRetentionExpiry } =
      await import("../../../../packages/api/src/eve/retention/control");

    for (const platformOperator of [undefined, false]) {
      await expect(
        runEveRetentionExpiry({
          auth: superAdminAuth,
          limit: 100,
          platformOperator,
          supabaseAdmin,
        }),
      ).rejects.toMatchObject({ status: 403 });
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  it("AL-2681 carry 11: retries a busy first-attempt release with the same deletion_started_at within the step budget and stops cleanly when budget expires", async () => {
    const remove = vi.fn(async () => ({ data: null, error: STORAGE_REFUSED }));

    let busyLeft = 2;
    const releaseStarts: unknown[] = [];

    const rpcWithin = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
      claim_eve_replay_artifact_expiry: claimedArtifact,
      release_eve_replay_artifact_deletion: ({
        p_artifact_id: id,
        p_deletion_started_at: startedAt,
      }) => {
        releaseStarts.push(startedAt);

        if (busyLeft > 0) {
          busyLeft -= 1;

          return { tenant_id: T, artifact_id: id, released: false, busy: true };
        }

        return { tenant_id: T, artifact_id: id, released: true };
      },
    });

    const released = await runWith(rpcWithin, remove);
    expect(released.releasedArtifacts).toBe(1);
    expect(releaseStarts).toEqual([STARTED, STARTED, STARTED]);

    let now = 1000;
    const perfSpy = vi.spyOn(performance, "now").mockImplementation(() => now);
    const budgetStarts: unknown[] = [];

    const rpcExpired = runRpc({
      ...quiet,
      expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
      claim_eve_replay_artifact_expiry: claimedArtifact,
      release_eve_replay_artifact_deletion: ({
        p_artifact_id: id,
        p_deletion_started_at: startedAt,
      }) => {
        budgetStarts.push(startedAt);
        now += 15_000;

        return { tenant_id: T, artifact_id: id, released: false, busy: true };
      },
    });

    try {
      const leftPending = await runWith(rpcExpired, remove);
      expect(leftPending.releasedArtifacts).toBe(0);
      expect(leftPending.artifacts?.remaining).toBe(true);
      expect(budgetStarts.length).toBeGreaterThanOrEqual(2);
      expect(budgetStarts.every((s) => s === STARTED)).toBe(true);
    } finally {
      perfSpy.mockRestore();
    }
  });

  it("AL-2681 carry 11 Fix R1: rejects an intermediate busy release reply with mismatched tenant or artifact IDs before retrying", async () => {
    const remove = vi.fn(async () => ({ data: null, error: STORAGE_REFUSED }));

    for (const mismatched of [
      { tenant_id: "other-tenant", artifact_id: "a" },
      { tenant_id: T, artifact_id: "other-artifact" },
    ]) {
      let releaseCalls = 0;

      const rpc = runRpc({
        ...quiet,
        expired_eve_replay_artifacts: () => [{ id: "a", tenant_id: T }],
        claim_eve_replay_artifact_expiry: claimedArtifact,
        release_eve_replay_artifact_deletion: ({ p_artifact_id: id }) => {
          releaseCalls += 1;

          if (releaseCalls === 1) {
            return {
              ...mismatched,
              released: false,
              busy: true,
            };
          }

          return { tenant_id: T, artifact_id: id, released: true };
        },
      });

      const result = await runWith(rpc, remove);
      expect(releaseCalls).toBe(1);
      expect(result.releasedArtifacts).toBe(0);
      expect(result.failedSteps).toEqual(["artifacts"]);
      expect(result.stepErrors.artifacts).toBe(
        "Retention artifact report answered for another organization.",
      );
      expect(result.artifacts?.failures).toEqual([
        {
          artifactId: "a",
          reason: "Storage did not remove the artifact's object.",
        },
        {
          artifactId: "a",
          reason:
            "Retention artifact report answered for another organization.",
        },
      ]);
    }
  });
});
