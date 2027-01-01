import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { POST as claimantRoute } from "../../../../packages/api/src/field-accounts/expenses/own-expenses";
import {
  GET as readRoute,
  POST as reviewRoute,
} from "../../../../packages/api/src/field-accounts/expenses/submitted";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { giveEntity } from "../issue-1141/command-scope-harness";
import {
  OWN_LOGINS,
  claimAudits,
  claimOrg,
  claimantFor,
  committed,
  committedClaims,
  decide,
  decision,
  decisionRows,
  expense,
  ownExpense,
  ownExpenses,
  send,
  sentExpense,
  sentExpenses,
  write,
} from "../issue-1184/expense-claim-harness";
import {
  reviewerFor,
  save,
  turningOff,
} from "../issue-1184/expense-program-harness";
import { reimbursements } from "../issue-1212/claim-payment-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  cardPaid,
  find,
  findings,
  sentAgain,
  waiting,
} from "./card-finding-harness";

const MIGRATION = "20270357366857_al1195_expense_card_findings.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };
const INVALID = { outcome: "invalid" };
const STALE = { outcome: "stale" };
const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };
const PAID_BY_CARD = { outcome: "blocked", reason: "paid_by_card" };
const OWN = { outcome: "blocked", reason: "own_expense" };

const asking = {
  disposition: "needs_information",
  note: "The organization paid USD 36.01 by card. Please submit only what you paid.",
};

const cardArguments = (
  tenant: string,
  body: ReturnType<typeof cardPaid>,
  changes: JsonObject = {},
) => ({
  p_tenant_id: tenant,
  p_submission_id: body.submissionId,
  p_claim_id: body.claimId,
  p_version: body.version,
  p_currency: body.currency,
  p_amount_minor: body.amountMinor,
  p_command_id: body.commandId,
  p_correlation_id: randomUUID(),
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrated database",
  () => {
    expect(ADMIN_URL).toBeTruthy();
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1195: what the organization's card paid stays out of an expense, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("owes nothing for the 137.42 the card paid, also when the claimant sends it again and the reviewer approves what waits", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);

        await expect(
          find(db, org.reviewer, cardPaid(first, 13_742)),
        ).resolves.toEqual({
          outcome: "applied",
          claimId: first.claimId,
          version: 1,
          disposition: "rejected",
        });

        await expect(sentAgain(db, org, first)).resolves.toEqual(PAID_BY_CARD);

        const inFrontOfReviewer = await sentExpense(
          db,
          org.reviewer,
          first.claimId,
        );

        expect(inFrontOfReviewer).toMatchObject({
          version: 1,
          changedSince: true,
          cardLimitMinor: 0,
          decision: { disposition: "rejected", cardPaidMinor: 13_742 },
        });
        await expect(
          decide(db, org.reviewer, inFrontOfReviewer.submissionId),
        ).resolves.toEqual(STALE);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 0, 0]);
      });
    });

    it("takes each finding off what is still claimed: 36.01, then 20.00 more, then owes the last 81.41 once", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimant, reviewer } = org;
        const first = await waiting(db, org);
        const { claimId } = first;

        await expect(
          find(db, reviewer, cardPaid(first, 3601)),
        ).resolves.toMatchObject({
          outcome: "applied",
          disposition: "needs_information",
        });

        await expect(sentAgain(db, org, first)).resolves.toEqual(PAID_BY_CARD);
        await expect(
          sentAgain(db, org, { claimId, version: 2 }, { amountMinor: 10_142 }),
        ).resolves.toEqual(PAID_BY_CARD);
        await expect(ownExpense(db, claimant, claimId)).resolves.toMatchObject({
          version: 3,
          cardLimitMinor: 10_141,
          sent: { version: 1, decision: { cardPaidMinor: 3601 } },
        });
        await expect(
          sentAgain(db, org, { claimId, version: 3 }, { amountMinor: 10_141 }),
        ).resolves.toMatchObject({ outcome: "applied", version: 4 });

        const second = await sentExpense(db, reviewer, claimId);
        expect(second).toMatchObject({
          version: 4,
          cardLimitMinor: 10_141,
          previousSubmission: { version: 1, amountMinor: 13_742 },
          previousDecision: {
            disposition: "needs_information",
            note: "The organization paid USD 36.01 by card. Please submit only what you paid.",
            cardPaidMinor: 3601,
          },
          decision: null,
        });

        await expect(
          find(db, reviewer, cardPaid(second, 10_142)),
          "no more than what this version still claims",
        ).resolves.toEqual(INVALID);
        await expect(
          find(db, reviewer, cardPaid(second, 2000)),
        ).resolves.toMatchObject({ outcome: "applied", version: 4 });
        await expect(
          sentAgain(db, org, second, { amountMinor: 8142 }),
        ).resolves.toEqual(PAID_BY_CARD);
        await expect(
          sentAgain(db, org, { claimId, version: 5 }, { amountMinor: 8141 }),
        ).resolves.toMatchObject({ outcome: "applied", version: 6 });

        const third = await sentExpense(db, reviewer, claimId);
        await expect(
          decide(db, reviewer, third.submissionId),
        ).resolves.toMatchObject({ outcome: "applied", version: 6 });

        const { amounts } = await reimbursements(db, org.finance, "ready");
        expect(amounts).toMatchObject([
          { claimId, owedMinor: 8141, payeeId: claimant.party },
        ]);
        expect(amounts).toHaveLength(1);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([3, 1, 1]);

        const by = {
          currency: "usd",
          evidence: "recorded_by_reviewer",
          disposition: "needs_information",
          recorded_by: reviewer.user,
          recorded_by_assignment_id: reviewer.assignment,
        };

        const kept = await findings(db, org.tenant);
        expect(kept).toMatchObject([
          { ...by, version: 1, amount_minor: 3601 },
          { ...by, version: 4, amount_minor: 2000 },
        ]);
        expect(3601 + 2000 + 8141).toBe(first.amountMinor);
      });
    });

    it("keeps the limit through an ordinary question about a lower amount", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        const { claimId } = first;
        await find(db, org.reviewer, cardPaid(first, 3601));
        await sentAgain(db, org, first, { amountMinor: 6000 });
        const second = await sentExpense(db, org.reviewer, claimId);
        await decide(db, org.reviewer, second.submissionId, {
          disposition: "needs_information",
          note: "Which shop was this?",
        });

        await expect(sentAgain(db, org, second)).resolves.toEqual(PAID_BY_CARD);
        await expect(
          sentAgain(db, org, { claimId, version: 3 }, { amountMinor: 10_141 }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          sentExpense(db, org.reviewer, claimId),
        ).resolves.toMatchObject({
          version: 4,
          cardLimitMinor: 10_141,
          previousDecision: {
            note: "Which shop was this?",
            cardPaidMinor: null,
          },
        });
      });
    });

    it("lets a claimant who paid 137.42 at the same shop on the same day be paid for it, and tells neither about the other", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await claimantFor(db, org);
        const onTheCard = await waiting(db, org);
        const sameAgain = await waiting(db, org);
        const theirs = await waiting(db, { ...org, claimant: other });
        await find(db, org.reviewer, cardPaid(onTheCard, 13_742));

        for (const { submissionId } of [sameAgain, theirs]) {
          await expect(
            decide(db, org.reviewer, submissionId),
          ).resolves.toMatchObject({ outcome: "applied" });
        }

        const { amounts } = await reimbursements(db, org.finance, "ready");
        expect(
          amounts
            .map(({ claimId, owedMinor }) => `${claimId} ${owedMinor}`)
            .toSorted(),
        ).toEqual(
          [`${sameAgain.claimId} 13742`, `${theirs.claimId} 13742`].toSorted(),
        );

        const seen = await ownExpenses(db, other);
        expect(seen.expenses).toMatchObject([
          { claimId: theirs.claimId, cardLimitMinor: null },
        ]);
        expect(JSON.stringify(seen)).not.toContain("by card");
      });
    });

    it("repeats its answer to a repeated command, and refuses that command for anything else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        const neighbour = await waiting(db, org);
        const body = cardPaid(first, 3601);
        const { commandId } = body;
        const applied = await find(db, org.reviewer, body);
        const again = { ...applied, outcome: "exact_replay" };
        await expect(find(db, org.reviewer, body)).resolves.toEqual(again);
        await sentAgain(db, org, first, { amountMinor: 10_141 });
        await expect(find(db, org.reviewer, body)).resolves.toEqual(again);

        for (const changed of [
          { ...body, amountMinor: 3602 },
          cardPaid(neighbour, 3601, { commandId }),
        ]) {
          await expect(find(db, org.reviewer, changed)).resolves.toEqual(
            REUSED,
          );
        }

        await expect(
          decide(db, org.reviewer, neighbour.submissionId, { commandId }),
        ).resolves.toEqual(REUSED);

        const plain = decision(neighbour.submissionId, asking);
        await decide(db, org.reviewer, neighbour.submissionId, plain);
        await expect(
          find(
            db,
            org.reviewer,
            cardPaid(neighbour, 3601, { commandId: plain.commandId }),
          ),
          "the words of an ordinary decision are no finding",
        ).resolves.toEqual(REUSED);
        await expect(findings(db, org.tenant)).resolves.toHaveLength(1);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([2, 0, 0]);
      });
    });

    it("shows the reviewer the words of an earlier decision, takes no finding from them, and lets the reviewer record one", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        await decide(db, org.reviewer, first.submissionId, asking);
        await expect(sentAgain(db, org, first)).resolves.toMatchObject({
          outcome: "applied",
        });
        const second = await sentExpense(db, org.reviewer, first.claimId);
        expect(second).toMatchObject({
          version: 2,
          cardLimitMinor: null,
          previousDecision: { note: asking.note, cardPaidMinor: null },
        });
        await expect(findings(db, org.tenant)).resolves.toEqual([]);

        await expect(
          find(db, org.reviewer, cardPaid(second, 3601)),
        ).resolves.toMatchObject({ outcome: "applied", version: 2 });
        await expect(sentAgain(db, org, second)).resolves.toEqual(PAID_BY_CARD);
      });
    });

    it("keeps a finding about a part when the claimant can't answer now, by declining the expense", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        await save(db, org.finance, turningOff(org, 1));
        await expect(
          decide(db, org.reviewer, first.submissionId, asking),
        ).resolves.toEqual({ outcome: "blocked", reason: "cannot_answer" });
        await expect(
          find(db, org.reviewer, cardPaid(first, 3601)),
        ).resolves.toMatchObject({
          outcome: "applied",
          disposition: "rejected",
        });
        await expect(findings(db, org.tenant)).resolves.toMatchObject([
          { amount_minor: 3601, disposition: "rejected" },
        ]);
        await expect(
          sentExpense(db, org.reviewer, first.claimId),
        ).resolves.toMatchObject({ cardLimitMinor: 10_141 });
      });
    });

    it.each(OWN_LOGINS)(
      "lets nobody record a finding on their own expense, linked through %s",
      async (_through, link) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const first = await waiting(db, org);
          const colleague = await reviewerFor(db, org);
          await link(db, org.tenant, colleague.user, org.claimant.party);
          await expect(
            find(db, colleague, cardPaid(first, 3601)),
          ).resolves.toEqual(OWN);
          await link(db, org.tenant, org.reviewer.user, org.claimant.party);
          await expect(
            find(db, org.reviewer, cardPaid(first, 3601)),
          ).resolves.toEqual(OWN);
          await expect(
            find(db, org.claimant, cardPaid(first, 3601)),
          ).resolves.toEqual(NOT_FOUND);
          await expect(findings(db, org.tenant)).resolves.toEqual([]);
          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            0, 0, 0,
          ]);
        });
      },
    );

    it("answers another organization's, another legal entity's and mismatched expenses alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const foreign = await claimOrg(db);
        const theirs = await waiting(db, foreign);
        const ours = await waiting(db, org);
        const neighbour = await waiting(db, org);
        const elsewhere = await staff(db, org, "finance");
        const second = await addEntity(db, org.tenant);
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [elsewhere.assignment],
        );
        await giveEntity(db, elsewhere, second);
        const before = await storedRows(db, [org.tenant, foreign.tenant]);

        for (const [who, body] of [
          [org.reviewer, cardPaid(theirs, 3601)],
          [
            org.reviewer,
            cardPaid({ ...ours, claimId: neighbour.claimId }, 3601),
          ],
          [
            org.reviewer,
            cardPaid({ ...ours, submissionId: randomUUID() }, 3601),
          ],
          [org.reviewer, cardPaid({ ...ours, version: 2 }, 3601)],
          [foreign.reviewer, cardPaid(ours, 3601)],
          [elsewhere, cardPaid(ours, 3601)],
          [org.claimant, cardPaid(ours, 3601)],
          [await staff(db, org, "development"), cardPaid(ours, 3601)],
        ] as const) {
          await expect(
            find(db, who, body),
            JSON.stringify(body),
          ).resolves.toEqual(NOT_FOUND);
        }

        const after = await storedRows(db, [org.tenant, foreign.tenant]);

        for (const table of [
          "private.expense_card_findings",
          "private.expense_decisions",
          "public.audit_logs",
        ]) {
          expect(after[table], table).toBe(before[table]);
        }

        await find(db, org.reviewer, cardPaid(ours, 3601));

        const abroad = await sentExpenses(db, foreign.reviewer);
        expect(JSON.stringify(abroad)).not.toContain("36.01");
      });
    });

    it.each<[string, JsonObject]>([
      ["no command", { p_command_id: null }],
      ["no correlation", { p_correlation_id: null }],
      ["no version", { p_version: null }],
      ["version 0", { p_version: 0 }],
      ["no currency", { p_currency: null }],
      ["a currency in capitals", { p_currency: "USD" }],
      ["no amount", { p_amount_minor: null }],
      ["an amount of 0", { p_amount_minor: 0 }],
      ["a negative amount", { p_amount_minor: -1 }],
      ["an unsafe amount", { p_amount_minor: 9_007_199_254_740_992 }],
    ])("refuses a direct call with %s", async (_label, changes) => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        await expect(
          callFieldAccounts(
            db,
            org.reviewer,
            "record_expense_card_payment",
            cardArguments(org.tenant, cardPaid(first, 3601), changes),
          ),
        ).resolves.toMatchObject({
          error: { code: "22023", message: "expense_card_payment_invalid" },
        });
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
      });
    });

    it.each([
      ["a finding", "an approval", "stale", STALE],
      ["an approval", "a finding", "stale", STALE],
      ["a finding", "another finding", "stale", STALE],
      ["a finding", "the same finding", "exact_replay", STALE],
      ["a finding", "a change", "applied", PAID_BY_CARD],
      ["a change", "a finding", "stale", { outcome: "applied" }],
    ] as const)(
      "keeps %s and %s at the same moment apart",
      async (firstStep, secondStep, answer, whenSentAgain) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);
          const sent = await committed(db, async () => await waiting(db, org));
          const body = cardPaid(sent, 3601);

          const steps = {
            "a finding": async (session: Client) =>
              await find(session, org.reviewer, body),
            "the same finding": async (session: Client) =>
              await find(session, org.reviewer, body),
            "another finding": async (session: Client) =>
              await find(session, org.reviewer, cardPaid(sent, 2000)),
            "an approval": async (session: Client) =>
              await decide(session, org.reviewer, sent.submissionId),
            "a change": async (session: Client) =>
              await write(
                session,
                org.claimant,
                expense(org, { claimId: sent.claimId, expectedVersion: 1 }),
              ),
          };

          await expect(steps[firstStep](s1)).resolves.toMatchObject({
            outcome: "applied",
          });
          const second = steps[secondStep](s2);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(second).resolves.toMatchObject({ outcome: answer });
          await s2.query("COMMIT");

          const found = firstStep === "a finding" ? 1 : 0;
          const approved = firstStep === "an approval" ? 1 : 0;
          await inTx(db, async () => {
            await expect(findings(db, org.tenant)).resolves.toHaveLength(found);
            await expect(decisionRows(db, org.tenant)).resolves.toEqual([
              found + approved,
              approved,
              approved,
            ]);
            await expect(
              send(db, org.claimant, sent.claimId, 2),
            ).resolves.toMatchObject(whenSentAgain);
          });
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("holds a finding to its version and decision, an approval to the limit, and never changes a row", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const declined = await waiting(db, org);
        const asked = await waiting(db, org);
        const approved = await waiting(db, org);
        const open = await waiting(db, org);
        const limited = await waiting(db, org);
        await decide(db, org.reviewer, declined.submissionId, {
          disposition: "rejected",
          note: "Bought for the home.",
        });
        await decide(db, org.reviewer, asked.submissionId, asking);
        await decide(db, org.reviewer, approved.submissionId);
        await find(db, org.reviewer, cardPaid(limited, 3601));
        await role(db, null);

        const finding = (
          claimId: string,
          amount: number,
          currency = "usd",
          evidence = "recorded_by_reviewer",
        ) =>
          `INSERT INTO private.expense_card_findings (
             tenant_id, legal_entity_id, claim_id, version, item, currency, amount_minor, evidence)
           VALUES ('${org.tenant}', '${org.entity}', '${claimId}', 1, 1, '${currency}', ${amount}, '${evidence}')`;

        const unmatched = {
          code: "23514",
          message: "expense_card_finding_does_not_match_its_decision",
        };

        for (const [sql, problem] of [
          [finding(open.claimId, 3601), { code: "23503" }],
          [finding(approved.claimId, 3601), unmatched],
          [finding(asked.claimId, 13_742), unmatched],
          [finding(asked.claimId, 13_743), unmatched],
          [finding(declined.claimId, 3601, "eur"), unmatched],
          [finding(declined.claimId, 0), { code: "23514" }],
          [finding(declined.claimId, 3601, "usd", "issuer"), { code: "23514" }],
          [finding(limited.claimId, 2000), { code: "23505" }],
        ] as const) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject(problem);
        }

        await db.query(finding(declined.claimId, 13_742));

        const limitIn = async (claimId: string, currency: string) => {
          const { rows } = await db.query(
            "SELECT private.expense_claim_card_limit($1, $2, $3)::int AS most",
            [org.tenant, claimId, currency],
          );

          return readRow(rows[0]).most;
        };

        await expect(limitIn(limited.claimId, "usd")).resolves.toBe(10_141);
        await expect(limitIn(limited.claimId, "eur")).resolves.toBe(0);
        await expect(limitIn(declined.claimId, "usd")).resolves.toBe(0);
        await expect(limitIn(open.claimId, "usd")).resolves.toBeNull();

        await sentAgain(db, org, limited, { amountMinor: 10_141 });
        await role(db, null);

        const later = async (version: number, amount: number) => {
          for (const sql of [
            `INSERT INTO private.expense_claim_versions
               SELECT (jsonb_populate_record(v, jsonb_build_object('version', ${version},
                        'amount_minor', ${amount}, 'command_id', gen_random_uuid()))).*
                 FROM private.expense_claim_versions AS v
                WHERE v.claim_id = '${limited.claimId}' AND v.version = 2`,
            `INSERT INTO private.expense_claim_items
               SELECT (jsonb_populate_record(i, jsonb_build_object('version', ${version},
                        'amount_minor', ${amount}))).*
                 FROM private.expense_claim_items AS i
                WHERE i.claim_id = '${limited.claimId}' AND i.version = 2`,
            `INSERT INTO private.expense_submissions
               SELECT (jsonb_populate_record(s, jsonb_build_object('version', ${version},
                        'id', gen_random_uuid(), 'command_id', gen_random_uuid()))).*
                 FROM private.expense_submissions AS s
                WHERE s.claim_id = '${limited.claimId}' AND s.version = 2`,
          ]) {
            await db.query(sql);
          }
        };

        await db.query("SAVEPOINT planted");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await later(3, 10_142);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        const tooMuch = await sentExpense(db, org.reviewer, limited.claimId);
        expect(tooMuch).toMatchObject({ version: 3, amountMinor: 10_142 });
        await expect(
          callFieldAccounts(db, org.reviewer, "decide_expense_claim", {
            p_tenant_id: org.tenant,
            p_submission_id: tooMuch.submissionId,
            p_disposition: "approved",
            p_note: null,
            p_command_id: randomUUID(),
            p_correlation_id: randomUUID(),
          }),
          "a version above the limit that got past sending",
        ).resolves.toMatchObject({
          error: { message: "approved_expense_includes_what_the_card_paid" },
        });
        await db.query("ROLLBACK TO SAVEPOINT planted");

        for (const mode of ["origin", "replica"]) {
          for (const sql of [
            "UPDATE private.expense_card_findings SET amount_minor = 1",
            "DELETE FROM private.expense_card_findings",
            "TRUNCATE private.expense_card_findings CASCADE",
          ]) {
            await role(db, null);
            await db.query(`SET LOCAL session_replication_role = ${mode}`);
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }
      });
    });

    it("lets no request role near the table, and only signed-in people near the command", async () => {
      await inTx(db, async () => {
        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const sql of [
            "SELECT * FROM private.expense_card_findings",
            "INSERT INTO private.expense_card_findings DEFAULT VALUES",
            "DELETE FROM private.expense_card_findings",
            "SELECT private.expense_claim_card_limit(gen_random_uuid(), gen_random_uuid(), 'usd')",
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT r.rolname AS caller
             FROM pg_proc AS p
            CROSS JOIN (VALUES ('anon'), ('service_role'), ('authenticated')) AS r(rolname)
            WHERE p.proname = 'record_expense_card_payment'
              AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
        );

        expect(readRows(rows).map(({ caller }) => caller)).toEqual([
          "authenticated",
          "authenticated",
        ]);

        const org = await claimOrg(db);
        const first = await waiting(db, org);

        for (const who of [
          org.claimant,
          await signedUp(db, org.tenant, "donor"),
          await staff(db, org, "development"),
        ]) {
          await expect(
            callFieldAccounts(
              db,
              who,
              "record_expense_card_payment",
              cardArguments(org.tenant, cardPaid(first, 3601)),
            ),
          ).resolves.toMatchObject({ error: { code: "42501" } });
        }
      });
    });

    it("writes audit rows of identities, never the amount or what was bought", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        const body = cardPaid(first, 3601);
        await find(db, org.reviewer, body);

        const audits = (await claimAudits(db, org.tenant)).filter(
          ({ action }) => action === "expense_card_payment_found",
        );

        expect(audits).toMatchObject([
          {
            user_id: org.reviewer.user,
            resource_type: "expense_claim",
            resource_id: first.claimId,
          },
        ]);

        const { correlation_id, ...details } = readRow(
          readRow(audits[0]).details,
        );

        expect(correlation_id).toMatch(/^[0-9a-f-]{36}$/u);
        expect(details).toEqual({
          assignment_id: org.reviewer.assignment,
          legal_entity_id: org.entity,
          version: 1,
          submission_id: first.submissionId,
          command_id: body.commandId,
        });
      });
    });

    it("rolls back only while nobody recorded a finding, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waiting(db, org);
        const back = insideOneTransaction(`rollback_${MIGRATION}`);
        await role(db, null);

        await db.query("SAVEPOINT waiting");
        await find(db, org.reviewer, cardPaid(first, 3601));
        await role(db, null);
        await expect(db.query(back)).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT waiting");

        await find(db, org.reviewer, cardPaid(first, 3601));
        await role(db, null);
        await db.query("CREATE ROLE sees_no_rows NOLOGIN NOBYPASSRLS");
        await db.query("GRANT postgres TO sees_no_rows");
        await db.query("SET LOCAL ROLE sees_no_rows");
        await expect(db.query(back)).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT waiting");

        await role(db, null);
        const catalog = await catalogOf(db);
        await db.query(back);
        await expect(
          decide(db, org.reviewer, first.submissionId, asking),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(sentAgain(db, org, first)).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
        await role(db, null);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);

        const second = await sentExpense(db, org.reviewer, first.claimId);
        expect(second).toMatchObject({ version: 2, cardLimitMinor: null });
        await expect(
          find(db, org.reviewer, cardPaid(second, 3601)),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });

    describe("through the routes", () => {
      let signedIn: FieldAccountCaller | null = null;

      const requests = staffRequests("caller-token", async (url, request) => {
        if (!signedIn) {
          throw new Error("Select a person first");
        }

        const who = signedIn;

        return await staffRpc(
          url,
          request,
          who.user,
          who.tenant,
          async (name, args) => await callFieldAccounts(db, who, name, args),
        );
      });

      const asked = (surface: string, body?: JsonObject) =>
        new NextRequest(
          `https://core.example.test${surface}`,
          body
            ? {
                method: "POST",
                headers: {
                  ...requests.headers(),
                  "content-type": "application/json",
                },
                body: JSON.stringify(body),
              }
            : { headers: requests.headers() },
        );

      const STAFF = "/api/admin/field-accounts/expenses";
      const OWN_ROUTE = "/api/missionary/expenses";

      it("tells the claimant why the whole amount can't be sent, and takes what they paid", async () => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const first = await waiting(db, org);
          await find(db, org.reviewer, cardPaid(first, 3601));
          signedIn = org.claimant;
          requests.select({
            ...fieldAccountCallerOf(org.claimant, "finance"),
            role: "missionary",
            staffRole: null,
          });

          const change = async (body: JsonObject) => {
            const response = await claimantRoute(
              asked(OWN_ROUTE, { commandId: randomUUID(), ...body }),
            );

            return [response.status, readRow(await response.json())] as const;
          };

          const { claimId } = first;
          const whole = expense(org, { claimId, expectedVersion: 1 });
          await change({ action: "save", ...whole });
          await expect(
            change({ action: "send", claimId, expectedVersion: 2 }),
          ).resolves.toMatchObject([
            409,
            {
              code: "paid_by_card",
              error:
                "Your organization’s card paid for some or all of this. Your expense is saved, but it can’t be sent with this amount. Change it to only what you paid yourself.",
            },
          ]);
          await change({
            action: "save",
            ...whole,
            expectedVersion: 2,
            amountMinor: 10_141,
            commandId: randomUUID(),
          });
          await expect(
            change({ action: "send", claimId, expectedVersion: 3 }),
          ).resolves.toMatchObject([200, { outcome: "applied", version: 3 }]);
        });
      });

      it("takes a finding from the reviewer, and says in plain words what is wrong with another", async () => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const first = await waiting(db, org);
          signedIn = org.reviewer;
          requests.select(fieldAccountCallerOf(org.reviewer, "finance"));

          for (const changes of [
            { amountMinor: 13_743 },
            { amountMinor: 36.01 },
            { currency: "eur" },
            { paidBy: "personal_card" },
            { status: "pending" },
            { note: "Fine" },
            { disposition: "approved" },
            { tenantId: org.tenant },
          ]) {
            const response = await reviewRoute(
              asked(STAFF, cardPaid(first, 3601, changes)),
            );

            expect(
              [response.status, readRow(await response.json()).code],
              JSON.stringify(changes),
            ).toEqual([400, "invalid"]);
          }

          await expect(decisionRows(db, org.tenant)).resolves.toEqual([
            0, 0, 0,
          ]);

          const response = await reviewRoute(
            asked(STAFF, cardPaid(first, 3601)),
          );

          expect(response.status).toBe(200);
          expect(response.headers.get("cache-control")).toBe(
            "private, no-store",
          );
          await expect(response.json()).resolves.toEqual({
            outcome: "applied",
            claimId: first.claimId,
            version: 1,
            disposition: "needs_information",
          });
          const page = await readRoute(asked(STAFF));
          await expect(page.json()).resolves.toMatchObject({
            expenses: [
              { cardLimitMinor: 10_141, decision: { cardPaidMinor: 3601 } },
            ],
          });
        });
      });
    });
  },
);
