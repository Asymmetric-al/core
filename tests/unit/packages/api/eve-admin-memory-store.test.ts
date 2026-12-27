import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import {
  loadEveAdminMemoryAdminView,
  loadEveAdminMemoryEntryById,
} from "../../../../packages/api/src/eve/admin-memory/store";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

const tenantId = "00000000-0000-4000-8000-000000000001";
const ownerProfileId = "00000000-0000-4000-8000-000000000002";
const updatedAt = "2026-12-01T12:00:00.123456+00:00";

function entry(index: number, isDeleted = false) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    tenant_id: tenantId,
    owner_profile_id: ownerProfileId,
    scope_type: "admin_private",
    title: `Synthetic entry ${index}`,
    content: "Keep updates concise.",
    category: "preference",
    source: "manual",
    created_at: updatedAt,
    updated_at: updatedAt,
    version: 1,
    is_deleted: isDeleted,
    deleted_at: isDeleted ? updatedAt : null,
  };
}

function firstPage(rows: ReturnType<typeof entry>[]) {
  const tables = strictTableClient({
    eve_admin_memory_entries: [
      ...rows,
      { ...entry(501), tenant_id: ownerProfileId },
      { ...entry(502), owner_profile_id: tenantId },
      { ...entry(503), scope_type: "tenant_operational" },
    ],
    eve_admin_memory_history: [],
    eve_admin_memory_settings: [],
  });

  const sessionClient = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const query = tables.from(pathname.slice("/rest/v1/".length));

    for (const [key, value] of searchParams) {
      if (key === "select") {
        query.select(value);
      } else if (key === "limit") {
        query.limit(Number(value));
      } else if (key === "order") {
        for (const order of value.split(",")) {
          const [column, direction] = order.split(".");
          query.order(column ?? "", { ascending: direction === "asc" });
        }
      } else if (value.startsWith("eq.")) {
        query.eq(
          key,
          key === "is_deleted" ? value === "eq.true" : value.slice(3),
        );
      } else {
        throw new Error(`Unexpected filter ${key}`);
      }
    }

    return Response.json((await query).data);
  });

  return loadEveAdminMemoryAdminView({
    ownerProfileId,
    tenantId,
    sessionClient,
  });
}

describe("Eve admin-memory store", () => {
  it("keeps a private live entry reachable after 100 newer deletions", async () => {
    const older = { ...entry(1), updated_at: "2026-11-01T12:00:00Z" };

    const view = await firstPage([
      older,
      ...Array.from({ length: 100 }, (_, i) => entry(i + 2, true)),
    ]);

    expect(view.entries.map((item) => item.id)).toEqual([older.id]);
  });

  it("offers a cursor only when another live row follows the 100th, breaking timestamp ties by ID", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => entry(i + 1));
    const exact = await firstPage(rows);
    expect(exact.entries).toHaveLength(100);
    expect(exact.nextCursor).toBeUndefined();

    const more = await firstPage([...rows, entry(101)]);
    expect(more.entries).toHaveLength(100);
    expect(more.entries[0]?.id).toBe(entry(101).id);
    expect(more.entries.at(-1)?.id).toBe(entry(2).id);
    expect(more.nextCursor).toEqual({ id: entry(2).id, updatedAt });
  });

  it("continues a search strictly after the last visible row without paging history or losing ownership", async () => {
    const reads = new Map<string, URLSearchParams>();

    const sessionClient = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      reads.set(pathname, searchParams);

      return Response.json(pathname.endsWith("entries") ? [entry(1)] : []);
    });

    const view = await loadEveAdminMemoryAdminView({
      ownerProfileId,
      tenantId,
      sessionClient,
      after: { id: entry(2).id, updatedAt },
      query: "concise",
    });

    for (const params of reads.values()) {
      expect(params.get("tenant_id")).toBe(`eq.${tenantId}`);
      expect(params.get("owner_profile_id")).toBe(`eq.${ownerProfileId}`);
    }

    const entries = reads.get("/rest/v1/eve_admin_memory_entries");
    expect(entries?.get("scope_type")).toBe("eq.admin_private");
    expect(entries?.get("is_deleted")).toBe("eq.false");
    expect(entries?.get("search_vector")).toBe("wfts(simple).concise");
    expect(entries?.get("order")).toBe("updated_at.desc,id.desc");
    expect(entries?.get("limit")).toBe("101");
    expect(entries?.get("or")).toBe(
      `(updated_at.lt."${updatedAt}",and(updated_at.eq."${updatedAt}",id.lt.${entry(2).id}))`,
    );
    const history = reads.get("/rest/v1/eve_admin_memory_history");
    expect(history?.get("limit")).toBe("100");
    expect(history?.has("or")).toBe(false);
    expect(history?.has("search_vector")).toBe(false);
    expect(view.entries.map((item) => item.id)).toEqual([entry(1).id]);
    expect(view.nextCursor).toBeUndefined();
  });

  it("quotes the panel's partial title or content search as literal text, including punctuation", async () => {
    const filters: string[] = [];

    const sessionClient = createFakeSupabaseClient(async (input) => {
      const { searchParams } = postgrestRequestUrl(input);
      filters.push(...searchParams.getAll("or"));

      return Response.json([]);
    });

    await loadEveAdminMemoryAdminView({
      ownerProfileId,
      tenantId,
      sessionClient,
      match: "contains",
      query: 'conven*tion (100%_)",',
    });
    expect(filters).toEqual([
      String.raw`(title.imatch."***=conven*tion (100%_)\",",content.imatch."***=conven*tion (100%_)\",")`,
    ]);
  });

  it("loads an entry only through the verified tenant, owner, and private scope", async () => {
    const filters: [string, string][] = [];

    const client = createFakeSupabaseClient(async (input) => {
      const { pathname, searchParams } = postgrestRequestUrl(input);
      expect(pathname).toBe("/rest/v1/eve_admin_memory_entries");
      filters.push(
        ...[...searchParams].filter(([column]) => column !== "select"),
      );

      return Response.json([]);
    });

    await expect(
      loadEveAdminMemoryEntryById({
        entryId: "00000000-0000-4000-8000-000000000001",
        tenantId: "00000000-0000-4000-8000-000000000002",
        ownerProfileId: "00000000-0000-4000-8000-000000000003",
        supabaseAdmin: client,
      }),
    ).resolves.toBeNull();

    expect(filters).toEqual([
      ["id", "eq.00000000-0000-4000-8000-000000000001"],
      ["tenant_id", "eq.00000000-0000-4000-8000-000000000002"],
      ["owner_profile_id", "eq.00000000-0000-4000-8000-000000000003"],
      ["scope_type", "eq.admin_private"],
    ]);
  });
});
