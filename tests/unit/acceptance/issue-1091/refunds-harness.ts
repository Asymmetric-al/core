import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { toJsonObject } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  INTENTS,
  LINES,
  UNITS,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  EVIDENCE,
  RELEASES,
  callReleases,
  keptBooks,
  listOf,
  mapFunds,
  release,
  settle,
} from "../issue-1041/accounting-release-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { Line as GivenLine } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES } from "../issue-3702/accounting-entries-harness";
import { month, opensIn } from "../issue-3702/accounting-periods-harness";
import {
  GRAPH,
  MISSIONARY_MIGRATION,
  graphFrom,
} from "../issue-3702/missionary-gifts-harness";
import type { Graph } from "../issue-3702/missionary-gifts-harness";
import { confirmNativePolicy } from "../issue-3702/native-books-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  givingKit,
  opened,
  saved,
} from "../issue-3702/openings-harness";
import { released } from "../issue-3702/posted-gifts-harness";

export type Line = GivenLine & { fee?: true };

export const REFUNDS_MIGRATION = "20270357366794_al1091_refunds.sql";

export async function todayOf(db: Client, { entity }: { entity: string }) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT (now() AT TIME ZONE tax_time_zone)::date::text AS day
       FROM public.legal_entities WHERE id = $1`,
    [entity],
  );

  return readText(readRow(rows[0]).day);
}

export const dayIn = (offset: number, day: number) =>
  `${month(offset).slice(0, 8)}${String(day).padStart(2, "0")}`;

export const noonOf = (date: string) => `${date}T12:00:00Z`;

export type Gift = Awaited<ReturnType<ReturnType<typeof givingKit>["posted"]>>;

export async function refundBooks(
  db: Client,
  corrections: JsonObject | null = FIRST_OPEN,
) {
  const org = await keptBooks(db);

  if (corrections) {
    const answer = await confirmCorrections(db, org, corrections);

    if (answer.outcome !== "applied") {
      throw new Error(`Expected correction rules: ${JSON.stringify(answer)}`);
    }
  }

  return org;
}

export const UNNAMED = (org: Books) => [
  carried(BANK, org.fund, 10_000),
  carried(NET_ASSETS, org.fund, -10_000),
];

export async function booksWithAnOpening(
  db: Client,
  carriedFor: (
    org: Books,
    gift: string,
  ) => JsonObject[] | Promise<JsonObject[]> = UNNAMED,
  linesFor: (org: Books) => Line[] | Promise<Line[]> = () => [
    { amount: 10_000 },
  ],
) {
  const org = await effectsKit(db).books({ confirmed: false, ready: true });
  await grantAllEntities(db, org.admin);
  await saved(db, org, []);
  await confirmNativePolicy(db, org, {
    opening_restriction_evidence: "accountant_schedule",
  });
  const gift = await giftOn(db, org, dayIn(-4, 10), await linesFor(org));
  await saved(db, org, await carriedFor(org, gift.gift), {
    answers: opensIn(month(-3)),
    attested: true,
  });
  await opened(db, org);
  await mapFunds(db, org);
  await confirmCorrections(db, org, FIRST_OPEN);

  return { org, gift };
}

export async function pageOf(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT donation_id AS id FROM public.posted_gifts WHERE id = $1",
    [gift],
  );

  return readText(readRow(rows[0]).id);
}

export const giftOn = async (
  db: Client,
  org: Books,
  date: string,
  lines: Line[] = [{ amount: 10_000 }],
): Promise<Gift> => await givingKit(db).posted(org, noonOf(date), lines);

export async function booked(
  db: Client,
  org: Books,
  date: string,
  lines?: Line[],
): Promise<Gift> {
  const gift = await giftOn(db, org, date, lines);
  await released(db, org, {}, `${date.slice(0, 8)}01`);

  return gift;
}

export async function refunded(
  db: Client,
  org: Books,
  { stage }: Pick<Gift, "stage">,
  cents: number,
  date: string,
  id?: string,
) {
  const told = await givingKit(db).refund(org, stage, {
    status: "succeeded",
    cents,
    at: noonOf(date),
    created: noonOf(date),
    id,
  });

  return told.id;
}

export async function refundFailed(
  db: Client,
  org: Books,
  { stage }: Pick<Gift, "stage">,
  cents: number,
  date: string,
  id: string,
) {
  await givingKit(db).refund(org, stage, {
    status: "failed",
    cents,
    at: noonOf(date),
    created: noonOf(date),
    id,
  });
}

export async function factOf(
  db: Client,
  gift: string,
  refund: string,
  kind: "refund_reversal" | "refund_reinstatement" = "refund_reversal",
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT private.accounting_refund_fact_id($1, $2, $3) AS id",
    [gift, `${refund}/`, kind],
  );

  return readText(readRow(rows[0]).id);
}

export const askRefunds = async (
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) =>
  await callReleases(db, who, "read_accounting_refund_review", {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_period_start: null,
    p_after_refund_id: null,
    p_refunds: null,
    ...extra,
  });

export async function refundReview(
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data, error } = await askRefunds(db, org, extra, who);

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  return readRow(data);
}

type Review = Awaited<ReturnType<typeof refundReview>>;

export const statesIn = (review: Review) =>
  listOf(review.refunds).map(({ event, state, reason, accounting_date }) => [
    event,
    state,
    reason,
    accounting_date,
  ]);

export const stateOf = async (
  db: Client,
  org: Books,
  extra: JsonObject = {},
  who = org.finance,
) => statesIn(await refundReview(db, org, extra, who));

export const waitsFor = (reason: string, event = "refund") => [
  [event, "waits", reason, null],
];

export const releasingRefunds = (
  org: Books,
  review: Review,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_posted_gift_ids: null,
  p_review_sha256: readText(review.review_sha256),
  p_reason: "The refunds of the month are checked.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  p_refunds: listOf(review.refunds)
    .filter(({ state }) => state === "in")
    .map((refund) => ({
      refund_id: readText(refund.refund_id),
      treatment: refund.treatment === null ? null : readText(refund.treatment),
    })),
  ...extra,
});

export async function releaseRefunds(
  db: Client,
  org: Books,
  asked: JsonObject = {},
  extra: JsonObject = {},
  who = org.finance,
) {
  const review = await refundReview(db, org, asked, who);

  if (review.review_sha256 === null) {
    throw new Error(
      `Nothing to release: ${JSON.stringify([review.refunds, review.blocks])}`,
    );
  }

  const answer = await release(
    db,
    org,
    releasingRefunds(org, review, extra),
    who,
  );

  if (!("outcome" in answer) || answer.outcome !== "applied") {
    throw new Error(`Expected a release: ${JSON.stringify(answer)}`);
  }

  await settle(db);

  return readText(answer.release_id);
}

export type Booked = [
  event: string,
  accountRole: string,
  fund: string,
  cents: number,
  restriction: string,
];

export async function bookedFor(
  db: Client,
  gift: string,
): Promise<{ event: string; date: string; lines: unknown[][] }[]> {
  await role(db, null);

  const rows = readRows(
    (
      await db.query(
        `SELECT i.source_event AS event, e.entry_date::text AS date, (
                  SELECT jsonb_agg(jsonb_build_array(
                           l.account_role, l.fund_id,
                           COALESCE(l.credit_amount, -l.debit_amount), l.donor_restriction)
                         ORDER BY l.ordinal)
                    FROM private.accounting_entry_lines AS l
                   WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id) AS lines
           FROM ${ENTRIES} AS e
           JOIN ${INTENTS} AS i
             ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
          WHERE i.posted_gift_id = $1 AND i.source_event LIKE 'refund%'
          ORDER BY e.posted_at`,
        [gift],
      )
    ).rows,
  );

  return rows.map(({ event, date, lines }) => ({
    event: readText(event),
    date: readText(date),
    lines: Array.isArray(lines) ? lines : [],
  }));
}

export async function standingOf(db: Client, org: Books, gift: string) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    org.tenant,
  ]);

  return readRows(
    (
      await db.query(
        `SELECT stands_as, sum(amount)::int AS cents
           FROM private.accounting_gift_standing($1, $2, '[]')
          GROUP BY stands_as ORDER BY stands_as`,
        [org.tenant, gift],
      )
    ).rows,
  ).map(({ stands_as, cents }) => [stands_as, cents]);
}

const DIMENSIONS = {
  processor_clearing: {
    activity: null,
    purpose: null,
    donor_restriction: null,
    support_condition: null,
  },
  conditional_gift_liability: {
    activity: "contribution",
    purpose: "gift",
    donor_restriction: "not_applicable",
    support_condition: "conditional",
  },
  agent_gift_liability: {
    activity: "held_for_others",
    purpose: "gift",
    donor_restriction: "not_applicable",
    support_condition: "not_applicable",
  },
  promise_receivable: {
    activity: "contribution",
    purpose: "gift",
    donor_restriction: "not_applicable",
    support_condition: "not_applicable",
  },
  contribution_income: {
    activity: "contribution",
    purpose: "gift",
    donor_restriction: "without_donor_restrictions",
    support_condition: "unconditional",
  },
} as const satisfies Record<string, JsonObject>;

export interface Effect {
  accountRole: keyof typeof DIMENSIONS;
  side: "debit" | "credit";
  cents: number;
}

const COMMIT_CHECKS = [
  [INTENTS, "accounting_posting_intents_complete"],
  [INTENTS, "accounting_posting_intents_released"],
  [ENTRIES, "accounting_entries_complete"],
  [ENTRIES, "accounting_entries_released"],
  [ENTRIES, "accounting_entries_restrictions"],
];

async function turnCommitChecks(db: Client, how: "DISABLE" | "ENABLE ALWAYS") {
  for (const [table, trigger] of COMMIT_CHECKS) {
    await db.query(`ALTER TABLE ${table} ${how} TRIGGER ${trigger}`);
  }
}

export async function whileTriggersRest<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await db.query("SET LOCAL session_replication_role = replica");
  await turnCommitChecks(db, "DISABLE");
  const answer = await run();
  await role(db, null);
  await turnCommitChecks(db, "ENABLE ALWAYS");
  await db.query("SET LOCAL session_replication_role = origin");

  return answer;
}

export async function plantLaterEntry(
  db: Client,
  gift: string,
  effects: Effect[],
) {
  await role(db, null);
  await db.query(
    `ALTER TABLE ${INTENTS} DROP CONSTRAINT IF EXISTS accounting_posting_intents_event_check,
       DROP CONSTRAINT IF EXISTS accounting_posting_intents_fact_check`,
  );
  const intent = randomUUID();
  const entry = randomUUID();

  const lines = effects.map(({ accountRole, side, cents }, index) => ({
    ordinal: index + 1,
    account_role: accountRole,
    [`${side}_amount`]: cents,
    ...DIMENSIONS[accountRole],
  }));

  await whileTriggersRest(db, async () => {
    await db.query(
      `INSERT INTO ${INTENTS}
       SELECT (jsonb_populate_record(i, jsonb_build_object(
                'id', $2::uuid, 'source_event', 'later_effect',
                'source_fact_id', $2::uuid, 'command_id', $2::uuid))).*
         FROM ${INTENTS} AS i WHERE i.posted_gift_id = $1 AND i.source_event = 'gift_posted'`,
      [gift, intent],
    );
    await db.query(
      `INSERT INTO ${ENTRIES}
       SELECT (jsonb_populate_record(e, jsonb_build_object(
                'id', $2::uuid, 'posting_intent_id', $3::uuid, 'command_id', $2::uuid,
                'content_seal', $2::uuid))).*
         FROM ${ENTRIES} AS e
         JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
        WHERE i.posted_gift_id = $1 AND i.source_event = 'gift_posted'`,
      [gift, entry, intent],
    );
    await db.query(
      `INSERT INTO ${LINES}
         (tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount,
          credit_amount, activity, purpose, fund_id, donor_restriction, support_condition)
       SELECT i.tenant_id, i.id, l.ordinal, 'later:' || l.ordinal, i.currency, l.account_role,
              l.debit_amount, l.credit_amount, l.activity, l.purpose, g.fund_id,
              l.donor_restriction, l.support_condition
         FROM ${INTENTS} AS i
         JOIN public.posted_gift_lines AS g ON g.posted_gift_id = i.posted_gift_id AND g.line_number = 1
        CROSS JOIN jsonb_to_recordset($2::jsonb) AS l(
              ordinal INTEGER, account_role TEXT, debit_amount BIGINT, credit_amount BIGINT,
              activity TEXT, purpose TEXT, donor_restriction TEXT, support_condition TEXT)
        WHERE i.id = $1`,
      [intent, JSON.stringify(lines)],
    );
    await db.query(
      `INSERT INTO ${UNITS}
         (tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
          posted_gift_line_id, amount, disposition, covered_by_ordinal)
       SELECT i.tenant_id, i.id, i.posted_gift_id, i.legal_entity_id, i.currency, g.id,
              COALESCE(l.debit_amount, l.credit_amount), 'included', l.ordinal
         FROM ${INTENTS} AS i
         JOIN ${LINES} AS l ON l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
         JOIN public.posted_gift_lines AS g ON g.posted_gift_id = i.posted_gift_id AND g.line_number = 1
        WHERE i.id = $1 AND l.account_role <> 'processor_clearing'`,
      [intent],
    );
    await db.query(
      `INSERT INTO private.accounting_entry_lines
         (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
          fund_id, donor_restriction)
       SELECT e.tenant_id, e.id, l.ordinal, a.account_id, l.account_role, l.debit_amount,
              l.credit_amount, l.fund_id, COALESCE(l.donor_restriction, 'not_applicable')
         FROM ${ENTRIES} AS e
         JOIN ${LINES} AS l ON l.tenant_id = e.tenant_id AND l.posting_intent_id = e.posting_intent_id
         JOIN private.accounting_accounts AS a
           ON a.tenant_id = e.tenant_id AND a.legal_entity_id = e.legal_entity_id
          AND a.native_preparation = e.native_preparation AND a.account_role = l.account_role
        WHERE e.id = $1`,
      [entry],
    );
  });
}

export async function plantLaterEntryOfUse(
  db: Client,
  org: Pick<Books, "tenant" | "fund">,
  gift: string,
) {
  await plantLaterEntry(db, gift, []);
  await db.query("SET LOCAL session_replication_role = replica");
  await db.query(
    `INSERT INTO private.accounting_entry_lines
       (tenant_id, entry_id, ordinal, account_id, account_role, debit_amount, credit_amount,
        fund_id, donor_restriction, restriction_key, evidence_on)
     SELECT e.tenant_id, e.id, v.ordinal, a.account_id, a.account_role, v.debit, v.credit,
            $2, v.restriction, given.restriction_key,
            CASE WHEN given.restriction_key IS NOT NULL THEN e.entry_date - 1 END
       FROM private.accounting_entries AS e
       JOIN private.accounting_posting_intents AS i
         ON i.id = e.posting_intent_id AND i.source_event = 'later_effect'
       JOIN private.accounting_accounts AS a
         ON a.tenant_id = e.tenant_id AND a.account_role = 'release_from_restriction'
      CROSS JOIN (VALUES (1, 8000::bigint, NULL::bigint, 'with_donor_restrictions'),
                         (2, NULL, 8000, 'without_donor_restrictions'))
              AS v(ordinal, debit, credit, restriction)
       LEFT JOIN private.accounting_entry_lines AS given
         ON given.tenant_id = e.tenant_id AND given.fund_id = $2
        AND given.donor_restriction = v.restriction
        AND given.restriction_key IS NOT NULL
      WHERE e.tenant_id = $1`,
    [org.tenant, org.fund],
  );
  await db.query("SET LOCAL session_replication_role = origin");
}

export async function recordedAt(
  db: Client,
  gift: string,
  kind: "refund_reversal" | "refund_reinstatement",
  at: string,
) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await db.query(
    "ALTER TABLE public.posted_gift_entries DISABLE TRIGGER posted_gift_entries_no_mutate",
  );
  await db.query(
    `UPDATE public.posted_gift_entries SET created_at = ${at}
      WHERE posted_gift_id = $1 AND entry_kind = $2`,
    [gift, kind],
  );
}

export async function approvedAt(db: Client, tenant: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT decided_at::text AS at FROM private.accounting_native_decisions
      WHERE tenant_id = $1 AND outcome = 'approved'`,
    [tenant],
  );

  return readText(readRow(rows[0]).at);
}

export async function postedAfterTheApproval(
  db: Client,
  org: Books,
  gift: string,
  later = "+ interval '1 millisecond'",
) {
  const at = await approvedAt(db, org.tenant);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
  await db.query(
    "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
  );
  await db.query(
    `UPDATE public.posted_gifts SET created_at = $2::timestamptz ${later} WHERE id = $1`,
    [gift, at],
  );
  await db.query(
    "ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_mutate",
  );
}

export async function entriesOfGifts(db: Client) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT (seq_tup_read + idx_tup_fetch)::int AS read FROM pg_stat_xact_user_tables
      WHERE relid = 'public.posted_gift_entries'::regclass`,
  );

  return Number(readRow(rows[0]).read);
}

export async function withoutTheRight(
  db: Client,
  bundle: string,
  right: string,
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS body",
  );

  const body = readText(readRow(rows[0]).body);
  const line = `('${bundle}', '${right}'),`;

  if (!body.includes(line)) {
    throw new Error(`${bundle} does not hold ${right}`);
  }

  await db.query(body.replace(line, ""));
}

export async function factOfTheRefund(db: Client, gift: string) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT private.accounting_refund_fact_id(posted_gift_id, source_key, entry_kind) AS id
       FROM public.posted_gift_entries
      WHERE posted_gift_id = $1 AND entry_kind = 'refund_reversal'`,
    [gift],
  );

  return readText(readRow(rows[0]).id);
}

export async function rowsOf(db: Client, table: string, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT to_jsonb(t) AS r FROM ${table} AS t WHERE tenant_id = $1 ORDER BY to_jsonb(t)::text`,
        [tenant],
      )
    ).rows,
  ).map(({ r }) => toJsonObject(readRow(r)));
}

async function plantedRows(db: Client, tenant: string) {
  const graph = graphFrom(
    JSON.stringify(Object.fromEntries(GRAPH.map((table) => [table, []]))),
  );

  for (const table of GRAPH) {
    graph[table] = await rowsOf(db, table, tenant);
  }

  return graph;
}

export async function graphOfRelease(
  db: Client,
  org: Books,
  releases: () => Promise<string>,
): Promise<Graph> {
  await settle(db);
  await db.query("SAVEPOINT before_release");
  const before = await plantedRows(db, org.tenant);
  await releases();
  const after = await plantedRows(db, org.tenant);
  await db.query("ROLLBACK TO SAVEPOINT before_release");

  for (const table of GRAPH) {
    const known = new Set(before[table].map((row) => JSON.stringify(row)));
    after[table] = after[table].filter(
      (row) => !known.has(JSON.stringify(row)),
    );
  }

  return after;
}

export const refundGraph = async (
  db: Client,
  org: Books,
  asked: JsonObject = {},
) => await graphOfRelease(db, org, () => releaseRefunds(db, org, asked));

const DIGESTS = [
  [INTENTS, "intent_content", "intent_sha256"],
  [INTENTS, "effect_content", "effect_sha256"],
  [INTENTS, "coverage_content", "coverage_sha256"],
  [RELEASES, "mapping_coverage_content", "mapping_coverage_sha256"],
  [RELEASES, "review_content", "review_sha256"],
  [ENTRIES, "content", "content_sha256"],
  [EVIDENCE, "content", "content_sha256"],
] as const;

export function withItsDigests(graph: Graph) {
  let text = JSON.stringify(graph);

  for (const [table, name, digest] of DIGESTS) {
    for (const row of graphFrom(text)[table]) {
      if (row[digest] === null) {
        continue;
      }

      text = text.replaceAll(
        readText(row[digest]),
        createHash("sha256").update(readText(row[name])).digest("hex"),
      );
    }
  }

  return graphFrom(text);
}

const NUMBER = /^\d+$/u;

const standingAlone = (number: string) =>
  new RegExp(
    String.raw`(?<![\da-f]|[\da-f]-)${number}(?![\da-f]|-[\da-f])`,
    "gu",
  );

type Swap = [from: string, to: string];

export function swappedIn(text: string, ...swaps: Swap[]) {
  let told = text;

  for (const [from, to] of swaps) {
    const next = told.replaceAll(
      NUMBER.test(from) ? standingAlone(from) : from,
      to,
    );

    if (next === told) {
      throw new Error(`Nothing to swap for ${from}`);
    }

    told = next;
  }

  return told;
}

export const reworded = (graph: Graph, ...swaps: Swap[]) =>
  withItsDigests(graphFrom(swappedIn(JSON.stringify(graph), ...swaps)));

export async function underThirdRules<Answer>(
  db: Client,
  run: () => Promise<Answer>,
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT pg_get_functiondef('private.accounting_policy_content(text, integer, jsonb)'::regprocedure) AS source",
  );

  const [third] =
    /CREATE OR REPLACE FUNCTION private\.accounting_policy_content\(.*?\n\$\$;/su.exec(
      readFileSync(
        new URL(
          `../../../../supabase/migrations/${MISSIONARY_MIGRATION}`,
          import.meta.url,
        ),
        "utf-8",
      ),
    ) ?? [];

  if (!third) {
    throw new Error("Expected the third rules");
  }

  await db.query(third);
  const answer = await run();
  await role(db, null);
  await db.query(readText(readRow(rows[0]).source));

  return answer;
}
