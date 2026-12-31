import { expect, it } from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import {
  accountId,
  answerOf,
  component,
  DAY,
  listed,
  nextOf,
  nowSeconds,
  payout,
  record,
  start,
} from "../issue-1080/settlement-kit";
import type { Provider } from "../issue-1080/settlement-kit";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { payoutReturn } from "./payout-return-fixtures";
import type { PayoutReturnFixtures } from "./payout-return-fixtures";
import { debitOf, providerOf } from "./payout-story";

type PriorReading =
  | "charge"
  | "fee-bearing return"
  | "return with offsetting fees"
  | "fee-bearing return named by a failed payout";

function earlierReturn(reading: PriorReading, id: string, created: number) {
  if (reading === "return with offsetting fees") {
    return {
      ...payoutReturn("po_earlier"),
      id,
      created,
      fee_parts: [
        { amount: 59, currency: "usd", type: "stripe_fee" },
        { amount: -59, currency: "usd", type: "stripe_fee" },
      ],
    };
  }

  return { ...payoutReturn("po_earlier", 59), id, created };
}

export function registerHistoricalReturnTests({
  chargedReturn,
  db,
  detail,
  expectHeld,
  expectReleased,
  keep,
  readCosts,
  tenants,
}: PayoutReturnFixtures) {
  async function finishHistoricalPass(
    id: string,
    ticket: unknown,
    page: Awaited<ReturnType<typeof record>>,
    provider: Provider,
  ) {
    const { A } = tenants();
    let answer = page;

    while (answer.next !== null) {
      expect(answer.outcome).toBe("kept");
      const next = nextOf(answer);
      const debit = provider.payouts.find((p) => p.id === next.payout);
      const body = answerOf(A.account, next, provider);

      answer = await record(
        db,
        id,
        ticket,
        debit && isRecord(answer.next) && "debit_id" in answer.next
          ? { ...body, debit: { item: debitOf(debit), request_id: null } }
          : body,
      );
    }

    expect(answer.outcome).toBe("kept");
  }

  async function recordConflict(
    last: string,
    member: "charge" | "return",
    prior: PriorReading = "charge",
  ) {
    const { A } = tenants();
    const created = nowSeconds() - 4 * DAY;
    const charge = { ...(await chargedReturn()), created };
    const paid = payout({ amount: 941, created });

    const movement = {
      ...payoutReturn("po_earlier", member === "return" ? 0 : 59),
      id: charge.id,
      created,
    };

    const provider = {
      components: [],
      payouts: [paid],
      members: { [paid.id]: [member === "return" ? movement : charge] },
    };

    if (prior === "fee-bearing return named by a failed payout") {
      const failed = payout({
        id: "po_earlier",
        amount: 941,
        status: "failed",
        created: created - 60,
        failure_balance_transaction: movement.id,
      });

      provider.payouts.push(failed);
      provider.members[failed.id] = [component({ amount: 941, fee: 0 })];
    }

    const id = await accountId(db, A.account);
    const initial = await start(db, id);

    const first =
      prior === "charge" ? charge : earlierReturn(prior, charge.id, created);

    const items =
      last === "charge"
        ? [movement, debitOf(paid), charge]
        : [first, debitOf(paid), movement];

    let answer = initial;

    for (const [index, item] of items.entries()) {
      answer = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(answer), [item], index < items.length - 1),
      );
    }

    await finishHistoricalPass(id, initial.ticket, answer, provider);

    return { charge, id, movement, paid, provider };
  }

  async function conflictingHistory(last: string) {
    const story = await recordConflict(last, "charge");

    await expectHeld(story.paid.id, story.charge.id);

    return story;
  }

  async function confirmFeeFreeReturn(prior: PriorReading) {
    const { A } = tenants();

    const { id, movement, paid, provider } = await recordConflict(
      "return",
      "return",
      prior,
    );

    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        funds: [],
        other: [{ class: null, count: 1, amount_minor: 941 }],
        transactions: [{ reason: "identity_differs", parts: [] }],
      },
      cost_evidence: { total_minor: null, unclassified: 1 },
    });
    await expect(readCosts([movement.id])).resolves.toMatchObject([
      { state: "transfer_conflict", cost_minor: null },
    ]);

    const retry = await start(db, id);

    expect(retry.next).toMatchObject({ return_id: movement.id });

    const answer = await record(db, id, retry.ticket, {
      ...listed(A.account, nextOf(retry), []),
      return_check: { item: movement, request_id: "req_confirm_return" },
    });

    await finishHistoricalPass(id, retry.ticket, answer, provider);
    await expect(readCosts([movement.id])).resolves.toMatchObject([
      { state: "transfer", cost_minor: null },
    ]);
    await expect(detail(paid.id)).resolves.toMatchObject({
      payout: { state: "exact", transaction_count: 1, difference_minor: 0 },
      composition: {
        other: [{ class: "payout_reversal", count: 1, amount_minor: 941 }],
      },
      cost_evidence: { cost_count: 0, total_minor: 0, unclassified: 0 },
    });
  }

  it.each([
    "charge",
    "fee-bearing return",
    "return with offsetting fees",
    "fee-bearing return named by a failed payout",
  ] as const)(
    "withholds even a zero cost until a fee-free return previously read as a %s is confirmed",
    confirmFeeFreeReturn,
  );

  it("keeps a second return on hold when a lookup rejects the only balance page", async () => {
    const { A } = tenants();
    const { charge, id, provider } = await conflictingHistory("return");
    const created = nowSeconds() - DAY;
    const prior = { ...payoutReturn("po_recent", 59), created };
    const revision = { ...payoutReturn("po_recent"), id: prior.id, created };
    const first = await start(db, id);

    const saved = await record(
      db,
      id,
      first.ticket,
      listed(A.account, nextOf(first), [prior]),
    );

    await finishHistoricalPass(id, first.ticket, saved, provider);
    const retry = await start(db, id);

    expect(retry.next).toMatchObject({ return_id: charge.id });

    const answer = await record(db, id, retry.ticket, {
      ...listed(A.account, nextOf(retry), [
        revision,
        { ...charge, created: created - 3600 },
      ]),
      return_check: { item: charge, request_id: "req_preceding" },
    });

    await finishHistoricalPass(id, retry.ticket, answer, provider);
    await expect(readCosts([revision.id])).resolves.toMatchObject([
      { state: "transfer_conflict", cost_minor: null },
    ]);

    const clean = await start(db, id);

    const release = await record(
      db,
      id,
      clean.ticket,
      listed(A.account, nextOf(clean), [revision]),
    );

    await finishHistoricalPass(id, clean.ticket, release, provider);
    await expect(readCosts([revision.id])).resolves.toMatchObject([
      { state: "transfer", cost_minor: null },
    ]);
  });

  it.each(["first", "later", "matching"])(
    "compares a lookup now inside the window against the %s page before releasing a charge",
    async (place) => {
      const { A } = tenants();

      const { charge, id, movement, paid, provider } =
        await conflictingHistory("return");

      const retry = await start(db, id);
      const current = { ...charge, created: nowSeconds() - DAY };
      const later = place === "later";

      const lookup =
        place === "matching"
          ? current
          : { ...movement, created: current.created };

      const first = later
        ? component({ created: current.created + 3600 })
        : current;

      expect(retry.next).toMatchObject({ return_id: charge.id });

      let answer = await record(db, id, retry.ticket, {
        ...listed(A.account, nextOf(retry), [first], later),
        return_check: { item: lookup, request_id: "req_current" },
      });

      if (later) {
        expect(answer.outcome).toBe("kept");
        answer = await record(
          db,
          id,
          retry.ticket,
          listed(A.account, nextOf(answer), [current]),
        );
      }

      await finishHistoricalPass(id, retry.ticket, answer, provider);

      if (place !== "matching") {
        await expectHeld(paid.id, charge.id);
        await keep({ ...provider, components: [current] });
      }

      await expect(readCosts([charge.id])).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
      ]);
    },
  );

  it.each(["first", "later"])(
    "holds the cost when a historical lookup overlaps the %s balance page",
    async (place) => {
      const { A } = tenants();
      const { charge, id, paid, provider } = await conflictingHistory("return");
      const retry = await start(db, id);

      const listedReturn = {
        ...payoutReturn("po_earlier"),
        id: charge.id,
        created: nowSeconds() - DAY,
      };

      expect(retry.next).toHaveProperty("return_id", charge.id);
      const later = place === "later";

      const first = later
        ? component({ created: listedReturn.created + 3600 })
        : listedReturn;

      let answer = await record(db, id, retry.ticket, {
        ...listed(A.account, nextOf(retry), [first], later),
        return_check: { item: charge, request_id: "req_conflicting" },
      });

      if (later) {
        expect(answer.outcome).toBe("kept");
        await expect(readCosts([charge.id])).resolves.toMatchObject([
          { state: "transfer_conflict", cost_minor: null },
        ]);
        answer = await record(
          db,
          id,
          retry.ticket,
          listed(A.account, nextOf(answer), [listedReturn]),
        );
      }

      await finishHistoricalPass(id, retry.ticket, answer, provider);
      await expect(detail(paid.id)).resolves.toMatchObject({
        cost_evidence: { total_minor: null, unclassified: 1 },
        composition: { funds: [], transaction_fees_minor: 0 },
      });
      await expect(readCosts([charge.id])).resolves.toMatchObject([
        { state: "transfer_conflict", cost_minor: null },
      ]);

      await keep({
        ...provider,
        components: [{ ...charge, created: listedReturn.created }],
      });
      await expect(readCosts([charge.id])).resolves.toMatchObject([
        { state: "cost", cost_minor: 59 },
      ]);
    },
  );

  it.each(["charge", "return"])(
    "rechecks an older disputed return by ID outside the overlap after a final %s",
    async (last) => {
      const { A } = tenants();
      const { charge, id, paid, provider } = await conflictingHistory(last);

      await keep(provider);
      await expectHeld(paid.id, charge.id);

      const retry = await start(db, id);
      const next = nextOf(retry);

      expect(next.created_gte).toBeGreaterThan(charge.created);
      expect(retry.next).toMatchObject({
        stage: "balance",
        starting_after: null,
        return_id: charge.id,
      });

      const answer = await record(db, id, retry.ticket, {
        ...listed(A.account, next, []),
        return_check: { item: charge, request_id: "req_historical" },
      });

      await finishHistoricalPass(id, retry.ticket, answer, provider);
      await expectReleased(paid.id, charge.id);

      const later = await start(db, id);

      expect(later.next).not.toHaveProperty("return_id");
      await role(db, null);

      const pins = await db.query(
        `SELECT requested_return, checked_return, pins
             FROM private.settlement_balance_pages
            WHERE tenant_id = $1 AND requested_return = $2
            ORDER BY read_started_at`,
        [A.tenant, charge.id],
      );

      expect(pins.rows).toMatchObject([
        { requested_return: charge.id, checked_return: null, pins: [] },
        {
          requested_return: charge.id,
          checked_return: {
            request_id: "req_historical",
            sha256: charge.sha256,
            revision: last === "charge" ? 2 : 4,
          },
          pins: [],
        },
      ]);
    },
  );

  it("accepts only the requested historical lookup and holds both totals on bad arithmetic", async () => {
    const { A } = tenants();
    const { charge, id, paid } = await conflictingHistory("charge");
    const retry = await start(db, id);
    const { ticket } = retry;
    const page = listed(A.account, nextOf(retry), []);
    const lookup = { item: charge, request_id: null };

    for (const [extra, message] of [
      [{ return_id: charge.id }, "settlement_page_unasked"],
      [{ debit: lookup }, "settlement_page_unasked"],
      [{ return_check: null }, "settlement_page_malformed"],
      [{ return_check: { item: charge } }, "settlement_page_malformed"],
      [
        { return_check: { ...lookup, request_id: "bad" } },
        "settlement_page_malformed",
      ],
      [
        { return_check: { ...lookup, item: { ...charge, id: "txn_other" } } },
        "settlement_page_unasked",
      ],
      [
        {
          return_check: {
            ...lookup,
            item: { ...charge, source_livemode: true },
          },
        },
        "live_mode_refused",
      ],
    ] as const) {
      await expect(
        record(db, id, ticket, { ...page, ...extra }),
      ).resolves.toMatchObject({ refused: "22023", message });
    }

    await expect(
      record(db, id, ticket, {
        ...page,
        return_check: { ...lookup, item: { ...charge, net: 940 } },
      }),
    ).resolves.toMatchObject({ outcome: "arithmetic", object_id: charge.id });
    await expectHeld(paid.id, charge.id);
    await expect(start(db, id)).resolves.toMatchObject({
      next: { return_id: charge.id },
    });
  });

  it.each([
    { last: "failure", source: "charge" },
    { last: "return", source: "charge" },
    { last: "failure", source: "dispute" },
    { last: "return", source: "dispute" },
  ])(
    "checks a $source source while a disputed reversal ends with the $last",
    async ({ last, source }) => {
      const { A } = tenants();
      const charge = await chargedReturn();
      const paid = payout({ amount: 941 });

      const failure = component({
        amount: -1000,
        fee: 0,
        type: "payment_failure_refund",
        reporting_category: "charge_failure",
        source_id: source === "charge" ? charge.source_id : "dp_example",
        source_kind: source,
        payment_intent: charge.payment_intent,
      });

      const movement = { ...payoutReturn("po_elsewhere"), id: failure.id };
      const provider = providerOf({ paid, members: [charge] });

      const checkGift = async () => {
        if (source === "dispute") {
          await expectReleased(paid.id, charge.id);

          return;
        }

        await expect(detail(paid.id)).resolves.toMatchObject({
          composition: {
            funds: [],
            transactions: [{ transaction_id: charge.id, parts: [] }],
          },
        });
      };

      await keep({
        ...provider,
        components: [...provider.components, failure],
      });
      await checkGift();

      const id = await accountId(db, A.account);
      const initial = await start(db, id);

      const pages =
        last === "failure"
          ? [movement, debitOf(paid), failure]
          : [failure, debitOf(paid), movement];

      let answer = initial;

      for (const [index, item] of pages.entries()) {
        answer = await record(
          db,
          id,
          initial.ticket,
          listed(A.account, nextOf(answer), [item], index < pages.length - 1),
        );
      }

      await finishHistoricalPass(id, initial.ticket, answer, provider);
      await checkGift();
      await keep(provider);
      await checkGift();

      await keep({
        ...provider,
        components: [...provider.components, movement],
      });
      await expectReleased(paid.id, charge.id);
    },
  );

  it.each([
    {
      field: "fee breakdown",
      change: {
        fee_parts: [
          { amount: 40, currency: "usd", type: "stripe_fee" },
          { amount: 19, currency: "usd", type: "tax" },
        ],
      },
    },
    { field: "availability", change: { available_on: nowSeconds() } },
    { field: "creation time", change: { created: nowSeconds() - 5 * DAY } },
    { field: "exchange rate", change: { exchange_rate: "1.02" } },
    { field: "source ID", change: { source_id: null } },
  ])(
    "rereads an older payout list when only the $field differs",
    async ({ change, field }) => {
      const { A } = tenants();
      const { charge, id, paid, provider } = await conflictingHistory("return");

      const retry = await start(db, id);
      const corrected = { ...charge, ...change };

      const answer = await record(db, id, retry.ticket, {
        ...listed(A.account, nextOf(retry), []),
        return_check: { item: corrected, request_id: "req_revised" },
      });

      await finishHistoricalPass(id, retry.ticket, answer, provider);

      const expected =
        field === "fee breakdown"
          ? { composition: { funds: [], transaction_fees_minor: 0 } }
          : {};

      await expect(detail(paid.id)).resolves.toMatchObject({
        ...expected,
        cost_evidence: { total_minor: null, differs: 1 },
      });

      await expect(
        keep({ ...provider, members: { [paid.id]: [corrected] } }),
      ).resolves.toContain(paid.id);
      await expectReleased(paid.id, charge.id);
    },
  );

  it("holds a listed gift and fee when a historical read agrees only on the net", async () => {
    const { A } = tenants();
    const { charge, id, paid, provider } = await conflictingHistory("return");
    const retry = await start(db, id);

    const corrected = {
      ...charge,
      amount: 941,
      fee: 0,
      fee_parts: [],
    };

    expect(retry.next).toHaveProperty("return_id", charge.id);

    const answer = await record(db, id, retry.ticket, {
      ...listed(A.account, nextOf(retry), []),
      return_check: { item: corrected, request_id: "req_revised" },
    });

    await finishHistoricalPass(id, retry.ticket, answer, provider);
    await expect(detail(paid.id)).resolves.toMatchObject({
      cost_evidence: { total_minor: null, differs: 1 },
      composition: {
        funds: [],
        transaction_fees_minor: 0,
        transactions: [{ reason: "identity_differs", parts: [] }],
      },
    });
  });

  it("keeps the return conflict across rollout while a balance pass is open", async () => {
    const { A } = tenants();
    const created = nowSeconds() - 4 * DAY;
    const charge = { ...(await chargedReturn()), created };
    const paid = payout({ amount: 941, created });
    const provider = providerOf({ paid, members: [charge] });
    const id = await accountId(db, A.account);
    const initial = await start(db, id);

    await db.query(
      `WITH prior AS (
           UPDATE private.settlement_accounts
              SET pass_pages = 1, pass_cursor = $3, pass_cursor_created = to_timestamp($4)
            WHERE tenant_id = $1 AND provider_account_id = $2
            RETURNING tenant_id, id
         )
         INSERT INTO private.settlement_components
           (tenant_id, settlement_account_id, component_id, revision, amount, fee, net, currency,
            balance_type, type, reporting_category, first_status, provider_created_at, available_on,
            source_id, source_kind, fee_parts, evidence_sha256, recorded_at)
         SELECT tenant_id, id, $3, 1, 941, 0, 941, 'usd', 'payments', 'payout_failure',
                 'payout_reversal', 'pending', to_timestamp($4), now(), 'po_earlier',
                 'payout', '[]', $5, now() FROM prior`,
      [A.tenant, A.account, charge.id, created, "a".repeat(64)],
    );

    const middle = await record(
      db,
      id,
      initial.ticket,
      listed(
        A.account,
        { ...nextOf(initial), starting_after: charge.id },
        [debitOf(paid)],
        true,
      ),
    );

    const page = await record(
      db,
      id,
      initial.ticket,
      listed(A.account, nextOf(middle), [charge]),
    );

    await finishHistoricalPass(id, initial.ticket, page, provider);
    await expectHeld(paid.id, charge.id);
    const retry = await start(db, id);
    expect(retry.next).toHaveProperty("return_id", charge.id);
  });

  it("gives another old return a turn after an unanswered lookup", async () => {
    const { A } = tenants();
    const id = await accountId(db, A.account);
    const initial = await start(db, id);
    const created = nowSeconds() - 4 * DAY;
    const first = component({ id: "txn_first", created });
    const second = component({ id: "txn_second", created });
    const provider = { components: [], payouts: [] };

    const history = [
      { ...payoutReturn("po_one", 59), created, id: first.id },
      { ...payoutReturn("po_two", 59), created, id: second.id },
      first,
      second,
    ];

    let answer = initial;

    for (const [index, item] of history.entries()) {
      answer = await record(
        db,
        id,
        initial.ticket,
        listed(A.account, nextOf(answer), [item], index < history.length - 1),
      );
    }

    await finishHistoricalPass(id, initial.ticket, answer, provider);

    const skipped = await start(db, id);

    expect(skipped.next).toHaveProperty("return_id", first.id);

    const omitted = await record(
      db,
      id,
      skipped.ticket,
      listed(A.account, nextOf(skipped), []),
    );

    await expect(
      record(db, id, skipped.ticket, {
        ...answerOf(A.account, nextOf(omitted), provider),
        return_check: { item: first, request_id: null },
      }),
    ).resolves.toMatchObject({
      refused: "22023",
      message: "settlement_page_unasked",
    });
    await finishHistoricalPass(id, skipped.ticket, omitted, provider);

    const next = await start(db, id);

    expect(next.next).toHaveProperty("return_id", second.id);

    const checked = await record(db, id, next.ticket, {
      ...listed(A.account, nextOf(next), []),
      return_check: { item: second, request_id: null },
    });

    await finishHistoricalPass(id, next.ticket, checked, provider);
    await expect(start(db, id)).resolves.toMatchObject({
      next: { return_id: first.id },
    });
  });
}
