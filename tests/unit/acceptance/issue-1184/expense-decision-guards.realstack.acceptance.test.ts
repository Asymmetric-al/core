import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { expenseDecidedSchema } from "../../../../packages/api/src/field-accounts/expenses/claim-answer";
import { POST as decideRoute } from "../../../../packages/api/src/field-accounts/expenses/submitted";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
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
import { filesFrom, undoing } from "../issue-1133/field-files";
import {
  DECISION_TABLES,
  claimAudits,
  claimOrg,
  committed,
  committedClaims,
  decide,
  decision,
  decisionRows,
  expense,
  ownExpense,
  waitingExpense,
  written,
} from "./expense-claim-harness";
import { reviewerFor } from "./expense-program-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };

const WHY = "Please send the shop's name as it is on the receipt.";

const asking = { disposition: "needs_information", note: WHY };

const declining = { disposition: "rejected", note: "Bought for the home." };

const MIGRATION = "20270357366851_al1192_expense_decisions.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const decisionArguments = (
  tenant: string,
  submissionId: string,
  changes: JsonObject = {},
) => ({
  p_tenant_id: tenant,
  p_submission_id: submissionId,
  p_disposition: "approved",
  p_note: null,
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1192: who can decide about an expense, once, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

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

    const answered = async (body: JsonObject) =>
      await decideRoute(
        new NextRequest(
          "https://admin.example.test/api/admin/field-accounts/expenses",
          {
            method: "POST",
            headers: {
              ...requests.headers(),
              "content-type": "application/json",
            },
            body: JSON.stringify(body),
          },
        ),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("answers a repeated command with what it did, and refuses it for anything else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await reviewerFor(db, org);
        const first = await waitingExpense(db, org);
        const second = await waitingExpense(db, org);
        const commandId = randomUUID();
        const asked = { ...asking, commandId };

        for (const outcome of ["applied", "exact_replay"]) {
          await expect(
            decide(db, org.reviewer, first.submissionId, asked),
          ).resolves.toEqual({
            outcome,
            claimId: first.claimId,
            version: 1,
            disposition: "needs_information",
          });
        }

        for (const [who, submissionId, changes] of [
          [org.reviewer, second.submissionId, asked],
          [org.reviewer, first.submissionId, { commandId }],
          [org.reviewer, first.submissionId, { ...declining, commandId }],
          [org.reviewer, first.submissionId, { ...asked, note: "Why?" }],
          [other, first.submissionId, asked],
        ] as const) {
          await expect(decide(db, who, submissionId, changes)).resolves.toEqual(
            REUSED,
          );
        }

        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 0, 0]);
      });
    });

    it("answers another organization's, another legal entity's, unknown and malformed IDs alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const foreign = await claimOrg(db);
        const theirs = await waitingExpense(db, foreign);
        const ours = await waitingExpense(db, org);
        const second = await addEntity(db, org.tenant);
        const elsewhere = await staff(db, org, "finance");
        await role(db, null);
        await db.query(
          "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
          [elsewhere.assignment],
        );
        await db.query(
          `INSERT INTO authz.assignment_legal_entity_grants (tenant_id, assignment_id, scope, legal_entity_id)
           VALUES ($1, $2, 'legal_entity', $3)`,
          [org.tenant, elsewhere.assignment, second],
        );
        const before = await storedRows(db, [org.tenant, foreign.tenant]);

        for (const submissionId of [
          theirs.submissionId,
          ours.claimId,
          randomUUID(),
          "nothing",
        ]) {
          await expect(
            decide(db, org.reviewer, submissionId),
            submissionId,
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(decide(db, elsewhere, ours.submissionId)).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          fieldAccountsFor(db, org.reviewer, {
            tenantId: foreign.tenant,
          }).service.decideExpense(decision(theirs.submissionId)),
        ).resolves.toEqual(NOT_FOUND);

        const after = await storedRows(db, [org.tenant, foreign.tenant]);

        for (const table of DECISION_TABLES) {
          expect(after[table]).toBe(before[table]);
        }

        expect(after["public.audit_logs"]).toBe(before["public.audit_logs"]);
      });
    });

    it("writes audit rows of identities and the decision, never the reason or what was bought", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await waitingExpense(db, org);
        const second = await waitingExpense(db, org);
        await decide(db, org.reviewer, first.submissionId);
        await decide(db, org.reviewer, second.submissionId, asking);

        const audits = (await claimAudits(db, org.tenant)).filter(
          ({ action }) => action === "expense_claim_decided",
        );

        expect(audits).toHaveLength(2);
        expect(
          audits.map(({ user_id: user, resource_id: id }) => [user, id]),
        ).toEqual(
          expect.arrayContaining([
            [org.reviewer.user, first.claimId],
            [org.reviewer.user, second.claimId],
          ]),
        );

        const kept = new Set(
          audits.flatMap(({ details }) => Object.keys(readRow(details))),
        );

        expect([...kept].toSorted()).toEqual([
          "approved_snapshot_id",
          "assignment_id",
          "command_id",
          "correlation_id",
          "decision_id",
          "disposition",
          "legal_entity_id",
          "obligation_id",
          "submission_id",
          "version",
        ]);
        expect(JSON.stringify(audits)).not.toMatch(
          /receipt|shop|hardware|clinic|13742|137\.42/iu,
        );
      });
    });

    it.each<[string, JsonObject]>([
      ["no decision", { p_disposition: null }],
      ["a word that is no decision", { p_disposition: "paid" }],
      [
        "an exclusion, which waits for several items",
        { p_disposition: "excluded", p_note: "Not this one" },
      ],
      ["an approval with a reason", { p_note: "Fine" }],
      ["a question without words", { p_disposition: "needs_information" }],
      [
        "a refusal with an empty reason",
        { p_disposition: "rejected", p_note: "  " },
      ],
      [
        "a reason of two lines",
        { p_disposition: "rejected", p_note: "Not\nours" },
      ],
      [
        "a reason that is too long",
        { p_disposition: "rejected", p_note: "x".repeat(501) },
      ],
      ["no command", { p_command_id: null }],
      ["no correlation", { p_correlation_id: null }],
    ])("refuses a direct call with %s", async (_label, changes) => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { submissionId } = await waitingExpense(db, org);
        await expect(
          callFieldAccounts(
            db,
            org.reviewer,
            "decide_expense_claim",
            decisionArguments(org.tenant, submissionId, changes),
          ),
        ).resolves.toMatchObject({
          error: { code: "22023", message: "expense_decision_invalid" },
        });
      });
    });

    it.each([
      ["the same command", true],
      ["two commands", false],
    ])("records one of two approvals at once, sent as %s", async (_l, same) => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const { submissionId } = await committed(
          db,
          async () => await waitingExpense(db, org),
        );

        const args = decisionArguments(org.tenant, submissionId);

        await expect(
          callFieldAccounts(s1, org.reviewer, "decide_expense_claim", args),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = callFieldAccounts(
          s2,
          org.reviewer,
          "decide_expense_claim",
          same ? args : { ...args, p_command_id: randomUUID() },
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: same ? "exact_replay" : "stale" },
        });
        await s2.query("COMMIT");
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([1, 1, 1]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["approval", "change"] as const)(
      "keeps an approval and a change apart when the %s comes first",
      async (firstStep) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);

          const { claimId, submissionId } = await committed(
            db,
            async () => await waitingExpense(db, org),
          );

          const steps = {
            approval: async (session: Client) =>
              await callFieldAccounts(
                session,
                org.reviewer,
                "decide_expense_claim",
                decisionArguments(org.tenant, submissionId),
              ),
            change: async (session: Client) =>
              await callFieldAccounts(
                session,
                org.claimant,
                "save_expense_claim",
                {
                  p_tenant_id: org.tenant,
                  p_claim_id: claimId,
                  p_expected_version: 1,
                  p_support_id: org.x,
                  p_incurred_on: org.today,
                  p_merchant: "Corner Hardware",
                  p_business_purpose: "Tools for the clinic roof",
                  p_currency: "usd",
                  p_amount_minor: 99_999,
                  p_paid_by_claimant: true,
                  p_command_id: randomUUID(),
                  p_correlation_id: randomUUID(),
                },
              ),
          };

          await expect(steps[firstStep](s1)).resolves.toMatchObject({
            data: { outcome: "applied" },
          });

          const waiting =
            steps[firstStep === "approval" ? "change" : "approval"](s2);

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            data: { outcome: "stale" },
          });
          await s2.query("COMMIT");
          await expect(decisionRows(db, org.tenant)).resolves.toEqual(
            firstStep === "approval" ? [1, 1, 1] : [0, 0, 0],
          );
          await expect(
            inTx(db, async () => await ownExpense(db, org.claimant, claimId)),
          ).resolves.toMatchObject(
            firstStep === "approval"
              ? { version: 1, amountMinor: 13_742 }
              : { version: 2, amountMinor: 99_999 },
          );
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("decides nothing for a reviewer who is leaving", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const { submissionId } = await committed(
          db,
          async () => await waitingExpense(db, org),
        );

        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.reviewer,
          "decide_expense_claim",
          decisionArguments(org.tenant, submissionId),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("holds an approval to its decisions and an amount owed to its approval, and never changes a row", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const approved = await waitingExpense(db, org);
        const asked = await waitingExpense(db, org);
        const open = await waitingExpense(db, org);
        const draft = await written(db, org.claimant, expense(org));
        await decide(db, org.reviewer, approved.submissionId);
        await decide(db, org.reviewer, asked.submissionId, asking);
        await role(db, null);

        const snapshot = (claimId: string, amount: string, currency = "usd") =>
          `INSERT INTO private.approved_expense_snapshots (
             tenant_id, legal_entity_id, claim_id, version, currency, amount_minor,
             recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           VALUES ('${org.tenant}', '${org.entity}', '${claimId}', 1, '${currency}', ${amount},
             now(), '${org.reviewer.user}', '${org.reviewer.assignment}', gen_random_uuid())`;

        const decided = (claimId: string, disposition: string, note: string) =>
          `INSERT INTO private.expense_decisions (
             tenant_id, legal_entity_id, claim_id, version, item, disposition, note,
             recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           VALUES ('${org.tenant}', '${org.entity}', '${claimId}', 1, 1, '${disposition}', ${note},
             now(), '${org.reviewer.user}', '${org.reviewer.assignment}', gen_random_uuid())`;

        for (const claimId of [open.claimId, asked.claimId]) {
          await expect(
            attempt(db, snapshot(claimId, "13742")),
          ).resolves.toMatchObject({
            code: "23514",
            message: "approved_expense_does_not_match_its_decisions",
          });
        }

        await expect(
          attempt(db, snapshot(approved.claimId, "13742")),
        ).resolves.toMatchObject({ code: "23505" });

        for (const [sql, code] of [
          [decided(draft, "approved", "NULL"), "23503"],
          [decided(approved.claimId, "approved", "NULL"), "23505"],
          [decided(open.claimId, "rejected", "NULL"), "23514"],
          [decided(open.claimId, "approved", "'Fine'"), "23514"],
          [decided(open.claimId, "paid", "'Fine'"), "23514"],
        ] as const) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject({ code });
        }

        await db.query(decided(open.claimId, "approved", "NULL"));

        for (const [amount, currency] of [
          ["13741", "usd"],
          ["13743", "usd"],
          ["13742", "eur"],
        ] as const) {
          await expect(
            attempt(db, snapshot(open.claimId, amount, currency)),
          ).resolves.toMatchObject({
            message: "approved_expense_does_not_match_its_decisions",
          });
        }

        await db.query(snapshot(open.claimId, "13742"));

        const owed = (amount: string, currency = "usd") =>
          `INSERT INTO private.reimbursement_obligations (
             tenant_id, legal_entity_id, approved_snapshot_id, currency, amount_minor, recorded_at)
           SELECT tenant_id, legal_entity_id, id, '${currency}', ${amount}, now()
             FROM private.approved_expense_snapshots WHERE claim_id = '${open.claimId}'`;

        for (const [sql, code] of [
          [owed("13741"), "23503"],
          [owed("13742", "eur"), "23503"],
        ] as const) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject({ code });
        }

        await db.query(owed("13742"));
        await expect(attempt(db, owed("13742"))).resolves.toMatchObject({
          code: "23505",
        });

        for (const table of DECISION_TABLES) {
          for (const mode of ["origin", "replica"]) {
            for (const sql of [
              `UPDATE ${table} SET tenant_id = tenant_id`,
              `DELETE FROM ${table}`,
              `TRUNCATE ${table} CASCADE`,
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
        }
      });
    });

    it("lets no request role near the tables, and only signed-in people near the command", async () => {
      await inTx(db, async () => {
        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const table of DECISION_TABLES) {
            for (const sql of [
              `SELECT * FROM ${table}`,
              `INSERT INTO ${table} DEFAULT VALUES`,
              `DELETE FROM ${table}`,
            ]) {
              await role(db, denied);
              expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
                "42501",
              );
            }
          }
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT r.rolname AS caller
             FROM pg_proc AS p
            CROSS JOIN (VALUES ('anon'), ('service_role'), ('authenticated')) AS r(rolname)
            WHERE p.proname = 'decide_expense_claim'
              AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
        );

        expect(readRows(rows).map(({ caller }) => caller)).toEqual([
          "authenticated",
          "authenticated",
        ]);
      });
    });

    it("is closed to the claimant, a donor and staff who don't review", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { submissionId } = await waitingExpense(db, org);

        for (const who of [
          org.claimant,
          await signedUp(db, org.tenant, "donor"),
          await staff(db, org, "development"),
        ]) {
          await expect(
            callFieldAccounts(
              db,
              who,
              "decide_expense_claim",
              decisionArguments(org.tenant, submissionId),
            ),
          ).resolves.toMatchObject({ error: { code: "42501" } });
          await expect(decide(db, who, submissionId)).resolves.toEqual(
            NOT_FOUND,
          );
        }

        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);
      });
    });

    it("answers the reviewer through the route, never stored by a cache, and in plain words when nothing happened", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await reviewerFor(db, org);
        const { claimId, submissionId } = await waitingExpense(db, org);

        const signIn = (who: FieldAccountCaller) => {
          signedIn = who;
          requests.select(fieldAccountCallerOf(who, "finance"));
        };

        const refusal = async (body: JsonObject) => {
          const response = await answered(body);
          const { code, error } = readRow(await response.json());

          return [response.status, code, error];
        };

        signIn(other);
        await expect(refusal(decision(submissionId))).resolves.toEqual([
          409,
          "sent_to_another",
          "This expense was sent to another person, so only they can decide about it.",
        ]);

        signIn(org.reviewer);

        for (const body of [
          decision(submissionId, { disposition: "excluded", note: "Not ours" }),
          decision(submissionId, { disposition: "needs_information" }),
          decision(submissionId, { ...declining, note: " " }),
          decision(submissionId, { note: "Fine" }),
          decision(submissionId, { amountMinor: 13_743 }),
          decision(submissionId, { tenantId: org.tenant }),
        ]) {
          await expect(refusal(body), JSON.stringify(body)).resolves.toEqual([
            400,
            "invalid",
            "Check your answers, then try again.",
          ]);
        }

        await expect(refusal(decision(randomUUID()))).resolves.toEqual([
          404,
          "not_permitted_or_not_found",
          "This expense wasn’t found. Reload the page and try again.",
        ]);
        await expect(decisionRows(db, org.tenant)).resolves.toEqual([0, 0, 0]);

        const body = decision(submissionId);
        const approved = await answered(body);
        expect(approved.status).toBe(200);
        expect(approved.headers.get("cache-control")).toBe("private, no-store");
        const answer: unknown = await approved.json();
        expect(expenseDecidedSchema.parse(answer)).toEqual({
          outcome: "applied",
          claimId,
          version: 1,
          disposition: "approved",
        });
        await expect(refusal(decision(submissionId))).resolves.toEqual([
          409,
          "stale",
          "Somebody already decided about this expense, or the person changed it. Nothing was saved. Look at what it says now.",
        ]);
        await expect(
          refusal(
            decision(submissionId, { ...asking, commandId: body.commandId }),
          ),
        ).resolves.toEqual([
          409,
          "command_reused",
          "This request was already used for something else. Reload the page and try again.",
        ]);

        requests.select(null);
        expect((await answered(body)).status).toBe(401);
      });
    });

    it("rolls back only while nobody decided, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, submissionId } = await waitingExpense(db, org);
        await role(db, null);

        for (const later of undoing(
          filesFrom("20270357366852_al1185_expense_corrections.sql"),
        )) {
          await db.query(insideOneTransaction(later));
        }

        await db.query("SAVEPOINT decided");
        await decide(db, org.reviewer, submissionId, declining);
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT decided");

        await decide(db, org.reviewer, submissionId);
        await role(db, null);
        await db.query("CREATE ROLE sees_no_rows NOLOGIN NOBYPASSRLS");
        await db.query("GRANT postgres TO sees_no_rows");
        await db.query("SET LOCAL ROLE sees_no_rows");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT decided");

        await role(db, null);
        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));

        const before = await callFieldAccounts(
          db,
          org.reviewer,
          "read_submitted_expenses",
          { p_tenant_id: org.tenant, p_before: null },
        );

        expect(before).toMatchObject({
          data: { expenses: [{ claim_id: claimId, decision: null }] },
          error: null,
        });
        await role(db, null);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await expect(
          decide(db, org.reviewer, submissionId),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });
  },
);
