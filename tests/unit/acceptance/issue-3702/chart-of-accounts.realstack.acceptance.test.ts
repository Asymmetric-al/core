import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  addEntity,
  grantAllEntities,
  provisionedTenant,
} from "../issue-1041/accounting-doorway-harness";
import {
  SEPARATE,
  START,
  confirm,
  confirmation,
  policyAdmission,
  read as readPolicy,
  reviewed,
  startedOrg,
  versionsOf,
} from "../issue-1041/accounting-policy-harness";
import {
  rowCounts,
  seedTodaysRecords,
} from "../issue-1041/accounting-source-readiness-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  pidOf,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  ACCOUNTS,
  CHART_CALLS,
  COMMANDS,
  DESIGNATIONS,
  accountFor,
  accountsOf,
  addFund,
  adding,
  admission,
  asGuard,
  auditsOf,
  bookkeeping,
  callChart,
  change,
  changing,
  chartOf,
  designate,
  designating,
  retiring,
  whileUsed,
} from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { ANSWERS, CHART, NATIVE, NATIVE_POLICY } from "./native-books-answers";
import {
  abandon,
  approval,
  approve,
  booksOf,
  callBooks,
  confirmNativePolicy,
  insertOutsideBooks,
  paidFrom,
  payingFund,
  prepare,
  preparedOrg,
  rowsOf,
  sha256,
  start,
} from "./native-books-harness";

const AN_INSTANT: unknown = expect.stringMatching(/^\d{4}-\d\d-\d\d/u);

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const CONFLICT = { outcome: "semantic_conflict" };

const DENIED = { code: "42501" };

const DIGESTS = {
  start: "7b55c08f9d9edc28a73a144758222ba6d7ee66a8b7680cbfcf9b5028384b5f19",
  separate: "be267bd0267d9cff5b69d8d4da04122a14b0b85aca1c805736e8b0392c34432f",
};

const without = (accountRole: string) =>
  CHART.filter((account) => account.account_role !== accountRole);

const withAccount = (extra: JsonObject) => [
  ...CHART,
  {
    account_role: "bank",
    number: "1010",
    name: "Savings account",
    ...extra,
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: the chart of accounts, designations and policy of Native books",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
        assert.deepEqual((await foreignKeyOrphans(db)).orphans, []);
      } finally {
        await db.end();
      }
    });

    describe("the closed list of roles", () => {
      it("gives every role one account in the starter chart", async () => {
        await inTx(db, async () => {
          const { roles } = await chartOf(db, await startedOrg(db));
          assert.ok(Array.isArray(roles));

          const starter = readRows(roles).map((one) => ({
            account_role: one.account_role,
            number: one.starter_number,
            name: one.starter_name,
          }));

          expect(starter).toEqual(CHART);
          expect(new Set(starter.map((one) => one.account_role)).size).toBe(
            CHART.length,
          );
        });
      });

      it("uses the role words and classes of the confirmed gift rules", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          const { content } = await reviewed(db, org);
          const { roles } = await chartOf(db, org);
          assert.ok(Array.isArray(roles));

          const classes = new Map(
            readRows(roles).map((one) => [one.account_role, one.class]),
          );

          const words = Object.entries(readRow(content.account_roles));

          expect(words.map(([word]) => [word, classes.get(word)])).toEqual(
            words,
          );
          expect(words.length).toBeGreaterThan(3);
        });
      });

      it("keeps the class, side and net-asset class of a role together", async () => {
        await inTx(db, async () => {
          const { rows } = await db.query(
            `SELECT account_class, normal_side, donor_restrictions, array_agg(account_role ORDER BY place) AS roles
               FROM private.accounting_account_roles()
              GROUP BY 1, 2, 3 ORDER BY min(place)`,
          );

          const either = [
            "with_donor_restrictions",
            "without_donor_restrictions",
          ];

          expect(rows).toEqual([
            {
              account_class: "asset",
              normal_side: "debit",
              donor_restrictions: ["not_applicable"],
              roles: [
                "bank",
                "undeposited_funds",
                "processor_clearing",
                "payout_in_transit",
                "processor_dispute_receivable",
                "promise_receivable",
                "due_from_other_funds",
                "other_asset",
                "property_and_equipment",
              ],
            },
            {
              account_class: "asset",
              normal_side: "credit",
              donor_restrictions: ["not_applicable"],
              roles: ["accumulated_depreciation"],
            },
            {
              account_class: "liability",
              normal_side: "credit",
              donor_restrictions: ["not_applicable"],
              roles: [
                "payable",
                "accrued_expense",
                "organization_card",
                "conditional_gift_liability",
                "agent_gift_liability",
                "due_to_other_funds",
                "other_liability",
              ],
            },
            {
              account_class: "net_assets",
              normal_side: "credit",
              donor_restrictions: ["without_donor_restrictions"],
              roles: ["net_assets_without_donor_restrictions"],
            },
            {
              account_class: "net_assets",
              normal_side: "credit",
              donor_restrictions: ["with_donor_restrictions"],
              roles: ["net_assets_with_donor_restrictions"],
            },
            {
              account_class: "revenue",
              normal_side: "credit",
              donor_restrictions: either,
              roles: [
                "contribution_income",
                "gift_in_kind_income",
                "other_income",
              ],
            },
            {
              account_class: "reduction_of_contributions",
              normal_side: "debit",
              donor_restrictions: either,
              roles: ["refund", "dispute"],
            },
            {
              account_class: "reclassification",
              normal_side: "credit",
              donor_restrictions: either,
              roles: ["release_from_restriction"],
            },
            {
              account_class: "expense",
              normal_side: "debit",
              donor_restrictions: ["without_donor_restrictions"],
              roles: ["expense", "processor_fee", "dispute_fee"],
            },
            {
              account_class: "transfer",
              normal_side: "credit",
              donor_restrictions: either,
              roles: ["fund_transfer"],
            },
          ]);
        });
      });
    });

    describe("the chart in a preparation", () => {
      it("binds the adapted chart to what the approver sees, and writes exactly that", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);

          const chart = withAccount({}).map((account) =>
            account.account_role === "expense"
              ? { ...account, number: "5100", name: "Ministry expenses" }
              : account,
          );

          expect((await prepare(db, org, { chart })).data).toMatchObject(
            APPLIED,
          );
          const books = await booksOf(db, org);
          assert.ok(Array.isArray(books.preparations));
          const [prepared] = readRows(books.preparations);
          assert.ok(prepared);
          expect(readRow(prepared.content).answers).toMatchObject({ chart });
          await expect(accountsOf(db, org)).resolves.toEqual([]);
          await confirmNativePolicy(db, org);
          expect((await start(db, org)).data).toMatchObject(APPLIED);
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");

          expect(
            (await accountsOf(db, org)).map(
              ({ account_role, number, name }) => ({
                account_role,
                number,
                name,
              }),
            ),
          ).toEqual(chart.toSorted((a, b) => (a.number < b.number ? -1 : 1)));
        });
      });

      it("takes another chart as another request, and never the same one", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          const command = randomUUID();

          const send = async (chart: JsonObject[]) =>
            (
              await prepare(
                db,
                org,
                { chart },
                { p_command_id: command, p_expected_preparation: 0 },
              )
            ).data;

          await expect(send(CHART)).resolves.toMatchObject(APPLIED);
          await expect(send(CHART)).resolves.toMatchObject({
            outcome: "exact_replay",
          });
          await expect(send(withAccount({}))).resolves.toEqual(CONFLICT);
        });
      });

      it.each<[string, Json, string]>([
        ["no list", {}, "chart_malformed"],
        ["an entry that is no account", ["1000"], "chart_malformed"],
        [
          "an unknown role",
          withAccount({ account_role: "cash" }),
          "chart_malformed",
        ],
        [
          "a class of its own",
          withAccount({ class: "liability" }),
          "chart_malformed",
        ],
        [
          "a number that is a number",
          withAccount({ number: 1010 }),
          "chart_malformed",
        ],
        [
          "too many accounts",
          [
            ...CHART,
            ...Array.from({ length: 480 }, (_, index) => ({
              account_role: "expense",
              number: `7${String(index).padStart(4, "0")}`,
              name: "Expense",
            })),
          ],
          "chart_too_long",
        ],
        [
          "an empty number",
          withAccount({ number: "" }),
          "account_number_invalid",
        ],
        [
          "a word as number",
          withAccount({ number: "cash" }),
          "account_number_invalid",
        ],
        ["an empty name", withAccount({ name: " " }), "account_name_invalid"],
        [
          "a name that is too long",
          withAccount({ name: "a".repeat(121) }),
          "account_name_invalid",
        ],
        [
          "a number twice",
          withAccount({ number: "1000" }),
          "account_number_taken",
        ],
        ["a role without an account", without("refund"), "role_needs_account"],
        [
          "a second account where a role has one",
          withAccount({ account_role: "payable" }),
          "role_has_account",
        ],
      ])("refuses %s", async (_, chart, reason) => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          expect((await prepare(db, org, { chart })).data).toEqual(
            refused(reason),
          );
        });
      });

      it("refuses a preparation that names no chart", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          const { chart: _, ...answers } = ANSWERS;
          const complete = await approval(db, org);
          const books = await booksOf(db, org);
          expect(
            (
              await callBooks(db, org.finance, "prepare_native_books", {
                p_tenant_id: org.tenant,
                p_legal_entity_id: org.entity,
                p_expected_preparation: 0,
                p_answers: answers,
                p_attested: true,
                p_attestation_sha256: readText(
                  readRow(books.attestation).sha256,
                ),
                p_command_id: complete.p_command_id,
                p_correlation_id: complete.p_correlation_id,
              })
            ).data,
          ).toEqual(refused("answers_malformed"));
        });
      });
    });

    describe("who has a chart", () => {
      it("gives none to an entity whose books are elsewhere, abandoned or not in Core", async () => {
        await inTx(db, async () => {
          const plain = await startedOrg(db);
          const abandoned = await preparedOrg(db);
          await abandon(db, abandoned);
          const outside = await startedOrg(db);
          await insertOutsideBooks(db, outside, "quickbooks_online");
          const prepared = await preparedOrg(db);

          for (const org of [plain, abandoned, outside, prepared]) {
            await expect(chartOf(db, org)).resolves.toMatchObject({
              outcome: "found",
              accounts: [],
              designations: [],
              designated_cents: "0",
            });
            await expect(change(db, org, adding(org))).resolves.toEqual(
              refused("books_not_started"),
            );
            await expect(designate(db, org, designating(org))).resolves.toEqual(
              refused("books_not_started"),
            );
            await expect(
              admission(db, org, "contribution_income"),
            ).resolves.toMatchObject({ status: "books_not_native" });
          }

          for (const org of [plain, abandoned, outside]) {
            await expect(chartOf(db, org)).resolves.toMatchObject({
              funds: [],
              policy: null,
            });
          }
        });
      });

      it("lets not even the owner give an account or a designation to books that never started", async () => {
        await inTx(db, async () => {
          const org = await preparedOrg(db);
          await role(db, null);

          for (const [sql, constraint] of [
            [
              `INSERT INTO ${ACCOUNTS} (tenant_id, legal_entity_id, native_preparation, account_id, account_role, number, name, revision, changed_at, changed_by)
               VALUES ($1, $2, 1, gen_random_uuid(), 'bank', '1', 'Bank', 1, now(), $3)`,
              "accounting_accounts_books_fk",
            ],
            [
              `INSERT INTO ${DESIGNATIONS} (tenant_id, legal_entity_id, native_preparation, designation_id, revision, name, amount_cents, decided_by, decided_on, reason, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
               VALUES ($1, $2, 1, gen_random_uuid(), 1, 'Reserve', 1, 'Board', '2026-01-01', 'Minutes', now(), $3, $3, gen_random_uuid())`,
              "accounting_board_designations_books_fk",
            ],
          ] as const) {
            await expect(
              attempt(db, sql, [org.tenant, org.entity, org.finance.user]),
            ).resolves.toMatchObject({ code: "23503", constraint });
          }
        });
      });

      it("keeps the chart of one entity from its neighbour in the same organization", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const neighbour = await addEntity(db, org.tenant);
          await grantAllEntities(db, org.finance);
          await role(db, null);
          await db.query(
            `INSERT INTO public.accounting_roots (tenant_id, legal_entity_id, start_command_id, started_by, started_by_assignment_id)
             VALUES ($1, $2, gen_random_uuid(), $3, $4)`,
            [org.tenant, neighbour, org.finance.user, org.finance.assignment],
          );
          await designate(db, org, designating(org));
          const next = { ...org, entity: neighbour };
          await expect(chartOf(db, next)).resolves.toMatchObject({
            state: "not_managed",
            accounts: [],
            designations: [],
            designated_cents: "0",
          });
          const bank = await accountFor(db, org, "bank");
          await expect(
            change(db, next, changing(next, bank, { p_name: "Other" })),
          ).resolves.toEqual(refused("books_not_started"));
          await expect(
            admission(db, next, "bank", { account: bank.id }),
          ).resolves.toMatchObject({ status: "books_not_native" });
        });
      });
    });

    describe("changing an account", () => {
      it("finds an account by its role after a new number and name, and records both", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const clearing = await accountFor(db, org, "processor_clearing");

          const command = changing(org, clearing, {
            p_number: "1199",
            p_name: "Stripe balance",
          });

          await expect(change(db, org, command)).resolves.toEqual({
            outcome: "applied",
            tenant_id: org.tenant,
            legal_entity_id: org.entity,
            account_id: clearing.id,
            revision: 2,
          });
          await expect(
            accountFor(db, org, "processor_clearing"),
          ).resolves.toMatchObject({
            id: clearing.id,
            number: "1199",
            name: "Stripe balance",
          });
          await expect(
            admission(db, org, "processor_clearing"),
          ).resolves.toMatchObject({
            status: "admitted",
            account_id: clearing.id,
          });
          await expect(
            auditsOf(db, org.tenant, "accounting_account_%"),
          ).resolves.toEqual([
            {
              action: "accounting_account_changed",
              user_id: org.finance.user,
              resource_type: "accounting_account",
              resource_id: clearing.id,
              details: {
                assignment_id: org.finance.assignment,
                legal_entity_id: org.entity,
                before: {
                  account_role: "processor_clearing",
                  number: "1100",
                  name: "Money at the payment processor",
                  revision: 1,
                  retired: false,
                },
                after: {
                  account_role: "processor_clearing",
                  number: "1199",
                  name: "Stripe balance",
                  revision: 2,
                  retired: false,
                },
                reason: "Our accountant asked for this.",
                command_id: command.p_command_id,
                correlation_id: command.p_correlation_id,
              },
            },
          ]);
        });
      });

      it("adds and retires an account, which then stays retired and still settles", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const added = readRow(await change(db, org, adding(org)));
          expect(added).toMatchObject({ ...APPLIED, revision: 1 });
          const id = readText(added.account_id);
          const main = await accountFor(db, org, "bank");
          await expect(
            change(db, org, retiring(org, main)),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            change(db, org, retiring(org, { id, revision: 1 })),
          ).resolves.toEqual(refused("role_needs_account"));
          await expect(
            change(db, org, retiring(org, { ...main, revision: 2 })),
          ).resolves.toEqual(refused("account_retired"));

          await expect(
            admission(db, org, "bank", { account: main.id }),
          ).resolves.toMatchObject({ status: "account_retired" });
          await expect(
            admission(db, org, "bank", { account: main.id, settles: true }),
          ).resolves.toMatchObject({
            status: "admitted",
            account_id: main.id,
          });
          await expect(
            change(
              db,
              org,
              changing(
                org,
                { ...main, revision: 2 },
                { p_name: "Old bank account" },
              ),
            ),
          ).resolves.toMatchObject({ ...APPLIED, revision: 3 });

          expect(
            (await accountsOf(db, org)).filter(
              (account) => account.account_role === "bank",
            ),
          ).toMatchObject([
            {
              account_id: main.id,
              name: "Old bank account",
              retired_at: AN_INSTANT,
              role_is_fixed: true,
            },
            { account_id: id, retired_at: null, role_is_fixed: false },
          ]);
          expect(
            (await auditsOf(db, org.tenant, "accounting_account_%")).map(
              ({ action }) => action,
            ),
          ).toEqual([
            "accounting_account_added",
            "accounting_account_retired",
            "accounting_account_changed",
          ]);
          await role(db, null);
          await db.query("SET CONSTRAINTS ALL IMMEDIATE");
          expect(
            (
              await attempt(
                db,
                `UPDATE ${ACCOUNTS} SET retired_at = NULL, revision = revision + 1 WHERE account_id = $1`,
                [main.id],
              )
            ).code,
          ).toBe("23514");
        });
      });

      it("moves an account to another role only while nothing was posted to it", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);

          const added = readRow(
            await change(
              db,
              org,
              adding(org, { p_chart_role: "other_asset", p_number: "5200" }),
            ),
          );

          const account = {
            id: readText(added.account_id),
            revision: 1,
            number: "5200",
            name: "Savings account",
            accountRole: "other_asset",
          };

          const move = async (extra: JsonObject = {}) =>
            await change(
              db,
              org,
              changing(org, account, { p_chart_role: "expense", ...extra }),
            );

          await whileUsed(db, async () => {
            await expect(move()).resolves.toEqual(refused("role_is_fixed"));
            await expect(accountsOf(db, org)).resolves.toContainEqual(
              expect.objectContaining({
                account_id: account.id,
                role_is_fixed: true,
              }),
            );
            await role(db, null);
            expect(
              (
                await attempt(
                  db,
                  `UPDATE ${ACCOUNTS} SET account_role = 'expense', revision = 2 WHERE account_id = $1`,
                  [account.id],
                )
              ).code,
            ).toBe("23514");
            await expect(
              move({ p_chart_role: "other_asset", p_name: "Renamed" }),
            ).resolves.toMatchObject(APPLIED);
          });
          await expect(move({ p_expected_revision: 2 })).resolves.toMatchObject(
            APPLIED,
          );
        });
      });

      it.each<[string, (org: Org) => Promise<JsonObject>, string]>([
        [
          "a number another account has",
          async (org) =>
            await Promise.resolve(adding(org, { p_number: "1000" })),
          "account_number_taken",
        ],
        [
          "a number that is no number",
          async (org) =>
            await Promise.resolve(adding(org, { p_number: "bank" })),
          "account_number_invalid",
        ],
        [
          "an empty name",
          async (org) => await Promise.resolve(adding(org, { p_name: "  " })),
          "account_name_invalid",
        ],
        [
          "an unknown role",
          async (org) =>
            await Promise.resolve(adding(org, { p_chart_role: "cash" })),
          "role_unknown",
        ],
        [
          "a second account for a role that has one",
          async (org) =>
            await Promise.resolve(adding(org, { p_chart_role: "payable" })),
          "role_has_account",
        ],
        [
          "no reason",
          async (org) => await Promise.resolve(adding(org, { p_reason: " " })),
          "reason_missing",
        ],
        [
          "a reason that is too long",
          async (org) =>
            await Promise.resolve(adding(org, { p_reason: "a".repeat(501) })),
          "reason_too_long",
        ],
        [
          "a change that changes nothing",
          async (org) => changing(org, await accountFor(db, org, "bank")),
          "nothing_changed",
        ],
        [
          "taking the last account of a role away",
          async (org) =>
            changing(org, await accountFor(db, org, "bank"), {
              p_chart_role: "other_asset",
            }),
          "role_needs_account",
        ],
        [
          "retiring the account of a role that has one",
          async (org) =>
            retiring(org, await accountFor(db, org, "contribution_income")),
          "role_needs_account",
        ],
      ])("refuses %s, and changes nothing", async (_, command, reason) => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const before = await accountsOf(db, org);
          await expect(change(db, org, await command(org))).resolves.toEqual(
            refused(reason),
          );
          await expect(accountsOf(db, org)).resolves.toEqual(before);
          await expect(
            auditsOf(db, org.tenant, "accounting_account_%"),
          ).resolves.toEqual([]);
        });
      });

      it("answers a repeated request once, and refuses its id for anything else", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const second = await staff(db, org, "finance");
          const bank = await accountFor(db, org, "bank");
          const spare = adding(org);

          for (const [command, others] of [
            [
              spare,
              [
                { p_number: "1011" },
                { p_name: "Another" },
                { p_reason: "Another reason." },
                { p_reason: null },
              ],
            ],
            [
              changing(org, bank, { p_name: "Main account" }),
              [
                { p_name: "Another" },
                { p_expected_revision: 7 },
                { p_reason: "Another reason." },
              ],
            ],
            [
              retiring(org, { id: bank.id, revision: 2 }),
              [{ p_expected_revision: 1 }, { p_reason: "Another reason." }],
            ],
          ] as const) {
            const first = readRow(await change(db, org, command));
            expect(first).toMatchObject(APPLIED);
            await expect(change(db, org, command)).resolves.toEqual({
              ...first,
              outcome: "exact_replay",
            });

            for (const extra of others) {
              await expect(
                change(db, org, { ...command, ...extra }),
              ).resolves.toEqual(CONFLICT);
            }

            await expect(change(db, org, command, second)).resolves.toEqual(
              CONFLICT,
            );
          }

          await expect(
            auditsOf(db, org.tenant, "accounting_account_%"),
          ).resolves.toHaveLength(3);
          await expect(
            change(db, org, changing(org, bank, { p_name: "Late" })),
          ).resolves.toEqual(STALE);
        });
      });

      it("never uses the id of an account for another request", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const bank = await accountFor(db, org, "bank");
          const expense = await accountFor(db, org, "expense");
          const first = adding(org);
          const spent = { p_command_id: first.p_command_id };
          await expect(change(db, org, first)).resolves.toMatchObject(APPLIED);

          const spare = {
            id: readText(first.p_command_id),
            revision: 1,
            number: "1010",
            name: "Savings account",
            accountRole: "bank",
          };

          const renamed = changing(org, spare, { p_name: "Field bank" });
          await expect(change(db, org, renamed)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(change(db, org, first)).resolves.toMatchObject({
            outcome: "exact_replay",
            account_id: spare.id,
            revision: 1,
          });

          const now = { ...spare, revision: 2 };

          for (const command of [
            adding(org, { ...spent, p_number: "1011" }),
            adding(org, { p_command_id: bank.id, p_number: "1011" }),
            changing(org, bank, { ...spent, p_name: "Main account" }),
            changing(org, now, { ...spent, p_name: "Main account" }),
            retiring(org, now, spent),
            changing(org, bank, {
              p_command_id: expense.id,
              p_name: "Main account",
            }),
          ]) {
            await expect(change(db, org, command)).resolves.toEqual(CONFLICT);
          }

          const elsewhere = randomUUID();
          const neighbour = await addEntity(db, org.tenant);
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO private.accounting_accounts (tenant_id, legal_entity_id, native_preparation, account_id, account_role, number, name, revision, changed_at, changed_by)
             VALUES ($1, $2, 1, $3, 'bank', '1000', 'Bank account', 1, now(), $4)`,
            [org.tenant, neighbour, elsewhere, org.finance.user],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await grantAllEntities(db, org.finance);
          await expect(
            change(
              db,
              org,
              adding(org, { p_command_id: elsewhere, p_number: "1012" }),
            ),
          ).resolves.toEqual(CONFLICT);
          await expect(
            auditsOf(db, org.tenant, "accounting_account_%"),
          ).resolves.toHaveLength(2);
        });
      });

      it("counts the id of a change once, also after later changes of the account", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await expect(change(db, org, adding(org))).resolves.toMatchObject(
            APPLIED,
          );
          const bank = await accountFor(db, org, "bank");
          const expense = await accountFor(db, org, "expense");
          const first = changing(org, bank, { p_name: "Main account" });

          const later = changing(
            org,
            { ...bank, revision: 2 },
            { p_name: "Field bank" },
          );

          const retired = retiring(org, { id: bank.id, revision: 3 });

          const last = changing(
            org,
            { ...bank, revision: 4 },
            { p_name: "Old bank" },
          );

          for (const command of [first, later, retired, last]) {
            await expect(change(db, org, command)).resolves.toMatchObject(
              APPLIED,
            );
          }

          const before = await rowsOf(db, COMMANDS, [org.tenant]);
          expect(before).toHaveLength(5);

          for (const [command, revision] of [
            [first, 2],
            [later, 3],
            [retired, 4],
            [last, 5],
          ] as const) {
            const spent = { p_command_id: command.p_command_id };

            for (const other of [
              adding(org, { ...spent, p_number: "1012" }),
              changing(org, expense, { ...spent, p_name: "Costs" }),
              changing(
                org,
                { ...bank, revision: 5 },
                { ...spent, p_name: "Another" },
              ),
              retiring(org, { id: bank.id, revision: 5 }, spent),
              { ...command, p_reason: "Another reason." },
            ]) {
              await expect(change(db, org, other)).resolves.toEqual(CONFLICT);
            }

            await expect(change(db, org, command)).resolves.toEqual({
              outcome: "exact_replay",
              tenant_id: org.tenant,
              legal_entity_id: org.entity,
              account_id: bank.id,
              revision,
            });
          }

          await expect(rowsOf(db, COMMANDS, [org.tenant])).resolves.toEqual(
            before,
          );
          await expect(accountFor(db, org, "expense")).resolves.toEqual(
            expense,
          );
        });
      });

      it("keeps one new designation when the same command comes again with another reason", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const first = designating(org);
          await expect(designate(db, org, first)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(
            designate(db, org, { ...first, p_reason: "Minutes, page 2." }),
          ).resolves.toEqual(CONFLICT);
          const { designations } = await chartOf(db, org);
          assert.ok(Array.isArray(designations));
          expect(readRows(designations)).toMatchObject([
            { designation_id: first.p_command_id, reason: first.p_reason },
          ]);
        });
      });

      it("counts the id of a designation once, also after later decisions", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const first = designating(org);
          const made = readRow(await designate(db, org, first));

          const raise = designating(org, {
            p_designation_id: readText(made.designation_id),
            p_expected_revision: 1,
            p_amount_cents: 7,
          });

          await expect(designate(db, org, raise)).resolves.toMatchObject(
            APPLIED,
          );
          await expect(designate(db, org, first)).resolves.toEqual({
            ...made,
            outcome: "exact_replay",
          });
          await expect(
            designate(db, org, { ...first, p_amount_cents: 9 }),
          ).resolves.toEqual(CONFLICT);
        });
      });

      it("keeps every request about an account as it was, whoever writes", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const command = adding(org);
          await expect(change(db, org, command)).resolves.toMatchObject(
            APPLIED,
          );
          const before = await rowsOf(db, COMMANDS, [org.tenant]);
          expect(before).toMatchObject([
            {
              command_id: command.p_command_id,
              legal_entity_id: org.entity,
              account_id: command.p_command_id,
              action: "add",
              expected_revision: 0,
              account_role: "bank",
              number: "1010",
              name: "Savings account",
              reason: command.p_reason,
              applied_by: org.finance.user,
              revision: 1,
            },
          ]);

          for (const sql of [
            `UPDATE ${COMMANDS} SET reason = 'Other'`,
            `DELETE FROM ${COMMANDS}`,
            `TRUNCATE ${COMMANDS}`,
          ]) {
            await role(db, null);
            expect((await attempt(db, sql)).code, sql).toBe("23514");
            await asGuard(db, org.tenant, async () => {
              expect((await attempt(db, sql)).code, sql).toBe("42501");
            });
          }

          await expect(rowsOf(db, COMMANDS, [org.tenant])).resolves.toEqual(
            before,
          );
        });
      });

      it("adds an account for a use whose accounts are already used", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await expect(
            whileUsed(db, async () => await change(db, org, adding(org))),
          ).resolves.toMatchObject(APPLIED);
        });
      });

      it("refuses a request that does not say what it is", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);

          for (const extra of [
            { p_action: "delete" },
            { p_action: null },
            { p_expected_revision: 1 },
            { p_chart_role: null },
            { p_command_id: null },
            { p_chart_entry_id: randomUUID() },
          ]) {
            expect(
              (
                await callChart(
                  db,
                  org.finance,
                  "change_accounting_account",
                  adding(org, extra),
                )
              ).error,
              JSON.stringify(extra),
            ).toMatchObject({ code: "22023" });
          }
        });
      });

      it("lets nobody delete an account, move it to other books or leave a role empty", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const before = await rowsOf(db, ACCOUNTS, [org.tenant]);
          const only = "account_role = 'payable'";

          for (const [sql, by] of [
            [`DELETE FROM ${ACCOUNTS}`, "42501"],
            [`TRUNCATE ${ACCOUNTS} CASCADE`, "42501"],
            [
              `UPDATE ${ACCOUNTS} SET legal_entity_id = gen_random_uuid(), revision = revision + 1`,
              "42501",
            ],
            [`UPDATE ${ACCOUNTS} SET name = 'Other' WHERE ${only}`, "23514"],
            [
              `UPDATE ${ACCOUNTS} SET retired_at = now(), revision = revision + 1 WHERE ${only}`,
              "23514",
            ],
            [
              `UPDATE ${ACCOUNTS} SET account_role = 'cash', revision = revision + 1 WHERE ${only}`,
              "23514",
            ],
          ] as const) {
            await role(db, null);
            await db.query("SET CONSTRAINTS ALL IMMEDIATE");
            expect((await attempt(db, sql)).code, sql).toBe("23514");
            await asGuard(db, org.tenant, async () => {
              expect((await attempt(db, sql)).code, sql).toBe(by);
            });
          }

          await role(db, null);
          await db.query("SET LOCAL session_replication_role = replica");
          expect((await attempt(db, `DELETE FROM ${ACCOUNTS}`)).code).toBe(
            "23514",
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await expect(rowsOf(db, ACCOUNTS, [org.tenant])).resolves.toEqual(
            before,
          );
        });
      });
    });

    describe("what a posting asks", () => {
      it("names the account and the policy it stands on", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const income = await accountFor(db, org, "contribution_income");
          const [policy] = await versionsOf(db, org.tenant);
          await expect(
            admission(db, org, "contribution_income", {
              choices: ["shared_cash"],
            }),
          ).resolves.toEqual({
            status: "admitted",
            account_id: income.id,
            policy_version: 1,
            content_sha256: policy?.content_sha256,
            waits_for: [],
          });
          await expect(admission(db, org, "bank")).resolves.toMatchObject({
            status: "account_needed",
          });
          await expect(
            admission(db, org, "bank", { account: income.id }),
          ).resolves.toMatchObject({ status: "account_unknown" });
        });
      });

      it("holds only what depends on a choice nobody has made, and says which", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);

          const choices = [
            "shared_cash",
            "support_deficits_and_refunds",
            "wire_fee",
          ];

          await expect(
            admission(db, org, "expense", { choices }),
          ).resolves.toMatchObject({
            status: "policy_choice_not_decided",
            account_id: null,
            waits_for: ["support_deficits_and_refunds", "wire_fee"],
          });
          await expect(
            admission(db, org, "contribution_income"),
          ).resolves.toMatchObject({ status: "admitted" });
          expect(
            readRow((await chartOf(db, org)).policy).not_decided,
          ).toContain("wire_fee");

          await confirmNativePolicy(db, org, {
            support_deficits_and_refunds: "general_fund_bears",
            wire_fee: "bank_expense",
          });
          const bank = await accountFor(db, org, "bank");
          await expect(
            admission(db, org, "bank", { account: bank.id, choices }),
          ).resolves.toMatchObject({ status: "admitted", policy_version: 2 });
        });
      });

      it("holds everything once the organization takes back that every operation is in U.S. dollars", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await confirmNativePolicy(db, org, {
            operations_in_usd: "not_decided",
          });

          for (const choices of [[], ["shared_cash"], ["operations_in_usd"]]) {
            await expect(
              admission(db, org, "contribution_income", { choices }),
            ).resolves.toMatchObject({
              status: "policy_choice_not_decided",
              account_id: null,
              waits_for: ["operations_in_usd"],
            });
          }
        });
      });

      it("holds everything when no policy version is in force", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await role(db, null);
          await db.query(
            "CREATE OR REPLACE FUNCTION private.accounting_policy_in_force(p_tenant_id UUID, p_legal_entity_id UUID, p_source_family TEXT) RETURNS SETOF private.accounting_policy_versions LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$ SELECT v.* FROM private.accounting_policy_versions AS v WHERE false $$",
          );
          await expect(
            admission(db, org, "contribution_income"),
          ).resolves.toMatchObject({
            status: "policy_not_confirmed",
            account_id: null,
          });
        });
      });

      it("is asked with a known role and known choices, or not at all", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await expect(admission(db, org, "cash")).rejects.toMatchObject({
            code: "22023",
          });
        });
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await expect(
            admission(db, org, "bank", { choices: ["anything"] }),
          ).rejects.toMatchObject({ code: "22023" });
        });
      });
    });

    describe("Funds and board designations", () => {
      it("shows Giving's Funds as they are now, and none for a missionary", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);

          const operations = {
            fund_id: await payingFund(db, org),
            name: "Operations",
            restriction_class: "unrestricted",
            is_active: true,
            holds_added_fees: false,
          };

          const fund = await addFund(db, org);

          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, fund_kind, missionary_id, restriction_class, fund_code)
             VALUES ($1, $2, 'Support of a missionary', 'usd', 'missionary', gen_random_uuid(), 'purpose_restricted', 'al3702-m')`,
            [org.tenant, org.entity],
          );
          await db.query("SET LOCAL session_replication_role = origin");
          await expect(chartOf(db, org)).resolves.toMatchObject({
            funds: [
              {
                fund_id: fund,
                name: "Clean water",
                restriction_class: "unrestricted",
                is_active: true,
              },
              operations,
            ],
          });
          await role(db, null);
          await db.query(
            "UPDATE public.funds SET name = 'Relief', restriction_class = 'purpose_restricted', is_active = false WHERE id = $1",
            [fund],
          );
          expect((await chartOf(db, org)).funds).toEqual([
            operations,
            {
              fund_id: fund,
              name: "Relief",
              restriction_class: "purpose_restricted",
              is_active: false,
              holds_added_fees: false,
            },
          ]);

          const { rows } = await db.query(
            `SELECT table_name, column_name FROM information_schema.columns
              WHERE table_schema = 'private'
                AND table_name IN ('accounting_accounts', 'accounting_board_designations')
                AND column_name ~ 'fund|restriction|missionary'`,
          );

          expect(rows).toEqual([]);
        });
      });

      it("names each entity's own fund for added fees among the others, and never its neighbour's", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db, await provisionedTenant(db));
          await prepare(db, org);
          await grantAllEntities(db, org.finance);
          await role(db, null);

          const { rows } = await db.query(
            "SELECT legal_entity_id FROM private.create_legal_entity_with_starter_funds($1, 'Second', 'US', 'usd', 'Second Inc.')",
            [org.tenant],
          );

          const neighbour = readText(readRow(rows[0]).legal_entity_id);

          const own = await db.query(
            "SELECT id FROM public.funds WHERE legal_entity_id = $1 AND is_reserved_fee_cover",
            [org.entity],
          );

          await db.query(
            "UPDATE public.funds SET name = 'Covered elsewhere' WHERE legal_entity_id = $1 AND is_reserved_fee_cover",
            [neighbour],
          );

          const { funds, ...rest } = await chartOf(db, org);

          expect(funds).toEqual([
            expect.objectContaining({
              name: "General Fund",
              holds_added_fees: false,
            }),
            {
              fund_id: readText(readRow(own.rows[0]).id),
              name: "Processing Fee Fund",
              restriction_class: "unrestricted",
              is_active: true,
              holds_added_fees: true,
            },
          ]);
          expect(rest).not.toHaveProperty("fee_cover_fund");
        });
      });

      it("keeps each decision with who decided and when, and answers for any day", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const first = designating(org);
          const answer = readRow(await designate(db, org, first));
          expect(answer).toMatchObject({ ...APPLIED, revision: 1 });
          const id = readText(answer.designation_id);

          const raise = designating(org, {
            p_designation_id: id,
            p_expected_revision: 1,
            p_amount_cents: 3_000_000,
            p_decided_on: "2026-03-01",
          });

          await expect(designate(db, org, raise)).resolves.toMatchObject(
            APPLIED,
          );
          await designate(
            db,
            org,
            designating(org, { p_name: "Reserve", p_amount_cents: 1 }),
          );
          await expect(chartOf(db, org)).resolves.toMatchObject({
            designated_cents: "3000001",
          });
          await expect(
            designate(
              db,
              org,
              designating(org, {
                p_designation_id: id,
                p_expected_revision: 2,
                p_amount_cents: 0,
                p_decided_on: "2026-06-01",
              }),
            ),
          ).resolves.toMatchObject(APPLIED);

          const on = async (day: string) =>
            await asGuard(db, org.tenant, async () =>
              readRows(
                (
                  await db.query(
                    "SELECT name, amount_cents::int AS cents FROM private.accounting_designations_on($1, $2, 1, $3) ORDER BY name",
                    [org.tenant, org.entity, day],
                  )
                ).rows,
              ),
            );

          const reserve = { name: "Reserve", cents: 1 };
          await expect(on("2026-01-14")).resolves.toEqual([]);
          await expect(on("2026-02-28")).resolves.toEqual([
            { name: "Building repairs", cents: 2_500_000 },
            reserve,
          ]);
          await expect(on("2026-03-01")).resolves.toEqual([
            { name: "Building repairs", cents: 3_000_000 },
            reserve,
          ]);
          await expect(on("2026-06-01")).resolves.toEqual([reserve]);

          const { designations } = await chartOf(db, org);
          assert.ok(Array.isArray(designations));
          expect(
            readRows(designations).filter((one) => one.designation_id === id),
          ).toMatchObject([
            { revision: 3, amount_cents: 0 },
            {
              revision: 2,
              amount_cents: 3_000_000,
              decided_by: "Board of directors",
              decided_on: "2026-03-01",
              reason: "Minutes of 15 January.",
            },
            { revision: 1, amount_cents: 2_500_000 },
          ]);

          const audits = await auditsOf(
            db,
            org.tenant,
            "board_designation_recorded",
          );

          expect(audits).toHaveLength(4);
          expect(
            audits.find(
              ({ details }) =>
                readRow(details).command_id === raise.p_command_id,
            ),
          ).toMatchObject({
            user_id: org.finance.user,
            resource_type: "board_designation",
            resource_id: id,
            details: {
              before: { amount_cents: 2_500_000, decided_on: "2026-01-15" },
              after: { amount_cents: 3_000_000, decided_on: "2026-03-01" },
              reason: "Minutes of 15 January.",
            },
          });
        });
      });

      it.each<[string, JsonObject, string]>([
        ["no name", { p_name: " " }, "designation_name_invalid"],
        ["no amount", { p_amount_cents: null }, "designation_amount_invalid"],
        [
          "an amount of zero",
          { p_amount_cents: 0 },
          "designation_amount_invalid",
        ],
        [
          "an amount below zero",
          { p_amount_cents: -1 },
          "designation_amount_invalid",
        ],
        [
          "an amount beyond the books",
          { p_amount_cents: 100_000_000_000_000 },
          "designation_amount_invalid",
        ],
        ["nobody who decided", { p_decided_by: "" }, "decided_by_invalid"],
        ["no date", { p_decided_on: null }, "decided_on_invalid"],
        [
          "a decision that is still to come",
          { p_decided_on: "2999-01-01" },
          "decided_on_in_the_future",
        ],
        ["no reason", { p_reason: "" }, "reason_missing"],
        [
          "a reason that is too long",
          { p_reason: "a".repeat(501) },
          "reason_too_long",
        ],
      ])("refuses a designation with %s", async (_, extra, reason) => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await expect(
            designate(db, org, designating(org, extra)),
          ).resolves.toEqual(refused(reason));
          await expect(rowsOf(db, DESIGNATIONS, [org.tenant])).resolves.toEqual(
            [],
          );
        });
      });

      it("keeps one line per designation that ends once, and never changes a decision", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const command = designating(org);
          const first = readRow(await designate(db, org, command));
          const id = readText(first.designation_id);
          await expect(designate(db, org, command)).resolves.toEqual({
            ...first,
            outcome: "exact_replay",
          });
          await expect(
            designate(db, org, { ...command, p_amount_cents: 1 }),
          ).resolves.toEqual(CONFLICT);

          const revising = (extra: JsonObject) =>
            designating(org, {
              p_designation_id: id,
              p_expected_revision: 1,
              ...extra,
            });

          await expect(designate(db, org, revising({}))).resolves.toEqual(
            refused("nothing_changed"),
          );
          await expect(
            designate(
              db,
              org,
              revising({ p_amount_cents: 5, p_decided_on: "2026-01-14" }),
            ),
          ).resolves.toEqual(refused("decided_on_before_the_last"));
          await expect(
            designate(db, org, revising({ p_expected_revision: 2 })),
          ).resolves.toEqual(STALE);
          await expect(
            designate(db, org, revising({ p_amount_cents: 0 })),
          ).resolves.toMatchObject(APPLIED);
          await expect(
            designate(
              db,
              org,
              revising({ p_expected_revision: 2, p_amount_cents: 9 }),
            ),
          ).resolves.toEqual(refused("designation_ended"));
          await role(db, null);

          for (const sql of [
            `UPDATE ${DESIGNATIONS} SET amount_cents = 1`,
            `DELETE FROM ${DESIGNATIONS}`,
            `TRUNCATE ${DESIGNATIONS}`,
          ]) {
            expect((await attempt(db, sql)).code, sql).toBe("23514");
          }
        });
      });
    });

    describe("the policy for Native books", () => {
      it("keeps the policy of books outside Asym byte for byte", async () => {
        await inTx(db, async () => {
          const plain = await startedOrg(db);
          const outside = await startedOrg(db);
          await insertOutsideBooks(db, outside, "xero");

          for (const org of [plain, outside]) {
            const { digest, content } = await reviewed(db, org);
            expect(digest).toBe(DIGESTS.start);
            expect(content.choices).toEqual(START);
            await expect(
              reviewed(db, org, { refunds: SEPARATE, lost_disputes: SEPARATE }),
            ).resolves.toMatchObject({ digest: DIGESTS.separate });

            const proposed = readRow(
              readRow((await readPolicy(db, org)).data).proposed,
            );

            expect(proposed.content_sha256).toBe(DIGESTS.start);
            expect(
              (
                await readPolicy(db, org, {
                  p_choices: NATIVE_POLICY,
                })
              ).data,
            ).toEqual(refused("native_choices_not_asked"));
            expect((await confirm(db, org)).data).toMatchObject(APPLIED);
          }
        });
      });

      it("asks an entity that prepares, and leaves the version it confirmed before as it was", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          await confirm(db, org);
          const [before] = await versionsOf(db, org.tenant);
          await prepare(db, org);
          await expect(policyAdmission(db, org)).resolves.toMatchObject({
            status: "confirmed",
            version: 1,
            digest: before?.content_sha256,
          });
          const books = await booksOf(db, org);
          assert.ok(Array.isArray(books.preparations));
          expect(readRows(books.preparations)[0]?.waiting_for).toEqual([
            "policy_not_confirmed",
            "books_not_usable_yet",
          ]);
          expect(
            (await readPolicy(db, org, { p_choices: START })).data,
          ).toEqual(refused("choice_missing"));

          const proposed = readRow(
            readRow(readRow((await readPolicy(db, org)).data).proposed).content,
          );

          expect(proposed.choices).toEqual({ ...START, native_books: NATIVE });
          const confirmed = readRow(JSON.parse(readText(before?.content)));
          expect(confirmed.rules_version).toBe(2);
          expect(confirmed.not_covered_yet).toContain("gift_toward_missionary");
          expect(proposed.rules_version).toBe(6);
          expect(proposed.not_covered_yet).not.toContain(
            "gift_toward_missionary",
          );
          expect(proposed.gift_toward_missionary).toEqual({
            fund: "program_fund_of_the_mapping_version",
            line_names: "support_assignment",
            donor_preference_alone: "restricts_nothing",
          });
          await confirmNativePolicy(db, org);
          const versions = await versionsOf(db, org.tenant);
          expect(versions[0]).toEqual(before);
          expect(versions).toHaveLength(2);

          const content = readRow(JSON.parse(readText(versions[1]?.content)));

          expect(content.acceptance).toContain("for our books in Asym");
          await expect(policyAdmission(db, org)).resolves.toMatchObject({
            status: "confirmed",
            version: 2,
          });
          await expect(policyAdmission(db, org)).resolves.toMatchObject({
            content: { events: readRow(proposed.events) },
          });

          const again = readRow(
            readRow(readRow((await readPolicy(db, org)).data).proposed).content,
          );

          expect(again.choices).toEqual({
            ...NATIVE_POLICY,
            native_books: {
              ...NATIVE_POLICY.native_books,
              processor_costs: paidFrom(await payingFund(db, org)),
            },
          });
        });
      });

      it("stops asking when the preparation is abandoned", async () => {
        await inTx(db, async () => {
          const org = await preparedOrg(db);
          await abandon(db, org);

          const proposed = readRow(
            readRow((await readPolicy(db, org)).data).proposed,
          );

          expect(proposed.content_sha256).toBe(DIGESTS.start);
        });
      });

      it.each<[string, JsonObject, string]>([
        ["a missing choice", { wire_fee: undefined }, "choice_missing"],
        ["an unknown choice", { materiality: "none" }, "choice_unknown"],
        [
          "an unknown answer",
          { wire_fee: "sometimes" },
          "choice_answer_unknown",
        ],
        [
          "an amount where none is asked",
          { wire_fee: 5 },
          "choice_answer_unknown",
        ],
        [
          "an amount below zero",
          { year_end_exception: -1 },
          "choice_answer_unknown",
        ],
        [
          "a part of a cent",
          { year_end_exception: 1.5 },
          "choice_answer_unknown",
        ],
        [
          "an amount in words",
          { year_end_exception: "10" },
          "choice_answer_unknown",
        ],
        [
          "a rate beyond a hundred",
          { promise_discount_rate: 10_000 },
          "choice_answer_unknown",
        ],
      ])("refuses %s", async (_, extra, reason) => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          await prepare(db, org);

          const native: JsonObject = { ...NATIVE, ...extra };

          expect(
            (
              await readPolicy(db, org, {
                p_choices: { ...START, native_books: native },
              })
            ).data,
          ).toEqual(refused(reason));
        });
      });

      it("stores the amounts the organization confirmed, and judges none", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          await prepare(db, org);

          const amounts = {
            year_end_exception: 0,
            uncorrected_differences_referral: 99_999_999_999_999,
            promise_discount_rate: 425,
          };

          await confirmNativePolicy(db, org, amounts);
          const [version] = await versionsOf(db, org.tenant);

          const content = readRow(JSON.parse(readText(version?.content)));

          expect(readRow(content.choices).native_books).toMatchObject(amounts);
          expect(sha256(readText(version?.content))).toBe(
            version?.content_sha256,
          );
        });
      });

      it("answers a repeated confirmation once, native choices included", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          await prepare(db, org);
          const command = await confirmation(db, org, NATIVE_POLICY);

          const send = async (extra: JsonObject = {}) =>
            (await confirm(db, org, NATIVE_POLICY, { ...command, ...extra }))
              .data;

          await expect(send()).resolves.toMatchObject(APPLIED);
          await expect(send()).resolves.toMatchObject({
            outcome: "exact_replay",
          });
          await expect(
            send({
              p_choices: {
                ...START,
                native_books: {
                  ...NATIVE_POLICY.native_books,
                  wire_fee: "bank_expense",
                },
              },
            }),
          ).resolves.toEqual(CONFLICT);
        });
      });

      it("starts no books before the policy says that every operation is in U.S. dollars", async () => {
        await inTx(db, async () => {
          const org = await startedOrg(db);
          await confirm(db, org);
          await prepare(db, org);
          expect((await start(db, org)).data).toEqual(
            refused("policy_not_confirmed"),
          );
          await confirmNativePolicy(db, org, {
            operations_in_usd: "not_decided",
          });
          expect((await start(db, org)).data).toEqual(
            refused("policy_usd_not_confirmed"),
          );
          await confirmNativePolicy(db, org);
          expect((await start(db, org)).data).toMatchObject(APPLIED);
        });
      });
    });

    describe("rights and boundaries", () => {
      it("refuses everyone without the right or from another organization, with no effect", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const { B } = await seedTwoTenants(db);
          const outsider = await staff(db, B, "finance");
          const bank = await accountFor(db, org, "bank");

          const commands = {
            read_accounting_chart: {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
            },
            change_accounting_account: changing(org, bank, {
              p_name: "Taken",
            }),
            record_board_designation: designating(org),
          };

          const people = [
            await staff(db, org, "development"),
            await staff(db, org, "member_care"),
            outsider,
          ];

          for (const call of CHART_CALLS) {
            for (const who of people) {
              expect(
                (await callChart(db, who, call, commands[call])).error,
                call,
              ).toMatchObject(DENIED);
            }
          }

          await role(db, null);
          await db.query(
            "UPDATE authz.memberships SET is_active = false WHERE id = $1",
            [org.finance.assignment],
          );

          for (const call of CHART_CALLS) {
            expect(
              (await callChart(db, org.finance, call, commands[call])).error,
              call,
            ).toMatchObject(DENIED);
          }

          await expect(
            auditsOf(db, org.tenant, "accounting_account_%"),
          ).resolves.toEqual([]);
          await expect(rowsOf(db, DESIGNATIONS, [org.tenant])).resolves.toEqual(
            [],
          );
        });
      });

      it("asks for accounting.view to read and accounting.manage_setup to change, before and after the locks", async () => {
        await inTx(db, async () => {
          const { rows } = await db.query(
            `SELECT p.proname AS name,
                    ARRAY(SELECT m[1] FROM regexp_matches(p.prosrc, '(accounting[.][a-z_]+)', 'g') AS m) AS asked
               FROM pg_proc p
              WHERE p.pronamespace = 'tenant_guard'::regnamespace AND p.proname = ANY($1)
              ORDER BY 1`,
            [CHART_CALLS],
          );

          const manage = ["accounting.manage_setup", "accounting.manage_setup"];
          expect(rows).toEqual([
            { name: "change_accounting_account", asked: manage },
            { name: "read_accounting_chart", asked: ["accounting.view"] },
            { name: "record_board_designation", asked: manage },
          ]);
        });
      });

      it("closes the tables and helpers to every request role, the service role included", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          const ids = `'${org.tenant}', '${org.entity}'`;

          for (const sql of [
            `SELECT * FROM ${ACCOUNTS}`,
            `DELETE FROM ${ACCOUNTS}`,
            `SELECT * FROM ${COMMANDS}`,
            `DELETE FROM ${COMMANDS}`,
            `SELECT * FROM ${DESIGNATIONS}`,
            `DELETE FROM ${DESIGNATIONS}`,
            "SELECT private.accounting_account_roles()",
            "SELECT private.accounting_account_text_problem('1', 'a')",
            "SELECT private.accounting_chart_problem('[]')",
            `SELECT private.accounting_account_is_used('${org.tenant}', '${org.entity}')`,
            `SELECT private.accounting_designations_on(${ids}, 1, '2026-01-01')`,
            "SELECT private.accounting_native_policy_choices()",
            "SELECT private.accounting_native_choices_problem('{}')",
            `SELECT private.native_policy_asked(${ids})`,
            "SELECT private.native_policy_undecided('{}')",
            `SELECT private.native_policy_problem(${ids}, '{}')`,
            `SELECT private.native_posting_admission(${ids}, 'bank', NULL, false, '{}')`,
          ]) {
            for (const name of ["anon", "service_role"]) {
              await role(db, name);
              expect((await attempt(db, sql)).code, `${name}: ${sql}`).toBe(
                "42501",
              );
            }

            expect((await asCaller(db, org.finance, sql)).code, sql).toBe(
              "42501",
            );
          }

          const other = await bookkeeping(db);
          await asGuard(db, other.tenant, async () => {
            for (const table of [ACCOUNTS, COMMANDS, DESIGNATIONS]) {
              const { rows } = await db.query(
                `SELECT 1 FROM ${table} WHERE tenant_id = $1`,
                [org.tenant],
              );

              expect(rows).toEqual([]);
            }
          });
        });
      });

      it("changes no gift, Fund or other record", async () => {
        await inTx(db, async () => {
          const org = await bookkeeping(db);
          await seedTodaysRecords(db, await startedOrg(db));
          const before = await rowCounts(db);
          await change(db, org, adding(org));
          await designate(db, org, designating(org));
          const after = await rowCounts(db);
          expect(
            Object.keys(after)
              .filter((name) => after[name] !== before[name])
              .filter((name) => !name.includes("staff_session"))
              .toSorted(),
          ).toEqual([COMMANDS, ACCOUNTS, DESIGNATIONS, "public.audit_logs"]);
        });
      });
    });

    describe("two people at once", () => {
      const twoSessions = async (
        books: "started" | "prepared",
        run: (sessions: {
          org: Org;
          s1: Client;
          s2: Client;
          pid: number;
        }) => Promise<void>,
      ) => {
        const s1 = new Client({ connectionString: ADMIN_URL });
        const s2 = new Client({ connectionString: ADMIN_URL });
        await Promise.all([s1.connect(), s2.connect()]);

        try {
          await db.query("BEGIN");

          const org =
            books === "started" ? await bookkeeping(db) : await preparedOrg(db);

          await role(db, null);
          await db.query("COMMIT");
          committed.tenants.push(org.tenant);
          committed.users.push(org.finance.user);
          await s1.query("BEGIN");
          await s2.query("BEGIN");
          await run({ org, s1, s2, pid: await pidOf(s2) });
        } finally {
          await Promise.all([s1.end(), s2.end()]);
        }
      };

      const committedChart = async (org: Org) => {
        await db.query("BEGIN");

        try {
          return await chartOf(db, org);
        } finally {
          await db.query("ROLLBACK");
        }
      };

      it.each([
        ["one change", "change", "change"],
        ["a new name", "change", "retire"],
        ["a retirement", "retire", "change"],
      ] as const)(
        "lets only the first through when %s comes first",
        async (_, first, second) => {
          await twoSessions("started", async ({ org, s1, s2, pid }) => {
            await change(s1, org, adding(org));
            await s1.query("COMMIT");
            await s1.query("BEGIN");
            const bank = await accountFor(s2, org, "bank");

            const send = async (
              client: Client,
              what: "change" | "retire",
              name: string,
            ) =>
              await change(
                client,
                org,
                what === "retire"
                  ? retiring(org, bank)
                  : changing(org, bank, { p_name: name }),
              );

            await expect(send(s1, first, "First")).resolves.toMatchObject(
              APPLIED,
            );
            const waiting = send(s2, second, "Second");
            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            await expect(waiting).resolves.toEqual(STALE);
            await s2.query("COMMIT");
            const { accounts } = await committedChart(org);
            assert.ok(Array.isArray(accounts));
            expect(
              readRows(accounts).find((one) => one.account_id === bank.id),
            ).toMatchObject({
              revision: 2,
              name: first === "change" ? "First" : "Bank account",
              retired_at: first === "retire" ? AN_INSTANT : null,
            });
          });
        },
      );

      it("applies one request that arrives twice at the same moment once", async () => {
        await twoSessions("started", async ({ org, s1, s2, pid }) => {
          const command = adding(org);
          const applied = readRow(await change(s1, org, command));
          expect(applied).toMatchObject(APPLIED);
          const waiting = change(s2, org, command);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toEqual({
            ...applied,
            outcome: "exact_replay",
          });
          await s2.query("COMMIT");
          await expect(
            rowsOf(db, COMMANDS, [org.tenant]),
          ).resolves.toHaveLength(1);
        });
      });

      it("never retires the last two accounts of a role at once", async () => {
        await twoSessions("started", async ({ org, s1, s2, pid }) => {
          const bank = await accountFor(s1, org, "bank");
          const added = readRow(await change(s1, org, adding(org)));
          await s1.query("COMMIT");
          await s1.query("BEGIN");
          await expect(
            change(s1, org, retiring(org, bank)),
          ).resolves.toMatchObject(APPLIED);

          const waiting = change(
            s2,
            org,
            retiring(org, { id: readText(added.account_id), revision: 1 }),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toEqual(refused("role_needs_account"));
          await s2.query("COMMIT");
        });
      });

      it("takes one of two new amounts for a designation", async () => {
        await twoSessions("started", async ({ org, s1, s2, pid }) => {
          const made = readRow(await designate(s1, org, designating(org)));
          await s1.query("COMMIT");
          await s1.query("BEGIN");

          const revising = (cents: number) =>
            designating(org, {
              p_designation_id: readText(made.designation_id),
              p_expected_revision: 1,
              p_amount_cents: cents,
            });

          await expect(designate(s1, org, revising(1))).resolves.toMatchObject(
            APPLIED,
          );
          const waiting = designate(s2, org, revising(2));
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toEqual(STALE);
          await s2.query("COMMIT");
          await expect(committedChart(org)).resolves.toMatchObject({
            designated_cents: "1",
          });
        });
      });

      it("keeps both of two different designations", async () => {
        await twoSessions("started", async ({ org, s1, s2, pid }) => {
          await designate(s1, org, designating(org, { p_amount_cents: 1 }));

          const waiting = designate(
            s2,
            org,
            designating(org, { p_amount_cents: 2 }),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject(APPLIED);
          await s2.query("COMMIT");
          await expect(committedChart(org)).resolves.toMatchObject({
            designated_cents: "3",
          });
        });
      });

      it("adds an account after an approval that comes first, and never before one", async () => {
        await twoSessions("prepared", async ({ org, s1, s2, pid }) => {
          expect((await start(s1, org)).data).toMatchObject(APPLIED);
          const waiting = change(s2, org, adding(org));
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject(APPLIED);
          await s2.query("COMMIT");
        });
        await twoSessions("prepared", async ({ org, s1, s2, pid }) => {
          const command = await approval(s2, org);
          await expect(change(s1, org, adding(org))).resolves.toEqual(
            refused("books_not_started"),
          );
          const waiting = approve(s2, org, command);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(refused("books_not_usable_yet"));
          await s2.query("COMMIT");
        });
      });

      it("approves only the chart that was shown when another chart was prepared first", async () => {
        await twoSessions("prepared", async ({ org, s1, s2, pid }) => {
          const seen = await approval(s2, org);
          await abandon(s1, org);
          await prepare(s1, org, { chart: withAccount({}) });

          const waiting = callBooks(
            s2,
            org.finance,
            "approve_native_books",
            seen,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(STALE);
          await s2.query("COMMIT");
        });
      });

      it("makes an approval wait for a policy that is being confirmed, and the policy for an approval", async () => {
        await twoSessions("prepared", async ({ org, s1, s2, pid }) => {
          const command = await approval(s2, org);
          await confirmNativePolicy(s1, org, {
            operations_in_usd: "not_decided",
          });
          const waiting = approve(s2, org, command);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(
            refused("policy_usd_not_confirmed"),
          );
          await s2.query("COMMIT");
        });
        await twoSessions("prepared", async ({ org, s1, s2, pid }) => {
          const choices = {
            ...NATIVE_POLICY,
            native_books: {
              ...NATIVE_POLICY.native_books,
              processor_costs: paidFrom(await payingFund(db, org)),
            },
          };

          const command = await confirmation(s2, org, choices);
          expect((await start(s1, org)).data).toMatchObject(APPLIED);
          const waiting = confirm(s2, org, choices, command);
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toMatchObject(APPLIED);
          await s2.query("COMMIT");
        });
      });

      it("makes a change of the chart wait for a posting that asked about it", async () => {
        await twoSessions("started", async ({ org, s1, s2, pid }) => {
          const bank = await accountFor(s2, org, "bank");
          await expect(
            admission(s1, org, "bank", { account: bank.id }),
          ).resolves.toMatchObject({ status: "admitted" });

          const waiting = change(
            s2,
            org,
            changing(org, bank, { p_name: "Later" }),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          await expect(waiting).resolves.toMatchObject(APPLIED);
          await s2.query("COMMIT");
        });
      });

      it("lets Giving retire and rename a Fund while the chart is read or changed", async () => {
        await twoSessions("started", async ({ org, s1, s2 }) => {
          await addFund(db, org);
          await chartOf(s1, org);
          await change(s1, org, adding(org));
          await designate(s1, org, designating(org));
          await s2.query("SET LOCAL lock_timeout = '2s'");

          const { rowCount } = await s2.query(
            "UPDATE public.funds SET is_active = false, name = name || ' (closed)' WHERE tenant_id = $1",
            [org.tenant],
          );

          expect(rowCount).toBeGreaterThan(0);
          await s2.query("ROLLBACK");
          await s1.query("ROLLBACK");
        });
      });
    });
  },
);
