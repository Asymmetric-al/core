import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it } from "vitest";

import {
  CRM_TAG_SCAN_PAGE_SIZE,
  listAdminCrmTagOptions,
} from "../../../../packages/api/src/admin/crm/tags";

type TagRow = { tags: string[] | null };

/**
 * A minimal PostgREST double for `from("donors").select("tags")`: it records
 * the tenant filter and serves the rows page by page through `range`.
 */
function fakeSupabase(rowsByTenant: Record<string, TagRow[]>) {
  const calls: { tenantId: string; from: number; to: number }[] = [];

  const client = createFakeSupabaseClient(async (input) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    expect(pathname).toBe("/rest/v1/donors");
    const filter = searchParams.get("tenant_id");

    if (!filter?.startsWith("eq.")) {
      throw new Error("Missing donor tenant filter");
    }

    const tenantId = filter.slice(3);
    const from = Number(searchParams.get("offset"));
    const to = from + Number(searchParams.get("limit")) - 1;
    calls.push({ tenantId, from, to });

    return Response.json((rowsByTenant[tenantId] ?? []).slice(from, to + 1));
  });

  return { client, calls };
}

describe("listAdminCrmTagOptions", () => {
  it("lists every tag in use across the tenant's records, sorted and once each", async () => {
    const { client } = fakeSupabase({
      "tenant-a": [
        { tags: ["Major donor", "Board"] },
        { tags: ["Board"] },
        { tags: null },
        { tags: ["  ", "Volunteer"] },
      ],
      "tenant-b": [{ tags: ["Other tenant tag"] }],
    });

    await expect(listAdminCrmTagOptions(client, "tenant-a")).resolves.toEqual([
      "Board",
      "Major donor",
      "Volunteer",
    ]);
  });

  it("reads past the first page, so tags on later records are offered too", async () => {
    const rows: TagRow[] = Array.from(
      { length: CRM_TAG_SCAN_PAGE_SIZE + 5 },
      (_, index) => ({
        tags: index === CRM_TAG_SCAN_PAGE_SIZE + 2 ? ["Late tag"] : ["Common"],
      }),
    );

    const { client, calls } = fakeSupabase({ "tenant-a": rows });

    const tags = await listAdminCrmTagOptions(client, "tenant-a");

    expect(tags).toEqual(["Common", "Late tag"]);
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.tenantId === "tenant-a")).toBe(true);
  });

  it("surfaces a database error instead of an empty list", async () => {
    const client = createFakeSupabaseClient(async () =>
      Response.json({ message: "boom" }, { status: 400 }),
    );

    await expect(listAdminCrmTagOptions(client, "tenant-a")).rejects.toThrow(
      "boom",
    );
  });
});
