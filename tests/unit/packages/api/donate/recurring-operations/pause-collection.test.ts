import { Stripe } from "../../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js";
import { beforeEach, describe, expect, it, test, vi } from "vitest";

import { skipResumesAt } from "../../../../../../packages/api/src/donate/recurring-operations/skip-window";
import { createStripeRecurringAdapter } from "../../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";

const seconds = (instant: string) => Date.parse(instant) / 1000;
const started = seconds("2027-01-10T15:00:00Z");
const renewal = seconds("2027-02-10T15:00:00Z");
const skipUntil = skipResumesAt(renewal);

const pause = (behavior: string, until: number | null) => ({
  behavior,
  resumes_at: until,
});

const card = {
  id: "pm_1",
  type: "card",
  customer: "cus_1",
  card: { brand: "visa", last4: "4242", exp_month: 1, exp_year: 2027 },
};

const running = {
  id: "sub_1",
  livemode: false,
  status: "active",
  billing_cycle_anchor: started,
  pause_collection: null,
  latest_invoice: { id: "in_Current", status: "paid" },
  default_payment_method: card,
  items: {
    has_more: false,
    data: [
      {
        id: "si_1",
        current_period_start: started,
        current_period_end: renewal,
      },
      {
        id: "si_2",
        current_period_start: started,
        current_period_end: renewal,
      },
    ],
  },
};

const paused = { ...running, pause_collection: pause("void", null) };
const skipped = { ...running, pause_collection: pause("void", skipUntil) };

const draft = { id: "in_Current", status: "draft" };

const request = {
  account: "acct_A",
  timeoutMs: 5000,
  idempotencyKey: "rec:group:rev:2:pause",
  params: {
    sub_id: "sub_1",
    giving_tz: "UTC",
    automatic: false,
    confirm_only: false,
    hold: false,
    paused_dates: [] as string[],
    skip_date: null as string | null,
  },
};

const asked = (params: Partial<(typeof request)["params"]>) => ({
  ...request,
  params: { ...request.params, ...params },
});

const PAUSED = {
  result: "succeeded",
  providerObjectId: "sub_1",
  status: "active",
  pauseCollection: { behavior: "void", resumesAt: null },
};

const RUNNING = { ...PAUSED, pauseCollection: null };

const RESTORED = {
  ...PAUSED,
  pauseCollection: { behavior: "void", resumesAt: skipUntil },
};

const UNKNOWN = { result: "unknown", errorCode: "stripe_unconfirmed" };

const WAITS_FOR_DRAFT = { result: "not_performed", errorCode: "invoice_draft" };
const AWAITED = { result: "not_performed", errorCode: "invoice_awaited" };
const UNREAD = { result: "not_performed", errorCode: "subscription_unread" };

const REFUSED_KEY = Stripe.errors.StripeError.generate({
  type: "invalid_request_error",
  message: "private provider data",
  statusCode: 401,
});

const KEY_NOT_READ = {
  result: "not_performed",
  errorCode: "stripe_authentication",
};

const retrieve = vi.fn();
const update = vi.fn();
const adapter = createStripeRecurringAdapter({ secretKey: "sk_test_dummy" });

const sent = (value: unknown) => ({
  pause_collection: value,
  proration_behavior: "none",
});

beforeEach(() => {
  vi.restoreAllMocks();
  vi.useFakeTimers({ now: seconds("2027-01-20T12:00:00Z") * 1000 });
  retrieve.mockReset();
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

  return () => vi.useRealTimers();
});

describe("setting a pause", () => {
  it("pauses without an end date and reads that back", async () => {
    retrieve.mockResolvedValue(running);
    update.mockResolvedValue(paused);

    await expect(adapter.pauseCollection(request)).resolves.toEqual(PAUSED);
    expect(update).toHaveBeenCalledExactlyOnceWith(
      "sub_1",
      sent({ behavior: "void" }),
      expect.objectContaining({
        stripeAccount: "acct_A",
        idempotencyKey: "rec:group:rev:2:pause",
      }),
    );
  });

  it.each([
    ["an end date is left", skipped],
    [
      "another behavior was set",
      { ...running, pause_collection: pause("keep_as_draft", null) },
    ],
    ["the billing date moved", { ...paused, billing_cycle_anchor: renewal }],
    ["the status changed", { ...paused, status: "canceled" }],
    ["another subscription answered", { ...paused, id: "sub_2" }],
  ])("does not believe an answer in which %s", async (_, answer) => {
    retrieve.mockResolvedValue(running);
    update.mockResolvedValue(answer);

    await expect(adapter.pauseCollection(request)).resolves.toEqual(UNKNOWN);
  });

  it("clears the date of an earlier skip first, then pauses, in one operation", async () => {
    retrieve.mockResolvedValue(skipped);
    update.mockResolvedValueOnce(running).mockResolvedValueOnce(paused);

    await expect(
      adapter.pauseCollection(asked({ skip_date: "2027-02-10" })),
    ).resolves.toEqual(PAUSED);
    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenNthCalledWith(
      1,
      "sub_1",
      sent(""),
      expect.objectContaining({
        idempotencyKey: "rec:group:rev:2:pause:clear",
      }),
    );
    expect(update).toHaveBeenNthCalledWith(
      2,
      "sub_1",
      sent({ behavior: "void" }),
      expect.objectContaining({ idempotencyKey: "rec:group:rev:2:pause" }),
    );
  });

  it("sets the pause on the next attempt when the second answer was lost, even over today's paused draft", async () => {
    retrieve
      .mockResolvedValueOnce(skipped)
      .mockResolvedValueOnce({ ...running, latest_invoice: draft });
    update
      .mockResolvedValueOnce(running)
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValueOnce(paused);

    const given = asked({
      skip_date: "2027-02-10",
      paused_dates: ["2027-01-10"],
    });

    await expect(adapter.pauseCollection(given)).resolves.toEqual(UNKNOWN);
    await expect(adapter.pauseCollection(given)).resolves.toEqual(PAUSED);
    expect(update.mock.calls.at(-1)?.[1]).toEqual(sent({ behavior: "void" }));
  });

  it("answers from the reading when the pause is already set", async () => {
    retrieve.mockResolvedValue(paused);

    await expect(
      adapter.pauseCollection(asked({ hold: true, confirm_only: true })),
    ).resolves.toEqual(PAUSED);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["a skip Core does not know", skipped, null],
    [
      "another behavior",
      { ...running, pause_collection: pause("mark_uncollectible", null) },
      "2027-02-10",
    ],
    ["a skip of another date", skipped, "2027-03-10"],
  ])("leaves %s as it is", async (_, before, skipDate) => {
    retrieve.mockResolvedValue(before);

    await expect(
      adapter.pauseCollection(asked({ skip_date: skipDate })),
    ).resolves.toMatchObject({
      result: "refused",
      errorCode: "collection_changed",
      pauseCollection: { behavior: before.pause_collection?.behavior },
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("waits while the draft of a date outside the pause would be voided", async () => {
    retrieve.mockResolvedValue({ ...running, latest_invoice: draft });

    await expect(adapter.pauseCollection(request)).resolves.toEqual(
      WAITS_FOR_DRAFT,
    );
    expect(update).not.toHaveBeenCalled();
  });

  it("does not wait for the draft of a date inside the pause", async () => {
    retrieve.mockResolvedValue({ ...running, latest_invoice: draft });
    update.mockResolvedValue(paused);

    await expect(
      adapter.pauseCollection(asked({ paused_dates: ["2027-01-10"] })),
    ).resolves.toEqual(PAUSED);
  });

  it("only reads once the first date has passed", async () => {
    retrieve.mockResolvedValue(running);

    await expect(
      adapter.pauseCollection(asked({ confirm_only: true })),
    ).resolves.toEqual({
      result: "refused",
      errorCode: "pause_not_set",
      pauseCollection: null,
    });
    expect(update).not.toHaveBeenCalled();
  });
});

describe("ending a pause", () => {
  it("clears it and reads that back", async () => {
    retrieve.mockResolvedValue(paused);
    update.mockResolvedValue(running);

    await expect(adapter.resumeCollection(request)).resolves.toEqual(RUNNING);
    expect(update).toHaveBeenCalledExactlyOnceWith(
      "sub_1",
      sent(""),
      expect.objectContaining({ idempotencyKey: "rec:group:rev:2:pause" }),
    );
  });

  it("puts the skip's own pause back instead of clearing", async () => {
    retrieve.mockResolvedValue(paused);
    update.mockResolvedValue(skipped);

    await expect(
      adapter.resumeCollection(asked({ skip_date: "2027-02-10" })),
    ).resolves.toEqual(RESTORED);
    expect(update.mock.calls[0]?.[1]).toEqual(
      sent({ behavior: "void", resumes_at: skipUntil }),
    );
    expect(update.mock.calls[0]?.[2]).toMatchObject({
      idempotencyKey: "rec:group:rev:2:pause:skip",
    });
  });

  it.each([
    ["nothing is paused", running, null, RUNNING],
    ["the skip is back", skipped, "2027-02-10", RESTORED],
  ])(
    "answers from the reading when %s",
    async (_, before, skipDate, answer) => {
      retrieve.mockResolvedValue(before);

      await expect(
        adapter.resumeCollection(asked({ skip_date: skipDate })),
      ).resolves.toEqual(answer);
      expect(update).not.toHaveBeenCalled();
    },
  );

  it("never clears while the draft of a paused date would go through", async () => {
    retrieve.mockResolvedValue({ ...paused, latest_invoice: draft });

    await expect(
      adapter.resumeCollection(asked({ paused_dates: ["2027-01-10"] })),
    ).resolves.toEqual(WAITS_FOR_DRAFT);
    expect(update).not.toHaveBeenCalled();
  });

  it("clears in time for the draft of a date outside the pause", async () => {
    retrieve.mockResolvedValue({ ...paused, latest_invoice: draft });
    update.mockResolvedValue({ ...running, latest_invoice: draft });

    await expect(
      adapter.resumeCollection(asked({ paused_dates: ["2026-12-10"] })),
    ).resolves.toEqual(RUNNING);
  });

  it("leaves a pause Core did not set", async () => {
    retrieve.mockResolvedValue(skipped);

    await expect(adapter.resumeCollection(request)).resolves.toMatchObject({
      result: "refused",
      errorCode: "collection_changed",
    });
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    ["no card is saved", null, "card_missing"],
    [
      "the card was taken off the customer",
      { ...card, customer: null },
      "card_missing",
    ],
    [
      "the card has expired",
      { ...card, card: { ...card.card, exp_month: 12, exp_year: 2026 } },
      "card_expired",
    ],
  ])("does not start again by itself when %s", async (_, method, errorCode) => {
    retrieve.mockResolvedValue({ ...paused, default_payment_method: method });

    await expect(
      adapter.resumeCollection(asked({ automatic: true })),
    ).resolves.toMatchObject({ result: "refused", errorCode });
    expect(update).not.toHaveBeenCalled();
  });

  it("starts again by itself with a card that is valid this month", async () => {
    retrieve.mockResolvedValue(paused);
    update.mockResolvedValue(running);

    await expect(
      adapter.resumeCollection(asked({ automatic: true })),
    ).resolves.toEqual(RUNNING);
    expect(retrieve.mock.calls[0]?.[1]).toEqual({
      expand: ["latest_invoice", "default_payment_method"],
    });
  });

  it("lets the donor resume a gift that has no card", async () => {
    retrieve.mockResolvedValue({ ...paused, default_payment_method: null });
    update.mockResolvedValue(running);

    await expect(adapter.resumeCollection(request)).resolves.toEqual(RUNNING);
  });
});

describe.each(["pauseCollection", "resumeCollection"] as const)(
  "%s",
  (name) => {
    const before = name === "pauseCollection" ? running : paused;

    it("does nothing while Core still waits for an invoice", async () => {
      retrieve.mockResolvedValue(before);

      await expect(adapter[name](asked({ hold: true }))).resolves.toEqual(
        AWAITED,
      );
      expect(update).not.toHaveBeenCalled();
    });

    it("does nothing when the subscription cannot be read", async () => {
      retrieve.mockRejectedValue(new Error("network"));

      await expect(adapter[name](request)).resolves.toEqual(UNREAD);
    });

    it("names a refused key (401): nothing was done when the reading was refused, unknown when the change was", async () => {
      retrieve.mockRejectedValueOnce(REFUSED_KEY);
      await expect(adapter[name](request)).resolves.toEqual(KEY_NOT_READ);
      expect(update).not.toHaveBeenCalled();

      retrieve.mockResolvedValue(before);
      update.mockRejectedValue(REFUSED_KEY);
      await expect(adapter[name](request)).resolves.toEqual({
        ...KEY_NOT_READ,
        result: "unknown",
      });
    });

    it("does nothing when the last invoice was not read", async () => {
      retrieve.mockResolvedValue({ ...before, latest_invoice: "in_Current" });

      await expect(adapter[name](request)).resolves.toEqual(UNREAD);
    });

    it("refuses a subscription that has ended", async () => {
      retrieve.mockResolvedValue({ ...before, status: "canceled" });

      await expect(adapter[name](request)).resolves.toEqual({
        result: "refused",
        errorCode: "subscription_inactive",
      });
    });

    it("works for a past-due gift", async () => {
      const after = name === "pauseCollection" ? paused : running;
      retrieve.mockResolvedValue({ ...before, status: "past_due" });
      update.mockResolvedValue({ ...after, status: "past_due" });

      await expect(adapter[name](request)).resolves.toMatchObject({
        result: "succeeded",
        status: "past_due",
      });
    });

    it("reports a lost answer as unknown", async () => {
      retrieve.mockResolvedValue(before);
      update.mockRejectedValue(new Error("timeout"));

      await expect(adapter[name](request)).resolves.toEqual(UNKNOWN);
    });
  },
);

test("a check reads the subscription and changes nothing", async () => {
  retrieve.mockResolvedValue(skipped);

  await expect(
    adapter.checkCollection({ ...request, params: { sub_id: "sub_1" } }),
  ).resolves.toEqual(RESTORED);
  expect(update).not.toHaveBeenCalled();
});

test("a check names a refused key", async () => {
  retrieve.mockRejectedValue(REFUSED_KEY);

  await expect(
    adapter.checkCollection({ ...request, params: { sub_id: "sub_1" } }),
  ).resolves.toEqual(KEY_NOT_READ);
});
