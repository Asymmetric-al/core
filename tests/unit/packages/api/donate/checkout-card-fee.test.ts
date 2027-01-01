import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import { createGuestIntakeHandler } from "../../../../../packages/api/src/donate/guest/intake-handler";
import { createRecurringIntakeHandler } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringRpcArgs } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";

const FUND = "11111111-1111-4111-8111-1111111111ab";
const WORKER = "33333333-3333-4333-8333-333333333333";
const GUEST_HOST = "give.example.org";
const CORE = "give.asymmetric.al";

const ACTOR = {
  user_id: "77777777-7777-4777-8777-777777777777",
  email: "dana@example.test",
  email_confirmed: true,
};

const FEE_CHANGED = {
  code: "22023",
  message: "fee_changed",
  details: JSON.stringify({ choice: "optional_opt_in", rate_bps: 220 }),
};

const contact = z.looseObject({ email: z.string() });

const sentGift = z.union([
  z
    .object({
      p_contact: contact,
      p_fee: z.number().optional(),
      p_fee_cover: z.number().optional(),
    })
    .transform((args) => ({
      contact: args.p_contact,
      fee: args.p_fee ?? args.p_fee_cover,
    })),
  z
    .object({ p_request: z.object({ contact, fee_cover: z.number() }) })
    .transform(({ p_request: sent }) => ({
      contact: sent.contact,
      fee: sent.fee_cover,
    })),
  z
    .object({ p_req: z.object({ contact, fee_cover: z.number() }) })
    .transform(({ p_req: sent }) => ({
      contact: sent.contact,
      fee: sent.fee_cover,
    })),
]);

type Failure = { code?: string; message: string; details?: string };

const post = (host: string, path: string, payload: unknown) =>
  new Request(`https://${host}${path}`, {
    method: "POST",
    headers: { host, "x-forwarded-for": "198.51.100.4" },
    body: JSON.stringify(payload),
  });

const isLimit = (fn: string, args: RecurringRpcArgs) =>
  fn === "take_intake_attempt" || args.p_step === "limit";

function config(fee: unknown, signedIn = false) {
  const row = {
    connected_account_id: "acct_alpha1",
    way_back_host: null,
    recipient_name: "Clean water",
  };

  const rpc = vi.fn(
    async (fn: string, _args: JsonObject, _signal?: AbortSignal) => {
      if (fn === "checkout_shown_terms") {
        return { data: [], error: null };
      }

      if (fn === "checkout_card_fee") {
        if (fee instanceof Error) {
          throw fee;
        }

        return { data: fee, error: null };
      }

      return {
        data: signedIn ? { ...row, card_fee: fee } : [row],
        error: null,
      };
    },
  );

  const handler = createGivingConfigHandler({
    enabled: () => true,
    publishableKey: () => "pk_test_51abc",
    rpc: () => rpc,
    resolveActor: async () => ACTOR,
  });

  const ask = async (targets: JsonObject[] = [{ fundId: FUND }]) => {
    const response = await handler(
      post(signedIn ? CORE : GUEST_HOST, "/api/checkout/config", {
        targets,
        surface: signedIn ? "donor_account" : "website",
      }),
    );

    expect(response.status).toBe(200);

    const body: unknown = await response.json();

    return body;
  };

  return { ask, rpc };
}

function gift(monthly: boolean, signedIn: boolean, error: Failure) {
  const rpc = vi.fn(async (fn: string, args: RecurringRpcArgs) => {
    if (isLimit(fn, args)) {
      return { data: { admitted: true }, error: null };
    }

    return args.p_step === "check"
      ? { data: { state: "clear" }, error: null }
      : { data: null, error };
  });

  const stripe = vi.fn(async () => null);

  const common = {
    enabled: () => true,
    challengeSecret: () => "test",
    verifyChallenge: async () => ({ ok: true as const }),
    rpc: () => rpc,
    resolveActor: async () => ACTOR,
  };

  const handler = monthly
    ? createRecurringIntakeHandler({
        ...common,
        dispatch: { sendOperation: stripe },
        invoices: { retrieveInvoiceClientSecret: stripe },
      })
    : createGuestIntakeHandler({
        ...common,
        sendFirst: stripe,
        clientSecret: stripe,
      });

  const send = (values: JsonObject = {}) =>
    handler(
      post(
        signedIn ? CORE : GUEST_HOST,
        monthly ? "/api/donate/recurring" : "/api/donate",
        {
          key: randomUUID(),
          mode: signedIn ? "signed_in" : "guest",
          surface: signedIn ? "donor_account" : "website",
          lines: [{ fundId: FUND, amountCents: 10_000 }],
          coverFees: true,
          paymentMethod: "card",
          isAnonymous: false,
          contact: { email: "gail@example.test" },
          challengeToken: "test",
          ...(monthly && { cadence: "monthly", anchorDate: "2027-01-31" }),
          ...values,
        },
      ),
    );

  const sent = () => {
    const call = rpc.mock.calls.find(
      ([fn, args]) => !isLimit(fn, args) && args.p_step !== "check",
    );

    return sentGift.parse(call?.[1]);
  };

  return { send, stripe, sent };
}

describe("AL-705: the organization's choice about the card fee comes with the checkout config", () => {
  it.each([
    ["a guest", false],
    ["a signed-in giver", true],
  ])("%s gets the choice and the rate", async (_who, signedIn) => {
    for (const choice of ["off", "optional_opt_in", "optional_opt_out"]) {
      const t = config({ choice, rate_bps: 220 }, signedIn);
      await expect(t.ask()).resolves.toMatchObject({
        cardFee: { choice, rateBps: 220 },
      });
    }
  });

  it("keeps the organization's ID, which the database answers too, on the server", async () => {
    const t = config({
      choice: "off",
      rate_bps: 220,
      tenant_id: "22222222-2222-4222-8222-222222222222",
    });

    await expect(t.ask()).resolves.toHaveProperty("cardFee", {
      choice: "off",
      rateBps: 220,
    });
  });

  it("is read for a gift to a worker too", async () => {
    const t = config({ choice: "off", rate_bps: 290 });
    await expect(t.ask([{ missionaryId: WORKER }])).resolves.toMatchObject({
      cardFee: { choice: "off", rateBps: 290 },
    });
    expect(t.rpc).toHaveBeenCalledWith(
      "checkout_card_fee",
      { p_host: GUEST_HOST },
      expect.any(AbortSignal),
    );
  });

  it.each([
    ["nothing", null],
    ["a read that fails", new Error("offline")],
    ["an answer Core does not know", { choice: "mandatory", rate_bps: 290 }],
    ["no rate", { choice: "optional_opt_in" }],
    ["a rate of zero", { choice: "optional_opt_in", rate_bps: 0 }],
    ["a rate above 5 %", { choice: "optional_opt_in", rate_bps: 501 }],
  ])(
    "the checkout opens without a choice when the database gives %s",
    async (_why, fee) => {
      const answer = await config(fee).ask();
      expect(answer).toMatchObject({ connectedAccountId: "acct_alpha1" });
      expect(answer).not.toHaveProperty("cardFee");
    },
  );
});

describe.each([
  ["one-time", false],
  ["monthly", true],
])("AL-705: a %s gift and the card fee the donor saw", (_kind, monthly) => {
  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "a %s gift is quoted at the rate the page showed, and says which",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, FEE_CHANGED);
      await t.send({ cardRateBps: 220 });
      expect(t.sent()).toMatchObject({
        fee: 256,
        contact: { shown_card_rate_bps: 220 },
      });
    },
  );

  it("a page that names no rate is quoted at 2.9 %", async () => {
    const t = gift(monthly, false, FEE_CHANGED);
    await t.send();
    expect(t.sent().fee).toBe(330);
    expect(t.sent().contact).not.toHaveProperty("shown_card_rate_bps");
  });

  it("a gift without the fee sends no fee and no rate", async () => {
    const t = gift(monthly, false, FEE_CHANGED);
    await t.send({ coverFees: false, cardRateBps: 220 });
    expect(t.sent().fee).toBe(0);
    expect(t.sent().contact).not.toHaveProperty("shown_card_rate_bps");
  });

  it.each([0, 501, 2.9, "220"])(
    "refuses a rate of %s before the database is asked",
    async (cardRateBps) => {
      const t = gift(monthly, false, FEE_CHANGED);
      const response = await t.send({ cardRateBps });
      expect(response.status).toBe(400);
      expect(() => t.sent()).toThrow(z.ZodError);
    },
  );

  it.each([
    ["guest", false],
    ["signed-in", true],
  ])(
    "answers a %s giver with the present choice and rate before any call to Stripe",
    async (_who, signedIn) => {
      const t = gift(monthly, signedIn, FEE_CHANGED);
      const response = await t.send({ cardRateBps: 290 });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "fee_changed",
        cardFee: { choice: "optional_opt_in", rateBps: 220 },
      });
      expect(t.stripe).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, "not json", "{}"])(
    "says there is no choice to show when the database names none (%s)",
    async (details) => {
      const t = gift(monthly, false, { ...FEE_CHANGED, details });
      const response = await t.send({ cardRateBps: 290 });
      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toEqual({
        error: "fee_changed",
        cardFee: null,
      });
    },
  );
});
