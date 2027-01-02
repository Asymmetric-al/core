import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { INTENTS } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { START, confirm, read } from "../issue-1041/accounting-policy-harness";
import type { Org } from "../issue-1041/accounting-policy-harness";
import {
  callReleases,
  listOf,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import {
  accountId,
  component,
  readAll,
  sha,
} from "../issue-1080/settlement-kit";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { noonOf, refundBooks } from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES } from "../issue-3702/accounting-entries-harness";
import { NATIVE_POLICY } from "../issue-3702/native-books-answers";

export const FEES_MIGRATION = "20270357366843_al3702_processor_fees.sql";

export const secondsOn = (date: string, later = 0) =>
  Date.parse(noonOf(date)) / 1000 + later;

export const feeRule = (org: Books, extra: JsonObject = {}): JsonObject => ({
  fund_id: org.fund,
  expense_function: "management",
  activity_region: "united_states",
  ...extra,
});

export const feeChoices = (
  costs: JsonObject | string | null,
  extra: JsonObject = {},
): JsonObject => {
  const native = { ...NATIVE_POLICY.native_books, ...extra };

  return {
    ...START,
    native_books:
      costs === null ? native : { ...native, processor_costs: costs },
  };
};

export const confirmRules = async (
  db: Client,
  org: Org,
  choices: JsonObject,
) => {
  const shown = readRow((await read(db, org, { p_choices: choices })).data);

  if (shown.outcome === "refused") {
    return shown;
  }

  const { data, error } = await confirm(db, org, choices, {
    p_reason: "The accountant named the Fund for fees.",
  });

  return error ? { error: error.code } : readRow(data);
};

export const confirmFeeRule = async (
  db: Client,
  org: Books,
  costs: JsonObject | null = feeRule(org),
  extra: JsonObject = {},
) => {
  const { data, error } = await confirm(db, org, feeChoices(costs, extra), {
    p_reason: "The accountant named the Fund for fees.",
  });

  return error ? { error: error.code } : readRow(data);
};

export async function feeBooks(db: Client, corrections?: JsonObject | null) {
  const org = await refundBooks(db, corrections);
  const answer = await confirmFeeRule(db, org);

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the fee rule");
  }

  return org;
}

export const chargeOn = (
  date: string,
  amount: number,
  fee: number,
  over: Partial<ComponentFacts> = {},
  later = 0,
) =>
  component({
    amount,
    fee,
    created: secondsOn(date, later),
    available_on: secondsOn(date, later),
    status: "available",
    ...over,
  });

export const providerFeeOn = (date: string, cents: number, later = 0) =>
  chargeOn(
    date,
    -cents,
    0,
    {
      type: "stripe_fee",
      reporting_category: "fee",
      source_id: null,
      source_kind: null,
      source_livemode: null,
      payment_intent: null,
    },
    later,
  );

export const disputeOn = (
  date: string,
  amount: number,
  fee: number,
  later = 0,
) =>
  chargeOn(
    date,
    -amount,
    fee,
    {
      type: "adjustment",
      reporting_category: "dispute",
      source_id: `dp_${randomUUID().replaceAll("-", "")}`,
      source_kind: "dispute",
    },
    later,
  );

export const changed = (
  before: ComponentFacts,
  fee: number,
): ComponentFacts => ({
  ...before,
  fee,
  net: before.amount - fee,
  fee_parts:
    fee === 0 ? [] : [{ amount: fee, currency: "usd", type: "stripe_fee" }],
  sha256: sha(randomUUID()),
});

export async function readFees(
  db: Client,
  org: Books,
  components: ComponentFacts[],
) {
  const { answer } = await readAll(
    db,
    await accountId(db, org.account),
    org.account,
    { components, payouts: [] },
  );

  if (answer.outcome !== "kept") {
    throw new Error("Expected the pass to be kept");
  }

  await role(db, null);
}

export async function readAgain(
  db: Client,
  org: Books,
  ...components: ComponentFacts[]
) {
  await role(db, null);
  await db.query(
    `SELECT private.keep_settlement_observations(a.tenant_id, a.id, $2::jsonb, 'req_again', true)
       FROM private.settlement_accounts AS a WHERE a.tenant_id = $1`,
    [org.tenant, JSON.stringify(components)],
  );
}

export const askCosts = async (
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await callReleases(db, who, "read_accounting_cost_review", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_month_start: null,
    p_after_cost_id: null,
    p_treatment: null,
    ...extra,
  });

export async function costReview(
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data, error } = await askCosts(db, org, extra, who);

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

type Review = Awaited<ReturnType<typeof costReview>>;

export const costsIn = (review: Review) =>
  listOf(review.costs).map(
    ({ component_id, event, state, reason, amount, accounting_date }) => [
      component_id,
      event,
      state,
      reason,
      amount,
      accounting_date,
    ],
  );

export const blocksIn = (review: Review) =>
  listOf(review.blocks).map(({ cause, reason }) => [cause, reason]);

export function treatmentOf({ decision }: Review) {
  const { treatment } = readRow(decision);

  return treatment === null ? null : readText(treatment);
}

export const releasingCosts = (
  org: Books,
  review: Review,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_posted_gift_ids: null,
  p_review_sha256: readText(review.review_sha256),
  p_reason: "The fees of the month are checked.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  p_costs: {
    cost_ids: listOf(review.costs)
      .filter(({ state }) => state === "in")
      .map(({ cost_id }) => readText(cost_id)),
    treatment: treatmentOf(review),
  },
  ...extra,
});

export async function releaseCosts(
  db: Client,
  org: Books,
  asked: JsonObject = {},
  extra: JsonObject = {},
  who = org.finance,
) {
  const review = await costReview(db, org, asked, who);

  if (review.review_sha256 === null) {
    throw new Error("Nothing to release");
  }

  const answer = await release(
    db,
    org,
    releasingCosts(org, review, extra),
    who,
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected a release");
  }

  await settle(db);

  return readText(answer.release_id);
}

export async function bookedCosts(db: Client, org: Books) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT i.component_id, i.source_event AS event, e.entry_date::text AS date, (
                  SELECT jsonb_agg(jsonb_build_array(
                           l.account_role, l.fund_id,
                           COALESCE(l.debit_amount, -l.credit_amount), l.donor_restriction,
                           l.expense_function, l.activity_region)
                         ORDER BY l.ordinal)
                    FROM private.accounting_entry_lines AS l
                   WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id) AS lines
           FROM ${ENTRIES} AS e
           JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE e.tenant_id = $1 AND i.component_id IS NOT NULL
          ORDER BY e.entry_date, i.component_id, i.source_revision`,
        [org.tenant],
      )
    ).rows,
  ).map(({ component_id, event, date, lines }) => ({
    component: readText(component_id),
    event: readText(event),
    date: readText(date),
    lines,
  }));
}

export async function balancesOf(db: Client, org: Books) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT l.account_role AS role, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
       FROM private.accounting_entry_lines AS l
      WHERE l.tenant_id = $1
      GROUP BY 1 ORDER BY 1`,
    [org.tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ role: name, cents }) => [
      readText(name),
      Number(cents),
    ]),
  );
}
