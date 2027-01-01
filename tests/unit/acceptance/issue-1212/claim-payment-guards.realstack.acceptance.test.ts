import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { oneEntityTenant } from "../issue-1041/accounting-doorway-harness";
import {
  callFieldAccounts,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { catalogOf } from "../issue-1133/support-assignment-harness";
import { claimOrg, ownExpense } from "../issue-1184/expense-claim-harness";
import {
  moveRight,
  named,
  reviewerFor,
  save,
  turningOff,
} from "../issue-1184/expense-program-harness";
import { caller as signedUp } from "../issue-2681/eve-human-commands-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-1133/field-files";
import {
  PAYMENT_TABLES,
  approvedExpense,
  correcting,
  handedOver,
  packages,
  paying,
  paymentArguments,
  paymentAudits,
  paymentRows,
  prepare,
  prepared,
  preparing,
  record,
  recorded,
  reimbursementOf,
  reimbursements,
  release,
  releaseArguments,
  releasing,
  returning,
} from "./claim-payment-harness";

const ANY_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const REUSED = { outcome: "semantic_conflict", reason: "command_reused" };

const MIGRATION = "20270357366854_al1212_claim_payment.sql";

const COMMANDS = [
  "prepare_reimbursement_package",
  "read_reimbursement_packages",
  "read_reimbursements",
  "record_reimbursement_payment",
  "release_reimbursement_package",
];

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

const readArguments = (org: { tenant: string }, changes: JsonObject = {}) => ({
  p_tenant_id: org.tenant,
  p_section: "ready",
  p_before: null,
  p_with_amount_id: null,
  ...changes,
});

const prepareArguments = (
  org: { tenant: string; entity: string },
  amountIds: readonly (string | null)[] | null,
  changes: JsonObject = {},
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_obligation_ids: amountIds && [...amountIds],
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...changes,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1212 and AL-1214: who can hand over and record, once, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    it("gives the same amounts the same package, whoever asks and in whatever order", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await reviewerFor(db, org);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org, { amountMinor: 2500 });
        const body = preparing(org, [first.amountId, second.amountId]);
        const made = await prepare(db, org.finance, body);

        if (made.outcome !== "applied") {
          throw new Error(made.outcome);
        }

        const { packageId } = made;
        await expect(prepare(db, org.finance, body)).resolves.toEqual({
          outcome: "exact_replay",
          packageId,
        });
        await expect(
          prepare(
            db,
            other,
            preparing(org, [second.amountId, first.amountId.toUpperCase()]),
          ),
        ).resolves.toEqual({ outcome: "already_prepared", packageId });
        const alone = await prepared(db, org, [second.amountId]);
        expect(alone).not.toBe(packageId);

        const { packages: listed } = await packages(db, org.finance);
        expect(
          Object.fromEntries(
            listed.map(({ packageId: id, number }) => [id, number]),
          ),
        ).toEqual({ [packageId]: 1, [alone]: 2 });

        await role(db, null);

        const { rows } = await db.query(
          "SELECT content FROM private.reimbursement_packages WHERE id = $1",
          [packageId],
        );

        const content: unknown = JSON.parse(readText(readRow(rows[0]).content));
        expect(content).toEqual({
          schema_version: 1,
          legal_entity_id: org.entity,
          currency: "usd",
          items: [
            {
              obligation_id: first.amountId,
              payee_id: org.claimant.party,
              amount_minor: 13_742,
            },
            {
              obligation_id: second.amountId,
              payee_id: org.claimant.party,
              amount_minor: 2500,
            },
          ].toSorted((left, right) =>
            left.obligation_id < right.obligation_id ? -1 : 1,
          ),
        });
      });
    });

    it("refuses a command that was already used for something else", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const other = await reviewerFor(db, org);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org);
        const made = preparing(org, [first.amountId]);
        await prepare(db, org.finance, made);

        const otherPackages: [FieldAccountCaller, JsonObject][] = [
          [org.finance, { ...made, amountIds: [second.amountId] }],
          [other, made],
        ];

        for (const [who, body] of otherPackages) {
          await expect(prepare(db, who, body)).resolves.toEqual(REUSED);
        }

        const firstPackage = await prepared(db, org, [
          first.amountId,
          second.amountId,
        ]);

        const secondPackage = await prepared(db, org, [second.amountId]);
        const handed = releasing(org, firstPackage);
        await release(db, org.finance, handed);

        const otherHandoffs: [FieldAccountCaller, JsonObject][] = [
          [org.finance, { ...handed, packageId: secondPackage }],
          [org.finance, { ...handed, handedTo: "The bank" }],
          [org.finance, { ...handed, method: "on_paper" }],
          [org.finance, { ...handed, reference: "Batch 1" }],
          [other, handed],
        ];

        for (const [who, body] of otherHandoffs) {
          await expect(release(db, who, body)).resolves.toEqual(REUSED);
        }

        const paid = paying(org, { [first.amountId]: 13_742 });
        const paidId = await recorded(db, org.finance, paid);
        const { commandId } = paid;

        const otherRecords: [FieldAccountCaller, JsonObject][] = [
          [org.finance, { ...paid, reference: "Another" }],
          [org.finance, { ...paid, overpaidMinor: 1 }],
          [
            org.finance,
            {
              ...paid,
              amounts: [{ amountId: first.amountId, amountMinor: 13_741 }],
            },
          ],
          [
            org.finance,
            {
              ...paid,
              amounts: [{ amountId: second.amountId, amountMinor: 13_742 }],
            },
          ],
          [
            org.finance,
            returning(org, paidId, { [first.amountId]: 1 }, { commandId }),
          ],
          [org.finance, correcting(paidId, { commandId })],
          [other, paid],
        ];

        for (const [who, body] of otherRecords) {
          await expect(record(db, who, body)).resolves.toEqual(REUSED);
        }

        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          3, 4, 1, 2, 1, 1,
        ]);
      });
    });

    it("shows nothing at all where nobody ever turned expenses on, and keeps working after they are turned off", async () => {
      await inTx(db, async () => {
        const quiet = await oneEntityTenant(db);

        for (const section of ["attention", "ready", "waiting", "recorded"]) {
          await expect(
            fieldAccountsFor(db, quiet.finance).service.listReimbursements({
              section,
            }),
          ).resolves.toEqual(NOT_FOUND);
        }

        const org = await claimOrg(db);
        expect(
          (await reimbursements(db, org.finance, "ready")).amounts,
        ).toEqual([]);
        const { amountId } = await approvedExpense(db, org);
        await save(db, org.finance, turningOff(org, 1));
        await handedOver(db, org, [amountId]);
        await recorded(db, org.finance, paying(org, { [amountId]: 13_742 }));
        await expect(
          reimbursementOf(db, org.finance, amountId),
        ).resolves.toMatchObject({ stage: "recorded" });
      });
    });

    it("is closed to the claimant, a donor, other staff, and finance staff without the right", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { amountId } = await approvedExpense(db, org);
        const packageId = await handedOver(db, org, [amountId]);

        const calls = [
          ["read_reimbursements", readArguments(org)],
          [
            "read_reimbursement_packages",
            {
              p_tenant_id: org.tenant,
              p_package_id: packageId,
              p_before: null,
            },
          ],
          ["prepare_reimbursement_package", prepareArguments(org, [amountId])],
          ["release_reimbursement_package", releaseArguments(org, packageId)],
          ["record_reimbursement_payment", paymentArguments(org, amountId)],
        ] as const;

        const refusedTo = async (who: FieldAccountCaller) => {
          for (const [name, args] of calls) {
            await expect(
              callFieldAccounts(db, who, name, args),
              name,
            ).resolves.toMatchObject({ error: { code: "42501" } });
          }
        };

        await refusedTo(org.claimant);
        await refusedTo(await signedUp(db, org.tenant, "donor"));
        await refusedTo(await staff(db, org, "development"));
        await moveRight(db, "expenses.reimburse");
        await refusedTo(org.finance);
        await expect(
          record(db, org.finance, paying(org, { [amountId]: 13_742 })),
        ).resolves.toEqual(NOT_FOUND);
        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 0, 0,
        ]);
      });
    });

    it.each<[string, "prepare" | "read" | "record" | "release", JsonObject]>([
      ["an unknown section", "read", { p_section: "paid" }],
      ["no section and no expense", "read", { p_section: null }],
      [
        "both a section and an expense",
        "read",
        { p_with_amount_id: randomUUID() },
      ],
      ["no amounts", "prepare", { p_obligation_ids: [] }],
      ["no list of amounts", "prepare", { p_obligation_ids: null }],
      ["an amount without an ID", "prepare", { p_obligation_ids: [null] }],
      ["no command to prepare", "prepare", { p_command_id: null }],
      ["no correlation to prepare", "prepare", { p_correlation_id: null }],
      ["nobody it went to", "release", { p_handed_to: "  " }],
      ["two lines of a name", "release", { p_handed_to: "Payroll\noffice" }],
      ["a name too long", "release", { p_handed_to: "x".repeat(201) }],
      ["an unknown way", "release", { p_method: "wire" }],
      ["no way", "release", { p_method: null }],
      ["no day", "release", { p_handed_on: null }],
      ["a day before all days", "release", { p_handed_on: "-infinity" }],
      ["a day after all days", "release", { p_handed_on: "infinity" }],
      ["a day before our era", "release", { p_handed_on: "0044-03-15 BC" }],
      ["an empty reference", "release", { p_reference: " " }],
      ["no command to release", "release", { p_command_id: null }],
      ["an unknown kind", "record", { p_kind: "paid" }],
      ["no kind", "record", { p_kind: null }],
      [
        "a payment of an earlier record",
        "record",
        { p_record_id: randomUUID() },
      ],
      ["no amounts paid", "record", { p_amounts: [] }],
      ["amounts that are no list", "record", { p_amounts: {} }],
      ["amounts left out", "record", { p_amounts: null }],
      ["no word on overpaying", "record", { p_overpaid_minor: null }],
      ["less than nothing overpaid", "record", { p_overpaid_minor: -1 }],
      ["no day of payment", "record", { p_happened_on: null }],
      ["a payment before all days", "record", { p_happened_on: "-infinity" }],
      ["a payment after all days", "record", { p_happened_on: "infinity" }],
      [
        "a payment before our era",
        "record",
        { p_happened_on: "0044-03-15 BC" },
      ],
      [
        "a return before all days",
        "record",
        {
          p_kind: "return",
          p_record_id: randomUUID(),
          p_overpaid_minor: null,
          p_happened_on: "-infinity",
        },
      ],
      ["no reference of the payment", "record", { p_reference: null }],
      ["a reference of blanks", "record", { p_reference: "  " }],
      ["no command to record", "record", { p_command_id: null }],
      ["a return of nothing", "record", { p_kind: "return" }],
      [
        "a correction that names amounts",
        "record",
        {
          p_kind: "correction",
          p_record_id: randomUUID(),
          p_overpaid_minor: null,
          p_happened_on: null,
          p_reference: null,
        },
      ],
    ])("refuses a direct call with %s", async (_label, call, changes) => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { amountId } = await approvedExpense(db, org);
        const packageId = await prepared(db, org, [amountId]);

        const calls = {
          read: [
            "read_reimbursements",
            readArguments(org, changes),
            "reimbursement_section_invalid",
          ],
          prepare: [
            "prepare_reimbursement_package",
            prepareArguments(org, [amountId], changes),
            "reimbursement_package_invalid",
          ],
          release: [
            "release_reimbursement_package",
            releaseArguments(org, packageId, changes),
            "reimbursement_handoff_invalid",
          ],
          record: [
            "record_reimbursement_payment",
            paymentArguments(org, amountId, changes),
            "reimbursement_payment_invalid",
          ],
        } as const;

        const [name, args, message] = calls[call];

        await expect(
          callFieldAccounts(db, org.finance, name, args),
        ).resolves.toMatchObject({ error: { code: "22023", message } });
      });
    });

    it("refuses a payment above what one record or one expense can hold, in plain words and with no effect", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const first = await approvedExpense(db, org);
        const second = await approvedExpense(db, org);
        await handedOver(db, org, [first.amountId, second.amountId]);
        const most = Number.MAX_SAFE_INTEGER;
        const tooMuch = { outcome: "blocked", reason: "too_large" };

        for (const overpaidMinor of [0, most]) {
          await expect(
            record(
              db,
              org.finance,
              paying(
                org,
                { [first.amountId]: most, [second.amountId]: most },
                { overpaidMinor },
              ),
            ),
          ).resolves.toEqual(tooMuch);
        }

        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 2, 1, 2, 0, 0,
        ]);

        await recorded(
          db,
          org.finance,
          paying(
            org,
            { [first.amountId]: most },
            { overpaidMinor: most - 13_742 },
          ),
        );
        await expect(
          record(
            db,
            org.finance,
            paying(org, { [first.amountId]: 1 }, { overpaidMinor: 1 }),
          ),
        ).resolves.toEqual(tooMuch);
      });
    });

    it("refuses amounts that are not whole, not positive, twice there or in disguise", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { amountId } = await approvedExpense(db, org);
        await handedOver(db, org, [amountId]);
        const good = { amount_id: amountId, amount_minor: 100 };

        for (const amounts of [
          [{ ...good, amount_minor: 0 }],
          [{ ...good, amount_minor: -100 }],
          [{ ...good, amount_minor: 1.5 }],
          [{ ...good, amount_minor: "100" }],
          [{ ...good, amount_minor: 9_007_199_254_740_992 }],
          [{ ...good, amount_id: "nothing" }],
          [{ ...good, tenant_id: org.tenant }],
          [good, { ...good, amount_id: amountId.toUpperCase() }],
          [good, null],
          Array.from({ length: 101 }, () => ({
            amount_id: randomUUID(),
            amount_minor: 1,
          })),
        ]) {
          await expect(
            callFieldAccounts(
              db,
              org.finance,
              "record_reimbursement_payment",
              paymentArguments(org, amountId, { p_amounts: amounts }),
            ),
            JSON.stringify(amounts).slice(0, 80),
          ).resolves.toMatchObject({
            error: { code: "22023", message: "reimbursement_payment_invalid" },
          });
        }

        await expect(paymentRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 1, 0, 0,
        ]);
      });
    });

    it("writes audit rows of identities, never a name, an amount or a reference", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await named(db, org.claimant.user, "Ada Field");
        const { amountId } = await approvedExpense(db, org);
        const packageId = await prepared(db, org, [amountId]);
        await release(
          db,
          org.finance,
          releasing(org, packageId, { reference: "Batch 7" }),
        );

        const paidId = await recorded(
          db,
          org.finance,
          paying(org, { [amountId]: 13_742 }, { reference: "Check 1042" }),
        );

        const backId = await recorded(
          db,
          org.finance,
          returning(org, paidId, { [amountId]: 13_742 }),
        );

        const fixId = await recorded(db, org.finance, correcting(backId));
        const audits = await paymentAudits(db, org.tenant);

        expect(
          audits.map(({ action, resource_type: type, resource_id: id }) => [
            action,
            type,
            id,
          ]),
        ).toEqual(
          expect.arrayContaining([
            [
              "reimbursement_package_prepared",
              "reimbursement_package",
              packageId,
            ],
            [
              "reimbursement_package_handed_over",
              "reimbursement_package",
              packageId,
            ],
            ["reimbursement_payment_recorded", "external_payment", paidId],
            ["reimbursement_return_recorded", "external_payment", backId],
            [
              "reimbursement_return_correction_recorded",
              "external_payment",
              fixId,
            ],
          ]),
        );
        expect(audits).toHaveLength(5);
        expect(new Set(audits.map(({ user_id: user }) => user))).toEqual(
          new Set([org.finance.user]),
        );

        const recordedValues = audits.flatMap(({ details }) =>
          Object.values(readRow(details)).filter((value) => value !== null),
        );

        expect(recordedValues.length).toBeGreaterThan(audits.length);

        for (const value of recordedValues) {
          expect(value).toMatch(ANY_ID);
        }
      });
    });

    it("lets no request role near the tables, and only signed-in people near the commands", async () => {
      await inTx(db, async () => {
        for (const denied of ["anon", "authenticated", "service_role"]) {
          for (const table of PAYMENT_TABLES) {
            for (const sql of [
              `SELECT * FROM ${table}`,
              `INSERT INTO ${table} (tenant_id) VALUES (gen_random_uuid())`,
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
          `SELECT p.proname AS name, n.nspname AS schema, r.rolname AS caller
             FROM pg_proc AS p
             JOIN pg_namespace AS n ON n.oid = p.pronamespace
            CROSS JOIN (VALUES ('anon'), ('service_role'), ('authenticated')) AS r(rolname)
            WHERE p.proname = ANY ($1)
              AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')
            ORDER BY p.proname, n.nspname`,
          [COMMANDS],
        );

        expect(readRows(rows)).toEqual(
          COMMANDS.flatMap((name) =>
            ["public", "tenant_guard"].map((schema) => ({
              name,
              schema,
              caller: "authenticated",
            })),
          ),
        );
      });
    });

    it("rolls back only while nobody prepared a package, and forward again gives the same catalog", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const { claimId, amountId } = await approvedExpense(db, org);
        await role(db, null);

        for (const later of undoing(
          filesFrom("20270357366855_al1141_expense_staff_command_scope.sql"),
        )) {
          await db.query(insideOneTransaction(later));
        }

        await db.query("SAVEPOINT approved");
        await prepared(db, org, [amountId]);
        await role(db, null);
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "23514" });
        await db.query("ROLLBACK TO SAVEPOINT approved");

        await prepared(db, org, [amountId]);
        await role(db, null);
        await db.query("CREATE ROLE sees_no_rows NOLOGIN NOBYPASSRLS");
        await db.query("GRANT postgres TO sees_no_rows");
        await db.query("SET LOCAL ROLE sees_no_rows");
        await expect(
          db.query(insideOneTransaction(`rollback_${MIGRATION}`)),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT approved");

        await role(db, null);
        const catalog = await catalogOf(db);
        await db.query(insideOneTransaction(`rollback_${MIGRATION}`));
        const { sent } = (await ownExpense(db, org.claimant, claimId)) ?? {};
        expect(sent?.decision).toMatchObject({ owedMinor: 13_742 });
        expect(sent?.decision?.reimbursement).toBeUndefined();
        await role(db, null);
        await db.query(insideOneTransaction(MIGRATION));
        await expect(catalogOf(db)).resolves.toEqual(catalog);
        await handedOver(db, org, [amountId]);
        await expect(
          record(db, org.finance, paying(org, { [amountId]: 13_742 })),
        ).resolves.toMatchObject({ outcome: "applied" });
      });
    });
  },
);
