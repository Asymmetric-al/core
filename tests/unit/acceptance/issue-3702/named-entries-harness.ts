import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { dayIn, giftOn, refundBooks } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import { accountFor } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { addDonor, confirmNativePolicy } from "./native-books-harness";
import { rowsIn } from "./openings-harness";
import { released } from "./posted-gifts-harness";
import { WITH, settleAll } from "./restrictions-harness";

export const NAMED_MIGRATION = "20270357367004_al3702_named_entries.sql";

export const SUBJECTS = "private.accounting_entry_subjects";

export const WITHOUT = "without_donor_restrictions";

export const CONDITION = "conditional_gift_liability";

export const HELD = "agent_gift_liability";

export const GIFTS = "contribution_income";

const ARGUMENTS = {
  read_named_entry_choices: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_entry_id",
    "p_after_gift_id",
  ],
  preview_named_entry: ["p_tenant_id", "p_legal_entity_id", "p_act"],
  post_named_entry: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_act",
    "p_preview_sha256",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type NamedCall = keyof typeof ARGUMENTS;

export const NAMED_CALLS = [
  "read_named_entry_choices",
  "preview_named_entry",
  "post_named_entry",
] as const satisfies readonly NamedCall[];

const isNamedCall = (name: string): name is NamedCall => name in ARGUMENTS;

export const namedSql = (call: NamedCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const namedParams = (call: NamedCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_act"
      ? JSON.stringify(args[argument])
      : (args[argument] ?? null),
  );

export async function askNamed(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isNamedCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  if (
    Object.keys(args).toSorted().join(",") !==
    [...ARGUMENTS[name]].toSorted().join(",")
  ) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    namedSql(name),
    namedParams(name, args),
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

async function callNamed(
  db: Client,
  call: NamedCall,
  args: JsonObject,
  who: Staff,
) {
  const { data, error } = await askNamed(db, who, call, args);

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

const scope = (org: Pick<Org, "tenant" | "entity">) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

export const choicesOf = async (
  db: Client,
  org: Org,
  {
    entry = null,
    after = null,
  }: { entry?: string | null; after?: string | null },
  who = org.finance,
) =>
  await callNamed(
    db,
    "read_named_entry_choices",
    { ...scope(org), p_entry_id: entry, p_after_gift_id: after },
    who,
  );

export const previewNamed = async (
  db: Client,
  org: Org,
  act: Json,
  who = org.finance,
) =>
  await callNamed(
    db,
    "preview_named_entry",
    { ...scope(org), p_act: act },
    who,
  );

export const refusedAs = async (db: Client, org: Org, act: Json) =>
  (await previewNamed(db, org, act)).refusals;

export const postingNamed = async (
  db: Client,
  org: Org,
  act: Json,
  extra: JsonObject = {},
): Promise<JsonObject> => ({
  ...scope(org),
  p_act: act,
  p_preview_sha256:
    "p_preview_sha256" in extra
      ? null
      : readText((await previewNamed(db, org, act)).preview_sha256),
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const sendNamed = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => await callNamed(db, "post_named_entry", args, who);

export async function settleNamed(db: Client) {
  await settleAll(db);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export async function named(db: Client, org: Org, act: Json) {
  const answer = await sendNamed(db, org, await postingNamed(db, org, act));

  if (answer.outcome !== "applied") {
    throw new Error("Expected the entry to post");
  }

  await settleNamed(db);

  return readText(answer.entry_id);
}

const told = (extra: JsonObject): JsonObject => ({
  entry_date: dayIn(-1, 5),
  entry_kind: "ordinary",
  reason: "The donor's letter says so.",
  reference: "LETTER-7",
  file_id: null,
  ...extra,
});

export type Part =
  | { line: string; cents: number }
  | { opening: number; cents: number; terms?: string | null };

const NO_ANSWER = { donor_restriction: null, restriction_key: null };

export const answered = (key: string | null): JsonObject => ({
  donor_restriction: key === null ? WITHOUT : WITH,
  restriction_key: key,
});

const partOf = (part: Part): JsonObject =>
  "line" in part
    ? {
        gift_line_id: part.line,
        opening_line: null,
        amount: part.cents,
        ...NO_ANSWER,
      }
    : {
        gift_line_id: null,
        opening_line: part.opening,
        amount: part.cents,
        ...(part.terms === undefined ? NO_ANSWER : answered(part.terms)),
      };

export const conditionMet = (
  parts: Part[],
  extra: JsonObject = {},
): JsonObject =>
  told({ act: "condition_met", parts: parts.map(partOf), ...extra });

export const passedOn = (
  bank: { id: string },
  parts: Part[],
  extra: JsonObject = {},
): JsonObject =>
  told({
    act: "agent_money_passed_on",
    parts: parts.map(partOf),
    account_id: bank.id,
    ...extra,
  });

export const inKind = (
  account: { id: string },
  fund: string,
  cents: number,
  extra: JsonObject = {},
): JsonObject =>
  told({
    act: "gift_in_kind",
    amount: cents,
    fund_id: fund,
    account_id: account.id,
    expense_function: null,
    activity_region: null,
    donor_restriction: WITHOUT,
    restriction_key: null,
    given: "Two hundred blankets",
    valued: "The price of the same blankets in a shop that week",
    ...extra,
  });

export const fromHistory = (
  account: { id: string },
  gifts: string[],
  extra: JsonObject = {},
): JsonObject =>
  told({
    act: "gift_from_history",
    gift_ids: gifts,
    account_id: account.id,
    fee: null,
    expense_function: null,
    activity_region: null,
    ...extra,
  });

export const OWN = {
  p_donor_restriction: WITHOUT,
  p_support_condition: "unconditional",
  p_held_as: "own",
};

export const RESTRICTED = {
  ...OWN,
  p_donor_restriction: WITH,
  p_ends_by: "purpose",
};

export const ON_CONDITION = { ...OWN, p_support_condition: "conditional" };

export const FOR_OTHERS = { ...OWN, p_held_as: "agent" };

export const RESTRICTED_ON_CONDITION = {
  ...ON_CONDITION,
  p_donor_restriction: WITH,
  p_ends_by: "purpose",
};

export async function ownIn(db: Client, org: Books, ...funds: string[]) {
  for (const fund of funds) {
    await decided(db, org, fund, NO_WORDS_TO_A_FUND, OWN);
  }
}

export const givesGoods = async (db: Client, fund: string) => {
  await role(db, null);
  await db.query(
    `UPDATE public.funds SET deductibility_policy = 'in_kind',
            in_kind_description = 'A used van' WHERE id = $1`,
    [fund],
  );
};

export async function namedBooks(db: Client) {
  const org = await refundBooks(db);

  return {
    org,
    relief: await addFund(db, org, "Clean water"),
    bank: await accountFor(db, org, "bank"),
    expense: await accountFor(db, org, "expense"),
    goods: await accountFor(db, org, "other_asset"),
    equipment: await accountFor(db, org, "property_and_equipment"),
  };
}

export type NamedBooks = Awaited<ReturnType<typeof namedBooks>>;

export async function entryOfGift(
  db: Client,
  gift: string,
  event = "gift_posted",
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT e.id FROM ${ENTRIES} AS e
       JOIN private.accounting_posting_intents AS i
         ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      WHERE i.posted_gift_id = $1 AND i.source_event LIKE $2`,
    [gift, event],
  );

  return readText(readRow(rows[0]).id);
}

export async function openingEntryOf(db: Client, org: Pick<Org, "tenant">) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT id FROM ${ENTRIES} WHERE tenant_id = $1 AND origin = 'opening'`,
    [org.tenant],
  );

  return readText(readRow(rows[0]).id);
}

export async function partsOf(db: Client, org: Org, entry: string) {
  return rowsIn((await choicesOf(db, org, { entry })).parts);
}

export async function openLine(db: Client, org: Org, entry: string) {
  const [part, ...others] = await partsOf(db, org, entry);

  if (!part || others.length > 0) {
    throw new Error("Expected the entry to hold one open part");
  }

  return readText(part.gift_line_id);
}

export async function lineIn(
  db: Client,
  org: Org,
  gift: Pick<Gift, "gift">,
  fund: string,
) {
  const parts = await partsOf(db, org, await entryOfGift(db, gift.gift));
  const part = parts.find(({ fund_id }) => fund_id === fund);

  if (!part) {
    throw new Error("Expected the gift to have an open part in this Fund");
  }

  return readText(part.gift_line_id);
}

export async function conditionalGift(
  db: Client,
  { org, relief }: NamedBooks,
  day = dayIn(-2, 10),
) {
  const gift = await giftOn(db, org, day, [
    { amount: 6000 },
    { amount: 4000, fund: relief },
  ]);

  await decided(db, org, org.fund, NO_WORDS_TO_A_FUND, ON_CONDITION);
  await decided(db, org, relief, NO_WORDS_TO_A_FUND, RESTRICTED_ON_CONDITION);
  await released(db, org, {}, `${day.slice(0, 8)}01`);

  return {
    gift,
    general: await lineIn(db, org, gift, org.fund),
    restricted: await lineIn(db, org, gift, relief),
  };
}

export async function agentGift(
  db: Client,
  { org }: Pick<NamedBooks, "org">,
  { day = dayIn(-2, 10), cents = 20_000, fund = org.fund } = {},
) {
  await confirmNativePolicy(db, org, {
    gifts_held_as_agent: "accepted_terms_decide",
  });

  const gift = await giftOn(db, org, day, [{ amount: cents, fund }]);
  await decided(db, org, fund, NO_WORDS_TO_A_FUND, FOR_OTHERS);
  await released(db, org, {}, `${day.slice(0, 8)}01`);

  return { gift, line: await lineIn(db, org, gift, fund) };
}

export type Split = { amount: number } & (
  | { fund: string }
  | { missionary: string }
);

export async function importedGift(
  db: Client,
  org: Org,
  date: string,
  splits: Split[],
) {
  await role(db, null);
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
        amount, fee_cover_amount_cents, currency, gift_date, recorded_outside_asym,
        import_batch_id, receipt_eligibility, receipt_ineligibility_reason, posted_by_mode)
     VALUES ($1::uuid, $2, $1::text, 'import', $3, $4, $5, 0, 'usd', $6, true,
             gen_random_uuid(), 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
    [
      gift,
      org.tenant,
      donor,
      org.entity,
      splits.reduce((sum, { amount }) => sum + amount, 0),
      date,
    ],
  );
  await db.query(
    `INSERT INTO public.posted_gift_lines
       (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, amount,
        missionary_id)
     SELECT $1, $2, $3, 'usd', s.place, s.fund, s.amount, s.missionary
       FROM ROWS FROM (jsonb_to_recordset($4::jsonb)
              AS (fund UUID, amount BIGINT, missionary UUID))
            WITH ORDINALITY AS s(fund, amount, missionary, place)`,
    [org.tenant, gift, org.entity, JSON.stringify(splits)],
  );

  return gift;
}

export async function linesIn(db: Client, entry: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT l.account_role, l.fund_id, l.debit_amount::int AS debit,
                l.credit_amount::int AS credit, l.donor_restriction, l.restriction_key
           FROM ${LINES} AS l WHERE l.entry_id = $1 ORDER BY l.ordinal`,
        [entry],
      )
    ).rows,
  ).map((line) => [
    line.account_role,
    line.fund_id,
    line.debit ?? -Number(line.credit),
    line.donor_restriction,
    line.restriction_key,
  ]);
}
