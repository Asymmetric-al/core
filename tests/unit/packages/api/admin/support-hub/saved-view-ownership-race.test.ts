import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { z } from "zod";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";
import { supabaseSupportHubAdapter } from "../../../../../../packages/api/src/admin/support-hub/adapter/supabase";
import {
  SupportHubForbiddenError,
  createSupportOwnershipService,
} from "../../../../../../packages/api/src/admin/support-hub/ownership";
import { runWithSupportHubRequestContext } from "../../../../../../packages/api/src/admin/support-hub/request-context";
import type { SupportHubContext } from "../../../../../../packages/api/src/admin/support-hub/route-helpers";

type Row = import("@asym/database/types").JsonObject;

interface ViewDatabase {
  tables: Record<string, Row[]>;
  afterViewRead: null | (() => void);
}

const db = vi.hoisted((): ViewDatabase => ({
  tables: {},
  /** Runs once, right after the next read of support_saved_views. */
  afterViewRead: null,
}));

/** Applies eq filters like PostgREST, for select, update and delete. */
const sessionClient = createFakeSupabaseClient(async (input, init) => {
  const { pathname, searchParams } = postgrestRequestUrl(input);
  const name = z.string().parse(pathname.split("/").at(-1));
  const filters: [string, string][] = [];

  for (const [key, value] of searchParams) {
    if (value.startsWith("eq.")) {
      filters.push([key, value.slice(3)]);
    }
  }

  const patch = await parsePostgrestJsonBody(
    init,
    z.record(z.string(), z.json()),
  );

  const matches = (row: Row) =>
    filters.every(([column, value]) => row[column] === value);

  const run = () => {
    const rows = db.tables[name] ?? [];

    if (init?.method === "PATCH") {
      const hit = rows.filter(matches);

      for (const row of hit) {
        Object.assign(row, patch);
      }

      return hit.map((row) => ({ ...row }));
    }

    if (init?.method === "DELETE") {
      const hit = rows.filter(matches);
      db.tables[name] = rows.filter((row) => !matches(row));

      return hit.map((row) => ({ ...row }));
    }

    const read = rows.filter(matches).map((row) => ({ ...row }));

    if (name === "support_saved_views" && db.afterViewRead) {
      const transfer = db.afterViewRead;
      db.afterViewRead = null;
      transfer();
    }

    return read.slice(Number(searchParams.get("offset") ?? 0));
  };

  if (init?.method === "POST") {
    const rows = db.tables[name] ?? [];
    db.tables[name] = rows;

    const existing = rows.find(
      (row) => row.id === patch.id && row.tenant_id === patch.tenant_id,
    );

    if (existing) {
      Object.assign(existing, patch);
    } else {
      rows.push({ ...patch });
    }

    return Response.json(patch);
  }

  return Response.json(run());
});

const runWithSupportHubTenant = <T>(tenantId: string, fn: () => Promise<T>) =>
  runWithSupportHubRequestContext({ tenantId, sessionClient }, fn);

const TENANT = "tenant-a";

const agentA: SupportHubContext = {
  tenantId: TENANT,
  userId: "user-a",
  userEmail: "a@example.test",
  canManageAll: false,
};

const filter = {
  view: "mine" as const,
  layout: "table" as const,
  status: "open" as const,
  q: "",
  labelSlugs: [],
  assignee: "me" as const,
};

function seed() {
  db.tables = {
    support_agents: [
      {
        id: "agent-a",
        tenant_id: TENANT,
        user_id: "user-a",
        email: "a@example.test",
        name: "A",
      },
      {
        id: "agent-b",
        tenant_id: TENANT,
        user_id: "user-b",
        email: "b@example.test",
        name: "B",
      },
    ],
    support_saved_views: [
      {
        id: "view-1",
        tenant_id: TENANT,
        owner_agent_id: "agent-a",
        name: "Mine",
        slug: "mine",
        scope: "personal",
        filter,
        created_at: "2026-11-01T00:00:00.000Z",
        updated_at: "2026-11-01T00:00:00.000Z",
      },
    ],
  };
  // An admin hands the view to agent B after agent A's ownership check read
  // it, but before agent A's write lands.
  db.afterViewRead = () => {
    const entry = db.tables.support_saved_views?.[0];
    assert.isDefined(entry);
    entry.owner_agent_id = "agent-b";
  };
}

const service = createSupportOwnershipService(supabaseSupportHubAdapter);

describe("saved-view ownership is enforced by the write itself", () => {
  beforeEach(() => {
    seed();
  });

  it("refuses an edit when the view changed owner after the check, and leaves it untouched", async () => {
    const attempt = runWithSupportHubTenant(TENANT, () =>
      service.saveSavedView(agentA, {
        id: "view-1",
        name: "Renamed by A",
        slug: "mine",
        ownerAgentId: "agent-a",
        scope: "personal",
        filter,
      }),
    );

    await expect(attempt).rejects.toBeInstanceOf(SupportHubForbiddenError);
    expect(db.tables.support_saved_views?.[0]).toMatchObject({
      owner_agent_id: "agent-b",
      name: "Mine",
    });
  });

  it("refuses a delete when the view changed owner after the check, and keeps it", async () => {
    const attempt = runWithSupportHubTenant(TENANT, () =>
      service.deleteSavedView(agentA, "view-1"),
    );

    await expect(attempt).rejects.toMatchObject({ status: 403 });
    expect(db.tables.support_saved_views).toHaveLength(1);
    const entry1 = db.tables.support_saved_views?.[0];
    assert.isDefined(entry1);
    expect(entry1.owner_agent_id).toBe("agent-b");
  });

  it("still lets the owner edit and delete their own view", async () => {
    db.afterViewRead = null;

    const saved = await runWithSupportHubTenant(TENANT, () =>
      service.saveSavedView(agentA, {
        id: "view-1",
        name: "Renamed",
        slug: "mine",
        ownerAgentId: "agent-a",
        scope: "personal",
        filter,
      }),
    );

    expect(saved).toMatchObject({
      id: "view-1",
      name: "Renamed",
      ownerAgentId: "agent-a",
    });

    await runWithSupportHubTenant(TENANT, () =>
      service.deleteSavedView(agentA, "view-1"),
    );
    expect(db.tables.support_saved_views).toHaveLength(0);
  });
});
