import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { INTENTS, effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  listOf,
  mapFunds,
  release,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { accountId, payout, readAll, sha } from "../issue-1080/settlement-kit";
import type { ComponentFacts, PayoutFacts } from "../issue-1080/settlement-kit";
import { debitOf, fundNamed } from "../issue-1081/payout-story";
import { addAccount } from "../issue-1086/bank-evidence-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  dayIn,
  giftOn,
  refundReview,
  refunded,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import {
  chargeOn,
  confirmFeeRule,
  costReview,
  feeBooks,
  providerFeeOn,
  releaseCosts,
  secondsOn,
  treatmentOf,
} from "../issue-1099/fees-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { enterAs } from "../issue-2681/wp8a-p2r1a-harness";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, line, posted } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { applied, linking } from "./bank-reconciliation-harness";
import {
  accountFor,
  accountsOf,
  adding,
  change,
  retiring,
} from "./chart-of-accounts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { BANK, NET_ASSETS, carried, opened, saved } from "./openings-harness";
import { released } from "./posted-gifts-harness";

export const PAYOUTS_MIGRATION = "20270357366890_al3702_payouts.sql";

export const BY_BALANCE_MIGRATION =
  "20270357366892_al3702_payouts_by_balance.sql";

export const DESTINATION = "ba_checking";

export async function fundsOf(db: Client, org: Books) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT name FROM public.funds WHERE id = $1",
    [org.fund],
  );

  return {
    org,
    own: readText(readRow(rows[0]).name),
    operating: org.fund,
    water: await fundNamed(db, org, "Clean water"),
    meals: await fundNamed(db, org, "School meals"),
    teachers: await fundNamed(db, org, "Teacher training"),
  };
}

export type PayoutBooks = Awaited<ReturnType<typeof fundsOf>>;

export const payoutBooks = async (
  db: Client,
  corrections?: JsonObject | null,
): Promise<PayoutBooks> => await fundsOf(db, await feeBooks(db, corrections));

type FundKey = "operating" | "water" | "meals" | "teachers";

export type OpeningShares = Partial<Record<FundKey, number>>;

const AT_THE_PROCESSOR = "1100";

const ON_ITS_WAY = "1110";

export async function booksOpenedWith(
  db: Client,
  {
    processor = {},
    transit = {},
    bank = {},
    meanwhile,
  }: {
    processor?: OpeningShares;
    transit?: OpeningShares;
    bank?: OpeningShares;
    meanwhile?: (books: PayoutBooks) => Promise<void>;
  },
): Promise<PayoutBooks> {
  const org = await effectsKit(db).books({ confirmed: false, ready: true });
  await grantAllEntities(db, org.admin);
  await saved(db, org, []);
  await confirmNativePolicy(db, org);
  const books = await fundsOf(db, org);

  const lines = [
    { account: AT_THE_PROCESSOR, shares: processor },
    { account: ON_ITS_WAY, shares: transit },
    { account: BANK, shares: bank },
  ].flatMap(({ account, shares }) =>
    (["operating", "water", "meals", "teachers"] as const).flatMap((fund) => {
      const cents = shares[fund] ?? 0;

      return cents === 0
        ? []
        : [
            carried(account, books[fund], cents),
            carried(NET_ASSETS, books[fund], -cents),
          ];
    }),
  );

  await saved(db, org, lines, {
    answers: opensIn(month(-3)),
    attested: true,
  });
  await meanwhile?.(books);
  await opened(db, org);
  await mapFunds(db, org);
  await confirmCorrections(db, org, FIRST_OPEN);
  await confirmFeeRule(db, org);

  return books;
}

export const chargeOf = (
  { stage }: Pick<Gift, "stage">,
  date: string,
  amount: number,
  fee: number,
  later = 0,
) => chargeOn(date, amount, fee, { payment_intent: stage.pi }, later);

export const refundOf = (
  { stage }: Pick<Gift, "stage">,
  refund: string,
  date: string,
  amount: number,
  failed = false,
) =>
  chargeOn(date, failed ? amount : -amount, 0, {
    type: failed ? "refund_failure" : "refund",
    reporting_category: failed ? "refund_failure" : "refund",
    source_id: refund,
    source_kind: "refund",
    payment_intent: stage.pi,
  });

export const failureOfTry = (
  { amount, source_id, payment_intent }: ComponentFacts,
  date: string,
  later = 0,
) =>
  chargeOn(
    date,
    -amount,
    0,
    {
      type: "payment_failure_refund",
      reporting_category: "charge_failure",
      source_id,
      payment_intent,
    },
    later,
  );

export async function givenBack(
  db: Client,
  org: Books,
  gift: Gift,
  cents: number,
  date: string,
) {
  const id = await refunded(db, org, gift, cents, date);

  return refundOf(gift, id, date, cents);
}

export const disputeMoved = (
  { stage }: Pick<Gift, "stage">,
  dispute: string,
  date: string,
  amount: number,
  { fee = 0, back = false }: { fee?: number; back?: boolean } = {},
) =>
  chargeOn(date, back ? amount : -amount, fee, {
    type: "adjustment",
    reporting_category: back ? "dispute_reversal" : "dispute",
    source_id: dispute,
    source_kind: "dispute",
    payment_intent: stage.pi,
  });

export const paidOn = (
  left: string,
  arrives: string,
  amount: number,
  over: Partial<PayoutFacts> = {},
) =>
  payout({
    amount,
    created: secondsOn(left),
    arrival_date: Date.parse(`${arrives}T00:00:00Z`) / 1000,
    destination: DESTINATION,
    ...over,
  });

export const failureOf = (
  paid: PayoutFacts,
  date: string,
  amount: number,
  fee = 0,
) =>
  chargeOn(date, amount, fee, {
    type: "payout_failure",
    reporting_category: "payout_reversal",
    source_id: paid.id,
    source_kind: "payout",
    payment_intent: null,
  });

export async function fromTheStart(db: Client, org: Books) {
  await role(db, null);
  await db.query(
    `UPDATE private.settlement_accounts
        SET complete_until = NULL, payouts_complete_until = NULL
      WHERE tenant_id = $1 AND provider_account_id = $2`,
    [org.tenant, org.account],
  );
}

export function processorFor(db: Client, org: Books) {
  const components = new Map<string, ComponentFacts>();
  const payouts = new Map<string, PayoutFacts>();
  const members: Record<string, ComponentFacts[]> = {};

  async function read() {
    await fromTheStart(db, org);

    const { answer } = await readAll(
      db,
      await accountId(db, org.account),
      org.account,
      {
        components: [...components.values()],
        payouts: [...payouts.values()],
        members,
      },
    );

    if (answer.outcome !== "kept") {
      throw new Error("Expected the pass to be kept");
    }

    await role(db, null);
  }

  async function counts(...moved: ComponentFacts[]) {
    for (const one of moved) {
      components.set(one.id, one);
    }

    await read();
  }

  async function pays(
    paid: PayoutFacts,
    listed: ComponentFacts[],
    debit = debitOf(paid),
  ) {
    payouts.set(paid.id, paid);
    members[paid.id] = [debit, ...listed];
    await counts(debit, ...listed);

    return debit;
  }

  async function says(paid: PayoutFacts, over: Partial<PayoutFacts>) {
    const now = { ...paid, ...over, sha256: sha(randomUUID()) };
    payouts.set(paid.id, now);
    await read();

    return now;
  }

  async function takesBack(
    paid: PayoutFacts,
    date: string,
    { status = "failed", amount = paid.amount, fee = 0 } = {},
  ) {
    const back = failureOf(paid, date, amount, fee);
    components.set(back.id, back);
    await says(paid, {
      status,
      failure_code: status === "failed" ? "account_closed" : null,
      failure_balance_transaction: back.id,
    });

    return back;
  }

  return { counts, pays, says, takesBack };
}

export async function bookedMovements(
  db: Client,
  org: Books,
  period: string = month(-1),
) {
  await released(db, org, {}, period);
  await releaseCosts(db, org, { p_month_start: period });
}

const DESTINATION_ARGUMENTS = {
  read_payout_destinations: ["p_tenant_id", "p_legal_entity_id"],
  link_payout_destination: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_settlement_account_id",
    "p_destination_id",
    "p_bank_account_id",
    "p_reason",
    "p_expected_revision",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

export type DestinationCall = keyof typeof DESTINATION_ARGUMENTS;

export const DESTINATION_CALLS = [
  "read_payout_destinations",
  "link_payout_destination",
] as const satisfies readonly DestinationCall[];

const isDestinationCall = (name: string): name is DestinationCall =>
  name in DESTINATION_ARGUMENTS;

export async function callDestinations(
  db: Client,
  who: Books["finance"],
  name: string,
  args: JsonObject,
) {
  if (!isDestinationCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  const named = DESTINATION_ARGUMENTS[name];

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${named
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    named.map((argument) => args[argument] ?? null),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export async function settlementAccount(db: Client, org: Books) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT id FROM private.settlement_accounts WHERE tenant_id = $1 AND provider_account_id = $2",
    [org.tenant, org.account],
  );

  return readText(readRow(rows[0]).id);
}

export const linkingTo = async (
  db: Client,
  org: Books,
  bank: string | null,
  extra: JsonObject = {},
): Promise<JsonObject> => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_settlement_account_id: await settlementAccount(db, org),
  p_destination_id: DESTINATION,
  p_bank_account_id: bank,
  p_reason: "The bank's letter names this account.",
  p_expected_revision: 0,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export async function link(
  db: Client,
  org: Books,
  bank: string | null,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data, error } = await callDestinations(
    db,
    who,
    "link_payout_destination",
    await linkingTo(db, org, bank, extra),
  );

  return error ? { error: error.code } : readRow(data);
}

export async function checking(db: Client, org: Books) {
  const ledger = await accountFor(db, org, "bank");
  const bank = await addAccount(db, org, { p_label: "Checking" });
  await applied(db, org, "link_bank_ledger", linking(org, bank, ledger.id));

  return { bank, ledger: ledger.id };
}

export async function linkedChecking(db: Client, org: Books) {
  const account = await checking(db, org);
  const answer = await link(db, org, account.bank);

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected the link");
  }

  return account;
}

export const askPayouts = async (
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await callReleases(db, who, "read_accounting_payout_review", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_month_start: null,
    p_after_fact_id: null,
    p_treatment: null,
    ...extra,
  });

export async function payoutReview(
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data, error } = await askPayouts(db, org, extra, who);

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

type Review = Awaited<ReturnType<typeof payoutReview>>;

export const stepsIn = (review: Review) =>
  listOf(review.payouts).map(
    ({ payout_id, event, state, reason, amount, accounting_date }) => [
      payout_id,
      event,
      state,
      reason,
      amount,
      accounting_date,
    ],
  );

export const waitsIn = (review: Review) =>
  listOf(review.payouts).map(({ waits }) =>
    listOf(waits).map(({ reason, count, amount }) => [reason, count, amount]),
  );

export const releasingPayouts = (
  org: Books,
  review: Review,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_posted_gift_ids: null,
  p_review_sha256: readText(review.review_sha256),
  p_reason: "The payouts of the month are checked.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  p_payouts: {
    fact_ids: listOf(review.payouts)
      .filter(({ state }) => state === "in")
      .map(({ fact_id }) => readText(fact_id)),
    treatment: treatmentOf(review),
  },
  ...extra,
});

export async function releasePayouts(
  db: Client,
  org: Books,
  asked: JsonObject = {},
  extra: JsonObject = {},
  who = org.finance,
) {
  const review = await payoutReview(db, org, asked, who);

  if (review.review_sha256 === null) {
    throw new Error("Nothing to release");
  }

  const answer = await release(
    db,
    org,
    releasingPayouts(org, review, extra),
    who,
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error("Expected a release");
  }

  await settle(db);

  return readText(answer.release_id);
}

export async function bookedSteps(db: Client, org: Books) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT i.payout_id, i.source_event AS event, e.entry_date::text AS date, (
                  SELECT jsonb_agg(jsonb_build_array(
                           l.account_role, f.name,
                           COALESCE(l.debit_amount, -l.credit_amount))
                         ORDER BY l.account_role COLLATE "C", f.name)
                    FROM private.accounting_entry_lines AS l
                    JOIN public.funds AS f ON f.id = l.fund_id
                   WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id) AS lines
           FROM ${ENTRIES} AS e
           JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE e.tenant_id = $1 AND i.payout_id IS NOT NULL
          ORDER BY e.entry_date, i.payout_id,
                   array_position(ARRAY['payout_left', 'payout_arrived', 'payout_returned'], i.source_event)`,
        [org.tenant],
      )
    ).rows,
  ).map(({ payout_id, event, date, lines }) => ({
    payout: readText(payout_id),
    event: readText(event),
    date: readText(date),
    lines,
  }));
}

export async function standing(db: Client, org: Books, account: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT f.name, sum(COALESCE(l.debit_amount, -l.credit_amount))::int AS cents
       FROM private.accounting_entry_lines AS l
       JOIN public.funds AS f ON f.id = l.fund_id
      WHERE l.tenant_id = $1 AND l.account_role = $2
      GROUP BY f.name
     HAVING sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
      ORDER BY f.name`,
    [org.tenant, account],
  );

  return Object.fromEntries(
    readRows(rows).map(({ name, cents }) => [readText(name), Number(cents)]),
  );
}

export const GIVEN = dayIn(-1, 10);

export const LEFT = dayIn(-1, 14);

export const ARRIVED = dayIn(-1, 16);

export const BACK = dayIn(-1, 18);

export const AGAIN = dayIn(-1, 22);

export async function onePayout(
  db: Client,
  { org, water, operating }: PayoutBooks,
  over: Partial<PayoutFacts> = {},
  [given, left, arrived]: [string, string, string] = [GIVEN, LEFT, ARRIVED],
) {
  const gift = await giftOn(db, org, given, [
    { amount: 6000, fund: water },
    { amount: 4000, fund: operating },
  ]);

  const paid = paidOn(left, arrived, 9700, over);
  const processor = processorFor(db, org);
  const charge = chargeOf(gift, given, 10_000, 300);
  await processor.pays(paid, [charge]);

  return { gift, paid, charge, processor };
}

export async function firstPayout(
  db: Client,
  { org, water, meals, teachers }: PayoutBooks,
) {
  const gifts = [
    await giftOn(db, org, GIVEN, [
      { amount: 6000, fund: water },
      { amount: 4000, fund: meals },
    ]),
    await giftOn(db, org, GIVEN, [{ amount: 5000, fund: teachers }]),
    await giftOn(db, org, GIVEN, [{ amount: 2500, fund: water }]),
  ] as const;

  const paid = paidOn(LEFT, ARRIVED, 16_702);
  const processor = processorFor(db, org);

  await processor.pays(paid, [
    chargeOf(gifts[0], GIVEN, 10_000, 320),
    chargeOf(gifts[1], GIVEN, 5000, 175, 1),
    chargeOf(gifts[2], GIVEN, 2500, 103, 2),
    providerFeeOn(GIVEN, 200, 3),
  ]);

  return { gifts, paid, processor };
}

export async function onItsWay(
  db: Client,
  books: PayoutBooks,
  over: Partial<PayoutFacts> = {},
) {
  const one = await onePayout(db, books, over);
  await bookedMovements(db, books.org);
  await releasePayouts(db, books.org);

  return one;
}

export async function atTheBank(db: Client, books: PayoutBooks) {
  const one = await onePayout(db, books);
  const account = await linkedChecking(db, books.org);
  await bookedMovements(db, books.org);
  await releasePayouts(db, books.org);

  return { ...one, ...account };
}

const applyChart = async (db: Client, org: Books, args: JsonObject) => {
  const answer = readRow(await change(db, org, args));

  if (answer.outcome !== "applied") {
    throw new Error("Expected the account to change");
  }
};

export async function newBankAccount(
  db: Client,
  org: Books,
  { bank }: { bank: string },
) {
  await applyChart(
    db,
    org,
    adding(org, { p_number: "1011", p_name: "New checking" }),
  );

  const account = (await accountsOf(db, org)).find(
    ({ number }) => number === "1011",
  );

  const id = readText(account?.account_id);
  await applied(db, org, "link_bank_ledger", linking(org, bank, id, 1));

  return id;
}

export async function retired(db: Client, org: Books, ledger: string) {
  const account = (await accountsOf(db, org)).find(
    ({ account_id: id }) => id === ledger,
  );

  await applyChart(
    db,
    org,
    retiring(org, { id: ledger, revision: Number(account?.revision) }),
  );
}

export const movedByHand = async (
  db: Client,
  { org, water, operating }: PayoutBooks,
  from: string,
  to: string,
  entryDate = ARRIVED,
) =>
  await posted(db, org, {
    entry_date: entryDate,
    entry_kind: "ordinary",
    reason: "The bank closed the account and moved the money.",
    reference: null,
    correction: null,
    corrects_entry_id: null,
    lines: [
      line({ id: to }, water, "debit", 6000),
      line({ id: from }, water, "credit", 6000),
      line({ id: to }, operating, "debit", 3700),
      line({ id: from }, operating, "credit", 3700),
    ],
  });

export const money = async (db: Client, org: Books) => [
  await standing(db, org, "processor_clearing"),
  await standing(db, org, "payout_in_transit"),
  await standing(db, org, "bank"),
];

const isReady = ({ review_sha256: digest = null }: Review) => digest !== null;

export async function releaseAll(db: Client, org: Books) {
  let went = true;

  while (went) {
    went = false;

    if (isReady(await reviewOf(db, org))) {
      await released(db, org);
      went = true;
    }

    if (isReady(await costReview(db, org))) {
      await releaseCosts(db, org);
      went = true;
    }

    if (isReady(await refundReview(db, org))) {
      await releaseRefunds(db, org);
      went = true;
    }

    if (isReady(await payoutReview(db, org))) {
      await releasePayouts(db, org);
      went = true;
    }
  }
}

export async function secondAccount(db: Client, org: Books): Promise<Books> {
  await role(db, null);
  const account = `acct_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const intent = randomUUID();
  await db.query(
    `INSERT INTO public.payment_onboarding_intents
     SELECT x.* FROM public.payment_onboarding_intents AS i
      CROSS JOIN LATERAL jsonb_populate_record(i, jsonb_build_object(
        'id', $2::uuid, 'version', i.version + 1, 'provider_account_id', $3::text)) AS x
      WHERE i.provider_account_id = $1`,
    [org.account, intent, account],
  );
  await db.query(
    `INSERT INTO public.payment_provider_accounts
     SELECT x.* FROM public.payment_provider_accounts AS a
      CROSS JOIN LATERAL jsonb_populate_record(a, jsonb_build_object(
        'id', gen_random_uuid(), 'onboarding_intent_id', $2::uuid,
        'provider_account_id', $3::text)) AS x
      WHERE a.provider_account_id = $1`,
    [org.account, intent, account],
  );

  await db.query(
    `UPDATE public.payment_account_bindings
        SET status = 'disconnected', disconnected_at = clock_timestamp()
      WHERE provider_account_ref = $1`,
    [org.account],
  );
  await db.query(
    `INSERT INTO public.payment_account_bindings
     SELECT x.* FROM public.payment_account_bindings AS b
      CROSS JOIN LATERAL jsonb_populate_record(b, jsonb_build_object(
        'id', gen_random_uuid(), 'version', b.version + 1, 'status', 'active',
        'onboarding_intent_id', $2::uuid, 'provider_account_ref', $3::text,
        'disconnected_at', NULL)) AS x
      WHERE b.provider_account_ref = $1`,
    [org.account, intent, account],
  );

  return { ...org, account };
}

export const askMonthEnd = async (
  db: Client,
  org: Books,
  start: string,
  entity = org.entity,
) =>
  await attempt(
    db,
    `SELECT c.state, c.found::int AS found, c.amount::int AS amount, c.items
       FROM private.close_payouts($1, $2, (
              SELECT max(p.preparation) FROM private.accounting_native_preparations AS p
               WHERE p.tenant_id = $1 AND p.legal_entity_id = $3), $4::date) AS c`,
    [org.tenant, entity, org.entity, start],
  );

export async function atTheEndOf(
  db: Client,
  org: Books,
  start: string = month(-1),
  entity?: string,
) {
  await enterAs(db, "tenant_guard", org.tenant);
  const answer = await askMonthEnd(db, org, start, entity);
  await role(db, null);

  if (!answer.ok) {
    throw new Error(`Payout request failed (${answer.code})`);
  }

  return readRow(answer.rows[0]);
}
