import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { jsonObjectSchema } from "../../../../packages/database/types/json";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { listPartyRoles } from "../../../../packages/api/src/crm/party-roles";

const tenantId = randomUUID();
const partyId = randomUUID();

const role = {
  tenant_id: tenantId,
  party_id: partyId,
  role_key: "donor",
  since: "2026-12-28T23:59:59.912345+00:00",
  until: null,
  provenance: "ledger",
};

function call(rows: unknown, status = 200) {
  const sessionClient = createFakeSupabaseClient(async (input, init) => {
    expect(postgrestRequestUrl(input).pathname).toBe(
      "/rest/v1/rpc/crm_derived_roles",
    );
    const request = await parsePostgrestJsonBody(init, jsonObjectSchema);

    expect(request).toEqual({ p_tenant_id: tenantId, p_party_id: partyId });

    return Response.json(rows, { status });
  });

  return listPartyRoles({ tenantId, partyId, sessionClient });
}

describe("party display roles", () => {
  it("reads only the selected tenant and party through the caller's session", async () => {
    await expect(call([])).resolves.toEqual([]);
    await expect(call([role])).resolves.toEqual([role]);

    const tag = {
      ...role,
      role_key: "partner",
      since: null,
      provenance: "tag",
    };

    await expect(call([tag])).resolves.toEqual([tag]);
  });

  it.each([
    { tenant_id: randomUUID() },
    { party_id: randomUUID() },
    { role_key: "applicant" },
    { provenance: "record" },
    { display_name: "Unexpected" },
    { since: "yesterday" },
    { until: undefined },
  ])("refuses a foreign or malformed role %j", async (change) => {
    await expect(call([{ ...role, ...change }])).rejects.toMatchObject({
      status: 500,
    });
  });

  it("keeps database failures out of the response", async () => {
    await expect(
      call({ code: "42501", message: "hidden" }, 403),
    ).rejects.toMatchObject({
      status: 403,
      message: "CRM staff access required.",
    });
    await expect(
      call({ code: "55000", message: "hidden" }, 500),
    ).rejects.toMatchObject({
      status: 500,
      message: "Failed to load party roles.",
    });
  });
});
