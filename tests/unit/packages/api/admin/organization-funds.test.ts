import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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
  error: { code?: string; message: string; hint?: string } | null;
};

function makeRpcClient(result?: FundResult, ...later: FundResult[]) {
  const results = result ? [result, ...later] : [];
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
          "organization_fund_fixed_codes",
          "pin_organization_fund",
          "set_organization_fund_code",
          "set_organization_fund_shortcuts",
          "set_organization_fund_visibility",
          "update_organization_fund",
        ].includes(name)
      ) {
        throw new Error("Unexpected fund command");
      }

      rpc(name, await request.json());
    } else if (
      request.method !== "GET" ||
      !["/rest/v1/funds", "/rest/v1/missionaries"].includes(url.pathname)
    ) {
      throw new Error("Unexpected fund endpoint");
    }

    const answer = results[requests.length - 1];

    if (!answer) {
      throw new Error("Unexpected fund request");
    }

    return answer.error
      ? Response.json(answer.error, { status: 400 })
      : Response.json(answer.data);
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
  it("gates every fund handler with withOperation and contributions.manage_settings", async () => {
    const staff = { ...administrator, isTenantAdmin: false };
    network.mockImplementation(
      callerFetch(staff, async () => {
        throw new Error("A refused caller must not access fund data");
      }),
    );
    vi.stubGlobal("fetch", network);

    const routes = [
      [listFunds, "GET"],
      [createFund, "POST"],
      [updateFund, "PATCH"],
      [setVisibility, "POST"],
      [closeFund, "POST"],
      [setShortcuts, "PUT"],
      [pinFund, "POST"],
    ] as const;

    expect(routes).toHaveLength(7);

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
      fund_code: "general",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };

    const untouched = { ...row, id: ENTITY_ID, fund_code: "building" };

    const { transport, requests, rpc } = makeRpcClient(
      { data: [row, untouched], error: null },
      { data: [], error: null },
      { data: [FUND_ID], error: null },
    );

    const res = await listFunds(
      fundRequest({
        transport,
        request: new Request("http://admin.test/api/admin/organization-funds"),
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      funds: [
        { ...untouched, fund_code_fixed: false },
        { ...row, fund_code_fixed: true },
      ],
      requestId,
    });
    expect(requests).toHaveLength(3);
    expect(rpc).toHaveBeenCalledWith("organization_fund_fixed_codes", {
      p_tenant_id: TENANT_ID,
    });
    expect(requests[0]?.pathname).toBe("/rest/v1/funds");
    expect(requests[0]?.searchParams.get("tenant_id")).toBe(`eq.${TENANT_ID}`);
    expect(requests[0]?.searchParams.get("fund_kind")).toBe("neq.system");
    expect(requests[0]?.searchParams.get("system_purpose")).toBe("is.null");
    expect(requests[0]?.searchParams.get("select")?.split(",")).toEqual(
      expect.arrayContaining([
        "deductibility_policy",
        "goods_services_fmv",
        "quid_pro_quo",
        "in_kind_description",
        "fund_code",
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

  it.each([
    [
      "a fund name",
      "This fund name cannot be used. Choose one without a person's name.",
    ],
    [
      "a public note",
      "This public note cannot be used. Write one without a person's name.",
    ],
  ])(
    "AL-2671: POST and PATCH send the database's sentence for %s",
    async (_text, message) => {
      const refused = { data: null, error: { code: "23514", message } };
      const { transport } = makeRpcClient(refused, refused);

      const created = await createFund(
        fundRequest({
          transport,
          request: jsonRequest("POST", { name: "Wells" }),
        }),
      );

      const changed = await updateFund(
        fundRequest({
          transport,
          request: jsonRequest("PATCH", { name: "Wells" }),
        }),
        { params: Promise.resolve({ fundId: FUND_ID }) },
      );

      for (const response of [created, changed]) {
        expect(response.status).toBe(409);
        await expect(response.json()).resolves.toMatchObject({
          error: message,
        });
      }
    },
  );

  it("AL-696: GET lists every kind of fund, and names a worker's fund as staff see the worker", async () => {
    const STORED = "Support of Miriam Hartwell";

    const fund = (
      id: string,
      kind: string,
      name: string,
      missionaryId: string | null = null,
    ) => ({
      id,
      tenant_id: TENANT_ID,
      legal_entity_id: ENTITY_ID,
      name,
      currency: "usd",
      fund_kind: kind,
      missionary_id: missionaryId,
      public_visibility: "hidden",
      restriction_class: "unrestricted",
      public_note: name,
      is_active: true,
      shortcut_rank: null,
      fund_code: `code-${id}`,
    });

    const party = (
      display: string | null,
      alias: string | null,
      level: string | null,
    ) => ({
      display_name: display,
      public_alias: alias,
      security_level: level,
    });

    const { transport, requests } = makeRpcClient(
      {
        data: [
          fund("b", "missionary", STORED, "restricted"),
          fund("a", "missionary", STORED, "restricted"),
          fund("c", "missionary", STORED, "high-risk"),
          fund("d", "missionary", STORED, "sensitive"),
          fund("e", "missionary", STORED, "standard"),
          fund("f", "missionary", STORED, "nameless"),
        ],
        error: null,
      },
      {
        data: [
          fund("g", "missionary", STORED, "unreadable"),
          fund("h", "project", "Wells"),
          fund("i", "campaign", "Year end"),
          fund("j", "other", "Zebra"),
          {
            ...fund("k", "organization", "Zoo"),
            shortcut_rank: 1,
            is_active: null,
            currency: null,
          },
        ],
        error: null,
      },
      { data: [], error: null },
      {
        data: [
          {
            id: "restricted",
            party: party("Miriam Hartwell", "Worker 12", "restricted"),
          },
          {
            id: "high-risk",
            party: party("Miriam Hartwell", null, "high_risk"),
          },
          {
            id: "sensitive",
            party: party("Ana Sensitive", "Worker 14", "sensitive"),
          },
          { id: "standard", party: party("Ben Standard", null, "standard") },
          { id: "nameless", party: party(null, null, "standard") },
        ],
        error: null,
      },
      { data: ["k"], error: null },
    );

    const res = await listFunds(
      fundRequest({
        transport,
        request: new Request("http://admin.test/api/admin/organization-funds"),
      }),
    );

    expect(res.status).toBe(200);

    const text = await res.text();
    expect(text).not.toContain("Miriam");
    expect(text).not.toContain("missionary_id");

    const body = z
      .object({ funds: z.array(z.record(z.string(), z.unknown())) })
      .parse(JSON.parse(text));

    expect(
      body.funds.map((row) => [
        row.id,
        row.fund_kind,
        row.name,
        row.restriction_class,
        row.public_note,
      ]),
    ).toEqual([
      ["k", "organization", "Zoo", "unrestricted", "Zoo"],
      ["d", "missionary", "Ana Sensitive", null, null],
      ["e", "missionary", "Ben Standard", null, null],
      ["f", "missionary", "Name not set", null, null],
      ["c", "missionary", "Name withheld", null, null],
      ["g", "missionary", "Name withheld", null, null],
      ["h", "project", "Wells", null, "Wells"],
      ["a", "missionary", "Worker 12", null, null],
      ["b", "missionary", "Worker 12", null, null],
      ["i", "campaign", "Year end", null, "Year end"],
      ["j", "other", "Zebra", null, "Zebra"],
    ]);
    expect(body.funds.map((row) => row.fund_code)).toContain("code-a");
    expect(
      body.funds.slice(0, 2).map((row) => [row.is_active, row.currency]),
    ).toEqual([
      [false, "usd"],
      [true, "usd"],
    ]);
    expect(requests[3]?.pathname).toBe("/rest/v1/missionaries");
    expect(requests[3]?.searchParams.get("tenant_id")).toBe(`eq.${TENANT_ID}`);
  });

  it("AL-696: GET sends no list when it cannot read who a worker's fund is for", async () => {
    const { transport } = makeRpcClient(
      {
        data: [
          {
            id: FUND_ID,
            name: "Support of Miriam Hartwell",
            fund_kind: "missionary",
            missionary_id: ENTITY_ID,
            restriction_class: "unrestricted",
          },
        ],
        error: null,
      },
      { data: [], error: null },
      { data: null, error: { message: "Miriam Hartwell" } },
      { data: [], error: null },
    );

    vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await listFunds(
      fundRequest({
        transport,
        request: new Request("http://admin.test/api/admin/organization-funds"),
      }),
    );

    expect(res.status).toBe(500);
    await expect(res.text()).resolves.not.toContain("Miriam");
  });

  it("AL-696: POST close sends the database's reason for a fund that cannot be closed", async () => {
    const { transport } = makeRpcClient({
      data: null,
      error: {
        code: "23514",
        message: "Core uses this fund itself, so it cannot be closed.",
        hint: "fund_not_closable",
      },
    });

    const res = await closeFund(
      fundRequest({
        transport,
        request: jsonRequest("POST", { reason: "The program ended" }),
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: "Core uses this fund itself, so it cannot be closed.",
    });
  });

  it("AL-3702: POST close says that the fund pays the processing fees, whatever its name is", async () => {
    const message =
      "Schema relation pays your processing fees. Choose another fund for them first.";

    const { transport } = makeRpcClient({
      data: null,
      error: { code: "23514", message, hint: "fund_pays_processing_fees" },
    });

    const res = await closeFund(
      fundRequest({
        transport,
        request: jsonRequest("POST", { reason: "The program ended" }),
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      error: message,
      reason: "fund_pays_processing_fees",
    });
  });

  it("AL-696: GET fails when it cannot tell which codes are fixed", async () => {
    const { transport } = makeRpcClient(
      { data: [], error: null },
      { data: null, error: { code: "42501", message: "missing_capability" } },
    );

    const res = await listFunds(
      fundRequest({
        transport,
        request: new Request("http://admin.test/api/admin/organization-funds"),
      }),
    );

    expect(res.status).toBe(403);
  });

  it("AL-696: PATCH sends a code alone to its own command and returns that command's refusal", async () => {
    const saved = makeRpcClient({
      data: { id: FUND_ID, fund_code: "water", changed: true },
      error: null,
    });

    const context = { params: Promise.resolve({ fundId: FUND_ID }) };

    const res = await updateFund(
      fundRequest({
        transport: saved.transport,
        request: jsonRequest("PATCH", { fundCode: "water" }),
      }),
      context,
    );

    expect(res.status).toBe(200);
    expect(saved.rpc).toHaveBeenCalledExactlyOnceWith(
      "set_organization_fund_code",
      { p_tenant_id: TENANT_ID, p_fund_id: FUND_ID, p_fund_code: "water" },
    );

    const message =
      "A gift or monthly sign-up already names this fund, so its code can no longer change.";

    const refused = makeRpcClient({
      data: null,
      error: { code: "23514", message },
    });

    const refusal = await updateFund(
      fundRequest({
        transport: refused.transport,
        request: jsonRequest("PATCH", { fundCode: "wells" }),
      }),
      context,
    );

    expect(refusal.status).toBe(409);
    await expect(refusal.json()).resolves.toMatchObject({ error: message });
  });

  it("AL-696: PATCH says only that a refused code is not available, whatever the reason", async () => {
    const message = "This code is not available. Choose another one.";

    const refused = makeRpcClient({
      data: null,
      error: {
        code: "23514",
        message,
        hint: "fund_code_unavailable",
      },
    });

    const refusal = await updateFund(
      fundRequest({
        transport: refused.transport,
        request: jsonRequest("PATCH", { fundCode: "janet-doe" }),
      }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(refusal.status).toBe(409);
    const answer: unknown = await refusal.json();
    expect(answer).toEqual({
      error: message,
      requestId: expect.any(String) as unknown,
    });
  });

  it.each([
    { fundCode: "-water" },
    { fundCode: "Water" },
    { fundCode: "a".repeat(65) },
    { fundCode: "" },
    { fundCode: "water", name: "Water" },
  ])("AL-696: PATCH refuses %j before any command runs", async (body) => {
    const { transport, rpc } = makeRpcClient();

    const res = await updateFund(
      fundRequest({ transport, request: jsonRequest("PATCH", body) }),
      { params: Promise.resolve({ fundId: FUND_ID }) },
    );

    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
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
