import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { EveRpcReply } from "./eve-rpc-client";

import type { AuthenticatedContext } from "@asym/auth/context";

const appendMock = vi.fn<(row: unknown) => void>();
const loadEntryMock = vi.fn<(id: string) => void>();
const transport = vi.fn<typeof fetch>();

function eveRpcClient(
  reply?: EveRpcReply,
  entry?: {
    id: string;
    title: string;
    category: string;
    content: string;
    version: number;
  },
) {
  let pending = reply;
  transport.mockImplementation(async (input, init) => {
    const call = new Request(input, init);
    const url = new URL(call.url);
    const { pathname, searchParams } = url;

    if (url.origin !== FAKE_SUPABASE_URL) {
      throw new Error(`Unexpected memory destination ${url}`);
    }

    if (call.method === "POST" && !url.search) {
      if (pathname === "/rest/v1/eve_audit_events" && !reply) {
        appendMock(await call.json());

        return new Response(null, { status: 201 });
      }

      if (
        pending &&
        [
          "/rest/v1/rpc/create_eve_admin_memory",
          "/rest/v1/rpc/update_eve_admin_memory",
          "/rest/v1/rpc/delete_eve_admin_memory",
          "/rest/v1/rpc/set_eve_admin_memory_auto_save",
        ].includes(pathname)
      ) {
        const { data, error } = pending;
        pending = undefined;

        return Response.json(error ?? data, {
          status: error === null ? 200 : 400,
        });
      }
    }

    if (
      call.method === "GET" &&
      pathname === "/rest/v1/eve_admin_memory_entries"
    ) {
      loadEntryMock(url.href);

      if (
        entry &&
        !pending &&
        searchParams.get("id") === `eq.${entry.id}` &&
        searchParams.get("tenant_id") === `eq.${auth.tenantId}` &&
        searchParams.get("owner_profile_id") === `eq.${auth.profileId}` &&
        searchParams.get("scope_type") === "eq.admin_private"
      ) {
        return Response.json([
          {
            id: entry.id,
            title: entry.title,
            content: entry.content,
            category: entry.category,
            version: entry.version,
            tenant_id: auth.tenantId,
            owner_profile_id: auth.profileId,
            scope_type: "admin_private",
            source: "manual",
            is_deleted: false,
            deleted_at: null,
            created_at: "2026-07-01T00:00:00Z",
            updated_at: "2026-07-02T00:00:00Z",
          },
        ]);
      }
    }

    throw new Error(`Unexpected memory request ${call.method} ${url}`);
  });
  const client = createFakeSupabaseClient(transport);
  const rpc = vi.spyOn(client, "rpc");

  return { client, rpc };
}

const auth = {
  userId: "user_1",
  email: "admin@example.com",
  tenantId: "00000000-0000-4000-8000-000000000001",
  profileId: "00000000-0000-4000-8000-000000000002",
  role: "super_admin",
  memberships: [],
  isAuthenticated: true,
} satisfies AuthenticatedContext;

const barePiiCandidates = [
  ["SSN", "123-45-6789"],
  ["phone number", "(415) 555-2671"],
  ["street address", "742 Evergreen Terrace"],
] as const;

function expectValueFreePiiAudit(candidate: string) {
  expect(JSON.stringify(appendMock.mock.calls)).not.toContain(candidate);
  expect(appendMock).toHaveBeenCalledWith(
    expect.objectContaining({
      tenant_id: auth.tenantId,
      action: "memory.excluded",
      result: "blocked",
      evidence_summary:
        '{"exclusionCategories":["customer_or_donor_pii"],"candidateIncluded":false}',
      debug_metadata: {
        source: "eve_admin_memory_control",
        exclusionCategories: ["customer_or_donor_pii"],
      },
    }),
  );
}

describe("Eve admin-memory control", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("audits an exclusion category without calling the persistence RPC or copying the value", async () => {
    const { client: supabaseAdmin, rpc } = eveRpcClient();

    const { createEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    const secret = "password: do-not-copy-me";

    const result = await createEveAdminMemory({
      auth,
      category: "preference",
      title: "Credential",
      content: secret,
      source: "manual",
      supabaseAdmin,
    });

    expect(result).toEqual({ stored: false, exclusions: ["credential"] });
    expect(rpc).not.toHaveBeenCalled();
    expect(JSON.stringify(appendMock.mock.calls)).not.toContain(secret);
    expect(appendMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: auth.tenantId,
        action: "memory.excluded",
        result: "blocked",
      }),
    );
  });

  it("creates allowed memory through the atomic owner-bound RPC", async () => {
    const entryId = "00000000-0000-4000-8000-000000000003";

    const entry = {
      id: entryId,
      title: "Updates",
      category: "preference",
      content: "Prefer concise summaries.",
      version: 1,
      tenantId: auth.tenantId,
      ownerProfileId: auth.profileId,
      scopeType: "admin_private",
      source: "manual",
      isDeleted: false,
      deletedAt: undefined,
      createdAt: "2026-07-01T00:00:00Z",
      updatedAt: "2026-07-02T00:00:00Z",
    };

    const { client: supabaseAdmin, rpc } = eveRpcClient(
      {
        data: entryId,
        error: null,
      },
      entry,
    );

    const { createEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      createEveAdminMemory({
        auth,
        category: "preference",
        title: "Updates",
        content: "Prefer concise summaries.",
        source: "manual",
        supabaseAdmin,
      }),
    ).resolves.toEqual({ stored: true, entry });
    expect(rpc).toHaveBeenCalledWith(
      "create_eve_admin_memory",
      expect.objectContaining({
        p_scope_type: "admin_private",
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    );
  });

  it("maps a database-only create exclusion sentinel to a rejected write", async () => {
    const { client: supabaseAdmin } = eveRpcClient({ data: null, error: null });

    const { createEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      createEveAdminMemory({
        auth,
        category: "preference",
        title: "Reference",
        content: "Digits 1234567890123",
        source: "manual",
        supabaseAdmin,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(loadEntryMock).not.toHaveBeenCalled();
  });

  it.each(barePiiCandidates)(
    "rejects a bare %s before calling the create RPC and keeps it out of audit evidence",
    async (_label, candidate) => {
      const { client: supabaseAdmin, rpc } = eveRpcClient();

      const { createEveAdminMemory } =
        await import("../../../../packages/api/src/eve/admin-memory/control");

      await expect(
        createEveAdminMemory({
          auth,
          category: "preference",
          title: "Contact detail",
          content: candidate,
          source: "manual",
          supabaseAdmin,
        }),
      ).resolves.toEqual({
        stored: false,
        exclusions: ["customer_or_donor_pii"],
      });
      expect(rpc).not.toHaveBeenCalled();
      expectValueFreePiiAudit(candidate);
    },
  );

  it("updates allowed memory through the tenant-bound RPC", async () => {
    const entryId = "00000000-0000-4000-8000-000000000003";

    const entry = {
      id: entryId,
      title: "Choice",
      category: "decision",
      content: "Use the shared boundary.",
      version: 2,
      tenantId: auth.tenantId,
      ownerProfileId: auth.profileId,
      scopeType: "admin_private",
      source: "manual",
      isDeleted: false,
      deletedAt: undefined,
      createdAt: "2026-07-01T00:00:00Z",
      updatedAt: "2026-07-02T00:00:00Z",
    };

    const { client: supabaseAdmin, rpc } = eveRpcClient(
      {
        data: 2,
        error: null,
      },
      entry,
    );

    const { updateEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      updateEveAdminMemory({
        auth,
        entryId,
        expectedVersion: 1,
        category: "decision",
        title: "Choice",
        content: "Use the shared boundary.",
        supabaseAdmin,
      }),
    ).resolves.toEqual({ stored: true, entry });
    expect(rpc).toHaveBeenCalledWith(
      "update_eve_admin_memory",
      expect.objectContaining({
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    );
  });

  it("maps a database-only update exclusion sentinel to a rejected write", async () => {
    const { client: supabaseAdmin } = eveRpcClient({ data: null, error: null });

    const { updateEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      updateEveAdminMemory({
        auth,
        entryId: crypto.randomUUID(),
        expectedVersion: 1,
        category: "decision",
        title: "Reference",
        content: "Digits 1234567890123",
        supabaseAdmin,
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(loadEntryMock).not.toHaveBeenCalled();
  });

  it("deletes memory through the tenant-bound RPC", async () => {
    const { client: supabaseAdmin, rpc } = eveRpcClient({
      data: null,
      error: null,
    });

    const { deleteEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      deleteEveAdminMemory({
        auth,
        entryId: "00000000-0000-4000-8000-000000000003",
        expectedVersion: 1,
        supabaseAdmin,
      }),
    ).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith(
      "delete_eve_admin_memory",
      expect.objectContaining({
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    );
  });

  it("sets auto-save through the tenant-bound RPC", async () => {
    const { client: supabaseAdmin, rpc } = eveRpcClient({
      data: null,
      error: null,
    });

    const { setEveAdminMemoryAutoSave } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      setEveAdminMemoryAutoSave({
        auth,
        category: "preference",
        enabled: false,
        supabaseAdmin,
      }),
    ).resolves.toBeUndefined();
    expect(rpc).toHaveBeenCalledWith(
      "set_eve_admin_memory_auto_save",
      expect.objectContaining({
        p_actor_profile_id: auth.profileId,
        p_tenant_id: auth.tenantId,
      }),
    );
  });

  it.each(barePiiCandidates)(
    "rejects a bare %s before calling the update RPC and keeps it out of audit evidence",
    async (_label, candidate) => {
      const { client: supabaseAdmin, rpc } = eveRpcClient();

      const { updateEveAdminMemory } =
        await import("../../../../packages/api/src/eve/admin-memory/control");

      await expect(
        updateEveAdminMemory({
          auth,
          entryId: crypto.randomUUID(),
          expectedVersion: 1,
          category: "decision",
          title: "Contact detail",
          content: candidate,
          supabaseAdmin,
        }),
      ).resolves.toEqual({
        stored: false,
        exclusions: ["customer_or_donor_pii"],
      });
      expect(rpc).not.toHaveBeenCalled();
      expectValueFreePiiAudit(candidate);
    },
  );

  it("maps optimistic concurrency failures to a deliberate refresh response", async () => {
    const { client: supabaseAdmin } = eveRpcClient({
      data: null,
      error: { message: "stale_eve_admin_memory" },
    });

    const { updateEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    await expect(
      updateEveAdminMemory({
        auth,
        entryId: crypto.randomUUID(),
        expectedVersion: 1,
        category: "decision",
        title: "Choice",
        content: "Use the shared boundary.",
        supabaseAdmin,
      }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it.each([
    "createEveAdminMemory",
    "updateEveAdminMemory",
    "deleteEveAdminMemory",
    "setEveAdminMemoryAutoSave",
  ] as const)(
    "refuses %s without a tenant before any database call",
    async (operation) => {
      const controls =
        await import("../../../../packages/api/src/eve/admin-memory/control");

      const { client: supabaseAdmin, rpc } = eveRpcClient();
      const missingTenant = { ...auth };
      Reflect.deleteProperty(missingTenant, "tenantId");

      await expect(
        controls[operation]({
          auth: missingTenant,
          supabaseAdmin,
          category: "preference",
          title: "Updates",
          content: "Prefer concise summaries.",
          source: "manual",
          entryId: "00000000-0000-4000-8000-000000000003",
          expectedVersion: 1,
          enabled: false,
        }),
      ).rejects.toMatchObject({ status: 403 });
      expect(rpc).not.toHaveBeenCalled();
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it("refuses excluded content without a tenant before writing audit evidence", async () => {
    const { createEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    const { client: supabaseAdmin } = eveRpcClient();

    await expect(
      createEveAdminMemory({
        auth: { ...auth, tenantId: "" },
        supabaseAdmin,
        category: "preference",
        title: "Credential",
        content: "password: do-not-copy-me",
        source: "manual",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(transport).not.toHaveBeenCalled();
  });

  it("refuses an owner outside the requested tenant without reading back the entry", async () => {
    const { createEveAdminMemory } =
      await import("../../../../packages/api/src/eve/admin-memory/control");

    const otherTenant = "00000000-0000-4000-8000-000000000004";

    const { client: supabaseAdmin, rpc } = eveRpcClient({
      data: null,
      error: { message: "eve_admin_memory_owner_tenant_mismatch" },
    });

    await expect(
      createEveAdminMemory({
        auth: { ...auth, tenantId: otherTenant },
        supabaseAdmin,
        category: "preference",
        title: "Updates",
        content: "Prefer concise summaries.",
        source: "manual",
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "create_eve_admin_memory",
      expect.objectContaining({
        p_actor_profile_id: auth.profileId,
        p_tenant_id: otherTenant,
      }),
    );
    expect(loadEntryMock).not.toHaveBeenCalled();
  });
});

afterEach(() => {
  for (const result of transport.mock.settledResults) {
    if (result.type !== "fulfilled") {
      throw new Error("Unexpected offline request", { cause: result.value });
    }
  }
});
