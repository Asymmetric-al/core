import { describe, expect, it } from "vitest";

import { expandStoredValueSpellings } from "../../../../../packages/api/src/admin/crm/filter-variants";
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

function createRecordingSupabase(
  rows: Json[] = [],
  summaries: Json[] = [],
  { givingReady = true } = {},
) {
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
          "crm_donor_rows",
          "crm_donors_by_giving",
        ].includes(method)
      ) {
        throw new Error(`Unexpected list RPC: ${method}`);
      }

      if (method === "crm_donors_by_giving" && !givingReady) {
        return Response.json([{ ready: false }]);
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
});

describe("CRM records list filters", () => {
  it("passes raw search text including wildcards and punctuation verbatim to crm_donor_rows (D-18: SQL now escapes LIKE metacharacters so TypeScript stops stripping or rewriting terms; AL-2671: the search returns people without totals, so the page is limited before it is totalled)", async () => {
    const { calls, client, queries } = createRecordingSupabase();
    await listAdminCrmRecords(
      client,
      "tenant-1",
      parseAdminCrmParams(new URLSearchParams({ q: 'A*d_a,(b)%\\"x' })),
    );
    expect(calls).toEqual([
      {
        method: "crm_donor_rows",
        args: [{ p_tenant_id: "tenant-1", p_term: 'A*d_a,(b)%\\"x' }],
      },
    ]);
    expect(queries[0]?.get("limit")).toBe("51");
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

  it.each([
    ["lifetimeGiving", "desc", "total_given.desc.nullslast,id.desc"],
    ["lifetimeGiving", "asc", "total_given.asc.nullslast,id.asc"],
    ["lastGiftAt", "desc", "last_gift_date.desc.nullslast,id.desc"],
    ["lastGiftAt", "asc", "last_gift_date.asc.nullsfirst,id.asc"],
  ])(
    "reads the %s %s sort from the kept giving rows, one page and one more person, so posted gifts are included (R3, A8(b); D-18, AL-2671: crm_donors_list totals every posted gift on each page)",
    async (sort, dir, order) => {
      const { calls, client, queries } = createRecordingSupabase([
        {
          ...donor,
          ready: true,
          total_given: 4200,
          last_gift_date: "2026-04-01T00:00:00.000Z",
        },
      ]);

      const list = await listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams({ sort, dir })),
      );

      expect(calls).toEqual([
        {
          method: "crm_donors_by_giving",
          args: [
            {
              p_tenant_id: "tenant-1",
              p_sort: order.split(".")[0],
              p_descending: dir === "desc",
              p_limit: 51,
              p_after_value: null,
              p_after_id: null,
              p_term: null,
              p_types: null,
              p_statuses: null,
              p_tags: null,
              p_has_portal: null,
            },
          ],
        },
      ]);
      expect(queries[0]?.get("order")).toBe(order);
      expect(list.rows).toEqual([
        expect.objectContaining({
          id: "donor-1",
          lifetimeGiving: 4200,
          lastGiftAt: "2026-04-01T00:00:00.000Z",
        }),
      ]);
    },
  );

  it("sends a giving sort's search, filters and cursor to the kept reader, which applies them before its page is full", async () => {
    const { calls, client } = createRecordingSupabase();

    await listAdminCrmRecords(client, "tenant-1", {
      ...parseAdminCrmParams(
        new URLSearchParams(
          "sort=lastGiftAt&q=A%25d&recordType=church&status=at_risk&tag=partner&hasPortal=false&limit=20",
        ),
      ),
      cursor: { direction: "desc", field: "lastGiftAt", id: "last", value: "" },
    });
    expect(calls).toEqual([
      {
        method: "crm_donors_by_giving",
        args: [
          {
            p_tenant_id: "tenant-1",
            p_sort: "last_gift_date",
            p_descending: true,
            p_limit: 21,
            p_after_value: "",
            p_after_id: "last",
            p_term: "A%d",
            p_types: expandStoredValueSpellings(["church"]),
            p_statuses: expandStoredValueSpellings(["at_risk"]),
            p_tags: ["partner"],
            p_has_portal: false,
          },
        ],
      },
    ]);
  });

  it.each([
    ["lifetimeGiving", "", "crm_donors_list", { p_tenant_id: "tenant-1" }],
    ["lastGiftAt", "", "crm_donors_list", { p_tenant_id: "tenant-1" }],
    [
      "lifetimeGiving",
      "Ada",
      "search_crm_donors",
      { p_tenant_id: "tenant-1", p_term: "Ada" },
    ],
  ])(
    "keeps the %s sort with search '%s' on %s while the organization's kept rows are not recorded complete",
    async (sort, q, method, args) => {
      const { calls, client, queries } = createRecordingSupabase(
        [{ ...donor, total_given: 4200 }],
        [],
        { givingReady: false },
      );

      const list = await listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams({ sort, dir: "desc", q })),
      );

      expect(calls.map((call) => call.method)).toEqual([
        "crm_donors_by_giving",
        method,
      ]);
      expect(calls[1]?.args).toEqual([args]);
      expect(queries[0]?.get("order")).toBe(
        sort === "lastGiftAt"
          ? "last_gift_date.desc.nullslast,id.desc"
          : "total_given.desc.nullslast,id.desc",
      );
      expect(queries[0]?.get("limit")).toBe("51");
      expect(list.rows).toEqual([
        expect.objectContaining({ id: "donor-1", lifetimeGiving: 4200 }),
      ]);
    },
  );

  it("loads any list page in at most four Data API calls, pending organizations included (plan 9.2)", async () => {
    const filters = [
      "",
      "q=Ada",
      "hasPortal=true",
      "status=active",
      "q=Ada&hasPortal=false&tag=partner&recordType=church",
    ];

    const sorts = [
      "updatedAt",
      "createdAt",
      "name",
      "recordType",
      "lifecycleStatus",
      "lifetimeGiving",
      "lastGiftAt",
    ];

    for (const givingReady of [true, false]) {
      for (const sort of sorts) {
        for (const filter of filters) {
          const { calls, client, fromTables } = createRecordingSupabase(
            [{ ...donor, ministry_assignment_id: "assignment-a" }],
            [{ donor_id: "donor-1", posted_cents: 1, last_posted_at: null }],
            { givingReady },
          );

          await listAdminCrmRecords(
            client,
            "tenant-1",
            parseAdminCrmParams(new URLSearchParams(`sort=${sort}&${filter}`)),
          );
          const label = `${sort} ${filter}: ${calls.map((call) => call.method).join(", ")}`;
          expect(calls.length + fromTables.length, label).toBeLessThanOrEqual(
            4,
          );
          expect(calls.length + fromTables.length, label).toBeGreaterThan(1);
        }
      }
    }
  });

  it("limits a search or a portal filter to its page first and totals only the people on it", async () => {
    for (const query of [
      "q=Ada",
      "hasPortal=true",
      "q=Ada&sort=name",
      "sort=recordType&hasPortal=false",
    ]) {
      const { calls, client, queries } = createRecordingSupabase(
        [{ ...donor, total_given: 500 }],
        [
          {
            donor_id: "donor-1",
            posted_cents: 250,
            last_posted_at: "2026-05-05T00:00:00.000Z",
          },
        ],
      );

      const list = await listAdminCrmRecords(
        client,
        "tenant-1",
        parseAdminCrmParams(new URLSearchParams(`${query}&limit=20`)),
      );

      expect(calls.map((call) => call.method)).toEqual([
        "crm_donor_rows",
        "crm_donor_posted_summaries",
      ]);
      expect(queries[0]?.get("limit")).toBe("21");
      expect(calls[1]?.args).toEqual([
        { p_tenant_id: "tenant-1", p_donor_ids: ["donor-1"] },
      ]);
      expect(list.rows).toEqual([
        expect.objectContaining({
          lifetimeGiving: 750,
          lastGiftAt: "2026-05-05T00:00:00.000Z",
        }),
      ]);
    }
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
