import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import { callerOf } from "../issue-1041/accounting-doorway-harness";
import { giftIn, keptBooks } from "../issue-1041/accounting-release-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, attempt, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { entryOf, line, posted, reversing } from "./accounting-entries-harness";
import { act, hardClose, month, softClose } from "./accounting-periods-harness";
import { accountFor } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { rowsOf } from "./native-books-harness";
import { released } from "./posted-gifts-harness";

export const CHECKS = "private.accounting_book_checks";

export const PARTS = "private.accounting_book_check_parts";

export const DUE = "restore_check_due";

export const FAILED = "restore_check_failed";

const ARGUMENTS = {
  read_accounting_book_check: ["p_tenant_id", "p_legal_entity_id"],
  check_accounting_books: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_expected_sequence",
    "p_after_entry_id",
    "p_command_id",
  ],
  confirm_accounting_book_check: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_expected_sequence",
    "p_result_sha256",
    "p_looked_at_months",
    "p_settled",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
  ],
} as const;

type CheckCall = keyof typeof ARGUMENTS;

export const CHECK_CALLS = [
  "read_accounting_book_check",
  "check_accounting_books",
  "confirm_accounting_book_check",
] as const satisfies readonly CheckCall[];

const isCheckCall = (name: string): name is CheckCall => name in ARGUMENTS;

export const checkSql = (call: CheckCall) =>
  `SELECT public.${call}(${ARGUMENTS[call]
    .map((argument, index) => `${argument} => $${index + 1}`)
    .join(", ")}) AS r`;

export async function limitOf(db: Client, call: CheckCall) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT COALESCE(
              (SELECT split_part(s.setting, '=', 2)
                 FROM pg_proc AS p CROSS JOIN LATERAL unnest(p.proconfig) AS s(setting)
                WHERE p.oid = to_regproc('public.' || $1)
                  AND s.setting LIKE 'statement\\_timeout=%'),
              '8s') AS most`,
    [call],
  );

  return readText(readRow(rows[0]).most);
}

export const checkParams = (call: CheckCall, args: JsonObject) =>
  ARGUMENTS[call].map((argument) => args[argument] ?? null);

export async function callChecks(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isCheckCall(name)) {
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
    checkSql(name),
    checkParams(name, args),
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

export function checksServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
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
          async (name, args) => await callChecks(db, who, name, args),
        ),
      },
    }),
  );
}

type Place = Pick<Org, "tenant" | "entity">;

export const holdBooks = async (
  db: Client,
  place: { tenant?: string | null; entity?: string | null } = {},
  reason: string | null = "Restored from the backup of last night.",
) => {
  await role(db, null);

  return await attempt(
    db,
    "SELECT private.hold_native_books($1, $2, $3) AS held",
    [place.tenant ?? null, place.entity ?? null, reason],
  );
};

export async function heldOf(db: Client, org: Place, preparation = 1) {
  await role(db, null);

  return readRow(
    (
      await db.query("SELECT private.native_books_hold($1, $2, $3) AS hold", [
        org.tenant,
        org.entity,
        preparation === 0 ? null : preparation,
      ])
    ).rows[0],
  ).hold;
}

export async function faultsIn(
  db: Client,
  { tenant, entity }: Place,
  preparation = 1,
) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    tenant,
  ]);

  const { rows } = await db.query(
    `SELECT f.fault
       FROM jsonb_array_elements(
              private.native_entry_faults($1, $2, $3, NULL, repeat('f', 32)::uuid)
                || (SELECT b.faults FROM private.native_book_faults($1, $2, $3) AS b)
            ) AS f(fault)`,
    [tenant, entity, preparation],
  );

  await db.query("SELECT set_config('app.current_tenant_id', '', true)");

  return readRows(rows).map(({ fault }) => readRow(fault));
}

export async function readCheck(db: Client, org: Org, who = org.finance) {
  const { data, error } = await callChecks(
    db,
    who,
    "read_accounting_book_check",
    { p_tenant_id: org.tenant, p_legal_entity_id: org.entity },
  );

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

export const listIn = (value: unknown) =>
  readRows(Array.isArray(value) ? value : []);

export const partOf = (
  org: Org,
  sequence: number,
  after: string | null = null,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_expected_sequence: sequence,
  p_after_entry_id: after,
  p_command_id: randomUUID(),
  ...extra,
});

export const sendPart = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => {
  const { data, error } = await callChecks(
    db,
    who,
    "check_accounting_books",
    args,
  );

  return error ? { error: error.code } : readRow(data);
};

export async function checkAll(db: Client, org: Org) {
  const { progress } = await readCheck(db, org);
  const { sequence, complete } = readRow(progress);
  let more = complete !== true;
  let after: string | null = null;

  while (more) {
    const part = readRow(
      await sendPart(db, org, partOf(org, readInteger(sequence), after)),
    );

    if (part.outcome !== "applied") {
      throw new Error("Expected a part");
    }

    after = readText(part.last_entry_id);
    more = part.more === true;
  }

  return readRow((await readCheck(db, org)).result);
}

export const confirming = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
): Promise<JsonObject> => {
  const { progress, result } = await readCheck(db, org);

  return {
    p_tenant_id: org.tenant,
    p_legal_entity_id: org.entity,
    p_expected_sequence: readInteger(readRow(progress).sequence),
    p_result_sha256:
      result === null
        ? "0".repeat(64)
        : readText(readRow(result).result_sha256),
    p_looked_at_months: true,
    p_settled: false,
    p_reason: "I looked at these months.",
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
    ...extra,
  };
};

export const sendConfirm = async (
  db: Client,
  org: Org,
  args: JsonObject,
  who = org.finance,
) => {
  const { data, error } = await callChecks(
    db,
    who,
    "confirm_accounting_book_check",
    args,
  );

  return error ? { error: error.code } : readRow(data);
};

export const confirmCheck = async (
  db: Client,
  org: Org,
  extra: JsonObject = {},
) => await sendConfirm(db, org, await confirming(db, org, extra));

export async function checksOf(db: Client, tenant: string) {
  return (await rowsOf(db, CHECKS, [tenant])).toSorted(
    (a, b) => readInteger(a.sequence) - readInteger(b.sequence),
  );
}

export async function countRows(db: Client, tenant: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM ${CHECKS} WHERE tenant_id = $1) AS checks,
                (SELECT count(*)::int FROM ${PARTS} WHERE tenant_id = $1) AS parts,
                (SELECT count(*)::int FROM private.accounting_entries WHERE tenant_id = $1) AS entries,
                (SELECT count(*)::int FROM private.accounting_entry_lines WHERE tenant_id = $1) AS lines,
                (SELECT count(*)::int FROM private.accounting_period_changes WHERE tenant_id = $1) AS changes`,
        [tenant],
      )
    ).rows[0],
  );
}

export async function exampleBook(db: Client) {
  const org = await keptBooks(db);
  const bank = await accountFor(db, org, "bank");
  const rent = await accountFor(db, org, "expense");
  const owed = await accountFor(db, org, "accrued_expense");
  const { fund } = org;

  const book = {
    org,
    bank,
    rent,
    owed,
    fund,
    general: fund,
    relief: fund,
    expense: rent,
  };

  const accrual = await posted(
    db,
    org,
    entryOf(book, {
      entry_date: month(-3),
      reason: "Rent of the first month, not yet paid.",
      lines: [
        line(rent, fund, "debit", 12_500),
        line(owed, fund, "credit", 12_500),
      ],
    }),
  );

  const reversal = await posted(
    db,
    org,
    reversing(accrual, { entry_date: month(-2) }),
  );

  const gift = await giftIn(db, org, -1);
  await decided(db, org, fund, NO_WORDS_TO_A_FUND);
  const release = await released(db, org);
  await softClose(db, org, month(-3), month(-2));
  await act(db, org, "reopen_to_open", month(-3));
  await softClose(db, org, month(-3), month(-2));
  await hardClose(db, org, month(-3));
  const giftEntry = await entryFor(db, gift);

  return { ...book, accrual, reversal, gift, giftEntry, release };
}

export type ExampleBook = Awaited<ReturnType<typeof exampleBook>>;

export const CLOSED_AGAIN = 5;

export const LAST_CLOSE = 6;

export const onPaper = {
  entries: 3,
  period_changes: LAST_CLOSE,
  last_entry: { entry_date: `${month(-1).slice(0, 8)}10`, amount: 5000 },
  months: [
    {
      period_start: month(-2),
      state: "soft_closed",
      entries: 1,
      newest: { entry_date: month(-2), amount: 12_500 },
    },
    {
      period_start: month(-1),
      state: "open",
      entries: 1,
      newest: { entry_date: `${month(-1).slice(0, 8)}10`, amount: 5000 },
    },
    { period_start: month(0), state: "open", entries: 0, newest: null },
  ],
  closed_month: "refuses",
  findings: [],
  findings_total: 0,
  settled_before: 0,
  can_pass: true,
};

export const rent = (book: ExampleBook, extra: JsonObject = {}): JsonObject =>
  entryOf(book, {
    lines: [
      line(book.rent, book.fund, "debit", 900),
      line(book.bank, book.fund, "credit", 900),
    ],
    ...extra,
  });

export async function behindTheGuards(
  db: Client,
  tables: string[],
  sql: string,
  values: unknown[] = [],
) {
  await role(db, null);
  await db.query("SET LOCAL session_replication_role = 'replica'");

  const { rows } = await db.query(
    `SELECT t.tgrelid::regclass::text AS held_by, quote_ident(t.tgname) AS guard
       FROM pg_trigger AS t
      WHERE NOT t.tgisinternal AND t.tgenabled = 'A'
        AND t.tgrelid = ANY($1::regclass[])`,
    [tables],
  );

  const guards = readRows(rows).map((one) => ({
    table: readText(one.held_by),
    guard: readText(one.guard),
  }));

  for (const { table, guard } of guards) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER ${guard}`);
  }

  await db.query(sql, values);

  for (const { table, guard } of guards) {
    await db.query(`ALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${guard}`);
  }

  await db.query("SET LOCAL session_replication_role = 'origin'");
}

const RULES = "private.accounting_policy_versions";

const withFormerAnswer = async (db: Client, rules: string) => {
  await behindTheGuards(
    db,
    [RULES],
    `UPDATE ${RULES} AS v
        SET content = n.content, content_sha256 = encode(sha256(convert_to(n.content, 'UTF8')), 'hex'),
            rules_version = (n.content::jsonb ->> 'rules_version')::int
       FROM (SELECT b.ctid AS place, jsonb_set(c.content::jsonb,
                      '{choices,native_books,processor_fee_fund}', '"general_fund"')::text AS content
               FROM ${RULES} AS b
              CROSS JOIN LATERAL ${rules} AS c
              WHERE b.content::jsonb #> '{choices,native_books}' IS NOT NULL) AS n
      WHERE v.ctid = n.place`,
  );
};

export const answerBesideTheFund = async (db: Client) => {
  await withFormerAnswer(db, "(SELECT b.content)");
};

export const answerAsBefore = async (db: Client) => {
  await withFormerAnswer(
    db,
    `private.accounting_policy_content(b.source_family, b.contract_version,
       (b.content::jsonb -> 'choices') #- '{native_books,processor_costs}'
         #- '{native_books,processor_fee_fund}')`,
  );
};

const ENTRIES = "private.accounting_entries";

const LINES = "private.accounting_entry_lines";

const AUDIT = "public.audit_logs";

export const rewritten = async (
  db: Client,
  entry: string,
  changes: JsonObject,
  lines: JsonObject = {},
) => {
  if (Object.keys(lines).length > 0) {
    await behindTheGuards(
      db,
      [LINES],
      `UPDATE ${LINES} AS l
          SET restriction_key = m.restriction_key, missionary_id = m.missionary_id,
              evidence_on = m.evidence_on, evidence_ordinal = m.evidence_ordinal,
              expense_function = m.expense_function
         FROM ${LINES} AS o
        CROSS JOIN LATERAL jsonb_populate_record(o, $2) AS m
        WHERE o.entry_id = $1 AND o.ordinal = m.ordinal
          AND l.entry_id = o.entry_id AND l.ordinal = o.ordinal`,
      [entry, lines],
    );
  }

  await behindTheGuards(
    db,
    [ENTRIES, AUDIT],
    `WITH made AS (
       SELECT m.*, private.native_entry_content(m, (
                SELECT jsonb_agg(to_jsonb(l)) FROM ${LINES} AS l WHERE l.entry_id = e.id
              )) AS written
         FROM ${ENTRIES} AS e
        CROSS JOIN LATERAL jsonb_populate_record(e, $2) AS m
        WHERE e.id = $1
     ),
     told AS (
       UPDATE ${AUDIT} AS g
          SET details = g.details || jsonb_build_object(
                'content_sha256', encode(sha256(convert_to(m.written, 'UTF8')), 'hex'))
         FROM made AS m
        WHERE g.resource_id = m.id::text AND g.action = 'accounting_entry_posted'
     )
     UPDATE ${ENTRIES} AS e
        SET origin = m.origin, entry_date = m.entry_date, reason = m.reason,
            correction = m.correction, corrects_entry_id = m.corrects_entry_id,
            content = m.written,
            content_sha256 = encode(sha256(convert_to(m.written, 'UTF8')), 'hex')
       FROM made AS m
      WHERE e.id = m.id`,
    [entry, changes],
  );
};

export const entryFor = async (
  db: Client,
  gift: string,
  event = "gift_posted",
) => {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT e.id FROM ${ENTRIES} AS e
       JOIN private.accounting_posting_intents AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      WHERE i.posted_gift_id = $1 AND i.source_event = $2`,
    [gift, event],
  );

  return readText(readRow(rows[0]).id);
};

export async function underEachHold(
  db: Client,
  org: Org,
  entry: string,
  refuses: (hold: string) => Promise<void>,
) {
  const held = await holdBooks(db, org);

  if (!held.ok) {
    throw new Error("Expected the books to wait");
  }

  await refuses(DUE);
  await behindTheGuards(
    db,
    [ENTRIES],
    `UPDATE ${ENTRIES} SET amount = amount + 1 WHERE id = $1`,
    [entry],
  );
  await checkAll(db, org);
  const answer = await confirmCheck(db, org);

  if (answer.ended !== "failed") {
    throw new Error("Expected a failed check");
  }

  await refuses(FAILED);
}

export const lostEntry = async (db: Client, entry: string) =>
  await behindTheGuards(
    db,
    [ENTRIES, LINES],
    `WITH gone AS (DELETE FROM ${LINES} WHERE entry_id = $1)
     DELETE FROM ${ENTRIES} WHERE id = $1`,
    [entry],
  );

export const lostAudit = async (db: Client, entry: string) =>
  await behindTheGuards(
    db,
    [AUDIT],
    `DELETE FROM ${AUDIT} WHERE resource_id = $1`,
    [entry],
  );

export const storedAgain = async (db: Client, entry: string) =>
  await behindTheGuards(
    db,
    [ENTRIES, LINES],
    `WITH second AS (
       SELECT m.id, to_jsonb(m) AS made, (
                SELECT jsonb_agg(to_jsonb(l)) FROM ${LINES} AS l WHERE l.entry_id = e.id
              ) AS lines
         FROM ${ENTRIES} AS e
        CROSS JOIN LATERAL jsonb_populate_record(e, jsonb_build_object(
          'id', gen_random_uuid(), 'command_id', gen_random_uuid())) AS m
        WHERE e.id = $1
     ),
     written AS (
       SELECT s.*, private.native_entry_content(
                jsonb_populate_record(NULL::${ENTRIES}, s.made), s.lines) AS text
         FROM second AS s
     ),
     stored AS (
       INSERT INTO ${ENTRIES}
       SELECT n.*
         FROM written AS w
        CROSS JOIN LATERAL jsonb_populate_record(NULL::${ENTRIES},
          w.made || jsonb_build_object('content', w.text,
            'content_sha256', encode(sha256(convert_to(w.text, 'UTF8')), 'hex'))) AS n
     )
     INSERT INTO ${LINES}
     SELECT n.*
       FROM written AS w
      CROSS JOIN LATERAL jsonb_array_elements(w.lines) AS l(line)
      CROSS JOIN LATERAL jsonb_populate_record(NULL::${LINES},
        l.line || jsonb_build_object('entry_id', w.id)) AS n`,
    [entry],
  );
