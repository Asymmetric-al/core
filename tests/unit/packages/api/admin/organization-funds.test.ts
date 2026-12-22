import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./organization-funds-fixture";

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

const network = vi.fn<typeof fetch>();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();

  for (const result of network.mock.settledResults) {
    if (result.type === "rejected") {
      throw new Error("Unexpected funds request", { cause: result.value });
    }
  }
});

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

  const rpc = vi.fn();

  const transport = callerFetch(administrator, async (url, request) => {
    requests.push(url);

    if (request.method === "POST" && url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);

      if (
        ![
          "close_organization_fund",
          "create_organization_fund",
          "pin_organization_fund",
          "set_organization_fund_shortcuts",
          "set_organization_fund_visibility",
          "update_organization_fund",
        ].includes(name)
      ) {
        throw new Error("Unexpected fund command");
      }

      rpc(name, await request.json());
    } else if (request.method !== "GET" || url.pathname !== "/rest/v1/funds") {
      throw new Error("Unexpected fund endpoint");
    }

    if (!result || requests.length !== 1) {
      throw new Error("Unexpected fund request");
    }

    return result.error
      ? Response.json(result.error, { status: 400 })
      : Response.json(result.data);
  });

  return { rpc, requests, transport };
}

const requestId = crypto.randomUUID();

function fundRequest({
  request,
  transport,
}: {
  request: Request;
  transport: typeof fetch;
}) {
  network.mockImplementation(transport);
  vi.stubGlobal("fetch", network);
  vi.spyOn(crypto, "randomUUID").mockReturnValue(requestId);

  return new NextRequest(request, {
    headers: {
      ...Object.fromEntries(request.headers),
      ...callerHeaders(administrator),
    },
  });
}

function jsonRequest(method: string, body: unknown) {
  return new Request("http://admin.test/api/admin/organization-funds", {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("AL-2681 WP8d PR 1: caller-token organization-level fund API handlers", () => {
  it("gates every fund command with contributions.manage_settings", async () => {
    const staff = { ...administrator, isTenantAdmin: false };
    network.mockImplementation(
      callerFetch(staff, async () => {
        throw new Error("A refused caller must not access fund data");
      }),
    );
    vi.stubGlobal("fetch", network);

    const routes = [
      [createFund, "POST"],
      [updateFund, "PATCH"],
      [setVisibility, "POST"],
      [closeFund, "POST"],
      [setShortcuts, "PUT"],
      [pinFund, "POST"],
    ] as const;

    expect(routes).toHaveLength(6);

    for (const [handler, method] of routes) {
      const response = await handler(
        new NextRequest("http://admin.test/api/admin/organization-funds", {
          method,
          headers: callerHeaders(staff),
        }),
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toMatchObject({
        error: "Forbidden: requires contributions.manage_settings",
      });
    }
  });

  it("AL-575: lists the funds for Finance, and for no staff member without contributions.apply_corrections", async () => {
    const headersOf = (staff: typeof administrator) => ({
      headers: callerHeaders(staff),
    });

    const url = "http://admin.test/api/admin/organization-funds";
    const finance = { ...administrator, isTenantAdmin: false };
    network.mockImplementation(
      callerFetch(finance, async () => Response.json([])),
    );
    vi.stubGlobal("fetch", network);
    expect(
      (await listFunds(new NextRequest(url, headersOf(finance)))).status,
    ).toBe(200);

    const care = { ...finance, staffRole: "member_care" as const };
    network.mockImplementation(
      callerFetch(care, async () => {
        throw new Error("A refused caller must not access fund data");
      }),
    );

    const response = await listFunds(new NextRequest(url, headersOf(care)));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      error: "Forbidden: requires contributions.apply_corrections",
    });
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

    const { transport, requests } = makeRpcClient({
      data: [row],
      error: null,
    });

    const res = await listFunds(
      fundRequest({
        transport,
        request: new Request("http://admin.test/api/admin/organization-funds"),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      funds: [row],
      requestId,
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.pathname).toBe("/rest/v1/funds");
    expect(requests[0]?.searchParams.get("tenant_id")).toBe(`eq.${TENANT_ID}`);
    expect(requests[0]?.searchParams.get("fund_kind")).toBe("eq.organization");
    expect(requests[0]?.searchParams.get("system_purpose")).toBe("is.null");
    expect(requests[0]?.searchParams.get("select")?.split(",")).toEqual(
      expect.arrayContaining([
        "deductibility_policy",
        "goods_services_fmv",
        "quid_pro_quo",
        "in_kind_description",
      ]),
    );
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

    const { transport, rpc } = makeRpcClient({
      data: created,
      error: null,
    });

    const res = await createFund(
      fundRequest({
        transport,
        request: jsonRequest("POST", {
          legalEntityId: ENTITY_ID,
          name: "  Ministry Fund  ",
          restrictionClass: "purpose_restricted",
          publicVisibility: "hidden",
          publicNote: "Short note",
        }),
      }),
    );

    expect(res.status).toBe(201);
    await expect(res.json()).resolves.toEqual({
      fund: created,
      requestId,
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
          transport: badClient.transport,
          request: jsonRequest("POST", {
            legalEntityId: ENTITY_ID,
            name: badName,
          }),
        }),
      );

      expect(badRes.status, JSON.stringify(badName)).toBe(400);
      expect(badClient.rpc).not.toHaveBeenCalled();
    }
  });

  it("PATCH updates an organization-level fund and returns 409 with exact R1 message when restriction_class is locked", async () => {
    const { transport, rpc } = makeRpcClient({
      data: null,
      error: { code: "23514", message: R1_MESSAGE },
    });

    const res = await updateFund(
      fundRequest({
        transport,
        request: jsonRequest("PATCH", {
          name: "Ministry Fund",
          publicNote: null,
          restrictionClass: "purpose_restricted",
        }),
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: R1_MESSAGE,
      requestId,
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
        transport: renameClient.transport,
        request: jsonRequest("PATCH", { name: "  Renamed Only  " }),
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
        transport: clearEmptyClient.transport,
        request: jsonRequest("PATCH", { publicNote: "" }),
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
        transport: setNoteClient.transport,
        request: jsonRequest("PATCH", { publicNote: "  Fresh note  " }),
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
        transport: emptyClient.transport,
        request: jsonRequest("PATCH", {}),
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
        transport: a4Client.transport,
        request: jsonRequest("PATCH", { name: "Building repairs" }),
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(a4Res.status).toBe(409);
    await expect(a4Res.json()).resolves.toMatchObject({
      error: a4Message,
      requestId,
    });
  });

  it("POST visibility and close call their RPCs and reject Rule 13 blank/NBSP/zero-width/bidi close reasons", async () => {
    const visClient = makeRpcClient({
      data: { id: FUND_ID, public_visibility: "listed" },
      error: null,
    });

    const visRes = await setVisibility(
      fundRequest({
        transport: visClient.transport,
        request: jsonRequest("POST", {
          publicVisibility: "listed",
          reason: null,
        }),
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
          transport: badClose.transport,
          request: jsonRequest("POST", { reason: badReason }),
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
        transport: closeClient.transport,
        request: jsonRequest("POST", { reason: "Completed program year" }),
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
        transport: sevenClient.transport,
        request: jsonRequest("PUT", { fundIds: ids }),
      }),
    );

    expect(sevenRes.status).toBe(400);
    expect(sevenClient.rpc).not.toHaveBeenCalled();

    const dupClient = makeRpcClient();

    const dupRes = await setShortcuts(
      fundRequest({
        transport: dupClient.transport,
        request: jsonRequest("PUT", { fundIds: [ids[0], ids[0]] }),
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
        transport: okClient.transport,
        request: jsonRequest("PUT", { fundIds: [ids[0], ids[1]] }),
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
        transport: zeroClient.transport,
        request: jsonRequest("PUT", { fundIds: [] }),
      }),
    );

    expect(zeroRes.status).toBe(200);

    const pinCapClient = makeRpcClient({
      data: null,
      error: { code: "23514", message: "fund_shortcut_cap_exceeded" },
    });

    const pinCapRes = await pinFund(
      fundRequest({
        transport: pinCapClient.transport,
        request: jsonRequest("POST", { fundId: ids[6] }),
      }),
    );

    expect(pinCapRes.status).toBe(409);
  });
});
