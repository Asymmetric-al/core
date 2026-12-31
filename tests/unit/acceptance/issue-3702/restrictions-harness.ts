import { randomUUID } from "node:crypto";

import type { Database, Json, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createRestrictionsService } from "../../../../packages/api/src/admin/accounting/restrictions-service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES,
  SETTLE,
  SETTLE_RESTRICTIONS,
  entryOf,
  line,
  plant,
  posted,
  spending,
} from "./accounting-entries-harness";
import type { Books } from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { DECISIONS } from "./donor-terms-harness";
import { sha256 } from "./native-books-harness";
import {
  BANK,
  NET_ASSETS,
  RESTRICTED_NET_ASSETS,
  carried,
  giftToFund,
  kept,
  opened,
  openingOrg,
  rowsIn,
  saved,
} from "./openings-harness";

export const REVIEWS = "private.accounting_release_reviews";

export const WITH = "with_donor_restrictions";

const ARGUMENTS = {
  read_accounting_restrictions: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_fund_id",
    "p_skip",
    "p_set_aside_skip",
  ],
  read_restriction_evidence: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_fund_id",
    "p_after_entry_id",
    "p_after_ordinal",
  ],
  preview_restriction_release: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_release",
  ],
  post_restriction_release: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_release",
    "p_preview_sha256",
    "p_command_id",
    "p_correlation_id",
  ],
  review_restriction_evidence: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_finding",
    "p_fund_id",
    "p_restriction_key",
    "p_evidence_entry_id",
    "p_evidence_ordinal",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type RestrictionCall = keyof typeof ARGUMENTS;

export const RESTRICTION_CALLS = [
  "read_accounting_restrictions",
  "read_restriction_evidence",
  "preview_restriction_release",
  "post_restriction_release",
  "review_restriction_evidence",
] as const satisfies readonly RestrictionCall[];

const isRestrictionCall = (name: string): name is RestrictionCall =>
  name in ARGUMENTS;

export const restrictionSql = (call: RestrictionCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export const restrictionParams = (call: RestrictionCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) =>
    argument === "p_release"
      ? JSON.stringify(args[argument])
      : (args[argument] ?? null),
  );

export async function callRestrictions(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isRestrictionCall(name)) {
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
    restrictionSql(name),
    restrictionParams(name, args),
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

export function restrictionsServiceFor(db: Client, who: Staff) {
  return createRestrictionsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callRestrictions(db, who, name, args),
        ),
      },
    }),
  );
}

const scope = (org: Pick<Org, "tenant" | "entity">) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
});

async function answerOf(
  asked: Promise<{
    data: unknown;
    error: { code: string | null; message: string | null } | null;
  }>,
) {
  const { data, error } = await asked;

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  return readRow(data);
}

export const readRestrictions = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await answerOf(
    callRestrictions(db, who, "read_accounting_restrictions", {
      ...scope(org),
      p_fund_id: null,
      p_skip: 0,
      p_set_aside_skip: 0,
      ...extra,
    }),
  );

export const readEvidence = async (
  db: Client,
  org: Org,
  fund: string,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await answerOf(
    callRestrictions(db, who, "read_restriction_evidence", {
      ...scope(org),
      p_fund_id: fund,
      p_after_entry_id: null,
      p_after_ordinal: null,
      ...extra,
    }),
  );

export type Restriction = { fund: string; key: string };

export type Proof =
  | { entry: string; cents: number; ordinal?: number; placedOn?: string }
  | { passedOn: string; cents: number };

function proofOf(proof: Proof): JsonObject {
  if ("passedOn" in proof) {
    return { passed_on: proof.passedOn, amount: proof.cents };
  }

  const proven = {
    entry_id: proof.entry,
    ordinal: proof.ordinal ?? 1,
    amount: proof.cents,
  };

  return proof.placedOn ? { ...proven, placed_on: proof.placedOn } : proven;
}

export const releaseOf = (
  { fund, key }: Restriction,
  proofs: Proof[],
  extra: JsonObject = {},
): JsonObject => ({
  entry_date: month(0),
  entry_kind: "ordinary",
  reason: "Spent for what the donors asked.",
  reference: null,
  fund_id: fund,
  restriction_key: key,
  other_order: false,
  evidence: proofs.map(proofOf),
  ...extra,
});

export const previewRelease = async (
  db: Client,
  org: Org,
  release: Json,
  who = org.finance,
) =>
  await answerOf(
    callRestrictions(db, who, "preview_restriction_release", {
      ...scope(org),
      p_release: release,
    }),
  );

export const refusalsOf = async (
  db: Client,
  org: Org,
  release: Json,
  who = org.finance,
) => (await previewRelease(db, org, release, who)).refusals;

export const releasing = async (
  db: Client,
  org: Org,
  release: Json,
  extra: JsonObject = {},
): Promise<JsonObject> => ({
  ...scope(org),
  p_release: release,
  p_preview_sha256:
    "p_preview_sha256" in extra
      ? null
      : readText((await previewRelease(db, org, release)).preview_sha256),
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export const sendRelease = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) =>
  await answerOf(callRestrictions(db, who, "post_restriction_release", args));

export async function settleAll(db: Client) {
  await role(db, null);
  await db.query(SETTLE);
  await db.query(SETTLE_RESTRICTIONS);
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export async function releasedFrom(
  db: Client,
  org: Org,
  restriction: Restriction,
  proofs: Proof[],
  extra: JsonObject = {},
) {
  const answer = await sendRelease(
    db,
    org,
    await releasing(db, org, releaseOf(restriction, proofs, extra)),
  );

  if (answer.outcome !== "applied") {
    throw new Error(`Expected the release to post: ${JSON.stringify(answer)}`);
  }

  await settleAll(db);

  return readText(answer.entry_id);
}

export const review = async (
  db: Client,
  org: Org,
  extra: JsonObject,
  who = org.finance,
) =>
  await answerOf(
    callRestrictions(db, who, "review_restriction_evidence", {
      ...scope(org),
      p_finding: "not_released",
      p_fund_id: null,
      p_restriction_key: null,
      p_evidence_entry_id: null,
      p_evidence_ordinal: null,
      p_reason: "Paid from the government grant.",
      p_command_id: randomUUID(),
      p_correlation_id: randomUUID(),
      ...extra,
    }),
  );

export type Ends =
  | "purpose"
  | "date"
  | "purpose_and_date"
  | "placed_in_service"
  | "never"
  | null;

export async function decideTerms(
  db: Client,
  org: Org,
  fund: string,
  words: string,
  ends: Ends,
  endsOn: string | null = null,
): Promise<Restriction> {
  await role(db, null);
  const key = /^[0-9a-f]{64}$/u.test(words) ? words : sha256(words);
  const gift = await giftToFund(db, org, fund, "2019-05-05", 100);
  await db.query(
    `INSERT INTO ${DECISIONS}
       (tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
        read_from_line_id, donor_restriction, support_condition, held_as, reason, decided_at,
        decided_by, decided_by_assignment_id, command_id, ends_by, ends_on)
     SELECT $1, $2, $3, $4, v.last + 1, v.last,
            (SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $5), $6,
            'unconditional', 'own', 'Our accountant read these words.', clock_timestamp(),
            $7, $8, gen_random_uuid(), $9, $10
       FROM (SELECT COALESCE(max(version), 0) AS last FROM ${DECISIONS}
              WHERE tenant_id = $1 AND legal_entity_id = $2 AND fund_id = $3 AND terms_key = $4) AS v`,
    [
      org.tenant,
      org.entity,
      fund,
      key,
      gift,
      WITH,
      org.finance.user,
      org.finance.assignment,
      ends,
      endsOn,
    ],
  );

  return { fund, key };
}

export const FOOD = "opening:4";

export const FOOD_CENTS = 60_050;

export async function restrictionBooks(
  db: Client,
  choices: JsonObject = {},
  monthsAgo = 4,
  terms: JsonObject = {},
) {
  const { org, fund: general } = await openingOrg(db, choices);
  const relief = await addFund(db, org);
  const schedule = await kept(db, org);

  await saved(
    db,
    org,
    [
      carried(BANK, general, 1_000_000),
      carried(NET_ASSETS, general, -1_000_000),
      carried(BANK, relief, FOOD_CENTS),
      carried(RESTRICTED_NET_ASSETS, relief, -FOOD_CENTS, {
        purpose: "Emergency food",
        perpetual: false,
        file_id: schedule,
        ...terms,
      }),
    ],
    { attested: true, answers: opensIn(month(-monthsAgo)) },
  );
  await opened(db, org);

  return {
    org,
    general,
    relief,
    food: { fund: relief, key: FOOD },
    bank: await accountFor(db, org, "bank"),
    expense: await accountFor(db, org, "expense"),
    income: await accountFor(db, org, "other_income"),
    building: await accountFor(db, org, "property_and_equipment"),
    depreciation: await accountFor(db, org, "accumulated_depreciation"),
  };
}

export type Restricted = Awaited<ReturnType<typeof restrictionBooks>>;

export const entryWith = (books: Restricted, extra: JsonObject): JsonObject =>
  entryOf(asBooks(books), extra);

const asBooks = ({
  org,
  general,
  relief,
  bank,
  expense,
}: Restricted): Books => ({
  org,
  general,
  relief,
  bank,
  expense,
});

export const receiving = (
  { income, bank }: Restricted,
  { fund, key }: Restriction,
  cents: number,
) => [
  line(bank, fund, "debit", cents),
  line(income, fund, "credit", cents, {
    donor_restriction: WITH,
    restriction_key: key,
  }),
];

export const received = async (
  db: Client,
  books: Restricted,
  restriction: Restriction,
  cents: number,
  date = month(-3),
) =>
  await posted(
    db,
    books.org,
    entryWith(books, {
      entry_date: date,
      reason: "Income from the wells account.",
      lines: receiving(books, restriction, cents),
    }),
  );

export const spent = async (
  db: Client,
  books: Restricted,
  fund: string,
  cents: number,
  date = month(-1),
) =>
  await posted(
    db,
    books.org,
    entryWith(books, { entry_date: date, lines: spending(books, fund, cents) }),
  );

export const bought = async (
  db: Client,
  books: Restricted,
  fund: string,
  cents: number,
  date = month(-2),
) =>
  await posted(
    db,
    books.org,
    entryWith(books, {
      entry_date: date,
      reason: "The clinic building.",
      lines: [
        line(books.building, fund, "debit", cents),
        line(books.bank, fund, "credit", cents),
      ],
    }),
  );

const SOURCES =
  "private.native_line_restrictions(uuid, uuid, bigint, text, uuid)";

const REFUND_SOURCE = `
  UNION ALL
  SELECT 1, NULLIF(pg_catalog.current_setting('fixture.refunded', true), '')
   WHERE p_origin = 'source_fact' AND p_posting_intent_id IS NULL;
$function$`;

async function refundsHaveASource(db: Client, key: string) {
  await role(db, null);

  const { source } = readRow(
    (
      await db.query(
        `SELECT pg_get_functiondef('${SOURCES}'::regprocedure) AS source`,
      )
    ).rows[0],
  );

  const original = readText(source);

  if (!original.includes("fixture.refunded")) {
    await db.query(original.replace(/;\s*\$function\$/u, REFUND_SOURCE));
  }

  await db.query("SELECT set_config('fixture.refunded', $1, true)", [key]);
}

export async function takenBack(
  db: Client,
  { org, bank }: Restricted,
  { fund, key }: Restriction,
  cents: number,
  date = month(0),
) {
  await refundsHaveASource(db, key);

  const { id, ok, message } = await plant(db, org, {
    origin: "source_fact",
    kind: "release",
    preparation: 2,
    date,
    lines: [
      {
        account: await accountFor(db, org, "refund"),
        fund,
        debit: cents,
        restriction: WITH,
        key,
      },
      { account: bank, fund, credit: cents },
    ],
  });

  if (!ok) {
    throw new Error(`Expected Giving to take it back: ${message}`);
  }

  await settleAll(db);

  return id;
}

export async function heldIn(db: Client, org: Org, { fund, key }: Restriction) {
  const found = rowsIn(
    (await readRestrictions(db, org, { p_fund_id: fund })).restrictions,
  ).find((one) => one.restriction_key === key);

  if (!found) {
    throw new Error(`Expected the restriction ${key}`);
  }

  return found;
}

export const centsHeld = async (db: Client, org: Org, of: Restriction) =>
  readInteger((await heldIn(db, org, of)).held);

export async function dueIn(db: Client, org: Org, fund: string | null = null) {
  return rowsIn(
    (await readRestrictions(db, org, { p_fund_id: fund })).restrictions,
  ).flatMap((one) =>
    rowsIn(one.due).map((due) => ({
      key: readText(one.restriction_key),
      entry: due.entry_id === null ? null : readText(due.entry_id),
      cents: readInteger(due.amount),
      since: readText(due.since),
    })),
  );
}

export async function contentOf(db: Client, id: string) {
  await role(db, null);

  return readRow(
    JSON.parse(
      readText(
        readRow(
          (await db.query(`SELECT content FROM ${ENTRIES} WHERE id = $1`, [id]))
            .rows[0],
        ).content,
      ),
    ),
  );
}

export async function linesOf(db: Client, id: string) {
  await role(db, null);

  return (
    await db.query(
      `SELECT account_role, debit_amount::int AS debit, credit_amount::int AS credit, fund_id,
              donor_restriction, restriction_key, evidence_entry_id, evidence_ordinal,
              evidence_on::text
         FROM ${LINES} WHERE entry_id = $1 ORDER BY ordinal`,
      [id],
    )
  ).rows.map((row) => readRow(row));
}

export async function withoutRight(db: Client, right: string) {
  await role(db, null);

  const holds = `('staff_finance', '${right}'),`;

  const { rows } = await db.query<{ definition: string }>(
    "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS definition",
  );

  const definition = readText(rows[0]?.definition);

  if (!definition.includes(holds)) {
    throw new Error(`Expected finance staff to hold ${right}`);
  }

  await db.query(definition.replace(holds, ""));
}

export const mayOnlyLook = async (db: Client) =>
  await withoutRight(db, "accounting.manage_setup");

export const withoutFinanceAuthority = async (db: Client) =>
  await withoutRight(db, "accounting.confirm_policy");
