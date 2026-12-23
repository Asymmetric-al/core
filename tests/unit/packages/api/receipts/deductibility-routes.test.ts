import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

import {
  defaultsGET,
  defaultsPUT,
  fundPOST,
  giftGET,
  giftLinePOST,
} from "../../../../../packages/api/src/receipts/deductibility-routes";
import type { Caller } from "../admin/organization-funds-fixture";
import { staffRequests, staffRpc } from "../admin/staff-requests";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const ENTITY = "00000000-0000-4000-8000-00000000e001";
const FUND = "00000000-0000-4000-8000-00000000f001";
const GIFT = "00000000-0000-4000-8000-00000000c001";
const LINE_ONE = "00000000-0000-4000-8000-00000000d001";
const LINE_TWO = "00000000-0000-4000-8000-00000000d002";

const DINNER = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 5000,
  quid_pro_quo: "A dinner",
} as const;

const errorAnswer = z.object({ error: z.string() });

const rpc =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests(
  "caller-token",
  async (url, request) => await staffRpc(url, request, USER, TENANT, rpc),
);

function caller(
  staffRole: "finance" | "development",
  isTenantAdmin = false,
): Caller {
  return {
    userId: USER,
    email: "staff@example.org",
    tenantId: TENANT,
    role: "staff",
    staffRole,
    isTenantAdmin,
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };
}

const request = (method: string, body?: JsonObject) =>
  new NextRequest("https://admin.example.test/api/admin/deductibility", {
    method,
    headers: { "content-type": "application/json", ...staff.headers() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const setFund = (change: JsonObject = {}, fundId = FUND) =>
  fundPOST(
    request("POST", {
      answer: DINNER,
      reason: " Banquet tickets ",
      ...change,
    }),
    { params: Promise.resolve({ fundId }) },
  );

const setDefault = (change: JsonObject = {}) =>
  defaultsPUT(
    request("PUT", {
      legalEntityId: ENTITY,
      policy: "fully_deductible",
      reason: "Reviewed by our board",
      ...change,
    }),
  );

const setLine = (change: JsonObject = {}) =>
  giftLinePOST(
    request("POST", {
      lineId: LINE_ONE,
      answer: DINNER,
      reason: "Donor came to the dinner",
      ...change,
    }),
  );

const readGift = (contributionId = GIFT) =>
  giftGET(request("GET"), { params: Promise.resolve({ contributionId }) });

const answered = (data: JsonObject) =>
  rpc.mockResolvedValueOnce({ data, error: null });

const refused = (code: string, message: string) =>
  rpc.mockResolvedValueOnce({ data: null, error: { code, message } });

describe("AL-575: the routes that keep and show deductibility answers", () => {
  beforeEach(() => {
    rpc.mockReset();
    staff.select(caller("finance", true));
  });

  it("lets an administrator answer for a fund and clear the answer, on the caller's token", async () => {
    for (const answer of [DINNER, null]) {
      answered({ tenant_id: TENANT, fund_id: FUND, answer });
      const response = await setFund({ answer });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      await expect(response.json()).resolves.toMatchObject({ answer });
      expect(rpc).toHaveBeenLastCalledWith("set_fund_deductibility", {
        p_tenant_id: TENANT,
        p_fund_id: FUND,
        p_answer: answer,
        p_reason: "Banquet tickets",
      });
    }
  });

  it("saves the default of a legal entity and of the organization", async () => {
    for (const legalEntityId of [ENTITY, null]) {
      answered({
        tenant_id: TENANT,
        legal_entity_id: legalEntityId,
        deductibility_policy: "fully_deductible",
      });
      const response = await setDefault({ legalEntityId });
      expect(response.status).toBe(200);
      expect(rpc).toHaveBeenLastCalledWith("set_deductibility_default", {
        p_tenant_id: TENANT,
        p_legal_entity_id: legalEntityId,
        p_policy: "fully_deductible",
        p_reason: "Reviewed by our board",
      });
    }
  });

  it("reads the defaults", async () => {
    const defaults = {
      tenant_default: null,
      legal_entities: [
        {
          id: ENTITY,
          name: "Example Mission Inc.",
          currency: "usd",
          deductibility_policy: "non_deductible",
        },
      ],
    };

    answered(defaults);
    const response = await defaultsGET(request("GET"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject(defaults);
  });

  it("shows each line of a gift with its own answer, what counts now and where it comes from", async () => {
    answered({
      currency: "usd",
      legal_entity_default: null,
      tenant_default: null,
      lines: [
        {
          line_id: LINE_ONE,
          line_number: 1,
          amount: 15_050,
          is_fee_cover: false,
          designation_name: "Banquet",
          override: null,
          fund: { id: FUND, answer: DINNER },
        },
        {
          line_id: LINE_TWO,
          line_number: 2,
          amount: 2000,
          is_fee_cover: false,
          designation_name: "General Fund",
          override: null,
          fund: null,
        },
      ],
    });

    const response = await readGift();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      currency: "usd",
      deductible_total: 12_050,
      is_confirmed: false,
      lines: [
        {
          line_id: LINE_ONE,
          designation_name: "Banquet",
          override: null,
          facts: {
            source: "fund",
            deductible_amount: 10_050,
            goods_services_fmv: 5000,
            quid_pro_quo: "A dinner",
            is_confirmed: true,
          },
        },
        {
          line_id: LINE_TWO,
          facts: {
            source: "built_in",
            deductible_amount: 2000,
            is_confirmed: false,
          },
        },
      ],
    });
    expect(rpc).toHaveBeenLastCalledWith("gift_deductibility_inputs", {
      p_tenant_id: TENANT,
      p_donation_id: GIFT,
    });
  });

  it("shows what the gift's current receipt states, or that there is none", async () => {
    const receipt = {
      receipt_number: 1042,
      version: 2,
      issued_at: "2026-12-20T15:04:05.123456+00:00",
      total_amount: 6000,
      deductible_amount: 2000,
      uses_answers: true,
      is_before_current_answer: false,
      leaves_out_an_answer: false,
    };

    for (const stated of [receipt, null]) {
      answered({
        currency: "usd",
        legal_entity_default: null,
        tenant_default: null,
        lines: [],
        receipt: stated,
      });
      const response = await readGift();
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({ receipt: stated });
    }
  });

  it("counts a covered fee with the gift it belongs to", async () => {
    answered({
      currency: "usd",
      legal_entity_default: "non_deductible",
      tenant_default: null,
      lines: [
        {
          line_id: LINE_ONE,
          line_number: 1,
          amount: 10_000,
          is_fee_cover: false,
          designation_name: "General Fund",
          override: null,
          fund: {
            id: FUND,
            answer: { deductibility_policy: "fully_deductible" },
          },
        },
        {
          line_id: LINE_TWO,
          line_number: 2,
          amount: 300,
          is_fee_cover: true,
          designation_name: null,
          override: null,
          fund: null,
        },
      ],
    });

    await expect((await readGift()).json()).resolves.toMatchObject({
      deductible_total: 10_300,
      is_confirmed: true,
      lines: [
        { facts: { source: "fund" } },
        { facts: { source: "fee_cover", deductible_amount: 300 } },
      ],
    });
  });

  it("answers for one gift line", async () => {
    staff.select(caller("finance"));
    answered({
      tenant_id: TENANT,
      line_id: LINE_ONE,
      donation_id: GIFT,
      answer: DINNER,
    });
    const response = await setLine();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ answer: DINNER });
    expect(rpc).toHaveBeenLastCalledWith("set_gift_line_deductibility", {
      p_tenant_id: TENANT,
      p_line_id: LINE_ONE,
      p_answer: DINNER,
      p_reason: "Donor came to the dinner",
    });
  });

  it("refuses an incomplete answer, a short reason and a wrong id before any command", async () => {
    const goods = "has_goods_services";

    for (const answer of [
      { deductibility_policy: goods },
      { deductibility_policy: goods, quid_pro_quo: "A dinner" },
      { ...DINNER, goods_services_fmv: 0 },
      { ...DINNER, goods_services_fmv: 50.5 },
      { deductibility_policy: "in_kind" },
      { deductibility_policy: "religious" },
    ]) {
      const response = await setFund({ answer });
      expect(response.status).toBe(400);
      expect(errorAnswer.parse(await response.json()).error).toMatch(
        /Choose an answer/,
      );
    }

    expect((await setDefault({ policy: goods })).status).toBe(400);
    expect((await setFund({}, "not-an-id")).status).toBe(404);
    expect((await readGift("not-an-id")).status).toBe(404);

    const response = await setLine({ reason: " no " });
    expect(response.status).toBe(400);
    expect(errorAnswer.parse(await response.json()).error).toBe(
      "Give a reason of 3 to 500 characters.",
    );
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says in plain words why the database refused, and never repeats its message", async () => {
    for (const [code, message, status] of [
      ["42501", "not_authorized", 403],
      ["P0002", "fund_not_found", 404],
      ["22023", "deductibility_answer_invalid", 400],
      ["55P03", "canceling statement due to lock timeout", 409],
      ["XX000", "relation secret_table", 500],
    ] as const) {
      refused(code, message);
      const response = await setFund();
      expect(response.status).toBe(status);
      expect(errorAnswer.parse(await response.json()).error).not.toContain(
        message,
      );
    }
  });

  it("does not take an answer it cannot read as success", async () => {
    answered({ unexpected: true });
    expect((await setFund()).status).toBe(500);
    answered({ lines: "none" });
    expect((await readGift()).status).toBe(500);
  });

  it("keeps a fund's answer and the defaults for contributions.manage_settings, which Finance does not hold", async () => {
    staff.select(caller("finance"));

    for (const response of await Promise.all([
      setFund(),
      setDefault(),
      defaultsGET(request("GET")),
    ])) {
      expect(response.status).toBe(403);
      expect(errorAnswer.parse(await response.json()).error).toBe(
        "Forbidden: requires contributions.manage_settings",
      );
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a gift's answers to staff who do not hold contributions.apply_corrections", async () => {
    staff.select(caller("development"));

    for (const response of await Promise.all([setLine(), readGift()])) {
      expect(response.status).toBe(403);
      expect(errorAnswer.parse(await response.json()).error).toBe(
        "Forbidden: requires contributions.apply_corrections",
      );
    }

    expect(rpc).not.toHaveBeenCalled();
  });
});
