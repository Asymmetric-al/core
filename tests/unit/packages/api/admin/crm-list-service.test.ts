import { describe, expect, it } from "vitest";

import {
  canonicalStoredValue,
  expandStoredValueSpellings,
} from "../../../../../packages/api/src/admin/crm/filter-variants";
import { buildCrmGridRow } from "../../../../../packages/api/src/admin/crm/model";
import { parseAdminCrmParams } from "../../../../../packages/api/src/admin/crm/query";
import { listAdminCrmRecords } from "../../../../../packages/api/src/admin/crm/service";

import { z } from "zod";
import type { Json } from "@asym/database/types";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";

function createRecordingSupabase(rows: Json[] = [], summaries: Json[] = []) {
  const calls: { method: string; args: object[] }[] = [];
  const queries: URLSearchParams[] = [];
  const fromTables: string[] = [];

  const client = createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);

    if (pathname === "/rest/v1/donors" && init?.method === "GET") {
      fromTables.push("donors");
    } else if (
      pathname.startsWith("/rest/v1/rpc/") &&
      init?.method === "POST"
    ) {
      const method = pathname.slice("/rest/v1/rpc/".length);
      const args = await parsePostgrestJsonBody(init, z.looseObject({}));
      calls.push({ method, args: [args] });

      if (method === "crm_donor_posted_summaries") {
        return Response.json(summaries);
      }

      if (method === "crm_missionary_labels") {
        const ids = z.array(z.string()).parse(args.p_ids);

        return Response.json(
          ids.flatMap((id) =>
            id === "assignment-a"
              ? [
                  {
                    id,
                    profile_id: "profile-p",
                    member_profile_id: "profile-p",
                    display_name: "Pat Worker",
                    email: "pat@example.test",
                  },
                ]
              : [],
          ),
        );
      }

      if (
        ![
          "search_crm_donors",
          "crm_donor_text_page",
          "crm_donors_list",
        ].includes(method)
      ) {
        throw new Error(`Unexpected list RPC: ${method}`);
      }
    } else {
      throw new Error(`Unexpected donor request: ${pathname}`);
    }

    queries.push(searchParams);

    return Response.json(rows);
  });

  return { calls, client, queries, fromTables };
}

function inValues(query: URLSearchParams | undefined, column: string) {
  const filter = query?.get(column);

  if (!filter?.startsWith("in.(") || !filter.endsWith(")")) {
    throw new Error(`Expected an in filter for ${column}`);
  }

  return filter.slice(4, -1).split(",");
}

describe("CRM stored-value spellings", () => {
  it("lists every separator and casing a writer may have stored", () => {
    const spellings = expandStoredValueSpellings(["at_risk"]);

    expect(spellings).toEqual(
      expect.arrayContaining([
        "at_risk",
        "at risk",
        "at-risk",
        "At Risk",
        "At risk",
        "AT_RISK",
      ]),
    );
  });

  it("reduces any spelling to one canonical key", () => {
    expect(canonicalStoredValue("At Risk")).toBe("at_risk");
    expect(canonicalStoredValue("at-risk")).toBe("at_risk");
    expect(canonicalStoredValue(" Church ")).toBe("church");
  });
});

describe("CRM records list filters", () => {
  it("passes raw search text including wildcards and punctuation verbatim to search_crm_donors (D-18: SQL now escapes LIKE metacharacters so TypeScript stops stripping or rewriting terms)", async () => {
    const { calls, client } = createRecordingSupabase();
    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(new URLSearchParams({ q: 'A*d_a,(b)%\\"x' })),
    );
    expect(calls).toContainEqual({
      method: "search_crm_donors",
      args: [{ p_tenant_id: "tenant-1", p_term: 'A*d_a,(b)%\\"x' }],
    });
  });

  it("bounds a first text page before merging the indexed and long-key ranges", async () => {
    const { calls, client } = createRecordingSupabase();
    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(
        new URLSearchParams({ sort: "name", dir: "asc", limit: "20" }),
      ),
    );
    expect(calls).toContainEqual({
      method: "crm_donor_text_page",
      args: [
        {
          p_tenant_id: "tenant-1",
          p_column: "name",
          p_descending: false,
          p_limit: 21,
        },
      ],
    });
  });

  it("applies filters and cursors to all records before limiting a text page", async () => {
    for (const query of [
      "sort=name&status=active",
      "sort=recordType&tag=partner",
      "sort=lifecycleStatus&hasPortal=false",
      "sort=name&recordType=church",
    ]) {
      const { calls, client } = createRecordingSupabase();
      await listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams(query)),
      );
      expect(calls.some((call) => call.method === "crm_donor_text_page")).toBe(
        false,
      );
    }

    const { calls, client, queries } = createRecordingSupabase();
    const params = parseAdminCrmParams(new URLSearchParams("sort=name"));
    await listAdminCrmRecords(client, "tenant-1", {
      ...params,
      cursor: { direction: "desc", field: "name", id: "last", value: "Smith" },
    });
    expect(calls.some((call) => call.method === "crm_donor_text_page")).toBe(
      false,
    );
    expect(queries.some((query) => query.has("or"))).toBe(true);
  });

  it("matches every stored spelling of a type and status filter", async () => {
    const searchParams = new URLSearchParams();
    searchParams.append("recordType", "church");
    searchParams.append("status", "at_risk");
    const { queries, client } = createRecordingSupabase();

    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(searchParams),
    );

    expect(inValues(queries[0], "type")).toEqual(
      expect.arrayContaining(["church", "Church"]),
    );
    expect(inValues(queries[0], "status")).toEqual(
      expect.arrayContaining(["at_risk", "At Risk", "at-risk", "At risk"]),
    );
    expect(queries[0]?.get("tenant_id")).toBe("eq.tenant-1");
  });
});

const donor = {
  avatar_url: null,
  created_at: "2026-01-01T00:00:00.000Z",
  email: "ada@example.test",
  id: "donor-1",
  last_gift_date: null,
  location: null,
  ministry_assignment_id: null,
  name: "Ada",
  notes: null,
  organization: null,
  phone: "555-0100",
  profile_id: null,
  status: "active",
  tags: [],
  title: "Board chair",
  total_given: 0,
  type: "individual",
  updated_at: "2026-01-02T00:00:00.000Z",
};

describe("CRM grid row", () => {
  it("D-18 (AL-2678 r3: a row carries its assignment key, and the builder takes the owner's key as a third argument): uses the email, then the phone, as the primary contact, never the job title", () => {
    expect(buildCrmGridRow(donor, null, null).primaryContactLine).toBe(
      "ada@example.test",
    );
    expect(
      buildCrmGridRow({ ...donor, email: null }, null, null).primaryContactLine,
    ).toBe("555-0100");
    expect(
      buildCrmGridRow({ ...donor, email: null, phone: null }, null, null)
        .primaryContactLine,
    ).toBeNull();
  });

  it("carries the owner's assignment key, or null", () => {
    expect(
      buildCrmGridRow(donor, "Pat Worker", "assignment-a").ownerAssignmentId,
    ).toBe("assignment-a");
    expect(buildCrmGridRow(donor, null, null).ownerAssignmentId).toBeNull();
  });
});

describe("CRM records list owner (AL-2678 r3, plan line 997)", () => {
  it.each([
    ["the table", ""],
    ["the search", "q=Ada"],
    ["the first text page", "sort=name&dir=asc"],
    ["the posted totals list", "sort=lifetimeGiving"],
  ])(
    "selects the worker key without the login through %s",
    async (_path, query) => {
      const { queries, client } = createRecordingSupabase();
      await listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams(query)),
      );
      const columns = queries[0]?.get("select")?.split(/\s*,\s*/);
      expect(columns).toContain("ministry_assignment_id");
      expect(columns).not.toContain("missionary_id");
    },
  );

  it("names the owner by the assignment key through crm_missionary_labels, once per page, and emits the key only when the selected organization's labels return it", async () => {
    const { calls, client } = createRecordingSupabase([
      {
        ...donor,
        id: "donor-p",
        missionary_id: "profile-p",
        ministry_assignment_id: "assignment-a",
      },
      {
        ...donor,
        id: "donor-q",
        missionary_id: "profile-q",
        ministry_assignment_id: null,
      },
      {
        ...donor,
        id: "donor-x",
        missionary_id: "profile-x",
        ministry_assignment_id: "assignment-elsewhere",
      },
    ]);

    const list = await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(new URLSearchParams("")),
    );

    expect(
      list.rows.map((row) => [
        row.id,
        row.assignedMissionaryName,
        row.ownerAssignmentId,
      ]),
    ).toEqual([
      ["donor-p", "Pat Worker", "assignment-a"],
      ["donor-q", null, null],
      ["donor-x", null, null],
    ]);

    const rpcs = calls.filter((call) =>
      ["crm_missionary_labels", "tenant_member_directory"].includes(
        call.method,
      ),
    );

    expect(rpcs).toEqual([
      {
        method: "crm_missionary_labels",
        args: [
          {
            p_tenant_id: "tenant-1",
            p_ids: ["assignment-a", "assignment-elsewhere"],
          },
        ],
      },
    ]);
    expect(JSON.stringify(list)).not.toContain("assignment-elsewhere");
  });

  it("reads CRM donor list and lifetimeGiving sort through crm_donors_list so posted gifts are included (R3)", async () => {
    const { calls, client, queries } = createRecordingSupabase();
    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(
        new URLSearchParams({ sort: "lifetimeGiving", dir: "desc" }),
      ),
    );
    expect(calls).toContainEqual({
      method: "crm_donors_list",
      args: [{ p_tenant_id: "tenant-1" }],
    });
    expect(queries[0]?.get("order")?.split(",")).toContain(
      "total_given.desc.nullslast",
    );
  });

  it("A8(c): non-posted sorts (updatedAt, createdAt, filtered name) read indexed donors directly and enrich only page IDs through crm_donor_posted_summaries", async () => {
    const pageRows = [
      {
        ...donor,
        id: "donor-a",
        total_given: 5000,
        last_gift_date: "2026-10-01T00:00:00.000Z",
      },
      {
        ...donor,
        id: "donor-b",
        total_given: 0,
        last_gift_date: null,
      },
    ];

    const { client, calls, fromTables } = createRecordingSupabase(pageRows, [
      {
        donor_id: "donor-a",
        posted_cents: 10_000,
        last_posted_at: "2026-11-20T00:00:00.000Z",
      },
      {
        donor_id: "donor-b",
        posted_cents: 3500,
        last_posted_at: "2026-11-18T00:00:00.000Z",
      },
    ]);

    const result = await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(
        new URLSearchParams({ sort: "updatedAt", dir: "desc" }),
      ),
    );

    expect(fromTables).toContain("donors");
    expect(calls.some((call) => call.method === "crm_donors_list")).toBe(false);
    expect(calls).toContainEqual({
      method: "crm_donor_posted_summaries",
      args: [
        {
          p_tenant_id: "tenant-1",
          p_donor_ids: ["donor-a", "donor-b"],
        },
      ],
    });
    expect(result.rows).toEqual([
      expect.objectContaining({
        id: "donor-a",
        lifetimeGiving: 15_000,
        lastGiftAt: "2026-11-20T00:00:00.000Z",
      }),
      expect.objectContaining({
        id: "donor-b",
        lifetimeGiving: 3500,
        lastGiftAt: "2026-11-18T00:00:00.000Z",
      }),
    ]);
  });

  it("A8(b): lastGiftAt sort reads through crm_donors_list so posted gift dates determine order", async () => {
    const { calls, client, queries } = createRecordingSupabase();
    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(
        new URLSearchParams({ sort: "lastGiftAt", dir: "desc" }),
      ),
    );
    expect(calls).toContainEqual({
      method: "crm_donors_list",
      args: [{ p_tenant_id: "tenant-1" }],
    });
    expect(queries[0]?.get("order")?.split(",")).toContain(
      "last_gift_date.desc.nullslast",
    );
  });

  it("throws 500 when fetchFilteredDonorRows receives a malformed donor row (#2763)", async () => {
    const { client } = createRecordingSupabase([
      { id: 123, name: "Bad", created_at: null },
    ]);

    await expect(
      listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams("")),
      ),
    ).rejects.toMatchObject({ status: 500, message: "Invalid CRM donor row." });
  });

  it("throws 500 when crm_donor_posted_summaries returns a malformed summary row (#2763)", async () => {
    const { client } = createRecordingSupabase(
      [{ ...donor, id: "donor-a" }],
      [{ donor_id: null, posted_cents: 100, last_posted_at: null }],
    );

    await expect(
      listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(
          new URLSearchParams({ sort: "updatedAt", dir: "desc" }),
        ),
      ),
    ).rejects.toMatchObject({
      status: 500,
      message: "Invalid donor posted summary row.",
    });
  });
});
