import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import { loadEveAdminMemoryEntryById } from "../../../../packages/api/src/eve/admin-memory/store";

describe("Eve admin-memory store", () => {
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
