import { serviceClient } from "./staff-clients";
import { fundRequests } from "./staff-fund-requests";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  FEE_COVER,
  ORG_GENERAL,
  TENANT,
  givingTables,
} from "./organization-funds-fixture";
import { GET as fundDirectory } from "../../../../../packages/api/src/admin/fund-directory";
import { GET as fundGifts } from "../../../../../packages/api/src/admin/funds/gifts";
import { GET as organizationFunds } from "../../../../../packages/api/src/admin/funds/index";
import { GET as fundSummary } from "../../../../../packages/api/src/admin/funds/summary";

const funds = fundRequests();

function get(path: string) {
  return new NextRequest(`https://admin.example.test${path}`, {
    method: "GET",
    headers: funds.headers(),
  });
}

async function fundIds(response: Response): Promise<string[]> {
  expect(response.status).toBe(200);

  const body = z
    .object({ funds: z.array(z.object({ id: z.string() })) })
    .parse(await response.json());

  return body.funds.map((fund) => fund.id);
}

describe("the reserved fee-cover fund is in no fund list or picker (PLAN:940; AL-2671 T-A8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    funds.select("staff", TENANT, givingTables(), true);
  });

  it("the fixture holds the reserved fund in the caller's organization, shaped as the database requires", () => {
    const reserved = givingTables().funds.find((fund) => fund.id === FEE_COVER);

    expect(reserved).toMatchObject({
      tenant_id: TENANT,
      fund_kind: "system",
      system_purpose: "fee_cover",
      public_visibility: "hidden",
      is_active: true,
    });
  });

  it("the admin fund directory (pickers) lists every other fund and not the reserved one", async () => {
    const ids = await fundIds(await fundDirectory(get("/api/admin/funds")));
    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-funds list leaves the reserved fund out", async () => {
    const ids = await fundIds(
      await organizationFunds(get("/api/admin/organization-funds")),
    );

    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-funds summary leaves the reserved fund out", async () => {
    const ids = await fundIds(
      await fundSummary(get("/api/admin/organization-funds/summary")),
    );

    expect(ids).toContain(ORG_GENERAL);
    expect(ids).not.toContain(FEE_COVER);
  });

  it("the organization-fund gift set answers 404 for the reserved fund and lists no gift", async () => {
    const reserved = await fundGifts(
      get(`/api/admin/organization-funds/gifts?fundId=${FEE_COVER}`),
    );

    expect(reserved.status).toBe(404);
    await expect(reserved.json()).resolves.not.toHaveProperty("donationIds");

    const general = await fundGifts(
      get(`/api/admin/organization-funds/gifts?fundId=${ORG_GENERAL}`),
    );

    expect(general.status).toBe(200);
    expect(serviceClient).not.toHaveBeenCalled();
  });
});
