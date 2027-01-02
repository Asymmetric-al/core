import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  expenseClaimSavedSchema,
  ownExpensesAnswerSchema,
  submittedExpensesAnswerSchema,
} from "../../../../packages/api/src/field-accounts/expenses/claim-answer";
import {
  GET as readOwn,
  POST as changeOwn,
} from "../../../../packages/api/src/field-accounts/expenses/own-expenses";
import { GET as readSent } from "../../../../packages/api/src/field-accounts/expenses/submitted";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
  storedRows,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  ending,
  supportAssignment,
  currentGrantVersion,
  withdrawing,
} from "../issue-1133/people-harness";
import {
  catalogOf,
  withTwoSessions,
} from "../issue-1133/support-assignment-harness";
import { donorMoves } from "../issue-2674/harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { ADDRESS_SETUP_NEWEST_FIRST } from "../issue-2681/support-address-migrations";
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
import { filesFrom, redoing, undoing } from "../issue-1133/field-files";
import {
  CLAIM_TABLES,
  claimOrg,
  claimRows,
  claimantFor,
  committed,
  committedClaims,
  expense,
  linkDonorLogin,
  ownExpense,
  putAway,
  saveArguments,
  send,
  sentArguments,
  write,
  written,
} from "./expense-claim-harness";
import { setupOf } from "./expense-program-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

const MIGRATION = "20270357366850_al1184_expense_claims.sql";

const LATER_MIGRATIONS = filesFrom(
  "20270357366851_al1192_expense_decisions.sql",
).toReversed();

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const undoClaims = undoing(filesFrom(MIGRATION))
  .map(insideOneTransaction)
  .join("\n");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: who can write an expense, once, on the real database",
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

    const signIn = (who: FieldAccountCaller, as: "missionary" | "finance") => {
      signedIn = who;
      requests.select(
        as === "finance"
          ? fieldAccountCallerOf(who, "finance")
          : {
              ...fieldAccountCallerOf(who, "finance"),
              role: "missionary",
              staffRole: null,
            },
      );
    };

    const OWN = "https://missionary.example.test/api/missionary/expenses";

    const SENT = "https://admin.example.test/api/admin/field-accounts/expenses";

    const asked = (url: string, headers: Record<string, string> = {}) =>
      new NextRequest(url, { headers: { ...requests.headers(), ...headers } });

    const change = async (body: JsonObject) =>
      await changeOwn(
        new NextRequest(OWN, {
          method: "POST",
          headers: {
            ...requests.headers(),
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("answers another person's, another organization's, unknown and malformed IDs alike, with no effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const foreign = await claimOrg(db);
        const colleague = await claimantFor(db, org);
        const hers = await written(db, colleague, expense(org));
        const theirs = await written(db, foreign.claimant, expense(foreign));
        const before = await storedRows(db, [org.tenant, foreign.tenant]);

        for (const claimId of [hers, theirs, randomUUID(), "nothing"]) {
          await expect(
            write(
              db,
              org.claimant,
              expense(org, { claimId, expectedVersion: 1 }),
            ),
            claimId,
          ).resolves.toEqual(NOT_FOUND);
          await expect(send(db, org.claimant, claimId, 1)).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(putAway(db, org.claimant, claimId, 1)).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(
            fieldAccountsFor(db, org.claimant).service.listOwnExpenses({
              before: claimId,
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        const unshared = await supportAssignment(db, org, "Assignment Y");

        for (const supportAssignmentId of [
          foreign.x,
          unshared,
          randomUUID(),
          "nothing",
        ]) {
          await expect(
            write(db, org.claimant, expense(org, { supportAssignmentId })),
          ).resolves.toEqual(NOT_FOUND);
        }

        const across = fieldAccountsFor(db, org.claimant, {
          tenantId: foreign.tenant,
        }).service;

        await expect(across.listOwnExpenses({})).resolves.toEqual(NOT_FOUND);
        await expect(across.saveOwnExpense(expense(foreign))).resolves.toEqual(
          NOT_FOUND,
        );
        await expect(
          fieldAccountsFor(db, org.reviewer).service.listSubmittedExpenses({
            before: theirs,
          }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(
          fieldAccountsFor(db, org.reviewer, {
            tenantId: foreign.tenant,
          }).service.listSubmittedExpenses({}),
        ).resolves.toEqual(NOT_FOUND);

        const after = await storedRows(db, [org.tenant, foreign.tenant]);
        expect(after["private.expense_claims"]).toBe(
          before["private.expense_claims"],
        );
        expect(after["private.expense_claim_versions"]).toBe(
          before["private.expense_claim_versions"],
        );
        expect(after["private.expense_submissions"]).toBe(
          before["private.expense_submissions"],
        );
      });
    });

    it("needs both to take part and to have access, at every step", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        const people = fieldAccountsFor(db, org.finance).service;
        await role(db, null);

        const { rows } = await db.query<{ id: string }>(
          "SELECT id FROM private.field_support_participants WHERE party_id = $1",
          [org.claimant.party],
        );

        const nothing = async () => {
          const { service } = fieldAccountsFor(db, org.claimant);
          await expect(service.listOwnExpenses({})).resolves.toEqual(NOT_FOUND);
          await expect(
            service.listOwnExpenses({ before: claimId }),
          ).resolves.toEqual(NOT_FOUND);
          await expect(write(db, org.claimant, expense(org))).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(send(db, org.claimant, claimId, 1)).resolves.toEqual(
            NOT_FOUND,
          );
          await expect(putAway(db, org.claimant, claimId, 1)).resolves.toEqual(
            NOT_FOUND,
          );
        };

        for (const taken of [
          withdrawing(
            org.x,
            org.claimant.assignment,
            await currentGrantVersion(db, org.x, org.claimant.assignment),
          ),
          ending(org.x, readText(rows[0]?.id)),
        ]) {
          await db.query("SAVEPOINT taken");
          await expect(people.saveSupportPerson(taken)).resolves.toMatchObject({
            outcome: "applied",
          });
          await nothing();
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT taken");
        }

        await expect(
          ownExpense(db, org.claimant, claimId),
        ).resolves.toMatchObject({ claimId, sent: null });
      });
    });

    it("lets one of two equal submissions win and gives the other the same answer", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const claimId = await committed(
          db,
          async () => await written(db, org.claimant, expense(org)),
        );

        const args = () => sentArguments(org.tenant, claimId, 1);

        const first = await callFieldAccounts(
          s1,
          org.claimant,
          "submit_expense_claim",
          args(),
        );

        const waiting = callFieldAccounts(
          s2,
          org.claimant,
          "submit_expense_claim",
          args(),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect(first).toMatchObject({ data: { outcome: "applied" } });
        const { submission_id: submissionId } = readRow(first.data);
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "exact_replay", submission_id: submissionId },
        });
        await s2.query("COMMIT");
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each(["save", "send"] as const)(
      "keeps a save and a send apart when the %s comes first",
      async (firstStep) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);

          const claimId = await committed(
            db,
            async () => await written(db, org.claimant, expense(org)),
          );

          const steps = {
            save: async (session: Client) =>
              await callFieldAccounts(
                session,
                org.claimant,
                "save_expense_claim",
                saveArguments(org, {
                  p_claim_id: claimId,
                  p_expected_version: 1,
                  p_amount_minor: 13_724,
                }),
              ),
            send: async (session: Client) =>
              await callFieldAccounts(
                session,
                org.claimant,
                "submit_expense_claim",
                sentArguments(org.tenant, claimId, 1),
              ),
          };

          await steps[firstStep](s1);
          const waiting = steps[firstStep === "save" ? "send" : "save"](s2);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            data: { outcome: firstStep === "save" ? "stale" : "applied" },
          });
          await s2.query("COMMIT");
          await expect(
            inTx(db, async () => await ownExpense(db, org.claimant, claimId)),
          ).resolves.toMatchObject({
            version: 2,
            sent: firstStep === "save" ? null : { version: 1 },
          });
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("gives one command to one of two expenses, and leaves nothing half written", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const claimId = await committed(
          db,
          async () => await written(db, org.claimant, expense(org)),
        );

        const commandId = randomUUID();

        const first = await callFieldAccounts(
          s1,
          org.claimant,
          "save_expense_claim",
          saveArguments(org, {
            p_claim_id: claimId,
            p_expected_version: 1,
            p_command_id: commandId,
          }),
        );

        const waiting = callFieldAccounts(
          s2,
          org.claimant,
          "save_expense_claim",
          saveArguments(org, { p_command_id: commandId }),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        expect(first).toMatchObject({ data: { outcome: "applied" } });
        await expect(waiting).resolves.toMatchObject({ data: REUSED });
        await s2.query("COMMIT");
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 2, 2, 0, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("sends nothing under a program that was turned off while the command waited", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const claimId = await committed(
          db,
          async () => await written(db, org.claimant, expense(org)),
        );

        await expect(
          callFieldAccounts(s1, org.finance, "save_expense_program", {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
            p_expected_version: 1,
            p_state: "off",
            p_starts_on: null,
            p_reviewer_id: null,
            p_expected_time_zone: null,
            p_expected_currency: null,
            p_command_id: randomUUID(),
            p_correlation_id: randomUUID(),
          }),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = callFieldAccounts(
          s2,
          org.claimant,
          "submit_expense_claim",
          sentArguments(org.tenant, claimId, 1),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: blocked("expenses_are_off"),
        });
        await s2.query("COMMIT");
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 0, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("sends nothing to a reviewer who is leaving", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const claimId = await committed(
          db,
          async () => await written(db, org.claimant, expense(org)),
        );

        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.claimant,
          "submit_expense_claim",
          sentArguments(org.tenant, claimId, 1),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: blocked("nobody_can_review"),
        });
        await s2.query("COMMIT");
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("writes nothing for a person whose access is being taken away", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        await expect(
          fieldAccountsFor(s1, org.finance).service.saveSupportPerson(
            withdrawing(
              org.x,
              org.claimant.assignment,
              await currentGrantVersion(s1, org.x, org.claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const waiting = callFieldAccounts(
          s2,
          org.claimant,
          "save_expense_claim",
          saveArguments(org),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "not_found" },
        });
        await s2.query("COMMIT");
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          0, 0, 0, 0, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each<[string, JsonObject]>([
      ["no version", { p_expected_version: null }],
      ["a negative version", { p_expected_version: -1 }],
      ["a version and no expense", { p_expected_version: 1 }],
      ["no day", { p_incurred_on: null }],
      ["an endless day", { p_incurred_on: "-infinity" }],
      ["no shop", { p_merchant: "  " }],
      ["a shop of two lines", { p_merchant: "Corner\nHardware" }],
      ["a shop that is too long", { p_merchant: "x".repeat(201) }],
      ["no purpose", { p_business_purpose: null }],
      ["a purpose that is too long", { p_business_purpose: "x".repeat(501) }],
      ["no amount", { p_amount_minor: null }],
      ["nothing spent", { p_amount_minor: 0 }],
      ["a negative amount", { p_amount_minor: -13_742 }],
      ["more than a number holds", { p_amount_minor: "9007199254740992" }],
      ["no currency", { p_currency: null }],
      ["a currency in capitals", { p_currency: "USD" }],
      ["money the claimant didn't pay", { p_paid_by_claimant: false }],
      ["no answer about who paid", { p_paid_by_claimant: null }],
      ["no command", { p_command_id: null }],
      ["no correlation", { p_correlation_id: null }],
    ])("refuses a direct call with %s", async (_label, changes) => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await expect(
          callFieldAccounts(
            db,
            org.claimant,
            "save_expense_claim",
            saveArguments(org, changes),
          ),
        ).resolves.toMatchObject({
          error: { code: "22023", message: "expense_claim_invalid" },
        });
      });
    });

    it("holds an expense to items that add up to it, and never changes a row", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, claimId, 1);
        const draft = await written(db, org.claimant, expense(org));
        await putAway(db, org.claimant, draft, 1);
        await role(db, null);

        const version = `INSERT INTO private.expense_claim_versions
            SELECT tenant_id, legal_entity_id, claim_id, 2, incurred_on, merchant, business_purpose, currency,
                   amount_minor, paid_by, relationship, recorded_at, recorded_by, recorded_by_assignment_id, gen_random_uuid()
              FROM private.expense_claim_versions WHERE claim_id = '${claimId}' AND version = 1`;

        const item = (amount: number) => `WITH v AS (${version} RETURNING *)
           INSERT INTO private.expense_claim_items
             SELECT tenant_id, legal_entity_id, claim_id, version, 1, '${org.x}', ${amount} FROM v`;

        for (const sql of [version, item(13_741), item(13_743)]) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject({
            code: "23514",
            message: "expense_claim_items_do_not_add_up",
          });
        }

        await expect(attempt(db, item(13_742))).resolves.toMatchObject({
          ok: true,
        });

        for (const table of CLAIM_TABLES) {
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

    it("lets no request role near the tables, and only signed-in people near the commands", async () => {
      await inTx(db, async () => {
        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const sql of [
            ...CLAIM_TABLES.flatMap((table) => [
              `SELECT * FROM ${table}`,
              `INSERT INTO ${table} DEFAULT VALUES`,
              `DELETE FROM ${table}`,
            ]),
            "SELECT private.expense_claimant_assignments(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_claim_end(gen_random_uuid(), gen_random_uuid())",
            "SELECT private.expense_decision(gen_random_uuid(), gen_random_uuid(), 1)",
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        await role(db, null);

        const { rows } = await db.query(
          `SELECT p.oid::regprocedure::text AS command, r.rolname AS caller
             FROM pg_proc AS p
            CROSS JOIN (VALUES ('anon'), ('service_role'), ('authenticated')) AS r(rolname)
            WHERE p.proname IN ('read_own_expenses', 'save_expense_claim', 'submit_expense_claim',
                                'close_expense_draft', 'read_submitted_expenses')
              AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
        );

        expect(rows).toHaveLength(10);
        expect(new Set(readRows(rows).map(({ caller }) => caller))).toEqual(
          new Set(["authenticated"]),
        );
      });
    });

    it("is each side's own: no staff member claims, and no missionary or donor reviews", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const donor = await signedUp(db, org.tenant, "donor");
        const development = await staff(db, org, "development");
        const administrator = await staff(db, org, "admin");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET staff_role = 'development' WHERE id = $1",
          [administrator.assignment],
        );

        for (const who of [
          org.finance,
          org.reviewer,
          development,
          administrator,
          donor,
        ]) {
          await expect(
            callFieldAccounts(
              db,
              who,
              "save_expense_claim",
              saveArguments(org),
            ),
          ).resolves.toMatchObject({ error: { code: "42501" } });
          await expect(
            fieldAccountsFor(db, who).service.listOwnExpenses({}),
          ).resolves.toEqual(NOT_FOUND);
        }

        for (const who of [org.claimant, development, administrator, donor]) {
          await expect(
            fieldAccountsFor(db, who).service.listSubmittedExpenses({}),
          ).resolves.toEqual(NOT_FOUND);
        }

        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          0, 0, 0, 0, 0,
        ]);
      });
    });

    it("gives the routes and the service the same answers, never stored by a cache", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        signIn(org.claimant, "missionary");

        const entry = await readOwn(
          asked(OWN, { "x-asym-expense-view": "entry" }),
        );

        await expect(entry.json()).resolves.toEqual({ state: "offered" });

        const saved = await change({ action: "save", ...expense(org) });
        expect(saved.status).toBe(200);
        expect(saved.headers.get("cache-control")).toBe("private, no-store");
        const answer = expenseClaimSavedSchema.parse(await saved.json());

        const sent = await change({
          action: "send",
          claimId: answer.claimId,
          expectedVersion: 1,
          commandId: randomUUID(),
        });

        expect(sent.status).toBe(200);

        const shown = await readOwn(asked(OWN));
        expect(shown.headers.get("cache-control")).toBe("private, no-store");
        const own: unknown = await shown.json();
        expect(ownExpensesAnswerSchema.parse(own)).toEqual(own);
        expect(own).toMatchObject({
          state: "found",
          expenses: [{ claimId: answer.claimId, amountMinor: 13_742 }],
        });

        expect((await readSent(asked(SENT))).status).toBe(403);
        signIn(org.reviewer, "finance");
        expect((await readOwn(asked(OWN))).status).toBe(403);
        const listed = await readSent(asked(SENT));
        expect(listed.status).toBe(200);
        expect(listed.headers.get("cache-control")).toBe("private, no-store");
        const list: unknown = await listed.json();
        expect(submittedExpensesAnswerSchema.parse(list)).toEqual(list);
        expect(list).toMatchObject({
          expenses: [{ claimId: answer.claimId, amountMinor: 13_742 }],
        });
        requests.select(null);
        expect((await readOwn(asked(OWN))).status).toBe(401);
        expect((await readSent(asked(SENT))).status).toBe(401);
      });
    });

    it("tells the claimant in plain words why nothing happened", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const claimId = await written(db, org.claimant, expense(org));
        await send(db, org.claimant, claimId, 1);
        signIn(org.claimant, "missionary");

        const refusal = async (body: JsonObject) => {
          const response = await change(body);
          const { code, error } = readRow(await response.json());

          return [response.status, code, error];
        };

        const on = { claimId, expectedVersion: 1, commandId: randomUUID() };

        await expect(refusal({ action: "put_away", ...on })).resolves.toEqual([
          409,
          "already_sent",
          "This expense was already sent, so it can’t be put away. Nothing changed.",
        ]);
        await expect(
          refusal({ action: "send", ...on, expectedVersion: 2 }),
        ).resolves.toEqual([
          409,
          "stale",
          "This expense was changed in the meantime, maybe in another tab. Nothing was saved. Look at what it says now, then try again.",
        ]);
        await expect(
          refusal({ action: "send", ...on, claimId: randomUUID() }),
        ).resolves.toEqual([
          404,
          "not_permitted_or_not_found",
          "This expense wasn’t found. Reload the page and try again.",
        ]);

        for (const body of [
          { action: "approve", ...on },
          { action: "save", ...expense(org), amountMinor: 137.42 },
          { action: "save", ...expense(org), incurredOn: "2026-02-30" },
          { action: "save", ...expense(org), paidByClaimant: false },
          { action: "save", ...expense(org), tenantId: org.tenant },
        ]) {
          await expect(refusal(body)).resolves.toEqual([
            400,
            "invalid",
            "Check your answers, then try again.",
          ]);
        }
      });
    });

    it("keeps the donor moves until both expense claims and Support addresses release the login lookup", async () => {
      await inTx(db, async () => {
        const hint: unknown = expect.stringMatching(
          /every later migration.*newest first.*20270357366857.*20270357366831.*20270357366802/u,
        );

        await db.query("SAVEPOINT early");
        await expect(db.query(donorMoves.back)).rejects.toMatchObject({
          code: "55000",
          message: "later_expense_migrations_applied",
          hint,
        });
        await db.query("ROLLBACK TO SAVEPOINT early");
        await db.query(undoClaims);
        await db.query("SAVEPOINT mail");
        await expect(db.query(donorMoves.back)).rejects.toMatchObject({
          code: "55000",
          message: "later_support_address_migrations_applied",
          hint,
        });
        await db.query("ROLLBACK TO SAVEPOINT mail");

        const undone = filesFrom(MIGRATION);

        for (const file of ADDRESS_SETUP_NEWEST_FIRST.filter(
          (name) => !undone.includes(name),
        )) {
          await db.query(insideOneTransaction(`rollback_${file}`));
        }

        await expect(db.query(donorMoves.back)).resolves.toBeDefined();
      });
    });

    it("keeps the same reviewer choices and conflicts across the claims migration, including a separate donor login", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await linkDonorLogin(
          db,
          org.tenant,
          org.reviewer.user,
          org.claimant.party,
        );
        await db.query(
          "UPDATE public.parties SET security_level = 'restricted', public_alias = 'Worker 7' WHERE id = $1",
          [org.claimant.party],
        );
        const { reviewers } = await setupOf(db, org.finance);
        expect(reviewers).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              reviewerId: org.reviewer.assignment,
              name: "Worker 7",
              problem: "reviewer_could_claim",
            }),
            expect.objectContaining({
              reviewerId: org.finance.assignment,
              problem: null,
            }),
          ]),
        );
        await role(db, null);
        await db.query(undoClaims);
        await expect(setupOf(db, org.finance)).resolves.toMatchObject({
          reviewers,
        });
      });
    });

    it("rolls back claims only while empty and restores the full catalog through the safe AL-1185 reader", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const catalog = await catalogOf(db);

        for (const later of LATER_MIGRATIONS) {
          await db.query(insideOneTransaction(`rollback_${later}`));
        }

        await db.query("SAVEPOINT filled");
        await written(db, org.claimant, expense(org));
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT filled");

        await db.query(
          "ALTER TABLE private.expense_claims OWNER TO tenant_guard",
        );
        await written(db, org.claimant, expense(org));
        await role(db, "tenant_guard");

        const denied = await attempt(
          db,
          insideOneTransaction(`rollback_${MIGRATION}`),
        );

        expect(denied.code).toBe("42501");
        expect(denied.message).toContain("row-level security");
        await db.query("ROLLBACK TO SAVEPOINT filled");

        const rights = async () => {
          const { rows } = await db.query<{ rights: string[] }>(
            "SELECT authz.assignment_capabilities($1) AS rights",
            [org.claimant.assignment],
          );

          return rows[0]?.rights;
        };

        await role(db, null);
        const held = await rights();
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        await expect(rights()).resolves.toEqual(
          held?.filter((right) => right !== "expenses.submit_own"),
        );
        expect(held).toContain("expenses.submit_own");
        await db.query(insideOneTransaction(MIGRATION));
        await expect(rights()).resolves.toEqual(held);

        for (const later of redoing(LATER_MIGRATIONS.toReversed())) {
          await db.query(insideOneTransaction(later));
        }

        await db.query("RESET search_path");
        await expect(catalogOf(db)).resolves.toEqual(catalog);
      });
    });
  },
);
