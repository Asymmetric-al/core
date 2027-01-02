import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  tenantSupportAccessEndPOST,
  tenantSupportAccessGET,
} from "../../../../packages/api/src/admin/operator-support/tenant-route";
import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "../../packages/api/admin/organization-funds-fixture";

const visit = {
  grant_id: "00000000-0000-4000-8000-0000000000c1",
  operator_name: "Asym operator",
  reason: "Receipts are late",
  state: "open",
  opened_at: "2027-01-01T10:00:00+00:00",
  expires_at: "2027-01-01T10:15:00+00:00",
  ended_at: null,
};

const rpc = vi.fn<Parameters<typeof rpcFetch>[1]>();

const ask = async (caller = administrator) => {
  vi.stubGlobal("fetch", rpcFetch(caller, rpc));

  return await tenantSupportAccessGET(
    new NextRequest("http://localhost:3030/api/admin/support-access", {
      headers: callerHeaders(caller),
    }),
  );
};

const endVisit = async (grantId: string, caller = administrator) => {
  vi.stubGlobal("fetch", rpcFetch(caller, rpc));

  return await tenantSupportAccessEndPOST(
    new NextRequest(
      `http://localhost:3030/api/admin/support-access/${grantId}/end`,
      { method: "POST", headers: callerHeaders(caller) },
    ),
    { params: Promise.resolve({ grantId }) },
  );
};

beforeEach(() => {
  rpc.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("what a tenant administrator sees of operator support", () => {
  it("lists the visits to the administrator's own organization", async () => {
    rpc.mockResolvedValue({ data: [visit], error: null });
    const answer = await ask();

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.json()).resolves.toMatchObject({
      visits: [
        {
          grantId: visit.grant_id,
          operatorName: visit.operator_name,
          reason: visit.reason,
          state: "open",
          openedAt: visit.opened_at,
          expiresAt: visit.expires_at,
          endedAt: null,
        },
      ],
    });
    expect(rpc.mock.calls).toEqual([
      ["tenant_support_access", { p_tenant_id: administrator.tenantId }],
    ]);
  });

  it("refuses staff who aren't tenant administrators, before any read", async () => {
    const answer = await ask({ ...administrator, isTenantAdmin: false });

    expect(answer.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says so when the list can't be read, and never shows it as empty", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "private detail" },
    });
    const answer = await ask();

    expect(answer.status).toBe(500);
    await expect(answer.text()).resolves.not.toContain("private detail");
  });

  it("ends one visit to the administrator's own organization", async () => {
    rpc.mockResolvedValue({
      data: {
        grant_id: visit.grant_id,
        outcome: "ended",
        ended_at: "2027-01-01T10:05:00+00:00",
      },
      error: null,
    });
    const answer = await endVisit(visit.grant_id);

    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toContain("no-store");
    await expect(answer.json()).resolves.toMatchObject({
      grantId: visit.grant_id,
      outcome: "ended",
      endedAt: "2027-01-01T10:05:00+00:00",
    });
    expect(rpc.mock.calls).toEqual([
      [
        "end_tenant_support_access",
        { p_tenant_id: administrator.tenantId, p_grant_id: visit.grant_id },
      ],
    ]);
  });

  it("ends nothing for staff who aren't tenant administrators, or for a bad id", async () => {
    const refused = await endVisit(visit.grant_id, {
      ...administrator,
      isTenantAdmin: false,
    });

    expect(refused.status).toBe(403);
    expect((await endVisit("nope")).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says when there is no such visit, and when the end failed", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "P0002", message: "private detail" },
    });
    expect((await endVisit(visit.grant_id)).status).toBe(404);

    rpc.mockResolvedValue({
      data: null,
      error: { code: "XX000", message: "private detail" },
    });
    const failed = await endVisit(visit.grant_id);

    expect(failed.status).toBe(500);
    await expect(failed.text()).resolves.not.toContain("private detail");
  });
});
