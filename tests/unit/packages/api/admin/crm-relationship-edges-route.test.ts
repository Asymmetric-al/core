import "next/dist/server/node-environment-baseline";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

import { GET } from "../../../../../apps/admin/app/api/admin/crm/relationship-edges/route";
import {
  getAdminClient,
  inContributionRequest,
  stubCommands,
} from "./contribution-route-fixture";
import {
  administrator,
  callerHeaders,
  OTHER_TENANT,
} from "./organization-funds-fixture";
import type { Caller } from "./organization-funds-fixture";

const party = "a0000000-0000-4000-8000-000000000001";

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
      .mockResolvedValue({ data: [], error: null });

    stubCommands(administrator, ["crm_relationship_list"], rpc);

    const response = await requestFor(
      administrator,
      `party=${party}&tenant=${OTHER_TENANT}&type=supports`,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      rows: [],
      supportsIncluded: true,
      nextCursor: null,
      requestId: expect.any(String),
    });
    expect(rpc).toHaveBeenCalledWith(
      "crm_relationship_list",
      expect.objectContaining({
        p_tenant_id: administrator.tenantId,
        p_party_id: party,
        p_type_keys: ["supports"],
      }),
    );
    expect(getAdminClient).not.toHaveBeenCalled();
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
});
