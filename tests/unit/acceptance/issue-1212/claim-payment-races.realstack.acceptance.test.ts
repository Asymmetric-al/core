import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { addEntity } from "../issue-1041/accounting-doorway-harness";
import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  claimOrg,
  claimantFor,
  committed,
  committedClaims,
} from "../issue-1184/expense-claim-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import type { PayingOrg } from "./claim-payment-harness";
import {
  PAYMENT_TABLES,
  approvedExpense,
  handedOver,
  paying,
  paymentArguments,
  paymentRows,
  prepared,
  recorded,
  reimbursements,
  release,
  releaseArguments,
  releasing,
  togetherWith,
} from "./claim-payment-harness";

const WRONG_SUM = "reimbursement_payment_does_not_match_its_amounts";

const WRONG_COVER = "reimbursement_payment_covers_the_wrong_amount";

const plantedBy = (org: PayingOrg) => ({
  scope: `'${org.tenant}', '${org.entity}'`,
  fact: `now(), '${org.finance.user}', '${org.finance.assignment}', gen_random_uuid()`,
});

function plantedPayments(org: PayingOrg) {
  const { fact, scope } = plantedBy(org);

  return (
    total: number,
    lines: readonly (readonly [string, number, number])[],
    { kind = "payment", of = "id", currency = "usd", on = "current_date" } = {},
  ) =>
    `WITH made AS (SELECT gen_random_uuid() AS id), record AS (
       INSERT INTO private.external_payment_occurrences (
         id, tenant_id, legal_entity_id, kind, payment_id, corrects_id, currency, amount_minor,
         happened_on, reference, evidence, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
       SELECT id, ${scope}, '${kind}', ${of}, ${kind.endsWith("_correction") ? of : "NULL"}, '${currency}', ${total},
              ${kind.endsWith("_correction") ? "NULL, NULL" : `${on}, 'Planted'`}, 'recorded_by_finance', ${fact}
         FROM made)
     INSERT INTO private.reimbursement_payment_coverage (
       tenant_id, legal_entity_id, occurrence_id, obligation_id, currency, covered_minor, overpaid_minor)
     SELECT ${scope}, made.id, line.*
       FROM made CROSS JOIN (VALUES ${lines
         .map(
           ([id, covered, over]) =>
             `('${id}'::uuid, '${currency}', ${covered}::bigint, ${over}::bigint)`,
         )
         .join(", ")}) AS line`;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1212 and AL-1214: what is owed stays true whoever writes, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it.each([
      ["the same command", true],
      ["two commands", false],
    ])(
      "hands an amount over once when two people release at once, sent as %s",
      async (_label, same) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);

          const [packageId, rival] = await committed(db, async () => {
            const first = await approvedExpense(db, org);
            const second = await approvedExpense(db, org);

            return [
              await prepared(db, org, [first.amountId, second.amountId]),
              await prepared(db, org, [first.amountId]),
            ] as const;
          });

          const args = releaseArguments(org, packageId);

          await expect(
            callFieldAccounts(
              s1,
              org.finance,
              "release_reimbursement_package",
              args,
            ),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "release_reimbursement_package",
            same ? args : releaseArguments(org, rival),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            data: { outcome: same ? "exact_replay" : "stale" },
          });
          await s2.query("COMMIT");
          await expect(paymentRows(db, org.tenant)).resolves.toEqual([
            2, 3, 1, 2, 0, 0,
          ]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it.each([
      ["the same command", true],
      ["two commands", false],
    ])(
      "covers an amount once when two people record its payment at once, sent as %s",
      async (_label, same) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await committedClaims(db, quiet, users);

          const amountId = await committed(db, async () => {
            const one = await approvedExpense(db, org);
            await handedOver(db, org, [one.amountId]);

            return one.amountId;
          });

          const args = paymentArguments(org, amountId);

          await expect(
            callFieldAccounts(
              s1,
              org.finance,
              "record_reimbursement_payment",
              args,
            ),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });

          const waiting = callFieldAccounts(
            s2,
            org.finance,
            "record_reimbursement_payment",
            same ? args : paymentArguments(org, amountId),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject({
            data: same
              ? { outcome: "exact_replay" }
              : {
                  outcome: "blocked",
                  reason: "more_than_owed",
                  overpaid_minor: 13_742,
                },
          });
          await s2.query("COMMIT");
          await expect(paymentRows(db, org.tenant)).resolves.toEqual([
            1, 1, 1, 1, 1, 1,
          ]);
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("takes money back once when two people record the same return at once", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const [amountId, paidId] = await committed(db, async () => {
          const one = await approvedExpense(db, org);
          await handedOver(db, org, [one.amountId]);

          return [
            one.amountId,
            await recorded(
              db,
              org.finance,
              paying(org, { [one.amountId]: 13_742 }),
            ),
          ] as const;
        });

        const back = () =>
          paymentArguments(org, amountId, {
            p_kind: "return",
            p_record_id: paidId,
            p_amounts: [{ amount_id: amountId, amount_minor: 5000 }],
            p_overpaid_minor: null,
            p_reference: "Return 77",
          });

        await expect(
          callFieldAccounts(
            s1,
            org.finance,
            "record_reimbursement_payment",
            back(),
          ),
        ).resolves.toMatchObject({ data: { outcome: "applied" } });

        const waiting = callFieldAccounts(
          s2,
          org.reviewer,
          "record_reimbursement_payment",
          back(),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          data: { outcome: "blocked", reason: "already_recorded" },
        });
        await s2.query("COMMIT");
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 2, 2,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("holds two writers who go around the command to what is owed, one after the other", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const amountId = await committed(db, async () => {
          const one = await approvedExpense(db, org);
          await handedOver(db, org, [one.amountId]);

          return one.amountId;
        });

        const whole = plantedPayments(org)(13_742, [[amountId, 13_742, 0]]);
        await role(s1, null);
        await role(s2, null);
        await s1.query(whole);
        const waiting = attempt(s2, whole);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({ message: WRONG_COVER });
        await s2.query("COMMIT");
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 1, 1,
        ]);

        await s2.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await expect(attempt(s2, whole)).resolves.toMatchObject({
          code: "25001",
          message: "read_committed_required",
        });
        await s2.query("ROLLBACK");
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("records nothing for a person who is leaving", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await committedClaims(db, quiet, users);

        const amountId = await committed(db, async () => {
          const one = await approvedExpense(db, org);
          await handedOver(db, org, [one.amountId]);

          return one.amountId;
        });

        await role(s1, null);
        await s1.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.reviewer.assignment],
        );

        const waiting = callFieldAccounts(
          s2,
          org.reviewer,
          "record_reimbursement_payment",
          paymentArguments(org, amountId),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 0, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("holds the rows themselves to what is owed, whoever writes them", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await claimantFor(db, org);
        const mine = await approvedExpense(db, org);
        const second = await approvedExpense(db, org);
        const theirs = await approvedExpense(db, org, {}, other);
        const open = await approvedExpense(db, org);

        const packageId = await prepared(db, org, [
          mine.amountId,
          second.amountId,
          theirs.amountId,
        ]);

        const rival = await prepared(db, org, [mine.amountId, open.amountId]);
        await role(db, null);

        const { fact, scope } = plantedBy(org);

        const claim = (
          id: string,
          { lane = "outside_asym", on = "current_date" } = {},
        ) =>
          `INSERT INTO private.reimbursement_execution_claims (
             tenant_id, legal_entity_id, package_id, currency, lane, handed_to, method, handed_on,
             recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           VALUES (${scope}, '${id}', 'usd', '${lane}', 'Payroll', 'sent_file', ${on}, ${fact})`;

        const UNREADABLE_DAYS = [
          "'-infinity'",
          "'infinity'",
          "'0044-03-15 BC'",
        ];

        await expect(attempt(db, claim(packageId))).resolves.toMatchObject({
          message: "reimbursement_handoff_is_not_the_whole_package",
        });
        await expect(
          attempt(db, claim(packageId, { lane: "payroll" })),
        ).resolves.toMatchObject({ code: "23514" });

        for (const on of UNREADABLE_DAYS) {
          await expect(
            attempt(db, claim(packageId, { on })),
            on,
          ).resolves.toMatchObject({
            constraint: "reimbursement_execution_claims_handed_on_check",
          });
        }

        await expect(
          attempt(
            db,
            `INSERT INTO private.reimbursement_package_items (tenant_id, legal_entity_id, package_id, obligation_id, currency)
             VALUES (${scope}, '${packageId}', '${open.amountId}', 'usd')`,
          ),
        ).resolves.toMatchObject({
          message: "reimbursement_package_does_not_match_its_items",
        });
        await expect(
          attempt(
            db,
            `INSERT INTO private.reimbursement_packages (
               tenant_id, legal_entity_id, number, currency, content, content_sha256,
               recorded_at, recorded_by, recorded_by_assignment_id, command_id)
             SELECT ${scope}, 9, 'usd', '{}', encode(sha256('{}'), 'hex'), ${fact}`,
          ),
        ).resolves.toMatchObject({
          message: "reimbursement_package_does_not_match_its_items",
        });
        await expect(
          attempt(
            db,
            `INSERT INTO private.reimbursement_handoff_coverage (tenant_id, obligation_id, package_id)
             VALUES ('${org.tenant}', '${mine.amountId}', '${packageId}')`,
          ),
        ).resolves.toMatchObject({ code: "23503" });

        await release(db, org.finance, releasing(org, packageId));
        await role(db, null);
        await expect(
          attempt(
            db,
            `WITH released AS (${claim(rival)} RETURNING package_id)
             INSERT INTO private.reimbursement_handoff_coverage (tenant_id, obligation_id, package_id)
             SELECT '${org.tenant}', i.obligation_id, i.package_id
               FROM released JOIN private.reimbursement_package_items AS i USING (package_id)`,
          ),
        ).resolves.toMatchObject({
          code: "23505",
          constraint: "reimbursement_handoff_coverage_pkey",
        });

        const paid = plantedPayments(org);

        for (const [sql, expected] of [
          [paid(200, [[mine.amountId, 100, 0]]), { message: WRONG_SUM }],
          [
            paid(200, [
              [mine.amountId, 100, 0],
              [theirs.amountId, 100, 0],
            ]),
            { message: WRONG_SUM },
          ],
          [
            paid(13_743, [[mine.amountId, 13_743, 0]]),
            { message: WRONG_COVER },
          ],
          [paid(100, [[mine.amountId, 0, 100]]), { message: WRONG_COVER }],
          [paid(100, [[mine.amountId, 200, -100]]), { code: "23514" }],
          [paid(100, [[open.amountId, 100, 0]]), { code: "23503" }],
          [
            paid(100, [[mine.amountId, 100, 0]], { currency: "eur" }),
            { code: "23503" },
          ],
        ] as const) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject(expected);
        }

        for (const on of UNREADABLE_DAYS) {
          await expect(
            attempt(db, paid(100, [[mine.amountId, 100, 0]], { on })),
            on,
          ).resolves.toMatchObject({
            constraint: "external_payment_occurrences_happened_on_check",
          });
        }

        const paidId = await recorded(
          db,
          org.finance,
          paying(org, { [mine.amountId]: 13_742, [second.amountId]: 100 }),
        );

        await role(db, null);
        const of = `'${paidId}'`;

        for (const [sql, expected] of [
          [paid(100, [[mine.amountId, 100, 0]]), { message: WRONG_COVER }],
          [
            paid(-101, [[second.amountId, -101, 0]], { kind: "return", of }),
            { message: WRONG_COVER },
          ],
          [
            paid(-13_742, [[mine.amountId, -13_742, 0]], {
              kind: "payment_correction",
              of,
            }),
            { message: "reimbursement_correction_is_not_the_whole_record" },
          ],
          [
            paid(-100, [[theirs.amountId, -100, 0]], { kind: "return", of }),
            { message: WRONG_COVER },
          ],
          [
            `INSERT INTO private.reimbursement_payment_coverage (
               tenant_id, legal_entity_id, occurrence_id, obligation_id, currency, covered_minor, overpaid_minor)
             VALUES (${scope}, ${of}, '${theirs.amountId}', 'usd', 100, 0)`,
            { message: WRONG_SUM },
          ],
        ] as const) {
          await expect(attempt(db, sql), sql).resolves.toMatchObject(expected);
        }

        for (const table of PAYMENT_TABLES) {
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

    it("reads a page of every section among 100,000 amounts within the time a signed-in request has", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { amountId } = await approvedExpense(db, org);
        const second = await addEntity(db, org.tenant);
        const other = await claimantFor(db, org);
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `CREATE TEMP TABLE many ON COMMIT DROP AS
             SELECT gen_random_uuid() AS id, gen_random_uuid() AS snapshot, gen_random_uuid() AS claim,
                    gen_random_uuid() AS payment, now() - n * interval '1 minute' AS at, n,
                    CASE n WHEN 1 THEN '${other.party}' ELSE '${org.claimant.party}' END::uuid AS payee,
                    CASE n WHEN 2 THEN '${second}' ELSE '${org.entity}' END::uuid AS entity,
                    CASE n WHEN 3 THEN 'eur' ELSE 'usd' END AS currency
               FROM generate_series(1, 100000) AS n`,
        );
        const who = [org.finance.user, org.finance.assignment];
        await db.query(
          `INSERT INTO private.expense_claims
             (id, tenant_id, legal_entity_id, claimant_party_id, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT claim, $1, entity, payee, at, $2, $3, claim FROM many`,
          [org.tenant, ...who],
        );
        await db.query(
          `INSERT INTO private.expense_claim_versions
             (tenant_id, legal_entity_id, claim_id, version, incurred_on, merchant, business_purpose, currency,
              amount_minor, paid_by, relationship, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT $1, entity, claim, 1, current_date, 'Shop', 'Work', currency, n, 'claimant', 'unresolved', at, $2, $3, claim FROM many`,
          [org.tenant, ...who],
        );
        await db.query(
          `INSERT INTO private.approved_expense_snapshots
             (id, tenant_id, legal_entity_id, claim_id, version, currency, amount_minor,
              recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT snapshot, $1, entity, claim, 1, currency, n, at, $2, $3, claim FROM many`,
          [org.tenant, ...who],
        );
        await db.query(
          `INSERT INTO private.reimbursement_obligations
             (id, tenant_id, legal_entity_id, approved_snapshot_id, currency, amount_minor, recorded_at)
           SELECT id, $1, entity, snapshot, currency, n, at FROM many`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.reimbursement_handoff_coverage (tenant_id, obligation_id, package_id)
           SELECT $1, id, id FROM many`,
          [org.tenant],
        );
        await db.query(
          `INSERT INTO private.external_payment_occurrences
             (id, tenant_id, legal_entity_id, kind, payment_id, currency, amount_minor, happened_on, reference,
              evidence, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT payment, $1, entity, 'payment', payment, currency, n, current_date, 'P' || n,
                  'recorded_by_finance', at, $2, $3, payment FROM many WHERE n > 120`,
          [org.tenant, ...who],
        );
        await db.query(
          `INSERT INTO private.reimbursement_payment_coverage
             (tenant_id, legal_entity_id, occurrence_id, obligation_id, currency, covered_minor, overpaid_minor)
           SELECT $1, entity, payment, id, currency, n, 0 FROM many WHERE n > 120`,
          [org.tenant],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        for (const table of [
          ...PAYMENT_TABLES,
          "private.expense_claims",
          "private.expense_claim_versions",
          "private.approved_expense_snapshots",
          "private.reimbursement_obligations",
        ]) {
          await db.query(`ANALYZE ${table}`);
        }

        await db.query("SET LOCAL statement_timeout = '8s'");
        const done = await reimbursements(db, org.finance, "recorded");
        expect(done.amounts).toHaveLength(50);
        expect(done.hasMore).toBe(true);

        const next = await reimbursements(
          db,
          org.finance,
          "recorded",
          done.amounts.at(-1)?.amountId,
        );

        expect(
          new Set([...done.amounts, ...next.amounts].map((one) => one.amountId))
            .size,
        ).toBe(100);

        const { rows } = await db.query(
          "SELECT id FROM many WHERE n BETWEEN 4 AND 104 ORDER BY n",
        );

        const [asked, ...others] = readRows(rows).map(({ id }) => readText(id));
        const together = await togetherWith(db, org.finance, asked ?? "");
        expect(together.amounts.map((one) => one.amountId)).toEqual(
          others.slice(0, 99),
        );
        expect(together.hasMore).toBe(true);
        const waiting = await reimbursements(db, org.finance, "waiting");
        expect(waiting.amounts).toHaveLength(50);

        for (const [section, expected] of [
          ["ready", [amountId]],
          ["attention", []],
        ] as const) {
          const page = await reimbursements(db, org.finance, section);
          expect(page.amounts.map((one) => one.amountId)).toEqual(expected);
        }
      });
    }, 180_000);
  },
);
