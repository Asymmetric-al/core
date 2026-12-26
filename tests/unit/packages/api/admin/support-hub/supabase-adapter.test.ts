import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter/supabase";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";

interface AgentRow {
  tenant_id: string;
  id: string;
  user_id: string | null;
  name: string;
  email: string;
  avatar_url: string | null;
  title: string | null;
}

const queryRows = vi.hoisted((): AgentRow[] => []);

const fromMock = vi.fn();
const eqMock = vi.fn();
const upsertMock = vi.fn();

const sessionClient = createFakeSupabaseClient(async (input, init) => {
  const { pathname, searchParams } = postgrestRequestUrl(input);
  fromMock(pathname.split("/").at(-1));

  for (const [key, value] of searchParams) {
    if (value.startsWith("eq.")) {
      eqMock(key, value.slice(3));
    }
  }

  if (init?.method === "POST") {
    const payload = await parsePostgrestJsonBody(
      init,
      z.record(z.string(), z.json()),
    );

    upsertMock(payload, { onConflict: searchParams.get("on_conflict") });

    return Response.json({
      created_at: "2026-05-15T00:00:00.000Z",
      updated_at: "2026-05-15T00:00:00.000Z",
      ...payload,
    });
  }

  return Response.json(
    queryRows.slice(Number(searchParams.get("offset") ?? 0)),
  );
});

const runWithSupportHubTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
  runWithSupportHubRequestContext({ tenantId, sessionClient }, fn);

describe("supabaseSupportHubAdapter tenant isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryRows.length = 0;
  });

  it("requires a server-bound tenant scope", async () => {
    await expect(supabaseSupportHubAdapter.labels.list()).rejects.toThrow(
      "SUPPORT_HUB_TENANT_REQUIRED",
    );
  });

  it("adds tenant_id filters to Supabase reads", async () => {
    await runWithSupportHubTenant("tenant-a", () =>
      supabaseSupportHubAdapter.labels.list(),
    );

    expect(fromMock).toHaveBeenCalledWith("support_labels");
    expect(eqMock).toHaveBeenCalledWith("tenant_id", "tenant-a");
  });

  it.each(["auth-user-linked", null])(
    "preserves the canonical agent user_id link %s",
    async (userId) => {
      queryRows.push({
        tenant_id: "tenant-a",
        id: "agent-david",
        user_id: userId,
        name: "David",
        email: "care@givehope.org",
        avatar_url: null,
        title: null,
      });

      const agents = await runWithSupportHubTenant("tenant-a", () =>
        supabaseSupportHubAdapter.agents.list(),
      );

      expect(agents).toEqual([
        {
          id: "agent-david",
          userId,
          name: "David",
          email: "care@givehope.org",
          avatarUrl: null,
          title: null,
        },
      ]);
      expect(fromMock).toHaveBeenCalledWith("support_agents");
      expect(eqMock).toHaveBeenCalledWith("tenant_id", "tenant-a");
    },
  );

  it("stamps saved rows with the server-bound tenant id", async () => {
    const label = await runWithSupportHubTenant("tenant-b", () =>
      supabaseSupportHubAdapter.labels.save({
        name: "Escalated finance",
        slug: "escalated-finance",
        tone: "blue",
        description: null,
      }),
    );

    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        tenant_id: "tenant-b",
        name: "Escalated finance",
      }),
      { onConflict: "tenant_id,id" },
    );
    expect(label.tenantId).toBe("tenant-b");
  });
});
