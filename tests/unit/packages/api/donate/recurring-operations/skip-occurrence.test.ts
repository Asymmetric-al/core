import { Stripe } from "../../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node.js";
import { beforeEach, expect, test, vi } from "vitest";

import {
  SKIP_HOLD_DAYS,
  SKIP_RESUME_DAYS,
  skipResumesAt,
} from "../../../../../../packages/api/src/donate/recurring-operations/skip-window";
import { createStripeRecurringAdapter } from "../../../../../../packages/api/src/donate/recurring-operations/stripe-adapter";

const DAY = 86_400;
const seconds = (instant: string) => Date.parse(instant) / 1000;
const renewal = seconds("2027-02-10T15:00:00Z");
const resumesAt = seconds("2027-02-24T15:00:00Z");

const pause = (behavior: string, until: number | null) => ({
  behavior,
  resumes_at: until,
});

const item = (id: string, end = renewal) => ({
  id,
  current_period_start: seconds("2027-01-10T15:00:00Z"),
  current_period_end: end,
});

const subscription = {
  id: "sub_1",
  livemode: false,
  status: "active",
  billing_cycle_anchor: seconds("2027-01-10T15:00:00Z"),
  pause_collection: null,
  latest_invoice: { id: "in_Current", status: "paid" },
  items: { has_more: false, data: [item("si_1"), item("si_2")] },
};

const paused = {
  ...subscription,
  pause_collection: pause("void", resumesAt),
};

const request = {
  account: "acct_A",
  timeoutMs: 5000,
  idempotencyKey: "rec:group:rev:2:skip",
  params: {
    sub_id: "sub_1",
    gift_date: "2027-02-10",
    giving_tz: "UTC",
    confirm_only: false,
  },
};

const connected: unknown = expect.objectContaining({
  stripeAccount: "acct_A",
  maxNetworkRetries: 0,
});

const retrieve = vi.fn();
const update = vi.fn();
const adapter = createStripeRecurringAdapter({ secretKey: "sk_test_dummy" });

beforeEach(() => {
  vi.restoreAllMocks();
  retrieve.mockReset().mockResolvedValue(subscription);
  update.mockReset().mockResolvedValue(paused);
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

test("resumes far enough after the skipped gift for Stripe to finalize its invoice, and well before the shortest month's next gift", () => {
  const draftFinalizedWithinDays = 3;
  const shortestMonthDays = 28;

  expect(SKIP_RESUME_DAYS).toBe(14);
  expect(SKIP_RESUME_DAYS).toBeGreaterThan(draftFinalizedWithinDays);
  expect(SKIP_RESUME_DAYS).toBeLessThan(shortestMonthDays);
  expect(skipResumesAt(renewal)).toBe(resumesAt);
});

test("waits for this month's invoice longer than Stripe keeps it a draft, and no longer than one time zone's day", () => {
  const draftFinalizedWithinDays = 3;
  const dateLineDays = 1;

  expect(SKIP_HOLD_DAYS).toBe(draftFinalizedWithinDays + dateLineDays);
});

test("reads the subscription first, then pauses collection for the named renewal only", async () => {
  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "succeeded",
    providerObjectId: "sub_1",
    status: "active",
    pauseCollection: { behavior: "void", resumesAt },
  });
  expect(retrieve).toHaveBeenCalledExactlyOnceWith(
    "sub_1",
    { expand: ["latest_invoice"] },
    connected,
  );
  expect(update).toHaveBeenCalledExactlyOnceWith(
    "sub_1",
    {
      pause_collection: { behavior: "void", resumes_at: resumesAt },
      proration_behavior: "none",
    },
    expect.objectContaining({
      stripeAccount: "acct_A",
      idempotencyKey: "rec:group:rev:2:skip",
    }),
  );
  expect(retrieve.mock.invocationCallOrder[0]).toBeLessThan(
    update.mock.invocationCallOrder[0] ?? 0,
  );
});

test("compares the renewal with the gift date in the gift's own time zone", async () => {
  const early = seconds("2027-02-10T02:00:00Z");

  const sub = {
    ...subscription,
    items: { has_more: false, data: [item("si_1", early)] },
  };

  retrieve.mockResolvedValue(sub);
  update.mockResolvedValue({
    ...sub,
    pause_collection: pause("void", skipResumesAt(early)),
  });

  await expect(
    adapter.skipOccurrence({
      ...request,
      params: { ...request.params, giving_tz: "America/New_York" },
    }),
  ).resolves.toEqual({ result: "refused", errorCode: "renewal_date_changed" });
  await expect(
    adapter.skipOccurrence({
      ...request,
      params: {
        ...request.params,
        giving_tz: "America/New_York",
        gift_date: "2027-02-09",
      },
    }),
  ).resolves.toMatchObject({ result: "succeeded" });
});

test.each([
  [
    "a renewal on another date",
    { items: { has_more: false, data: [item("si_1", renewal + DAY)] } },
    "renewal_date_changed",
  ],
  [
    "a renewal that already happened",
    {
      items: {
        has_more: false,
        data: [
          {
            id: "si_1",
            current_period_start: renewal,
            current_period_end: renewal + 28 * DAY,
          },
        ],
      },
    },
    "renewal_date_changed",
  ],
  ["a stopped subscription", { status: "canceled" }, "subscription_inactive"],
  [
    "an incomplete subscription",
    { status: "incomplete" },
    "subscription_inactive",
  ],
  [
    "a pause without an end",
    { pause_collection: pause("void", null) },
    "collection_paused",
  ],
  [
    "a pause past the renewal",
    { pause_collection: pause("void", renewal + DAY) },
    "collection_paused",
  ],
  [
    "a pause of another kind",
    { pause_collection: pause("keep_as_draft", renewal - DAY) },
    "collection_paused",
  ],
])("refuses %s and changes nothing", async (_name, change, errorCode) => {
  retrieve.mockResolvedValue({ ...subscription, ...change });

  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "refused",
    errorCode,
  });
  expect(update).not.toHaveBeenCalled();
});

test("replaces an earlier skip's pause that ends before this renewal", async () => {
  retrieve.mockResolvedValue({
    ...subscription,
    pause_collection: pause("void", renewal - DAY),
  });

  await expect(adapter.skipOccurrence(request)).resolves.toMatchObject({
    result: "succeeded",
  });
  expect(update).toHaveBeenCalledOnce();
});

test("lets a past-due subscription skip its next renewal", async () => {
  retrieve.mockResolvedValue({ ...subscription, status: "past_due" });
  update.mockResolvedValue({ ...paused, status: "past_due" });

  await expect(adapter.skipOccurrence(request)).resolves.toMatchObject({
    result: "succeeded",
    status: "past_due",
  });
});

test("changes nothing while the latest invoice is a draft that the pause would void", async () => {
  retrieve.mockResolvedValue({
    ...subscription,
    latest_invoice: { id: "in_Current", status: "draft" },
  });

  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "not_performed",
    errorCode: "invoice_draft",
  });
  expect(update).not.toHaveBeenCalled();
});

test.each([
  ["was not read in full", "in_Current"],
  ["is missing", null],
])(
  "changes nothing when the latest invoice %s",
  async (_name, latest_invoice) => {
    retrieve.mockResolvedValue({ ...subscription, latest_invoice });

    await expect(adapter.skipOccurrence(request)).resolves.toEqual({
      result: "not_performed",
      errorCode: "subscription_unread",
    });
    expect(update).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "still reads back a set skip while its own invoice is a draft (date come: %s)",
  async (confirm_only) => {
    retrieve.mockResolvedValue({
      ...paused,
      latest_invoice: { id: "in_Skipped", status: "draft" },
    });

    await expect(
      adapter.skipOccurrence({
        ...request,
        params: { ...request.params, confirm_only },
      }),
    ).resolves.toMatchObject({ result: "succeeded" });
    expect(update).not.toHaveBeenCalled();
  },
);

test("answers a repeat of the same skip from the pause already set", async () => {
  retrieve.mockResolvedValue(paused);

  await expect(adapter.skipOccurrence(request)).resolves.toMatchObject({
    result: "succeeded",
  });
  expect(update).not.toHaveBeenCalled();
});

test.each([
  [
    "set",
    {
      ...paused,
      items: {
        has_more: false,
        data: [
          {
            id: "si_1",
            current_period_start: renewal,
            current_period_end: renewal + 28 * DAY,
          },
        ],
      },
    },
    {
      result: "succeeded",
      providerObjectId: "sub_1",
      status: "active",
      pauseCollection: { behavior: "void", resumesAt },
    },
  ],
  ["missing", subscription, { result: "refused", errorCode: "skip_not_set" }],
])(
  "only reads back a skip whose date has come (pause %s)",
  async (_name, sub, answer) => {
    retrieve.mockResolvedValue(sub);

    await expect(
      adapter.skipOccurrence({
        ...request,
        params: { ...request.params, confirm_only: true },
      }),
    ).resolves.toEqual(answer);
    expect(update).not.toHaveBeenCalled();
  },
);

test.each([
  ["another subscription", { ...paused, id: "sub_2" }],
  ["no pause", subscription],
  [
    "another kind of pause",
    { ...paused, pause_collection: pause("mark_uncollectible", resumesAt) },
  ],
  [
    "another end",
    { ...paused, pause_collection: pause("void", resumesAt - 1) },
  ],
  [
    "a moved billing date",
    { ...paused, billing_cycle_anchor: subscription.billing_cycle_anchor + 1 },
  ],
  ["another status", { ...paused, status: "past_due" }],
  ["live mode", { ...paused, livemode: true }],
])("does not confirm an answer with %s", async (_name, answer) => {
  update.mockResolvedValue(answer);

  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
});

test.each([
  ["cannot be read", () => Promise.reject(new Error("offline"))],
  [
    "is another subscription",
    () => Promise.resolve({ ...subscription, id: "sub_2" }),
  ],
  [
    "has no items",
    () =>
      Promise.resolve({
        ...subscription,
        items: { has_more: false, data: [] },
      }),
  ],
  [
    "renews its items on different days",
    () =>
      Promise.resolve({
        ...subscription,
        items: {
          has_more: false,
          data: [item("si_1"), item("si_2", renewal + DAY)],
        },
      }),
  ],
])("says nothing was done when the subscription %s", async (_name, read) => {
  retrieve.mockImplementation(read);

  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "not_performed",
    errorCode: "subscription_unread",
  });
  expect(update).not.toHaveBeenCalled();
});

test("sends nothing when the reading used up the lease", async () => {
  let left = 5000;
  retrieve.mockImplementation(async () => {
    left = 0;

    return subscription;
  });

  await expect(
    adapter.skipOccurrence({ ...request, remainingMs: () => left }),
  ).resolves.toEqual({
    result: "not_performed",
    errorCode: "lease_budget_spent",
  });
  expect(update).not.toHaveBeenCalled();
});

test("names a refused key (401), and still says nothing was done when the reading was refused, or unknown when the pause was", async () => {
  const refusal = Stripe.errors.StripeError.generate({
    type: "invalid_request_error",
    message: "private provider data",
    statusCode: 401,
  });

  retrieve.mockRejectedValueOnce(refusal);
  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "not_performed",
    errorCode: "stripe_authentication",
  });
  expect(update).not.toHaveBeenCalled();

  update.mockRejectedValueOnce(refusal);
  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "unknown",
    errorCode: "stripe_authentication",
  });
});

test("keeps a lost answer unknown", async () => {
  update.mockRejectedValue(new Error("private provider data"));

  await expect(adapter.skipOccurrence(request)).resolves.toEqual({
    result: "unknown",
    errorCode: "stripe_unconfirmed",
  });
});
