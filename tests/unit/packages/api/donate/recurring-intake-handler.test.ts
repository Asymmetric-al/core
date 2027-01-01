import type { JsonObject } from "@asym/database/types";
import { entryAt } from "../../../../../packages/api/tests/fixtures/defined";
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";

import { createRecurringIntakeHandler } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringRpc } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";
import { digestGiftInputs } from "../../../../../apps/donor/app/(public)/(solid)/checkout/checkout-gift-key";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("never resumes a one-time confirmation for otherwise identical monthly terms", async () => {
  const once = {
    lines: [{ fundId: randomUUID(), amountCents: 2500 }],
    coverFees: false,
    isAnonymous: false,
    surface: "website",
    mode: "guest" as const,
    contact: { email: "donor@example.test" },
    sourceSiteId: null,
  };

  const monthly = { ...once, monthly: true };

  const monthlyDigest = await digestGiftInputs(monthly);
  const onceDigest = await digestGiftInputs(once);

  expect(monthlyDigest).not.toBe(onceDigest);
});

function testCheckout() {
  const actor = {
    user_id: randomUUID(),
    email: "verified@example.test",
    email_confirmed: true,
  };

  const body = {
    key: randomUUID(),
    surface: "website",
    mode: "guest",
    cadence: "monthly",
    anchorDate: "2027-01-31",
    lines: [
      { fundId: randomUUID(), amountCents: 6000 },
      { missionaryId: randomUUID(), amountCents: 4000 },
    ],
    paymentMethod: "card",
    isAnonymous: false,
    coverFees: true,
    contact: { email: "guest@example.test" },
    challengeToken: "test",
  };

  const first = {
    outcome: "created",
    group_id: randomUUID(),
    cohort_id: randomUUID(),
    op_id: randomUUID(),
    amount_cents: 10_330,
    currency: "usd",
    giving_tz: "UTC",
    anchor_date: "2027-01-31",
    provider_account_id: "acct_monthly",
    sub_id: null,
    latest_invoice_id: null,
    status: "pending",
  };

  const linked = {
    ...first,
    outcome: "replayed",
    sub_id: "sub_monthly",
    latest_invoice_id: "in_monthly",
  };

  const sendOperation = vi.fn(
    async (_op: string): Promise<{ outcome: string; op_id: string } | null> =>
      null,
  );

  const retrieveInvoiceClientSecret = vi.fn(async () => "confirmation");
  const verifyChallenge = vi.fn(async () => ({ ok: true as const }));

  const rpc = vi
    .fn<RecurringRpc>()
    .mockResolvedValueOnce({ data: { admitted: true }, error: null })
    .mockResolvedValueOnce({ data: first, error: null })
    .mockResolvedValue({ data: linked, error: null });

  const post = createRecurringIntakeHandler({
    enabled: () => true,
    challengeSecret: () => "test",
    verifyChallenge,
    rpc: () => rpc,
    resolveActor: async () => actor,
    dispatch: { sendOperation },
    invoices: { retrieveInvoiceClientSecret },
  });

  const submit = (
    changes: JsonObject = {},
    host = "give.example.org",
    websiteRoute = false,
    facts: Record<string, string> = {},
  ) =>
    post(
      new Request(
        `https://${host}/api/donate${websiteRoute ? "?cadence=monthly" : "/recurring"}`,
        {
          method: "POST",
          headers: { host, "x-forwarded-for": "198.51.100.4", ...facts },
          body: JSON.stringify(
            websiteRoute
              ? { monthlyGift: { ...body, ...changes } }
              : { ...body, ...changes },
          ),
        },
      ),
    );

  return {
    submit,
    rpc,
    body,
    actor,
    first,
    linked,
    sendOperation,
    retrieveInvoiceClientSecret,
    verifyChallenge,
  };
}

test("quotes the fee once for two lines and retrieves only the linked invoice on its connected account", async () => {
  const t = testCheckout();
  const response = await t.submit({ actor: t.actor });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    intakeId: t.first.group_id,
    amountCents: 10_330,
    connectedAccountId: "acct_monthly",
    clientSecret: "confirmation",
    anchorDate: "2027-01-31",
  });
  expect(t.rpc.mock.calls[0]?.[0]).toBe("take_intake_attempt");
  expect(t.rpc.mock.calls[1]).toMatchObject([
    "begin_recurring_gift",
    {
      p_actor: null,
      p_fee: 330,
      p_cadence: "monthly",
      p_key: t.body.key,
      p_contact: { anchor_date: t.body.anchorDate },
    },
  ]);
  expect(t.rpc.mock.calls[2]).toEqual(t.rpc.mock.calls[1]);
  expect(t.sendOperation).toHaveBeenCalledExactlyOnceWith(t.first.op_id);
  expect(t.retrieveInvoiceClientSecret).toHaveBeenCalledExactlyOnceWith({
    account: "acct_monthly",
    invoiceId: "in_monthly",
    timeoutMs: 5000,
  });
});

test("anchors signed-in intake and throttling to the same worker and verified session", async () => {
  const t = testCheckout();
  const lines = [...t.body.lines].reverse();

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account", lines },
    "give.asymmetric.al",
  );

  expect(response.status).toBe(200);
  const anchor = entryAt(lines, 0).missionaryId;
  expect(t.rpc.mock.calls[0]).toMatchObject([
    "signed_in_gift_for_worker",
    { p_missionary_id: anchor, p_step: "limit", p_request: { actor: t.actor } },
  ]);
  expect(t.rpc.mock.calls[1]).toMatchObject([
    "signed_in_recurring_gift_for_worker",
    {
      p_missionary_id: anchor,
      p_req: {
        actor: t.actor,
        contact: { email: t.actor.email, anchor_date: t.body.anchorDate },
      },
    },
  ]);
});

const NO_DONOR_ACCOUNT = {
  data: null,
  error: { code: "42501", message: "donor_assignment_required" },
};

const WEBSITE = "give.example.org";

const SITE = randomUUID();

test.each(["fund", "worker"])(
  "refuses a signed-in monthly %s gift without a linked account before payment and names the website for a guest gift",
  async (destination) => {
    const t = testCheckout();
    t.rpc
      .mockReset()
      .mockResolvedValueOnce({ data: { admitted: true }, error: null })
      .mockResolvedValueOnce(NO_DONOR_ACCOUNT)
      .mockResolvedValueOnce({ data: { way_back_host: WEBSITE }, error: null });

    const lines = [entryAt(t.body.lines, destination === "fund" ? 0 : 1)];

    const response = await t.submit(
      {
        mode: "signed_in",
        surface: "donor_account",
        lines,
        sourceSiteId: SITE,
      },
      "give.asymmetric.al",
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "monthly_account_required",
      guestGivingHost: WEBSITE,
    });
    expect(t.rpc.mock.calls.map(([name]) => name)).toEqual([
      `signed_in_gift_for_${destination}`,
      `signed_in_recurring_gift_for_${destination}`,
      `signed_in_gift_for_${destination}`,
    ]);
    expect(t.rpc.mock.calls[2]?.[1]).toMatchObject({
      ...(destination === "fund"
        ? { p_fund_id: entryAt(lines, 0).fundId }
        : { p_missionary_id: entryAt(lines, 0).missionaryId }),
      p_step: "guest_way",
      p_request: { source_site: SITE },
    });
    expect(t.sendOperation).not.toHaveBeenCalled();
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test("answers a monthly gift whose donor account has ended as the one-time gift does, with the website for a guest gift", async () => {
  const t = testCheckout();
  t.rpc
    .mockReset()
    .mockResolvedValueOnce(NO_DONOR_ACCOUNT)
    .mockResolvedValueOnce({ data: { way_back_host: WEBSITE }, error: null });

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "give.asymmetric.al",
  );

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({
    error: "no_donor_account",
    guestGivingHost: WEBSITE,
  });
  expect(
    t.rpc.mock.calls.map(([, args]) => "p_step" in args && args.p_step),
  ).toEqual(["limit", "guest_way"]);
  expect(t.sendOperation).not.toHaveBeenCalled();
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test.each([
  [
    "has no website",
    async () => ({ data: { way_back_host: null }, error: null }),
  ],
  [
    "refuses the question",
    async () => ({
      data: null,
      error: { code: "55000", message: "organization_inactive" },
    }),
  ],
  [
    "does not answer",
    async () => {
      throw new Error("connection lost");
    },
  ],
])(
  "keeps the refusal of an ended donor account when the organization %s",
  async (_case, guestWay: RecurringRpc) => {
    for (const before of [[], [{ data: { admitted: true }, error: null }]]) {
      const t = testCheckout();
      t.rpc.mockReset();

      for (const answer of [...before, NO_DONOR_ACCOUNT]) {
        t.rpc.mockResolvedValueOnce(answer);
      }

      t.rpc.mockImplementationOnce(guestWay);

      const response = await t.submit(
        { mode: "signed_in", surface: "donor_account" },
        "give.asymmetric.al",
      );

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        error:
          before.length === 0 ? "no_donor_account" : "monthly_account_required",
        guestGivingHost: null,
      });
      expect(t.sendOperation).not.toHaveBeenCalled();
    }
  },
);

test.each(["limit", "begin"])(
  "offers no guest gift for a restart refused at the %s step",
  async (at) => {
    const t = testCheckout();
    t.rpc.mockReset();

    if (at === "begin") {
      t.rpc.mockResolvedValueOnce({ data: { admitted: true }, error: null });
    }

    t.rpc.mockResolvedValueOnce(NO_DONOR_ACCOUNT);

    const response = await t.submit(
      {
        mode: "signed_in",
        surface: "donor_account",
        restart: { groupId: randomUUID(), known: [] },
      },
      "give.asymmetric.al",
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "monthly_account_required",
    });
    expect(t.rpc).toHaveBeenCalledTimes(at === "begin" ? 2 : 1);
    expect(t.sendOperation).not.toHaveBeenCalled();
  },
);

test("does not treat an unrelated monthly intake error as a missing donor account", async () => {
  const t = testCheckout();
  t.rpc
    .mockReset()
    .mockResolvedValueOnce({ data: { admitted: true }, error: null })
    .mockResolvedValueOnce({
      data: null,
      error: { code: "42501", message: "host_not_admitted" },
    });

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "give.asymmetric.al",
  );

  expect(response.status).toBe(503);
  await expect(response.json()).resolves.toEqual({
    error: "giving_unavailable",
  });
  expect(t.sendOperation).not.toHaveBeenCalled();
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test("keeps a payment unconfirmed if the account check fails after dispatch", async () => {
  const t = testCheckout();
  t.rpc.mockResolvedValue({
    data: null,
    error: { code: "42501", message: "donor_assignment_required" },
  });

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "give.asymmetric.al",
  );

  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({
    error: "payment_unconfirmed",
  });
  expect(t.sendOperation).toHaveBeenCalledExactlyOnceWith(t.first.op_id);
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test("returns the database's new UTC date for review without sending the stale checkout", async () => {
  const t = testCheckout();
  t.rpc
    .mockReset()
    .mockResolvedValueOnce({ data: { admitted: true }, error: null })
    .mockResolvedValueOnce({
      data: null,
      error: {
        code: "22023",
        message: "schedule_changed",
        details: "2027-02-01",
      },
    });

  const response = await t.submit({}, "give.example.org", true);
  expect(response.status).toBe(409);
  await expect(response.json()).resolves.toEqual({
    error: "schedule_changed",
    anchorDate: "2027-02-01",
  });
  expect(t.sendOperation).not.toHaveBeenCalled();
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test.each([true, false])(
  "withholds confirmation for a conflicting schedule (changed before dispatch %s)",
  async (before) => {
    const t = testCheckout();
    const anchor_date = "2027-02-01";
    t.rpc
      .mockReset()
      .mockResolvedValueOnce({ data: { admitted: true }, error: null })
      .mockResolvedValueOnce({
        data: before ? { ...t.first, anchor_date } : t.first,
        error: null,
      })
      .mockResolvedValue({ data: { ...t.linked, anchor_date }, error: null });

    const response = await t.submit();
    await expect(response.json()).resolves.toEqual({
      error: "payment_unconfirmed",
    });
    expect(t.sendOperation).toHaveBeenCalledTimes(before ? 0 : 1);
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test("replays the exact stored date after midnight without sending a second subscription", async (context) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  context.onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(new Date("2027-02-01T00:05:00Z"));
  const t = testCheckout();
  t.rpc
    .mockReset()
    .mockResolvedValueOnce({ data: { admitted: true }, error: null })
    .mockResolvedValue({ data: t.linked, error: null });
  const response = await t.submit();
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toMatchObject({
    anchorDate: t.body.anchorDate,
  });
  expect(t.sendOperation).not.toHaveBeenCalled();
});

test("closes a definitively refused gift on the first response and its replay without dispatching twice", async () => {
  const t = testCheckout();
  t.sendOperation.mockResolvedValueOnce({
    outcome: "refused",
    op_id: t.first.op_id,
  });
  const closed = { ...t.first, outcome: "replayed", status: "not_started" };
  t.rpc.mockResolvedValue({ data: closed, error: null });

  const first = await t.submit();
  expect(first.status).toBe(409);
  await expect(first.json()).resolves.toEqual({ error: "gift_closed" });
  t.rpc.mockResolvedValueOnce({ data: { admitted: true }, error: null });
  const replay = await t.submit();
  expect(replay.status).toBe(409);
  await expect(replay.json()).resolves.toEqual({ error: "gift_closed" });
  expect(t.sendOperation).toHaveBeenCalledExactlyOnceWith(t.first.op_id);
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test.each(["pending", "different operation", "different cohort", "paid"])(
  "checks the persisted gift after a refused send (%s)",
  async (state) => {
    const t = testCheckout();
    t.sendOperation.mockResolvedValueOnce({
      outcome: "refused",
      op_id: t.first.op_id,
    });
    t.rpc.mockResolvedValue({
      data: {
        ...t.first,
        outcome: "replayed",
        status: state === "pending" ? "pending" : "not_started",
        op_id: state === "different operation" ? randomUUID() : t.first.op_id,
        cohort_id:
          state === "different cohort" ? randomUUID() : t.first.cohort_id,
        first_invoice_paid: state === "paid",
      },
      error: null,
    });

    const response = await t.submit();
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error:
        state === "paid" ? "gift_already_completed" : "payment_unconfirmed",
    });
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test.each([
  ["stop_pending", false, "payment_unconfirmed"],
  ["cancelled", false, "payment_unconfirmed"],
  ["past_due", false, "payment_unconfirmed"],
  ["active", false, "payment_unconfirmed"],
  ["not_started", false, "gift_closed"],
  ["stop_pending", true, "gift_already_completed"],
  ["active", true, "gift_already_completed"],
] as const)(
  "reports %s with first invoice paid %s as %s on replay",
  async (status, paid, expected) => {
    const t = testCheckout();
    t.rpc
      .mockReset()
      .mockResolvedValueOnce({ data: { admitted: true }, error: null })
      .mockResolvedValue({
        data: { ...t.linked, status, first_invoice_paid: paid },
        error: null,
      });

    const reply = await t.submit();
    expect(reply.status).toBe(409);
    await expect(reply.json()).resolves.toEqual({ error: expected });
    expect(t.sendOperation).not.toHaveBeenCalled();
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test.each([true, false])(
  "checks the payment and checkout identity after dispatch (same gift %s)",
  async (sameGift) => {
    const t = testCheckout();
    t.rpc.mockResolvedValue({
      data: {
        ...t.linked,
        group_id: sameGift ? t.first.group_id : randomUUID(),
        first_invoice_paid: true,
        status: "active",
      },
      error: null,
    });

    const reply = await t.submit();
    await expect(reply.json()).resolves.toEqual({
      error: sameGift ? "gift_already_completed" : "payment_unconfirmed",
    });
    expect(t.sendOperation).toHaveBeenCalledOnce();
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test("withholds confirmation after an uncertain send", async () => {
  const t = testCheckout();
  t.sendOperation.mockRejectedValueOnce(new Error("timeout"));
  expect((await t.submit()).status).toBe(409);
  expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
});

test("stops before intake on a refused attempt", async () => {
  const t = testCheckout();
  t.rpc.mockReset().mockResolvedValueOnce({
    data: { admitted: false, bucket: "address", retry_after_seconds: 60 },
    error: null,
  });
  expect((await t.submit()).status).toBe(429);
  expect(t.rpc).toHaveBeenCalledOnce();
  expect(t.sendOperation).not.toHaveBeenCalled();
});

test.each([
  { cadence: "weekly" },
  { lines: [] },
  { lines: [{ amountCents: 2500 }] },
  {
    lines: [
      { fundId: randomUUID(), missionaryId: randomUUID(), amountCents: 2500 },
    ],
  },
  {
    lines: Array.from({ length: 21 }, () => ({
      fundId: randomUUID(),
      amountCents: 2500,
    })),
    coverFees: false,
  },
  {
    lines: Array.from({ length: 20 }, () => ({
      fundId: randomUUID(),
      amountCents: 2500,
    })),
    coverFees: true,
  },
  { anchorDate: undefined },
  { anchorDate: "2027-02-29" },
  { anchorDate: "2027-01-31T00:00:00Z" },
  { paymentMethod: "ach" },
  { challengeToken: "" },
  { mode: "signed_in" },
  { contact: { email: `${"f".repeat(32)}@Donor-Login.invalid` } },
])("refuses incompatible or unverified terms %j", async (changes) => {
  const t = testCheckout();
  expect((await t.submit(changes)).status).toBe(400);
  expect(t.rpc).not.toHaveBeenCalled();
});

test("keeps a monthly website request separate from the one-time body", async () => {
  const t = testCheckout();

  expect((await t.submit({}, "give.example.org", true)).status).toBe(200);
  expect(t.rpc.mock.calls[1]?.[0]).toBe("begin_recurring_gift");
});

test("carries the stopped gift with the new one, and never for a guest", async () => {
  const t = testCheckout();
  const restart = { groupId: randomUUID(), known: [randomUUID()] };

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account", restart },
    "give.asymmetric.al",
  );

  expect(response.status).toBe(200);
  expect(t.rpc.mock.calls[1]).toMatchObject([
    "signed_in_recurring_gift_for_fund",
    {
      p_req: {
        contact: {
          restart: { group_id: restart.groupId, known: restart.known },
        },
      },
    },
  ]);

  const guest = testCheckout();
  const refused = await guest.submit({ restart });

  expect(refused.status).toBe(400);
  expect(guest.rpc).not.toHaveBeenCalled();
});

test("names no stopped gift for an ordinary monthly gift", async () => {
  const t = testCheckout();
  await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "give.asymmetric.al",
  );

  expect(JSON.stringify(t.rpc.mock.calls)).not.toContain("restart");
});

test.each([
  { code: "P0002", message: "restart_unavailable", status: 404 },
  { code: "55000", message: "restart_not_ready", status: 409 },
  { code: "55000", message: "restart_exists", status: 409 },
])(
  "answers $message without sending anything to the provider",
  async ({ code, message, status }) => {
    const t = testCheckout();
    t.rpc
      .mockReset()
      .mockResolvedValueOnce({ data: { admitted: true }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code, message } });

    const response = await t.submit(
      {
        mode: "signed_in",
        surface: "donor_account",
        restart: { groupId: randomUUID(), known: [] },
      },
      "give.asymmetric.al",
    );

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ error: message });
    expect(t.sendOperation).not.toHaveBeenCalled();
    expect(t.retrieveInvoiceClientSecret).not.toHaveBeenCalled();
  },
);

test("a monthly gift on an organization's own donor address names that organization in every call", async () => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  const here = randomUUID();
  const t = testCheckout();

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "hope.donor.asymmetric.al",
    true,
    { "x-asym-account-tenant": here },
  );

  expect(response.status).toBe(200);
  expect(t.rpc).toHaveBeenCalledTimes(3);
  expect(t.rpc.mock.calls[0]?.[1]).toMatchObject({
    p_step: "limit",
    p_request: { account_organization: here },
  });

  for (const call of t.rpc.mock.calls.slice(1)) {
    expect(call[1]).toMatchObject({ p_req: { account_organization: here } });
  }
});

test.each([
  {
    code: "22023",
    message: "target_not_found",
    shared: { calls: 1, status: 503, body: { error: "giving_unavailable" } },
  },
  {
    code: "42501",
    message: "donor_assignment_required",
    shared: {
      calls: 2,
      status: 403,
      body: { error: "no_donor_account", guestGivingHost: WEBSITE },
    },
  },
])(
  "a monthly gift that the limit refuses with $code $message asks for an account on an organization's own address and answers as before on the shared one",
  async ({ code, message, shared }) => {
    const facts = { "x-asym-account-tenant": randomUUID() };
    const signedIn = { mode: "signed_in", surface: "donor_account" };

    const answer = async (host: string, headers = {}) => {
      const t = testCheckout();
      t.rpc
        .mockReset()
        .mockResolvedValueOnce({
          data: null,
          error: { code, message },
        })
        .mockResolvedValue({
          data: { way_back_host: "give.example.org" },
          error: null,
        });
      const response = await t.submit(signedIn, host, true, headers);
      const body: unknown = await response.json();

      const localAccountMissing =
        host === "hope.donor.asymmetric.al" &&
        message === "donor_assignment_required";

      expect(t.rpc.mock.calls.slice(1)).toMatchObject(
        message === "donor_assignment_required"
          ? [
              [
                "signed_in_gift_for_fund",
                {
                  p_step: "guest_way",
                  p_request: localAccountMissing
                    ? { account_organization: facts["x-asym-account-tenant"] }
                    : { source_site: null },
                },
              ],
            ]
          : [],
      );
      expect(t.sendOperation).not.toHaveBeenCalled();

      return { calls: t.rpc.mock.calls.length, status: response.status, body };
    };

    await expect(answer("donor.asymmetric.al", facts)).resolves.toEqual(shared);
    vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
    await expect(answer("donor.asymmetric.al")).resolves.toEqual(shared);
    await expect(answer("hope.donor.asymmetric.al", facts)).resolves.toEqual({
      calls: message === "donor_assignment_required" ? 2 : 1,
      status: 403,
      body:
        message === "donor_assignment_required"
          ? { error: "no_donor_account", guestGivingHost: "give.example.org" }
          : { error: "monthly_account_required" },
    });
  },
);

test("a monthly gift refused after the limit on an organization's own address asks for an account and looks for no guest way", async () => {
  vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");
  const t = testCheckout();
  t.rpc
    .mockReset()
    .mockResolvedValueOnce({ data: { admitted: true }, error: null })
    .mockResolvedValueOnce(NO_DONOR_ACCOUNT);

  const response = await t.submit(
    { mode: "signed_in", surface: "donor_account" },
    "hope.donor.asymmetric.al",
    true,
    { "x-asym-account-tenant": randomUUID() },
  );

  expect(response.status).toBe(403);
  await expect(response.json()).resolves.toEqual({
    error: "monthly_account_required",
  });
  expect(t.rpc).toHaveBeenCalledTimes(2);
  expect(t.sendOperation).not.toHaveBeenCalled();
});
