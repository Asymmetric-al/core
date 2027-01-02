import { createHash, randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { expect } from "vitest";

import { LINES as EFFECT_LINES } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { giftIn, listOf } from "../issue-1041/accounting-release-harness";
import { addMissionary, mappingOf } from "../issue-1055/fund-mapping-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
  entryOf,
  reversing,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  begun,
  deskOn,
  lastDay,
  linking,
  matching,
  saving,
  settle as settleBank,
  settling,
} from "./bank-reconciliation-harness";
import { accountFor, adding } from "./chart-of-accounts-harness";
import { transferOf } from "./fund-transfers-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { conditionMet } from "./named-entries-harness";
import { ANSWERS } from "./native-books-answers";
import { releaseOf } from "./restrictions-harness";

export const FUNCTIONS = `
  WITH RECURSIVE own AS (
    SELECT p.oid, n.nspname || '.' || p.proname AS name, p.proname, p.proargnames::text[] AS args,
           p.prosrc || ' ' || pg_get_function_result(p.oid) AS body,
           n.nspname = 'public' AND has_function_privilege('authenticated', p.oid, 'execute') AS open
      FROM pg_proc AS p
      JOIN pg_namespace AS n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private', 'tenant_guard', 'authz') AND p.prokind = 'f'
  ), call AS (
    SELECT DISTINCT o.oid AS caller, c.oid AS callee
      FROM own AS o
     CROSS JOIN LATERAL regexp_matches(
       o.body, '((?:public|private|tenant_guard|authz)\\.[a-z0-9_]+)\\s*\\(', 'g') AS m
      JOIN own AS c ON c.name = m[1]
  ), reached AS (
    SELECT oid AS root, oid FROM own WHERE open
    UNION
    SELECT r.root, c.callee FROM reached AS r JOIN call AS c ON c.caller = r.oid
  )
  SELECT root.proname AS name, root.args,
         bool_or(o.body ~* 'sha256|digest') AS digest,
         bool_or(o.body ~ 'private\\.accounting_(entries|entry_lines|effect_lines|posting_intents|coverage_units|releases|release_gifts|evidence_artifacts)\\M') AS books
    FROM reached AS r
    JOIN own AS o ON o.oid = r.oid
    JOIN own AS root ON root.oid = r.root
   GROUP BY root.oid, root.proname, root.args
   ORDER BY root.proname COLLATE "C", root.oid`;

export const TABLES = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name,
         string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS columns
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relkind IN ('r', 'v', 'm', 'p')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND has_schema_privilege('authenticated', n.oid, 'usage')
     AND has_column_privilege('authenticated', c.oid, a.attnum, 'select')
   GROUP BY 1 ORDER BY 1`;

export const REACHES_A_BOOKED_GIFT = [
  "accept_bank_evidence_change",
  "approve_native_books",
  "change_accounting_account",
  "change_bank_matches",
  "check_accounting_books",
  "confirm_accounting_book_check",
  "create_accounting_release",
  "hard_close_accounting_period",
  "import_accounting_journals",
  "keep_opening_file",
  "link_bank_ledger",
  "post_accounting_entry",
  "post_fund_transfer",
  "post_named_entry",
  "post_restriction_release",
  "prepare_native_books",
  "preview_accounting_entry",
  "preview_fund_transfer",
  "preview_named_entry",
  "preview_restriction_release",
  "preview_settled_money",
  "preview_settled_payout",
  "read_accounting_book_check",
  "read_accounting_books",
  "read_accounting_chart",
  "read_accounting_close",
  "read_accounting_cost_review",
  "read_accounting_donor_terms",
  "read_accounting_entries",
  "read_accounting_entry",
  "read_accounting_fund_mapping",
  "read_accounting_payout_review",
  "read_accounting_periods",
  "read_accounting_placed_gifts",
  "read_accounting_refund_review",
  "read_accounting_release",
  "read_accounting_release_review",
  "read_accounting_releases",
  "read_accounting_report",
  "read_accounting_report_gaps",
  "read_accounting_report_lines",
  "read_accounting_restrictions",
  "read_accounting_year_export",
  "read_bank_evidence_changes",
  "read_bank_reconciliation",
  "read_bank_reconciliation_list",
  "read_bank_reconciliations",
  "read_finished_bank_reconciliation",
  "read_fund_loans",
  "read_money_to_settle",
  "read_named_entry_choices",
  "read_opening_package",
  "read_payout",
  "read_processor_money",
  "read_restriction_evidence",
  "record_opening_fund_loan",
  "review_restriction_evidence",
  "save_bank_reconciliation",
  "settle_bank_reconciliation",
  "settle_payout",
  "settle_processor_money",
];

export const TOUCHES_ANOTHER_DIGEST = new Set([
  "abandon_native_books",
  "accept_membership_invitation",
  "activate_accounting_fund_mapping",
  "activate_support_address_setup",
  "add_partner",
  "add_sealed_care_file",
  "allow_agent_connection",
  "apply_posted_gift_item",
  "apply_reviewed_gift_item",
  "approve_and_post_staged_gift",
  "begin_accounting_connection",
  "cancel_data_import_upload",
  "cancel_recurring",
  "cancel_recurring_staff",
  "cancel_support_address_setup",
  "change_recurring_amount",
  "change_remembered_mapping",
  "check_bank_statement",
  "close_field_account_cycle",
  "close_organization_fund",
  "commit_import",
  "complete_eve_replay_artifact",
  "confirm_accounting_connection",
  "confirm_accounting_policy",
  "confirm_data_import",
  "confirm_data_import_file_encoding",
  "confirm_import_addresses",
  "consume_accounting_connection",
  "correct_posted_gift",
  "count_data_import_people",
  "create_crm_household",
  "create_crm_organization",
  "create_crm_person",
  "create_eve_launch_manifest",
  "create_member_invitation",
  "create_organization_fund",
  "decide_accounting_donor_terms",
  "decide_accounting_placed_gifts",
  "decide_contribution_change_request",
  "decide_reviewed_gift_change",
  "discard_data_import",
  "donor_own_receipt_file_download",
  "donor_own_receipt_file_projections",
  "donor_own_receipt_file_states",
  "end_data_import",
  "erase_person",
  "finish_data_import_upload",
  "import_bank_statement",
  "invite_member",
  "invite_worker",
  "issue_operator_handoff",
  "let_in_older_support_mail",
  "missionary_task_command",
  "open_bank_statement_file",
  "open_data_import_plan",
  "open_opening_file",
  "open_sealed_care_file",
  "parked_provider_work",
  "pause_recurring_gift",
  "pending_bank_statement_file",
  "pending_opening_file",
  "pending_sealed_care_file",
  "pin_organization_fund",
  "place_accounting_login",
  "prepare_reimbursement_package",
  "preview_posted_gift_change",
  "preview_worker_restriction",
  "read_accounting_policy",
  "read_contribution_approval_policy",
  "read_data_import",
  "read_data_import_file",
  "read_data_import_plan",
  "read_field_account_close",
  "read_field_account_cycles",
  "read_import_batch",
  "read_public_old_address",
  "read_public_release",
  "read_public_site",
  "read_tenant_domain_onboarding",
  "record_data_import_columns",
  "record_data_import_upload_part",
  "record_data_import_value",
  "record_missionary_partner_activity",
  "redeem_account_claim",
  "redeem_recurring_proof",
  "register_support_address_setup",
  "relink_staged_gift_donor",
  "rename_data_import",
  "repair_site_address",
  "request_data_import_file_read",
  "request_data_import_plan",
  "request_gift_refund",
  "request_receipt_resend",
  "request_receipt_resends",
  "request_recurring_proof",
  "request_reviewed_gift_change",
  "request_site_publish",
  "resolve_parked_provider_work",
  "resume_data_import",
  "resume_import",
  "resume_recurring_gift",
  "reverse_import",
  "review_site_page_branch",
  "review_staged_gift_allocations",
  "save_field_support_person",
  "save_support_address_setup",
  "set_auto_posting_enabled",
  "set_card_fee_setting",
  "set_contribution_approval_policy",
  "set_data_import_column_clear",
  "set_data_import_column_mode",
  "set_deductibility_default",
  "set_fund_deductibility",
  "set_gift_line_deductibility",
  "set_legal_entity_tax_id",
  "set_legal_entity_tax_time_zone",
  "set_missionary_gift_statement",
  "set_organization_fund_code",
  "set_organization_fund_shortcuts",
  "set_organization_fund_visibility",
  "set_recurring_pm",
  "skip_recurring_gift",
  "staff_receipt_file_projection",
  "stage_accounting_connection",
  "start_cms_media_upload",
  "start_data_import",
  "start_data_import_upload",
  "start_domain_verification",
  "start_import_dry_run",
  "support_admit_reply",
  "support_prepare_reply",
  "support_reply_desk",
  "update_organization_fund",
  "web_studio_links_to_page",
  "web_studio_menu_placements",
  "web_studio_menu_placements_v2",
  "web_studio_menu_preview",
  "web_studio_page_links",
  "withdraw_bank_statement",
  "withdraw_site_page_to",
]);

export const rowsOfOn = async (
  db: Client,
  sql: string,
  args: unknown[] = [],
) => {
  await role(db, null);

  return readRows((await db.query(sql, args)).rows);
};

export async function bookedOn(
  db: Client,
  give = async (org: Books, lines: { amount: number; missionary: string }[]) =>
    await giftIn(db, org, -1, lines),
) {
  const { org, program } = await missionBooks(db);

  const quiet = await addMissionary(db, org, "Quiet Worker", {
    level: "restricted",
    alias: "Friend",
  });

  await assigned(db, org, { [quiet]: program });

  const gift = await give(org, [{ amount: 7500, missionary: quiet }]);

  await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);

  const books = {
    org,
    general: readText(org.fund),
    relief: program,
    bank: await accountFor(db, org, "bank"),
    expense: await accountFor(db, org, "expense"),
  };

  const { bank } = await deskOn(db, org, books.general, program);
  const statement = { end_date: lastDay(-2), closing_balance: 0 };
  const reconciliation = await begun(db, org, bank, statement);

  await expect(
    settleBank(db, org, reconciliation, "finish"),
  ).resolves.toMatchObject({ outcome: "applied" });

  return { books, org, quiet, gift, bank, statement, reconciliation };
}

export type Booked = Awaited<ReturnType<typeof bookedOn>>;

export type Call = { name: string; args: JsonObject; expected?: string };

const SENT_AS_JSON = new Set([
  "p_answers",
  "p_attestation",
  "p_entry",
  "p_matches",
  "p_payout",
  "p_release",
  "p_statement",
  "p_transfer",
]);

export const callOfOn = async (
  db: Client,
  who: Staff,
  { name, args }: Call,
) => {
  const names = Object.keys(args);

  return await asCaller(
    db,
    who,
    `SELECT public.${name}(${names.map((one, index) => `${one} => $${index + 1}`).join(", ")}) AS r`,
    names.map((one) =>
      SENT_AS_JSON.has(one) ? JSON.stringify(args[one]) : args[one],
    ),
  );
};

export const digestsIn = (text: string) =>
  new Set(text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gu));

export const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const HELD = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
   WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND n.nspname IN ('public', 'private', 'authz')
   ORDER BY 1`;

export async function missionariesOfOn(db: Client, { org }: Booked) {
  const { missionaries } = await mappingOf(db, org);
  const ids = listOf(missionaries).map(({ id }) => readText(id));
  expect(ids).toHaveLength(3);

  return ids;
}

export async function heldForOn(db: Client, world: Booked) {
  const { org } = world;
  const texts: string[] = [];

  for (const { name } of await rowsOfOn(db, HELD)) {
    const strings = await rowsOfOn(
      db,
      `SELECT s.value #>> '{}' AS text FROM ${readText(name)} AS t,
              jsonb_path_query(to_jsonb(t), 'strict $.** ? (@.type() == "string")') AS s(value)
        WHERE t.tenant_id = $1`,
      [org.tenant],
    );

    texts.push(...strings.map(({ text }) => readText(text)));
  }

  const requests = await rowsOfOn(
    db,
    `SELECT private.native_entry_request(jsonb_build_object(
              'entry_date', c.content -> 'entry_date', 'entry_kind', c.content -> 'entry_kind',
              'reason', c.content -> 'reason', 'posting_intent_id', c.content -> 'posting_intent_id',
              'lines', (SELECT jsonb_agg(
                          l - ARRAY['ordinal', 'account_id', 'expense_function', 'activity_region']
                            || CASE WHEN l ->> 'credit_amount' IS NULL
                                 THEN '{"donor_restriction": null}'::jsonb ELSE '{}'::jsonb END
                          ORDER BY n)
                          FROM jsonb_array_elements(c.content -> 'lines') WITH ORDINALITY AS a(l, n))
            ))::text AS request
       FROM (SELECT content::jsonb AS content FROM ${ENTRIES} WHERE tenant_id = $1) AS c`,
    [org.tenant],
  );

  const written = digestsIn(texts.join("\n"));
  texts.push(...requests.map(({ request }) => readText(request)));

  const page = await missionariesOfOn(db, world);

  const aboutOneGift = texts.filter(
    (text) => !page.every((id) => text.includes(id)),
  );

  return {
    given: new Map(aboutOneGift.map((text) => [digestOf(text), text])),
    stored: new Set(texts.map(digestOf)),
    written,
  };
}

export type Held = Awaited<ReturnType<typeof heldForOn>>;

const DRAWN =
  /(?:"(\w+)": )?"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[^"]+)"/gu;

const isKnown = (value: string, known: string) =>
  known.includes(value) || known.includes(value.replace(/\.?0*Z$/u, "+00:00"));

export const unknownIn = (text: string, known: string, hidden: string) =>
  [...text.matchAll(DRAWN)].flatMap((match) => {
    const [name = "", value = ""] = match.slice(1);

    return value === hidden || isKnown(value, known) ? [] : [name];
  });

function guessed(
  text: string,
  given: Held["given"],
  known: string,
  quiet: string,
  missionary: string,
): string {
  return text
    .replaceAll(DRAWN, (all: string, _: unknown, value: string) =>
      value === quiet || isKnown(value, known)
        ? all
        : all.replace(`"${value}"`, "null"),
    )
    .replaceAll(quiet, missionary)
    .replaceAll(/(?<=")[0-9a-f]{64}(?=")/gu, (digest) => {
      const inner = given.get(digest);

      return inner === undefined
        ? digest
        : digestOf(guessed(inner, given, known, quiet, missionary));
    });
}

export const told = (fits: string[], ids: string[]) =>
  fits.length < ids.length ? fits : [];

export async function whoFitsOn(
  db: Client,
  world: Booked,
  held: Held,
  digest: string,
  known: string,
) {
  const text = held.given.get(digest);
  const ids = await missionariesOfOn(db, world);

  return text === undefined
    ? []
    : told(
        ids.filter(
          (id) =>
            digestOf(guessed(text, held.given, known, world.quiet, id)) ===
            digest,
        ),
        ids,
      );
}

async function hadItBeen(db: Client, world: Booked, missionary: string) {
  await role(db, null);

  for (const table of [ENTRY_LINES, EFFECT_LINES, "public.posted_gift_lines"]) {
    await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
    await db.query(
      `UPDATE ${table} SET missionary_id = $2 WHERE tenant_id = $1 AND missionary_id IS NOT NULL`,
      [world.org.tenant, missionary],
    );
  }
}

export async function answerHadItBeenOn(
  db: Client,
  world: Booked,
  who: Staff,
  call: Call,
  missionary: string,
) {
  await role(db, null);
  await db.query("SAVEPOINT had_it_been");
  await hadItBeen(db, world, missionary);
  const answer = await callOfOn(db, who, call);
  await role(db, null);
  await db.query("ROLLBACK TO SAVEPOINT had_it_been");

  return digestsIn(JSON.stringify(answer));
}

export function callsFor(
  { books, org, bank, statement, reconciliation }: Booked,
  functions: Awaited<ReturnType<typeof rowsOfOn>>,
  releaseId: string,
  entry: string,
): Call[] {
  const place = { p_tenant_id: org.tenant, p_legal_entity_id: org.entity };

  const command = () => ({
    ...place,
    p_command_id: randomUUID(),
    p_correlation_id: randomUUID(),
  });

  const known = new Map<string, Json>(
    Object.entries({
      ...place,
      p_release_id: releaseId,
      p_entry_id: entry,
      p_source_family: "posted_contributions",
      p_contract_version: 1,
      p_period_start: month(-1),
      p_first_month: month(-1),
      p_last_month: month(-1),
      p_first_day: month(-1),
      p_last_day: month(0),
      p_mark_entry_id: entry,
      p_mark_entries: 1,
      p_chart_roles: ["contribution_income"],
      p_with_earlier: true,
      p_limit: 50,
      p_offset: 0,
      p_skip: 0,
      p_set_aside_skip: 0,
      p_reconciliation_id: reconciliation,
      p_sequence: 1,
      p_list: "books",
      p_only_open: false,
      p_toward_missionaries: true,
      p_year_start: month(-1),
      p_part: "year",
    }),
  );

  const readers = functions
    .filter(({ name }) =>
      /^read_(?:accounting|(?:finished_)?bank)_/u.test(readText(name)),
    )
    .map(({ name, args }) => ({
      name: readText(name),
      args: Object.fromEntries(
        (Array.isArray(args) ? args : [])
          .map(readText)
          .map((one) => [one, known.get(one) ?? null]),
      ),
      expected: '"ok":true',
    }));

  const old = { id: reconciliation, revision: 1 };
  const reversal = reversing(entry);

  const correction = entryOf(books, {
    correction: "adjustment",
    corrects_entry_id: entry,
  });

  const restriction = {
    fund: books.relief,
    key: NO_WORDS_TO_MISSIONARIES,
  };

  const act = conditionMet([{ line: randomUUID(), cents: 7500 }]);
  const letGo = releaseOf(restriction, [{ passedOn: month(-1), cents: 7500 }]);
  const move = transferOf(books, restriction, books.general, 7500);

  return [
    ...readers,
    { name: "read_fund_loans", args: place, expected: '"loans":' },
    {
      name: "record_opening_fund_loan",
      args: {
        ...command(),
        p_opening_entry_id: entry,
        p_lender_id: books.general,
        p_borrower_id: books.relief,
        p_amount: 100,
      },
      expected: '"outcome":"refused"',
    },
    {
      name: "read_named_entry_choices",
      args: { ...place, p_entry_id: entry, p_after_gift_id: null },
      expected: '"parts":',
    },
    {
      name: "preview_named_entry",
      args: { ...place, p_act: act },
      expected: '"preview_sha256":"',
    },
    {
      name: "post_named_entry",
      args: {
        ...command(),
        p_act: act,
        p_preview_sha256: "0".repeat(64),
      },
      expected: '"outcome":"',
    },
    {
      name: "import_accounting_journals",
      args: {
        ...command(),
        p_request: { action: "mapping", source: "Payroll" },
      },
      expected: '"outcome":"mapping"',
    },
    {
      name: "read_restriction_evidence",
      args: {
        ...place,
        p_fund_id: books.relief,
        p_after_entry_id: null,
        p_after_ordinal: null,
      },
      expected: '"lines":',
    },
    {
      name: "preview_restriction_release",
      args: { ...place, p_release: letGo },
      expected: '"preview_sha256":"',
    },
    {
      name: "post_restriction_release",
      args: {
        ...command(),
        p_release: letGo,
        p_preview_sha256: "0".repeat(64),
      },
      expected: '"outcome":"refused"',
    },
    {
      name: "review_restriction_evidence",
      args: {
        ...command(),
        p_finding: "not_released",
        p_fund_id: books.relief,
        p_restriction_key: NO_WORDS_TO_MISSIONARIES,
        p_evidence_entry_id: entry,
        p_evidence_ordinal: 1,
        p_reason: "Paid from the government grant.",
      },
      expected: '"outcome":"refused"',
    },
    ...[
      reversal,
      correction,
      entryOf(books),
      entryOf(books, { entry_kind: "adjusting" }),
    ].map((p_entry) => ({
      name: "preview_accounting_entry",
      args: { ...place, p_entry },
      expected: '"preview_sha256":"',
    })),
    {
      name: "preview_accounting_entry",
      args: {
        ...place,
        p_entry: entryOf(books, { entry_kind: "release" }),
      },
      expected: "accounting_entry_invalid",
    },
    ...[reversal, correction].map((p_entry) => ({
      name: "post_accounting_entry",
      args: { ...command(), p_entry, p_preview_sha256: "0".repeat(64) },
      expected: "entry_from_source",
    })),
    {
      name: "preview_fund_transfer",
      args: { ...place, p_transfer: move },
      expected: '"preview_sha256":"',
    },
    {
      name: "post_fund_transfer",
      args: {
        ...command(),
        p_transfer: move,
        p_preview_sha256: "0".repeat(64),
      },
      expected: '"outcome":"refused"',
    },
    {
      name: "create_accounting_release",
      args: {
        ...command(),
        p_posted_gift_ids: [randomUUID()],
        p_review_sha256: "0".repeat(64),
        p_reason: "The month is checked.",
      },
      expected: "not_found",
    },
    {
      name: "save_bank_reconciliation",
      args: saving(org, bank, statement, old),
      expected: '"outcome":"',
    },
    {
      name: "change_bank_matches",
      args: matching(org, old, [], [randomUUID()]),
      expected: '"outcome":"',
    },
    {
      name: "accept_bank_evidence_change",
      args: {
        ...command(),
        p_reconciliation_id: reconciliation,
        p_expected_revision: 1,
        p_changes_sha256: "0".repeat(64),
        p_reason: "The bank only corrected the wording.",
      },
      expected: '"outcome":"',
    },
    {
      name: "settle_bank_reconciliation",
      args: settling(org, old, "reopen"),
      expected: '"outcome":"',
    },
    {
      name: "hard_close_accounting_period",
      args: {
        ...command(),
        p_period_start: month(-1),
        p_expected_revision: 0,
        p_view_sha256: "0".repeat(64),
        p_attestation: { confirmed: [], cards: [], cards_text: "" },
        p_reason: "The month is checked.",
      },
      expected: '"outcome":"stale"',
    },
    {
      name: "change_accounting_account",
      args: adding(org),
      expected: '"outcome":"applied"',
    },
    {
      name: "check_accounting_books",
      args: {
        ...place,
        p_expected_sequence: 1,
        p_after_entry_id: null,
        p_command_id: randomUUID(),
      },
      expected: "books_not_held",
    },
    {
      name: "confirm_accounting_book_check",
      args: {
        ...command(),
        p_expected_sequence: 1,
        p_result_sha256: "0".repeat(64),
        p_looked_at_months: true,
        p_settled: false,
        p_reason: null,
      },
      expected: "books_not_held",
    },
    {
      name: "read_opening_package",
      args: { ...place, p_preparation: 1 },
      expected: '"ok":true',
    },
    {
      name: "link_bank_ledger",
      args: linking(org, bank, books.bank.id, 1),
      expected: "link_is_used",
    },
    {
      name: "read_money_to_settle",
      args: place,
      expected: '"outcome":"found"',
    },
    {
      name: "preview_settled_money",
      args: {
        ...place,
        p_money: { money_id: randomUUID(), confirm: true },
      },
      expected: "not_found",
    },
    {
      name: "settle_processor_money",
      args: {
        ...command(),
        p_money: { money_id: randomUUID(), confirm: true },
        p_review_sha256: "0".repeat(64),
        p_reason: "The provider's letter says what it was.",
      },
      expected: "not_found",
    },
    {
      name: "preview_settled_payout",
      args: {
        ...place,
        p_payout: { fact_id: randomUUID(), take_back: true },
      },
      expected: "not_found",
    },
    {
      name: "settle_payout",
      args: {
        ...command(),
        p_payout: { fact_id: randomUUID(), take_back: true },
        p_review_sha256: "0".repeat(64),
        p_reason: "The bank statement says whose it is.",
      },
      expected: "not_found",
    },
    {
      name: "read_processor_money",
      args: place,
      expected: '"ok":true',
    },
    {
      name: "read_payout",
      args: { ...place, p_payout_id: "po_1", p_after: null, p_limit: 50 },
      expected: "not_found",
    },
    {
      name: "keep_opening_file",
      args: {
        ...place,
        p_file_id: randomUUID(),
        p_shows: "accountant_schedule",
        p_label: "Closing balances",
        p_correlation_id: randomUUID(),
      },
      expected: '"ok":',
    },
    {
      name: "prepare_native_books",
      args: {
        ...command(),
        p_expected_preparation: 0,
        p_answers: ANSWERS,
        p_attested: true,
        p_attestation_sha256: "0".repeat(64),
      },
      expected: '"outcome":"',
    },
    {
      name: "approve_native_books",
      args: {
        ...command(),
        p_preparation: 1,
        p_content_sha256: "0".repeat(64),
        p_accepted: true,
        p_reason: "Our board agreed.",
      },
      expected: '"outcome":"',
    },
  ];
}

export async function tablesOfOn(db: Client, who: Staff) {
  const seen: string[] = [];

  for (const { name, columns } of await rowsOfOn(db, TABLES)) {
    const answer = await asCaller(
      db,
      who,
      `SELECT to_jsonb(t) AS r FROM (SELECT ${readText(columns)} FROM ${readText(name)}) AS t`,
    );

    if (answer.ok) {
      seen.push(JSON.stringify(answer.rows));
    }
  }

  return seen.join("\n");
}
