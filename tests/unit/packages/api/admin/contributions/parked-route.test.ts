import { z } from "zod";
import { NextRequest } from "next/server";
import { beforeEach, describe, it, expect, vi } from "vitest";
import {
  parkedGET,
  parkedPOST,
} from "../../../../../../packages/api/src/admin/contribution-operations/parked";

import { administrator, callerHeaders } from "../organization-funds-fixture";
import { stubCommands } from "../contribution-route-fixture";

const requestId = "00000000-0000-4000-8000-000000000009";
const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();

beforeEach(() => {
  rpc.mockReset();
  vi.spyOn(crypto, "randomUUID").mockReturnValue(requestId);
  stubCommands(
    administrator,
    ["parked_provider_work", "resolve_parked_provider_work"],
    rpc,
  );
});

const endpoint = "http://localhost/api/admin/contribution-operations/parked";

describe("parked provider command routes", () => {
  it("uses only the selected staff client and forwards a precise keyset", async () => {
    rpc.mockResolvedValue({ data: { items: [], next: null }, error: null });
    const id = "00000000-0000-4000-8000-000000000001";
    const time = "2027-01-01T00:00:00.123456Z";

    const resp = await parkedGET(
      new NextRequest(
        `${endpoint}?${new URLSearchParams({ before: time, id, limit: "12" })}`,
        { headers: callerHeaders(administrator) },
      ),
    );

    expect(resp.status).toBe(200);
    const finance = { ...administrator, isTenantAdmin: false };
    stubCommands(finance, [], rpc);

    for (const method of ["GET", "POST"]) {
      const denied = await (method === "GET" ? parkedGET : parkedPOST)(
        new NextRequest(endpoint, { method, headers: callerHeaders(finance) }),
      );

      expect(denied.status).toBe(403);
      await expect(denied.json()).resolves.toMatchObject({
        error: "Forbidden: requires contributions.use_provider_actions",
      });
    }

    expect(rpc).toHaveBeenCalledExactlyOnceWith("parked_provider_work", {
      p_before: time,
      p_id: id,
      p_limit: 12,
    });
    expect(resp.headers.get("cache-control")).toContain("no-store");
  });

  it("returns the public session refusal and never includes the database message", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        hint: "SESSION_EXPIRED",
        message: "private processor details",
      },
    });

    const res = await parkedPOST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          kind: "operation",
          id: "00000000-0000-4000-8000-000000000001",
          generation: 1,
          action: "retry",
          reason: "Reviewed request",
          confirmed: true,
        }),
      }),
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      requestId,
      code: "SESSION_EXPIRED",
      error: "Sign in again.",
    });
  });

  it("rejects an unpaired cursor and caller-supplied tenant before the database call", async () => {
    rpc.mockClear();

    const res = await parkedGET(
      new NextRequest(`${endpoint}?before=2027-01-01T00:00:00Z`, {
        headers: callerHeaders(administrator),
      }),
    );

    expect(res.status).toBe(400);

    const body = {
      kind: "operation",
      id: "00000000-0000-4000-8000-000000000001",
      generation: 1,
      action: "retry",
      reason: "Reviewed",
      confirmed: true,
      tenantId: "other",
    };

    expect(
      (
        await parkedPOST(
          new NextRequest(endpoint, {
            method: "POST",
            headers: {
              ...callerHeaders(administrator),
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          }),
        )
      ).status,
    ).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each(["fund_id", "missionary_id"])(
    "refuses a %s line that is not a positive whole amount before the database call",
    async (destination) => {
      rpc.mockResolvedValue({ data: { outcome: "adopted" }, error: null });

      const statusFor = async (amount: number) => {
        const answer = await parkedPOST(
          new NextRequest(endpoint, {
            method: "POST",
            headers: {
              ...callerHeaders(administrator),
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              kind: "operation",
              id: "00000000-0000-4000-8000-000000000001",
              generation: 1,
              action: "adopt",
              reason: "Reviewed the signed evidence",
              confirmed: true,
              eventId: "00000000-0000-4000-8000-000000000002",
              lines: [
                {
                  [destination]: "00000000-0000-4000-8000-000000000003",
                  amount,
                },
              ],
            }),
          }),
        );

        return answer.status;
      };

      for (const amount of [0, -2195, 78.05]) {
        await expect(statusFor(amount), `${amount}`).resolves.toBe(400);
      }

      expect(rpc).not.toHaveBeenCalled();
      await expect(statusFor(7805)).resolves.toBe(200);
    },
  );

  it("looks up a snapshot case's destinations with no event, and still requires an event for an operation", async () => {
    stubCommands(administrator, ["parked_allocation_destinations"], rpc);
    const fund = "00000000-0000-4000-8000-000000000003";
    rpc.mockResolvedValue({ data: [fund], error: null });

    const lookup = (query: Record<string, string>) =>
      parkedGET(
        new NextRequest(`${endpoint}?${new URLSearchParams(query)}`, {
          headers: callerHeaders(administrator),
        }),
      );

    const snapshot = {
      kind: "event_case",
      id: "00000000-0000-4000-8000-000000000001",
      generation: "0",
      target: "fund",
      candidates: `${fund},00000000-0000-4000-8000-000000000004`,
    };

    const res = await lookup(snapshot);

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual([fund]);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "parked_allocation_destinations",
      {
        p_kind: "event_case",
        p_id: snapshot.id,
        p_generation: 0,
        p_event: null,
        p_target: "fund",
        p_candidates: [fund, "00000000-0000-4000-8000-000000000004"],
      },
    );

    rpc.mockClear();
    expect((await lookup({ ...snapshot, kind: "operation" })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers each named adoption refusal with its own 409, marks the ones that wait for an invoice, and gives any other 55000 the generic answer", async () => {
    const adopt = () =>
      parkedPOST(
        new NextRequest(endpoint, {
          method: "POST",
          headers: {
            ...callerHeaders(administrator),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            kind: "event_case",
            id: "00000000-0000-4000-8000-000000000001",
            generation: 0,
            action: "adopt",
            reason: "Provider listing shows the collection",
            confirmed: true,
            lines: [
              {
                fund_id: "00000000-0000-4000-8000-000000000002",
                amount: 10_300,
              },
            ],
          }),
        }),
      );

    const refusal = z.object({
      error: z.string(),
      code: z.string().optional(),
    });

    for (const [hint, error, code] of [
      [
        "PARKED_PAYMENT_CANCELED",
        "The provider reported this payment as canceled, so nothing was posted. Check it, then dismiss the case with a reason.",
      ],
      [
        "PARKED_PAYMENT_AWAITS_INVOICE",
        "This payment belongs to an invoice, so it cannot be recorded as a one-time gift. Core records the gift when it processes the paid invoice. If the invoice is already paid in Stripe and no gift appears, resend its invoice.paid event from Stripe.",
        "PARKED_PAYMENT_AWAITS_INVOICE",
      ],
      [
        "PARKED_PAYMENT_MONTHLY_CUSTOMER",
        "This customer has a monthly gift, so this payment may belong to one of its invoices and cannot be recorded as a one-time gift. Check the payment in Stripe. If an invoice was paid and no gift appears, resend its invoice.paid event from Stripe.",
        "PARKED_PAYMENT_AWAITS_INVOICE",
      ],
      [
        "PARKED_OPERATION_OPEN",
        "A payment operation that is still open may own this payment. Resolve that operation first, then record this payment.",
      ],
      [
        "PARKED_INVOICE_UNKNOWN",
        "Core does not know yet whether this payment belongs to an invoice. Try again after the next comparison with Stripe.",
      ],
      [
        null,
        "The item changed or the evidence does not support this decision. Refresh and review it.",
      ],
    ]) {
      rpc.mockResolvedValueOnce({
        data: null,
        error: {
          code: "55000",
          hint,
          message: "Payment canceled at the provider",
        },
      });

      const res = await adopt();

      expect(res.status).toBe(409);
      expect(refusal.parse(await res.json())).toEqual({ error, code });
    }
  });
});
