import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import type {
  OperationOptions,
  OperationRouteContext,
} from "../../../../../packages/api/src/shared/with-operation";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { POST as closeFund } from "../../../../../packages/api/src/admin/funds/close";
import { PATCH as updateFund } from "../../../../../packages/api/src/admin/funds/fund";
import {
  GET as listFunds,
  POST as createFund,
} from "../../../../../packages/api/src/admin/funds/index";
import {
  POST as pinFund,
  PUT as setShortcuts,
} from "../../../../../packages/api/src/admin/funds/shortcuts";
import { POST as setVisibility } from "../../../../../packages/api/src/admin/funds/visibility";

type FundContext = {
  auth: { tenantId: string };
  sessionClient: RequestSessionClient;
  request: Request;
  requestId: string;
};

function fundRequest({ request, ...context }: FundContext) {
  return Object.assign(new NextRequest(request), context);
}

const capturedOptions = vi.hoisted<OperationOptions[]>(() => []);

vi.mock("../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation: (
    handler: (
      context: FundContext,
      routeContext?: OperationRouteContext,
    ) => Promise<Response>,
    options: OperationOptions,
  ) => {
    capturedOptions.push(options);

    return (
      request: ReturnType<typeof fundRequest>,
      routeContext?: OperationRouteContext,
    ) =>
      handler(
        {
          auth: request.auth,
          request,
          sessionClient: request.sessionClient,
          requestId: request.requestId,
        },
        routeContext,
      );
  },
}));

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const ENTITY_ID = "22222222-2222-4222-8222-222222222222";
const FUND_ID = "33333333-3333-4333-8333-333333333333";

const R1_MESSAGE =
  "This fund has received a gift. Close this fund and open another to use a different restriction class.";

type FundResult = {
  data: unknown;
  error: { code?: string; message: string } | null;
};

function makeRpcClient(result?: FundResult) {
  const requests: URL[] = [];

  const sessionClient = createFakeSupabaseClient(async (input) => {
    requests.push(postgrestRequestUrl(input));

    if (result?.error) {
      return Response.json(result.error, { status: 400 });
    }

    return Response.json(result ? result.data : null);
  });

  const rpc = vi.spyOn(sessionClient, "rpc");

  return { rpc, requests, sessionClient };
}

function jsonRequest(method: string, body: unknown) {
  return new Request("http://admin.test/api/admin/organization-funds", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("AL-2681 WP8d PR 1: caller-token organization-level fund API handlers", () => {
  it("gates every fund handler with withOperation and contributions.manage_settings", () => {
    expect(capturedOptions).toHaveLength(7);

    for (const option of capturedOptions) {
      expect(option).toMatchObject({
        capability: "contributions.manage_settings",
      });
    }
  });

  it("GET lists organization-level funds on sessionClient under the caller tenant with no-store", async () => {
    const row = {
      id: FUND_ID,
      tenant_id: TENANT_ID,
      legal_entity_id: ENTITY_ID,
      name: "General Fund",
      currency: "usd",
      fund_kind: "organization",
      public_visibility: "listed",
      restriction_class: "unrestricted",
      public_note: "Core ministry support",
      is_active: true,
      shortcut_rank: 1,
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    const { sessionClient, requests } = makeRpcClient({
      data: [row],
      error: null,
    });

    const res = await listFunds(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient,
        request: new Request("http://admin.test/api/admin/organization-funds"),
        requestId: "req-1",
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      funds: [row],
      requestId: "req-1",
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.pathname).toBe("/rest/v1/funds");
    expect(requests[0]?.searchParams.get("tenant_id")).toBe(`eq.${TENANT_ID}`);
    expect(requests[0]?.searchParams.get("fund_kind")).toBe("eq.organization");
    expect(requests[0]?.searchParams.get("system_purpose")).toBe("is.null");
  });

  it("POST creates an organization-level fund via create_organization_fund RPC and rejects blank/control/bidi names", async () => {
    const created = {
      tenant_id: TENANT_ID,
      id: FUND_ID,
      legal_entity_id: ENTITY_ID,
      name: "Ministry Fund",
      currency: "usd",
      fund_kind: "organization",
      public_visibility: "hidden",
      restriction_class: "purpose_restricted",
      public_note: "Short note",
      is_active: true,
      shortcut_rank: null,
    };

    const { sessionClient, rpc } = makeRpcClient({
      data: created,
      error: null,
    });

    const res = await createFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient,
        request: jsonRequest("POST", {
          legalEntityId: ENTITY_ID,
          name: "  Ministry Fund  ",
          restrictionClass: "purpose_restricted",
          publicVisibility: "hidden",
          publicNote: "Short note",
        }),
        requestId: "req-2",
      }),
    );

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({
      fund: created,
      requestId: "req-2",
    });
    expect(rpc).toHaveBeenCalledWith("create_organization_fund", {
      p_tenant_id: TENANT_ID,
      p_legal_entity_id: ENTITY_ID,
      p_name: "Ministry Fund",
      p_restriction_class: "purpose_restricted",
      p_public_visibility: "hidden",
      p_public_note: "Short note",
    });

    for (const badName of [
      "",
      "   ",
      "\u00A0\u200B\u200C",
      "Bad\u202EName",
      "Bad\u0007Name",
    ]) {
      const badClient = makeRpcClient();

      const badRes = await createFund(
        fundRequest({
          auth: { tenantId: TENANT_ID },
          sessionClient: badClient.sessionClient,
          request: jsonRequest("POST", {
            legalEntityId: ENTITY_ID,
            name: badName,
          }),
          requestId: "req-bad",
        }),
      );

      expect(badRes.status, JSON.stringify(badName)).toBe(400);
      expect(badClient.rpc).not.toHaveBeenCalled();
    }
  });

  it("PATCH updates an organization-level fund and returns 409 with exact R1 message when restriction_class is locked", async () => {
    const { sessionClient, rpc } = makeRpcClient({
      data: null,
      error: { code: "23514", message: R1_MESSAGE },
    });

    const res = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient,
        request: jsonRequest("PATCH", {
          name: "Ministry Fund",
          publicNote: null,
          restrictionClass: "purpose_restricted",
        }),
        requestId: "req-r1",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: R1_MESSAGE,
      requestId: "req-r1",
    });
    expect(rpc).toHaveBeenCalledWith("update_organization_fund", {
      p_tenant_id: TENANT_ID,
      p_fund_id: FUND_ID,
      p_name: "Ministry Fund",
      p_public_note: null,
      p_restriction_class: "purpose_restricted",
      p_clear_public_note: true,
    });
  });

  it("PATCH leaves omitted fields unchanged, clears publicNote only on explicit null or empty string, and rejects empty bodies (R6)", async () => {
    const renameClient = makeRpcClient({
      data: { id: FUND_ID, name: "Renamed Only", public_note: "Kept note" },
      error: null,
    });

    const renameRes = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: renameClient.sessionClient,
        request: jsonRequest("PATCH", { name: "  Renamed Only  " }),
        requestId: "req-r6-rename",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(renameRes.status).toBe(200);
    expect(renameClient.rpc).toHaveBeenCalledWith("update_organization_fund", {
      p_tenant_id: TENANT_ID,
      p_fund_id: FUND_ID,
      p_name: "Renamed Only",
      p_public_note: null,
      p_restriction_class: null,
      p_clear_public_note: false,
    });

    const clearEmptyClient = makeRpcClient({
      data: { id: FUND_ID, name: "Kept Name", public_note: null },
      error: null,
    });

    const clearEmptyRes = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: clearEmptyClient.sessionClient,
        request: jsonRequest("PATCH", { publicNote: "" }),
        requestId: "req-r6-clear-empty",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(clearEmptyRes.status).toBe(200);
    expect(clearEmptyClient.rpc).toHaveBeenCalledWith(
      "update_organization_fund",
      {
        p_tenant_id: TENANT_ID,
        p_fund_id: FUND_ID,
        p_name: null,
        p_public_note: null,
        p_restriction_class: null,
        p_clear_public_note: true,
      },
    );

    const setNoteClient = makeRpcClient({
      data: { id: FUND_ID, name: "Kept Name", public_note: "Fresh note" },
      error: null,
    });

    const setNoteRes = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: setNoteClient.sessionClient,
        request: jsonRequest("PATCH", { publicNote: "  Fresh note  " }),
        requestId: "req-r6-set-note",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(setNoteRes.status).toBe(200);
    expect(setNoteClient.rpc).toHaveBeenCalledWith("update_organization_fund", {
      p_tenant_id: TENANT_ID,
      p_fund_id: FUND_ID,
      p_name: null,
      p_public_note: "Fresh note",
      p_restriction_class: null,
      p_clear_public_note: false,
    });

    const emptyClient = makeRpcClient();

    const emptyRes = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: emptyClient.sessionClient,
        request: jsonRequest("PATCH", {}),
        requestId: "req-r6-empty",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(emptyRes.status).toBe(400);
    expect(emptyClient.rpc).not.toHaveBeenCalled();

    const a4Message =
      "This fund has received a gift. Close this fund and open another to change what it is for.";

    const a4Client = makeRpcClient({
      data: null,
      error: { code: "23514", message: a4Message },
    });

    const a4Res = await updateFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: a4Client.sessionClient,
        request: jsonRequest("PATCH", { name: "Building repairs" }),
        requestId: "req-a4",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(a4Res.status).toBe(409);
    await expect(a4Res.json()).resolves.toMatchObject({
      error: a4Message,
      requestId: "req-a4",
    });
  });

  it("POST visibility and close call their RPCs and reject Rule 13 blank/NBSP/zero-width/bidi close reasons", async () => {
    const visClient = makeRpcClient({
      data: { id: FUND_ID, public_visibility: "listed" },
      error: null,
    });

    const visRes = await setVisibility(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: visClient.sessionClient,
        request: jsonRequest("POST", {
          publicVisibility: "listed",
          reason: null,
        }),
        requestId: "req-vis",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(visRes.status).toBe(200);
    expect(visClient.rpc).toHaveBeenCalledWith(
      "set_organization_fund_visibility",
      {
        p_tenant_id: TENANT_ID,
        p_fund_id: FUND_ID,
        p_public_visibility: "listed",
        p_reason: null,
      },
    );

    for (const badReason of [
      "",
      "  ",
      "\u00A0\u200B\u200D\u2060",
      "ab",
      "Bad\u202EReason",
    ]) {
      const badClose = makeRpcClient();

      const res = await closeFund(
        fundRequest({
          auth: { tenantId: TENANT_ID },
          sessionClient: badClose.sessionClient,
          request: jsonRequest("POST", { reason: badReason }),
          requestId: "req-close-bad",
        }),
        { params: Promise.resolve({ fundId: FUND_ID }) },
      );

      expect(res.status, JSON.stringify(badReason)).toBe(400);
      expect(badClose.rpc).not.toHaveBeenCalled();
    }

    const closeClient = makeRpcClient({
      data: {
        id: FUND_ID,
        is_active: false,
        pin_removed: true,
        remaining_shortcut_fund_ids: [],
      },
      error: null,
    });

    const closeRes = await closeFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: closeClient.sessionClient,
        request: jsonRequest("POST", { reason: "Completed program year" }),
        requestId: "req-close-ok",
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(closeRes.status).toBe(200);
    expect(closeClient.rpc).toHaveBeenCalledWith("close_organization_fund", {
      p_tenant_id: TENANT_ID,
      p_fund_id: FUND_ID,
      p_reason: "Completed program year",
    });
  });

  it("PUT shortcuts saves 0..6 pins, rejects 7 pins or duplicates, and POST pins one fund", async () => {
    const ids = Array.from(
      { length: 7 },
      (_, i) => `33333333-3333-4333-8333-33333333330${i + 1}`,
    );

    const sevenClient = makeRpcClient();

    const sevenRes = await setShortcuts(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: sevenClient.sessionClient,
        request: jsonRequest("PUT", { fundIds: ids }),
        requestId: "req-7",
      }),
    );

    expect(sevenRes.status).toBe(400);
    expect(sevenClient.rpc).not.toHaveBeenCalled();

    const dupClient = makeRpcClient();

    const dupRes = await setShortcuts(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: dupClient.sessionClient,
        request: jsonRequest("PUT", { fundIds: [ids[0], ids[0]] }),
        requestId: "req-dup",
      }),
    );

    expect(dupRes.status).toBe(400);
    expect(dupClient.rpc).not.toHaveBeenCalled();

    const okClient = makeRpcClient({
      data: { shortcut_fund_ids: [ids[0], ids[1]], count: 2 },
      error: null,
    });

    const okRes = await setShortcuts(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: okClient.sessionClient,
        request: jsonRequest("PUT", { fundIds: [ids[0], ids[1]] }),
        requestId: "req-2pins",
      }),
    );

    expect(okRes.status).toBe(200);
    expect(okClient.rpc).toHaveBeenCalledWith(
      "set_organization_fund_shortcuts",
      {
        p_tenant_id: TENANT_ID,
        p_fund_ids: [ids[0], ids[1]],
      },
    );

    const zeroClient = makeRpcClient({
      data: { shortcut_fund_ids: [], count: 0 },
      error: null,
    });

    const zeroRes = await setShortcuts(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: zeroClient.sessionClient,
        request: jsonRequest("PUT", { fundIds: [] }),
        requestId: "req-0pins",
      }),
    );

    expect(zeroRes.status).toBe(200);

    const pinCapClient = makeRpcClient({
      data: null,
      error: { code: "23514", message: "fund_shortcut_cap_exceeded" },
    });

    const pinCapRes = await pinFund(
      fundRequest({
        auth: { tenantId: TENANT_ID },
        sessionClient: pinCapClient.sessionClient,
        request: jsonRequest("POST", { fundId: ids[6] }),
        requestId: "req-pin-cap",
      }),
    );

    expect(pinCapRes.status).toBe(409);
  });
});
