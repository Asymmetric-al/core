import { createHash, randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  LINES as EFFECT_LINES,
  INTENTS,
  copyOfDatabase,
} from "../issue-1041/accounting-effects-harness";
import {
  EVIDENCE,
  RELEASES,
  giftIn,
  listOf,
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addMissionary, mappingOf } from "../issue-1055/fund-mapping-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  giftOn,
  refundReview,
  refunded,
  releasingRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  LINES as ENTRY_LINES,
  entryBooks,
  entryOf,
  plant,
  plantedSpending,
  reversing,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  begun,
  deskOn,
  lastDay,
  matching,
  saving,
  settle as settleBank,
  settling,
} from "./bank-reconciliation-harness";
import { accountFor, adding } from "./chart-of-accounts-harness";
import {
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { ANSWERS } from "./native-books-answers";
import { released } from "./posted-gifts-harness";
import { releaseOf } from "./restrictions-harness";

const FUNCTIONS = `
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

const TABLES = `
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

const REACHES_A_BOOKED_GIFT = [
  "approve_native_books",
  "change_accounting_account",
  "change_bank_matches",
  "create_accounting_release",
  "keep_opening_file",
  "post_accounting_entry",
  "post_restriction_release",
  "prepare_native_books",
  "preview_accounting_entry",
  "preview_restriction_release",
  "read_accounting_books",
  "read_accounting_chart",
  "read_accounting_donor_terms",
  "read_accounting_entries",
  "read_accounting_entry",
  "read_accounting_fund_mapping",
  "read_accounting_periods",
  "read_accounting_refund_review",
  "read_accounting_release",
  "read_accounting_release_review",
  "read_accounting_releases",
  "read_accounting_report",
  "read_accounting_report_gaps",
  "read_accounting_report_lines",
  "read_accounting_restrictions",
  "read_bank_reconciliation",
  "read_bank_reconciliation_list",
  "read_bank_reconciliations",
  "read_finished_bank_reconciliation",
  "read_opening_package",
  "read_restriction_evidence",
  "review_restriction_evidence",
  "save_bank_reconciliation",
  "settle_bank_reconciliation",
];

const TOUCHES_ANOTHER_DIGEST = new Set([
  "abandon_native_books",
  "accept_membership_invitation",
  "activate_accounting_fund_mapping",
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
  "change_recurring_amount",
  "change_remembered_mapping",
  "check_bank_statement",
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
  "create_crm_household",
  "create_crm_organization",
  "create_crm_person",
  "create_eve_launch_manifest",
  "create_member_invitation",
  "create_organization_fund",
  "decide_accounting_donor_terms",
  "decide_contribution_change_request",
  "decide_reviewed_gift_change",
  "discard_data_import",
  "donor_own_receipt_file_download",
  "donor_own_receipt_file_projections",
  "donor_own_receipt_file_states",
  "end_data_import",
  "finish_data_import_upload",
  "import_bank_statement",
  "invite_member",
  "invite_worker",
  "issue_operator_handoff",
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
  "preview_posted_gift_change",
  "read_accounting_policy",
  "read_contribution_approval_policy",
  "read_data_import",
  "read_data_import_file",
  "read_data_import_plan",
  "read_import_batch",
  "read_payout",
  "read_tenant_domain_onboarding",
  "record_data_import_columns",
  "record_data_import_upload_part",
  "record_data_import_value",
  "record_missionary_partner_activity",
  "redeem_account_claim",
  "redeem_recurring_proof",
  "relink_staged_gift_donor",
  "rename_data_import",
  "request_data_import_file_read",
  "request_data_import_plan",
  "request_gift_refund",
  "request_receipt_resend",
  "request_receipt_resends",
  "request_recurring_proof",
  "request_reviewed_gift_change",
  "resolve_parked_provider_work",
  "resume_data_import",
  "resume_import",
  "resume_recurring_gift",
  "reverse_import",
  "review_staged_gift_allocations",
  "save_field_support_person",
  "set_auto_posting_enabled",
  "set_contribution_approval_policy",
  "set_data_import_column_mode",
  "set_deductibility_default",
  "set_fund_deductibility",
  "set_gift_line_deductibility",
  "set_legal_entity_tax_id",
  "set_legal_entity_tax_time_zone",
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
  "update_organization_fund",
  "withdraw_bank_statement",
]);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: no digest tells which worker a gift was for",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const rowsOf = async (sql: string, args: unknown[] = []) => {
      await role(db, null);

      return readRows((await db.query(sql, args)).rows);
    };

    async function booked(
      give = async (
        org: Books,
        lines: { amount: number; missionary: string }[],
      ) => await giftIn(db, org, -1, lines),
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

    type Booked = Awaited<ReturnType<typeof booked>>;

    type Call = { name: string; args: JsonObject; expected?: string };

    const SENT_AS_JSON = new Set([
      "p_answers",
      "p_entry",
      "p_matches",
      "p_release",
      "p_statement",
    ]);

    const callOf = async (who: Staff, { name, args }: Call) => {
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

    const digestsIn = (text: string) =>
      new Set(text.match(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gu));

    const digestOf = (text: string) =>
      createHash("sha256").update(text).digest("hex");

    const HELD = `
      SELECT format('%I.%I', n.nspname, c.relname) AS name
        FROM pg_class AS c
        JOIN pg_namespace AS n ON n.oid = c.relnamespace
        JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attname = 'tenant_id'
       WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
         AND n.nspname IN ('public', 'private', 'authz')
       ORDER BY 1`;

    async function missionariesOf({ org }: Booked) {
      const { missionaries } = await mappingOf(db, org);
      const ids = listOf(missionaries).map(({ id }) => readText(id));
      expect(ids).toHaveLength(3);

      return ids;
    }

    async function heldFor(world: Booked) {
      const { org } = world;
      const texts: string[] = [];

      for (const { name } of await rowsOf(HELD)) {
        const strings = await rowsOf(
          `SELECT s.value #>> '{}' AS text FROM ${readText(name)} AS t,
                  jsonb_path_query(to_jsonb(t), 'strict $.** ? (@.type() == "string")') AS s(value)
            WHERE t.tenant_id = $1`,
          [org.tenant],
        );

        texts.push(...strings.map(({ text }) => readText(text)));
      }

      const requests = await rowsOf(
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

      const page = await missionariesOf(world);

      const aboutOneGift = texts.filter(
        (text) => !page.every((id) => text.includes(id)),
      );

      return {
        given: new Map(aboutOneGift.map((text) => [digestOf(text), text])),
        stored: new Set(texts.map(digestOf)),
        written,
      };
    }

    type Held = Awaited<ReturnType<typeof heldFor>>;

    const DRAWN =
      /(?:"(\w+)": )?"([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|\d{4}-\d\d-\d\dT[^"]+)"/gu;

    const isKnown = (value: string, known: string) =>
      known.includes(value) ||
      known.includes(value.replace(/\.?0*Z$/u, "+00:00"));

    const unknownIn = (text: string, known: string, hidden: string) =>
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

    const told = (fits: string[], ids: string[]) =>
      fits.length < ids.length ? fits : [];

    async function whoFits(
      world: Booked,
      held: Held,
      digest: string,
      known: string,
    ) {
      const text = held.given.get(digest);
      const ids = await missionariesOf(world);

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

    async function hadItBeen(world: Booked, missionary: string) {
      await role(db, null);

      for (const table of [
        ENTRY_LINES,
        EFFECT_LINES,
        "public.posted_gift_lines",
      ]) {
        await db.query(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
        await db.query(
          `UPDATE ${table} SET missionary_id = $2 WHERE tenant_id = $1 AND missionary_id IS NOT NULL`,
          [world.org.tenant, missionary],
        );
      }
    }

    async function answerHadItBeen(
      world: Booked,
      who: Staff,
      call: Call,
      missionary: string,
    ) {
      await role(db, null);
      await db.query("SAVEPOINT had_it_been");
      await hadItBeen(world, missionary);
      const answer = await callOf(who, call);
      await role(db, null);
      await db.query("ROLLBACK TO SAVEPOINT had_it_been");

      return digestsIn(JSON.stringify(answer));
    }

    function callsFor(
      { books, org, bank, statement, reconciliation }: Booked,
      functions: Awaited<ReturnType<typeof rowsOf>>,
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

      const letGo = releaseOf(restriction, [
        { passedOn: month(-1), cents: 7500 },
      ]);

      return [
        ...readers,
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
          name: "settle_bank_reconciliation",
          args: settling(org, old, "reopen"),
          expected: '"outcome":"',
        },
        {
          name: "change_accounting_account",
          args: adding(org),
          expected: '"outcome":"applied"',
        },
        {
          name: "read_opening_package",
          args: { ...place, p_preparation: 1 },
          expected: '"ok":true',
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

    async function tablesOf(who: Staff) {
      const seen: string[] = [];

      for (const { name, columns } of await rowsOf(TABLES)) {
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

    it("knows every function a signed-in person may call that reaches a booked gift or touches a digest", async () => {
      const functions = await rowsOf(FUNCTIONS);

      const named = (rows: typeof functions) =>
        [...new Set(rows.map(({ name }) => readText(name)))].toSorted();

      expect(
        named(functions.filter(({ books }) => books === true)),
      ).toStrictEqual(REACHES_A_BOOKED_GIFT);
      expect(
        named(
          functions.filter(
            ({ books, digest }) => digest === true && books !== true,
          ),
        ).filter((name) => !TOUCHES_ANOTHER_DIGEST.has(name)),
        "a new function digests something: read of what, then name it in TOUCHES_ANOTHER_DIGEST",
      ).toStrictEqual([]);
    });

    it.each(["finance", "admin"] as const)(
      "gives a person of %s no digest that fits one missionary better than another",
      (kind) =>
        inTx(db, async () => {
          const world = await booked();
          const { org, quiet, gift } = world;
          const who = org[kind];
          const functions = await rowsOf(FUNCTIONS);

          const answers = [
            JSON.stringify(await reviewOf(db, org, null, null, who)),
          ];

          const asked = releasing(org, await reviewOf(db, org), {
            p_posted_gift_ids: [gift],
          });

          const made = await release(db, org, asked, who);
          expect(made).toMatchObject({ outcome: "applied" });
          answers.push(
            JSON.stringify(made),
            JSON.stringify(await release(db, org, asked, who)),
          );
          await settle(db);

          const [entry] = await rowsOf(
            `SELECT id, content FROM ${ENTRIES} WHERE tenant_id = $1`,
            [org.tenant],
          );

          const [stored] = await rowsOf(
            `SELECT r.review_sha256, i.intent_content, a.content AS evidence, a.content_sha256 AS evidence_sha256
               FROM ${RELEASES} AS r
               JOIN ${INTENTS} AS i ON i.tenant_id = r.tenant_id
               JOIN ${EVIDENCE} AS a ON a.tenant_id = r.tenant_id
              WHERE r.tenant_id = $1`,
            [org.tenant],
          );

          const calls = callsFor(
            world,
            functions,
            readText(readRow(made).release_id),
            readText(entry?.id),
          );

          const called = new Set(calls.map(({ name }) => name));

          expect(
            REACHES_A_BOOKED_GIFT.filter((name) => !called.has(name)),
          ).toStrictEqual([]);

          const given: { call: Call; digests: Set<string> }[] = [];

          for (const call of calls) {
            const answer = await callOf(who, call);
            const text = JSON.stringify(answer);
            expect(text, call.name).toContain(call.expected);
            answers.push(text);
            given.push({ call, digests: digestsIn(text) });
          }

          const shown = await rowsOf(
            "SELECT id, posted_gift_id FROM public.posted_gift_lines WHERE tenant_id = $1",
            [org.tenant],
          );

          const known = [
            ...answers,
            await tablesOf(who),
            JSON.stringify(shown),
            JSON.stringify(calls),
          ].join("\n");

          const held = await heldFor(world);
          const ids = await missionariesOf(world);
          const found: [string, string[]][] = [];

          for (const digest of digestsIn(known)) {
            const fits = await whoFits(world, held, digest, known);

            if (fits.length > 0) {
              found.push([digest, fits]);
            }
          }

          for (const { call, digests } of given) {
            const madeNow = [...digests].filter(
              (digest) => !held.given.has(digest) && !held.written.has(digest),
            );

            if (madeNow.length > 0) {
              const each = new Map<string, Set<string>>();

              for (const id of ids) {
                each.set(id, await answerHadItBeen(world, who, call, id));
              }

              for (const digest of madeNow) {
                const fits = told(
                  ids.filter((id) => each.get(id)?.has(digest)),
                  ids,
                );

                if (fits.length > 0) {
                  found.push([call.name, fits]);
                }
              }
            }
          }

          expect(found).toStrictEqual([]);

          expect(
            given.some(
              ({ call, digests }) =>
                call.name === "preview_accounting_entry" && digests.size > 0,
            ),
          ).toBe(true);

          const content = readText(entry?.content);
          const intent = readText(stored?.intent_content);
          const evidence = readText(stored?.evidence);

          expect(unknownIn(content, known, quiet)).toStrictEqual(
            expect.arrayContaining(["content_seal", "posting_intent_id"]),
          );
          expect(unknownIn(intent, known, quiet)).toStrictEqual(["id"]);
          expect(unknownIn(evidence, known, quiet)).toStrictEqual(
            expect.arrayContaining(["posting_intent_id"]),
          );

          const everything = `${known}${content}${intent}${evidence}`;

          for (const digest of [
            digestOf(content),
            readText(stored?.review_sha256),
            readText(stored?.evidence_sha256),
          ]) {
            expect(known).toContain(digest);
            await expect(
              whoFits(world, held, digest, everything),
            ).resolves.toStrictEqual([quiet]);
          }

          const withoutText = [
            ...known.matchAll(/"(\w+)":"([0-9a-f]{64})"/gu),
          ].flatMap(([, name, digest = ""]) =>
            held.written.has(digest) && !held.stored.has(digest) ? [name] : [],
          );

          expect([...new Set(withoutText)]).toStrictEqual(["reason_sha256"]);
        }),
      180_000,
    );

    it.each(["finance", "admin"] as const)(
      "gives a person of %s no digest of a refund that fits one missionary better than another",
      (kind) =>
        inTx(db, async () => {
          const given: Gift[] = [];

          const world = await booked(async (books, lines) => {
            const gift = await giftOn(
              db,
              books,
              `${month(-1).slice(0, 8)}10`,
              lines,
            );

            given.push(gift);

            return gift.gift;
          });

          const { org, quiet } = world;
          const [posted] = given;

          if (!posted) {
            throw new Error("Expected the gift to be posted");
          }

          const who = org[kind];
          await confirmCorrections(db, org, FIRST_OPEN);
          await released(db, org);
          await refunded(db, org, posted, 3000, `${month(-1).slice(0, 8)}28`);

          const answers = [
            JSON.stringify(await refundReview(db, org, {}, who)),
          ];

          const asked = releasingRefunds(org, await refundReview(db, org));
          const made = await release(db, org, asked, who);
          expect(made).toMatchObject({ outcome: "applied" });
          answers.push(
            JSON.stringify(made),
            JSON.stringify(await release(db, org, asked, who)),
          );
          await settle(db);

          const texts = await rowsOf(
            `SELECT e.id, e.content, i.intent_content
               FROM ${ENTRIES} AS e
               JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
              WHERE e.tenant_id = $1 AND i.source_event = 'refund'`,
            [org.tenant],
          );

          expect(texts).toHaveLength(1);

          const calls = callsFor(
            world,
            await rowsOf(FUNCTIONS),
            readText(readRow(made).release_id),
            readText(texts[0]?.id),
          );

          for (const call of calls) {
            answers.push(JSON.stringify(await callOf(who, call)));
          }

          const shown = await rowsOf(
            "SELECT id, posted_gift_id FROM public.posted_gift_lines WHERE tenant_id = $1",
            [org.tenant],
          );

          const known = [
            ...answers,
            await tablesOf(who),
            JSON.stringify(shown),
            JSON.stringify(calls),
          ].join("\n");

          const held = await heldFor(world);
          const found: string[][] = [];

          for (const digest of digestsIn(known)) {
            const fits = await whoFits(world, held, digest, known);

            if (fits.length > 0) {
              found.push(fits);
            }
          }

          expect(found).toStrictEqual([]);

          const content = readText(texts[0]?.content);
          const intent = readText(texts[0]?.intent_content);
          expect(known).toContain(digestOf(content));

          const everything = `${known}${content}${intent}${JSON.stringify(await rowsOf(`SELECT intent_content FROM ${INTENTS} WHERE tenant_id = $1`, [org.tenant]))}`;

          await expect(
            whoFits(world, held, digestOf(content), everything),
          ).resolves.toStrictEqual([quiet]);
        }),
      180_000,
    );

    it("gives every entry a random value of its own, also one without a missionary, and lets nobody but the owner read it", () =>
      inTx(db, async () => {
        const { org } = await booked();
        await released(db, org);
        await giftIn(db, org, -2, [{ amount: 900 }]);
        await decided(db, org, org.fund, "no_words_saved");
        await released(db, org, {}, month(-2));

        const seals = await rowsOf(
          `SELECT content_seal AS seal, content::jsonb ->> 'content_seal' AS written
             FROM ${ENTRIES} WHERE tenant_id = $1`,
          [org.tenant],
        );

        expect(seals).toHaveLength(2);
        expect(new Set(seals.map(({ seal }) => seal)).size).toBe(2);
        expect(seals.every(({ seal, written: text }) => seal === text)).toBe(
          true,
        );

        const { rows } = await db.query(
          `SELECT r.rolname AS role, c.name AS column
             FROM pg_roles AS r, unnest(ARRAY['content', 'content_seal']) AS c(name)
            WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
              AND has_column_privilege(r.oid, '${ENTRIES}'::regclass, c.name, 'select')`,
        );

        expect(rows).toStrictEqual([]);

        for (const change of [
          "content_seal = gen_random_uuid()",
          "content_seal = NULL",
        ]) {
          await expect(
            attempt(
              db,
              `UPDATE ${ENTRIES} SET ${change} WHERE tenant_id = $1`,
              [org.tenant],
            ),
          ).resolves.toMatchObject({ ok: false });
        }
      }));

    it("refuses an entry of this version without the value or with another one than its text, and a text of an older version for a new entry", () =>
      inTx(db, async () => {
        const books = await entryBooks(db);
        const lines = plantedSpending(books, books.general);

        await expect(
          plant(db, books.org, { lines, seal: null }),
        ).resolves.toMatchObject({
          ok: false,
          constraint: "accounting_entries_seal_check",
        });

        const other = randomUUID();

        await expect(
          plant(db, books.org, {
            lines,
            text: (content) =>
              content.replace(
                /"content_seal": "[^"]+"/u,
                `"content_seal": "${other}"`,
              ),
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_differs_from_its_text",
        });

        const older = await plant(db, books.org, {
          lines,
          seal: null,
          text: (content) =>
            content.replace('"native_entry.v4"', '"native_entry.v3"'),
        });

        expect(older).toMatchObject({
          ok: false,
          message: "accounting_entry_differs_from_its_text",
        });
      }));
  },
);
