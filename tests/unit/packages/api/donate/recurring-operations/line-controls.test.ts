import { Stripe } from "../../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js";
import { beforeEach, describe, expect, it, test, vi } from "vitest";

import { createStripeRecurringAdapter } from "../../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";

const seconds = (instant: string) => Date.parse(instant) / 1000;
const renewal = seconds("2027-02-10T15:00:00Z");
const moved = seconds("2027-02-17T15:00:00Z");
const LINE = "11111111-1111-4111-8111-111111111111";
const FEE = "22222222-2222-4222-8222-222222222222";

const item = (id: string, cents: number, end = renewal) => ({
  id,
  current_period_start: seconds("2027-01-10T15:00:00Z"),
  current_period_end: end,
  metadata: {},
  price: {
    id: `price_${cents}`,
    unit_amount: cents,
    currency: "usd",
    product: "prod_Gift",
  },
});

const subscription = {
  id: "sub_1",
  livemode: false,
  status: "active",
  billing_cycle_anchor: seconds("2026-06-10T15:00:00Z"),
  pause_collection: null,
  latest_invoice: { id: "in_Current", status: "paid" },
  items: {
    has_more: false,
    data: [item("si_1", 4000), item("si_2", 3500), item("si_Fee", 255)],
  },
};

const withItems = (...data: ReturnType<typeof item>[]) => ({
  ...subscription,
  items: { has_more: false, data },
});

const request = <T>(idempotencyKey: string, params: T) => ({
  account: "acct_A",
  timeoutMs: 5000,
  idempotencyKey,
  params: { ...params },
});

const retrieve = vi.fn();
const update = vi.fn();
const adapter = createStripeRecurringAdapter({ secretKey: "sk_test_dummy" });

beforeEach(() => {
  vi.restoreAllMocks();
  retrieve.mockReset().mockResolvedValue(subscription);
  update.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Unexpected provider request")),
  );
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "retrieve",
  ).mockImplementation(retrieve);
  vi.spyOn(
    Stripe.resources.Subscriptions.prototype,
    "update",
  ).mockImplementation(update);
});

describe("a new date for a monthly gift", () => {
  const later = {
    ...subscription,
    status: "trialing",
    trial_end: moved,
    items: {
      has_more: false,
      data: [item("si_1", 4000, moved), item("si_2", 3500, moved)],
    },
  };

  const params = {
    sub_id: "sub_1",
    giving_tz: "UTC",
    from_date: "2027-02-10",
    to_date: "2027-02-17",
    confirm_only: false,
  };

  const ask = (change: { confirm_only?: boolean } = {}) =>
    adapter.changeNextDate(
      request("rec:group:rev:2:next_date", { ...params, ...change }),
    );

  it("moves the renewal without a charge, at the same time of day", async () => {
    update.mockResolvedValue(later);

    await expect(ask()).resolves.toEqual({
      result: "succeeded",
      providerObjectId: "sub_1",
      status: "trialing",
    });
    expect(update).toHaveBeenCalledExactlyOnceWith(
      "sub_1",
      { trial_end: moved, proration_behavior: "none" },
      expect.objectContaining({
        stripeAccount: "acct_A",
        idempotencyKey: "rec:group:rev:2:next_date",
      }),
    );
  });

  it("sends nothing when the date already holds", async () => {
    retrieve.mockResolvedValue(later);

    await expect(ask({ confirm_only: true })).resolves.toMatchObject({
      result: "succeeded",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["the gift has stopped", { status: "canceled" }, "subscription_inactive"],
    ["a payment is open", { status: "past_due" }, "subscription_inactive"],
    [
      "collection is paused",
      { pause_collection: { behavior: "void", resumes_at: null } },
      "collection_paused",
    ],
    [
      "the renewal is on another day",
      withItems(item("si_1", 4000, seconds("2027-02-12T15:00:00Z"))),
      "renewal_date_changed",
    ],
  ])("refuses when %s", async (_, state, errorCode) => {
    retrieve.mockResolvedValue({ ...subscription, ...state });

    await expect(ask()).resolves.toEqual({ result: "refused", errorCode });
    expect(update).not.toHaveBeenCalled();
  });

  it("only reads once the date has come", async () => {
    await expect(ask({ confirm_only: true })).resolves.toEqual({
      result: "refused",
      errorCode: "next_date_not_set",
    });
    expect(update).not.toHaveBeenCalled();
  });

  describe("read again after the gift of the new date was taken", () => {
    const march = seconds("2027-03-17T15:00:00Z");

    const renewed = {
      ...subscription,
      billing_cycle_anchor: moved,
      trial_end: moved,
      items: {
        has_more: false,
        data: [
          { ...item("si_1", 4000, march), current_period_start: moved },
          { ...item("si_2", 3500, march), current_period_start: moved },
        ],
      },
    };

    it.each(["active", "past_due"])(
      "confirms the date of a gift that is %s",
      async (status) => {
        retrieve.mockResolvedValue({ ...renewed, status });

        await expect(ask({ confirm_only: true })).resolves.toEqual({
          result: "succeeded",
          providerObjectId: "sub_1",
          status,
        });
        expect(update).not.toHaveBeenCalled();
      },
    );

    it("confirms it by the billing anchor after another renewal", async () => {
      retrieve.mockResolvedValue({
        ...renewed,
        items: {
          has_more: false,
          data: [
            {
              ...item("si_1", 4000, seconds("2027-04-17T15:00:00Z")),
              current_period_start: march,
            },
          ],
        },
      });

      await expect(ask({ confirm_only: true })).resolves.toMatchObject({
        result: "succeeded",
      });
    });

    it("still refuses a gift that renewed on its old date", async () => {
      retrieve.mockResolvedValue({
        ...subscription,
        items: {
          has_more: false,
          data: [
            {
              ...item("si_1", 4000, seconds("2027-03-10T15:00:00Z")),
              current_period_start: renewal,
            },
          ],
        },
      });

      await expect(ask({ confirm_only: true })).resolves.toEqual({
        result: "refused",
        errorCode: "next_date_not_set",
      });
    });

    it("does not confirm the date of a subscription that stopped", async () => {
      retrieve.mockResolvedValue({ ...renewed, status: "canceled" });

      await expect(ask({ confirm_only: true })).resolves.toEqual({
        result: "refused",
        errorCode: "subscription_inactive",
      });
    });
  });

  it("waits while an invoice is a draft", async () => {
    retrieve.mockResolvedValue({
      ...subscription,
      latest_invoice: { id: "in_Current", status: "draft" },
    });

    await expect(ask()).resolves.toEqual({
      result: "not_performed",
      errorCode: "invoice_draft",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("does not claim a date that Stripe did not confirm", async () => {
    update.mockResolvedValue(subscription);

    await expect(ask()).resolves.toMatchObject({ result: "unknown" });
  });
});

describe("the end of one line", () => {
  const params = {
    sub_id: "sub_1",
    currency: "usd",
    recurring_product_id: "prod_Gift",
    remove: [{ line_id: LINE, item_id: "si_1" }],
    items: [{ line_id: FEE, item_id: "si_Fee", amount_cents: 135 }],
  };

  const ask = (change: { items?: [] } = {}) =>
    adapter.endLines(
      request("rec:group:op:2:end_lines", { ...params, ...change }),
    );

  const done = withItems(item("si_2", 3500), item("si_Fee", 135));

  it("removes the item without a credit, and lowers the fee", async () => {
    update.mockResolvedValue(done);

    await expect(ask()).resolves.toEqual({
      result: "succeeded",
      providerObjectId: "sub_1",
      items: [{ lineId: FEE, itemId: "si_Fee", priceId: "price_135" }],
    });
    expect(update).toHaveBeenCalledExactlyOnceWith(
      "sub_1",
      {
        proration_behavior: "none",
        items: [
          { id: "si_1", deleted: true },
          {
            id: "si_Fee",
            price_data: {
              product: "prod_Gift",
              currency: "usd",
              unit_amount: 135,
              recurring: { interval: "month" },
            },
          },
        ],
      },
      expect.objectContaining({ idempotencyKey: "rec:group:op:2:end_lines" }),
    );
  });

  it("sends nothing when the line is already gone", async () => {
    retrieve.mockResolvedValue(done);

    await expect(ask()).resolves.toMatchObject({ result: "succeeded" });
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses to take the last item off a subscription", async () => {
    retrieve.mockResolvedValue(withItems(item("si_1", 4000)));

    await expect(ask({ items: [] })).resolves.toEqual({
      result: "refused",
      errorCode: "no_item_left",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses when the subscription has stopped", async () => {
    retrieve.mockResolvedValue({ ...subscription, status: "canceled" });

    await expect(ask()).resolves.toEqual({
      result: "refused",
      errorCode: "subscription_inactive",
    });
  });

  it("does not claim an end that Stripe did not confirm", async () => {
    update.mockResolvedValue(subscription);

    await expect(ask()).resolves.toMatchObject({ result: "unknown" });
  });

  it("does not send when the subscription cannot be read", async () => {
    retrieve.mockRejectedValue(new Error("offline"));

    await expect(ask()).resolves.toEqual({
      result: "not_performed",
      errorCode: "subscription_unread",
    });
    expect(update).not.toHaveBeenCalled();
  });
});

test("still skips a gift whose date was moved", async () => {
  const trialing = {
    ...subscription,
    status: "trialing",
    billing_cycle_anchor: renewal,
  };

  const resumesAt = seconds("2027-02-24T15:00:00Z");
  retrieve.mockResolvedValue(trialing);
  update.mockResolvedValue({
    ...trialing,
    pause_collection: { behavior: "void", resumes_at: resumesAt },
  });

  await expect(
    adapter.skipOccurrence(
      request("rec:group:rev:3:skip", {
        sub_id: "sub_1",
        gift_date: "2027-02-10",
        giving_tz: "UTC",
        confirm_only: false,
      }),
    ),
  ).resolves.toMatchObject({ result: "succeeded" });
});
