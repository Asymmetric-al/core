import "next/dist/server/node-environment-baseline";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET } from "../../../../../apps/admin/app/api/admin/crm/relationship-edges/route";
import { relationshipPage } from "../../../../../packages/api/src/admin/crm/relationship-edges/page";
import { parseEdgeQuery } from "../../../../../packages/api/src/admin/crm/relationship-edges/query";
import { createFakeSupabaseClient } from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  getAdminClient,
  inContributionRequest,
  stubCommands,
  stubCaller,
} from "./contribution-route-fixture";
import {
  administrator,
  callerHeaders,
  OTHER_TENANT,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

const party = "a0000000-0000-4000-8000-000000000001";

const record = {
  party_id: party,
  tenant_id: administrator.tenantId,
  display_name: "River",
  party_kind: "person",
  org_type: null,
  lifecycle_status: "archived",
  tags: null,
  donor_id: administrator.profileId,
  worker_id: administrator.userId,
};

const commands = [
  "crm_relationship_list",
  "crm_party_rows",
  "crm_derived_roles",
];

function requestFor(caller: Caller, query: string) {
  const request = new NextRequest(
    `https://admin.example.test/api/admin/crm/relationship-edges?${query}`,
    { headers: callerHeaders(caller) },
  );

  return inContributionRequest(request, () =>
    GET(request, { params: Promise.resolve({}) }),
  );
}

describe("GET /api/admin/crm/relationship-edges", () => {
  it("uses the signed-in assignment, never a tenant supplied in the query", async () => {
    const rpc = vi
      .fn<Parameters<typeof stubCommands>[2]>()
      .mockImplementation(async (name) => ({
        data: name === "crm_party_rows" ? [record] : [],
        error: null,
      }));

    stubCommands(administrator, commands, rpc);

    for (const bad of [
      `tenant=${OTHER_TENANT}`,
      "q=one&q=two",
      "limit=1.5",
      "type=,,",
      "q=%00",
      `q=${"a".repeat(101)}`,
    ]) {
      expect((await requestFor(administrator, bad)).status).toBe(400);
    }

    expect(rpc).not.toHaveBeenCalled();

    const response = await requestFor(
      administrator,
      `party=${party}&type=supports&limit=101`,
    );

    expect(response.status).toBe(200);
    await expect(response.clone().json()).resolves.toHaveProperty(
      "requestId",
      expect.any(String),
    );
    await expect(response.json()).resolves.toMatchObject({
      rows: [],
      supportsIncluded: true,
      nextCursor: null,
    });
    expect(rpc).toHaveBeenCalledWith(
      "crm_relationship_list",
      expect.objectContaining({
        p_tenant_id: administrator.tenantId,
        p_party_id: party,
        p_type_keys: ["supports"],
        p_limit: 100,
      }),
    );
    expect(getAdminClient).not.toHaveBeenCalled();
  });

  it("loads one protected worker and their dated roles even without lines, with no donor link or contact data", async () => {
    const role = {
      tenant_id: administrator.tenantId,
      party_id: party,
      role_key: "missionary",
      provenance: "record",
      since: "2023-03-01T00:00:00Z",
      until: null,
    };

    const calls: string[] = [];
    const lookups: URLSearchParams[] = [];
    stubCaller(administrator, async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const name = url.pathname.split("/").at(-1) ?? "";
      calls.push(name);
      const args: unknown = await new Request(input, init).json();
      expect(args).toMatchObject({ p_tenant_id: administrator.tenantId });

      if (name === "crm_party_rows") {
        lookups.push(url.searchParams);

        return Response.json([record]);
      }

      expect(args).toMatchObject({ p_party_id: party });

      return Response.json(name === "crm_derived_roles" ? [role] : []);
    });
    const response = await requestFor(administrator, `party=${party}`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      party: {
        id: party,
        displayName: "River",
        kind: "person",
        orgType: null,
        lifecycleStatus: "archived",
        donorId: null,
        workerId: administrator.userId,
        roles: [role],
      },
      rows: [],
      donorLinks: {},
      workerLinks: { [party]: administrator.userId },
    });
    expect(lookups[0]?.get("party_id")).toBe(`in.(${party})`);
    expect(lookups[0]?.get("select")).not.toMatch(/email|phone|member_count/u);
    expect(calls.sort()).toEqual([...commands].sort());
  });

  it.each(["unknown", "foreign", "unreadable"])(
    "gives the same 404 for an %s party without disclosing roles",
    async () => {
      const rpc = vi
        .fn<Parameters<typeof stubCommands>[2]>()
        .mockResolvedValue({ data: [], error: null });

      stubCommands(administrator, commands, rpc);
      const response = await requestFor(administrator, `party=${party}`);
      expect(response.status).toBe(404);
      await expect(response.text()).resolves.toContain("Record not found");
      expect(rpc).not.toHaveBeenCalledWith(
        "crm_derived_roles",
        expect.anything(),
      );
    },
  );

  it("takes donor links only from scoped, named records and leaves edge names alone", async () => {
    const second = administrator.assignmentId;

    const line = {
      tenant_id: administrator.tenantId,
      edge_key: "stored:one",
      from_party_id: party,
      to_party_id: second,
      type_key: "reports_to",
      type_label: "Reports to",
      inverse_label: "Leads",
      relationship_role: null,
      started_at: null,
      ended_at: null,
      provenance: "stored",
      policy_id: null,
      is_primary: false,
      from_name: "River",
      from_kind: "person",
      from_org_type: null,
      to_name: "Pat",
      to_kind: "person",
      to_org_type: null,
    };

    stubCommands(administrator, commands, async (name) => ({
      data:
        name === "crm_relationship_list"
          ? [line]
          : [
              record,
              { ...record, party_id: second, display_name: "Unused", tags: [] },
            ],
      error: null,
    }));
    const response = await requestFor(administrator, "");
    await expect(response.json()).resolves.toMatchObject({
      party: null,
      rows: [line],
      donorLinks: { [second]: administrator.profileId },
      workerLinks: {
        [party]: administrator.userId,
        [second]: administrator.userId,
      },
    });
  });

  it("projects workerLinks for worker-only, worker-with-donor, and protected workers while omitting null or unreadable workers without extra queries", async () => {
    const workerOnly = "a0000000-0000-4000-8000-000000000011";
    const workerWithDonor = "a0000000-0000-4000-8000-000000000012";
    const noWorker = "a0000000-0000-4000-8000-000000000013";
    const unreadable = "a0000000-0000-4000-8000-000000000014";
    const workerOnlyAssignment = "b0000000-0000-4000-8000-000000000011";
    const workerWithDonorAssignment = "b0000000-0000-4000-8000-000000000012";
    const donorRecordId = "c0000000-0000-4000-8000-000000000012";

    const lines = [
      {
        tenant_id: administrator.tenantId,
        edge_key: "stored:worker-only",
        from_party_id: workerOnly,
        to_party_id: workerWithDonor,
        type_key: "reports_to",
        type_label: "Reports to",
        inverse_label: "Leads",
        relationship_role: null,
        started_at: null,
        ended_at: null,
        provenance: "stored",
        policy_id: null,
        is_primary: false,
        from_name: "Cara Worker",
        from_kind: "person",
        from_org_type: null,
        to_name: "Ben Both",
        to_kind: "person",
        to_org_type: null,
      },
      {
        tenant_id: administrator.tenantId,
        edge_key: "stored:no-worker",
        from_party_id: noWorker,
        to_party_id: unreadable,
        type_key: "family",
        type_label: "Family of",
        inverse_label: "Family of",
        relationship_role: null,
        started_at: null,
        ended_at: null,
        provenance: "stored",
        policy_id: null,
        is_primary: false,
        from_name: "Oak Household",
        from_kind: "household",
        from_org_type: null,
        to_name: "Name withheld",
        to_kind: "person",
        to_org_type: null,
      },
    ];

    const rpc = vi
      .fn<Parameters<typeof stubCommands>[2]>()
      .mockImplementation(async (name) => ({
        data:
          name === "crm_relationship_list"
            ? lines
            : [
                {
                  ...record,
                  party_id: workerOnly,
                  display_name: "Cara Worker",
                  tags: [],
                  donor_id: null,
                  worker_id: workerOnlyAssignment,
                },
                {
                  ...record,
                  party_id: workerWithDonor,
                  display_name: "Ben Both",
                  tags: [],
                  donor_id: donorRecordId,
                  worker_id: workerWithDonorAssignment,
                },
                {
                  ...record,
                  party_id: noWorker,
                  display_name: "Oak Household",
                  party_kind: "household",
                  tags: [],
                  donor_id: null,
                  worker_id: null,
                },
              ],
        error: null,
      }));

    stubCommands(administrator, commands, rpc);

    const response = await requestFor(administrator, "");
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      party: null,
      donorLinks: {
        [workerWithDonor]: donorRecordId,
      },
      workerLinks: {
        [workerOnly]: workerOnlyAssignment,
        [workerWithDonor]: workerWithDonorAssignment,
      },
    });
    expect(
      rpc.mock.calls.filter(([name]) => name === "crm_party_rows"),
    ).toHaveLength(1);
  });

  it("rejects a broken projection that returns a record from another tenant", async () => {
    stubCommands(administrator, commands, async (name) => ({
      data:
        name === "crm_party_rows"
          ? [{ ...record, tenant_id: OTHER_TENANT }]
          : [],
      error: null,
    }));
    const response = await requestFor(administrator, `party=${party}`);
    expect(response.status).toBe(500);
    await expect(response.text()).resolves.not.toContain("River");
  });

  it("returns HTTP 400 on a foreign cursor before reading the graph", async () => {
    const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();
    stubCommands(administrator, [], rpc);

    const response = await requestFor(
      administrator,
      "after=not-a-relationship-cursor",
    );

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["42501", 403],
    ["22023", 400],
    ["55000", 500],
    ["P0001", 500],
  ] as const)(
    "maps %s without leaking database details",
    async (code, status) => {
      stubCommands(administrator, ["crm_relationship_list"], async () => ({
        data: null,
        error: {
          code,
          message: "private message",
          details: "private details",
          hint: "private hint",
        },
      }));
      const response = await requestFor(administrator, `party=${party}`);
      expect(response.status).toBe(status);
      const body = await response.text();
      expect(body).not.toContain("private");
      expect(body).not.toContain(code);
    },
  );

  it("strips the donor role when the caller cannot read giving", async () => {
    const missionaryRole = {
      tenant_id: administrator.tenantId,
      party_id: party,
      role_key: "missionary",
      provenance: "record",
      since: "2023-03-01T00:00:00Z",
      until: null,
    };

    const donorRole = {
      tenant_id: administrator.tenantId,
      party_id: party,
      role_key: "donor",
      provenance: "ledger",
      since: "2024-05-01T00:00:00Z",
      until: null,
    };

    const sessionClient = createFakeSupabaseClient(async (input) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const name = url.pathname.split("/").at(-1) ?? "";

      if (name === "crm_party_rows") {
        return Response.json([record]);
      }

      if (name === "crm_derived_roles") {
        return Response.json([missionaryRole, donorRole]);
      }

      return Response.json([]);
    });

    const restricted = await relationshipPage({
      ...parseEdgeQuery(new URLSearchParams(`party=${party}`)),
      tenantId: administrator.tenantId,
      canReadGiving: false,
      sessionClient,
    });

    expect(restricted.supportsIncluded).toBe(false);
    expect(restricted.party?.roles).toEqual([missionaryRole]);

    const allowed = await relationshipPage({
      ...parseEdgeQuery(new URLSearchParams(`party=${party}`)),
      tenantId: administrator.tenantId,
      canReadGiving: true,
      sessionClient,
    });

    expect(allowed.supportsIncluded).toBe(true);
    expect(allowed.party?.roles).toEqual([missionaryRole, donorRole]);
  });

  it.each([
    ["broken names", "crm_party_rows", [{ ...record, display_name: null }]],
    [
      "broken roles",
      "crm_derived_roles",
      [
        {
          tenant_id: administrator.tenantId,
          party_id: party,
          role_key: 123,
          provenance: "record",
          since: null,
          until: null,
        },
      ],
    ],
    [
      "broken lines",
      "crm_relationship_list",
      [
        {
          tenant_id: administrator.tenantId,
          edge_key: "stored:bad",
          from_party_id: party,
          to_party_id: administrator.assignmentId,
          from_name: null,
        },
      ],
    ],
  ] as const)(
    "returns HTTP 500 without parser wording on %s from the database",
    async (_caseName, brokenRpc, payload) => {
      stubCommands(administrator, commands, async (name) => {
        if (name === brokenRpc) {
          return { data: payload, error: null };
        }

        return {
          data: name === "crm_party_rows" ? [record] : [],
          error: null,
        };
      });

      const response = await requestFor(administrator, `party=${party}`);
      expect(response.status).toBe(500);

      const body = await response.text();
      expect(body).not.toMatch(
        /expected string|received null|invalid_type|ZodError|display_name|role_key|from_name/iu,
      );
    },
  );

  it("refuses donors before reading the graph", async () => {
    const donor: Caller = {
      ...administrator,
      role: "donor",
      staffRole: null,
      isTenantAdmin: false,
    };

    const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();
    stubCommands(donor, [], rpc);

    const response = await requestFor(donor, `party=${party}`);

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("allows non-admin staff and derives supportsIncluded from contributions.view_detail", async () => {
    const care: Caller = {
      ...administrator,
      staffRole: "member_care",
      isTenantAdmin: false,
    };

    const rpc = vi
      .fn<Parameters<typeof stubCommands>[2]>()
      .mockImplementation(async (name) => ({
        data: name === "crm_party_rows" ? [record] : [],
        error: null,
      }));

    stubCommands(care, commands, rpc);

    const response = await requestFor(care, `party=${party}`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      rows: [],
      supportsIncluded: true,
    });

    const routeSource = readFileSync(
      "packages/api/src/admin/crm/relationship-edges/index.ts",
      "utf-8",
    );

    expect(routeSource).toMatch(
      /canReadGiving:\s*hasContextCapability\(\s*auth,\s*"contributions\.view_detail"\s*\)/,
    );
  });
});
