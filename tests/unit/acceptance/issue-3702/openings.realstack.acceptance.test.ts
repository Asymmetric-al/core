import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import type { QueryResult } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  copyWithTermsOwner,
  effectsKit,
} from "../issue-1041/accounting-effects-harness";
import { startedOrg } from "../issue-1041/accounting-policy-harness";
import { giftIn, mapFunds } from "../issue-1041/accounting-release-harness";
import type { CommittedFixtures } from "../issue-1041/accounting-source-readiness-harness";
import { neighbourOf } from "../issue-1086/bank-evidence-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import { foreignKeyOrphans } from "../shared/foreign-key-orphans";
import {
  ENTRIES,
  line,
  plant,
  posted,
  preview,
  readEntry,
  reversing,
} from "./accounting-entries-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { accountFor, addFund } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import { BOOKS_TIME_ZONE, NEXT_OPENING, OPENING } from "./native-books-answers";
import {
  DECISIONS,
  abandon,
  approval,
  approve,
  booksOf,
  callBooks,
  callWithProof,
  confirmNativePolicy,
  insertOutsideBooks,
  preparation as preparing,
  prepare,
  preparedOrg,
  rowsOf,
  setTaxTimeZone,
  start,
  whileBooksCanStart,
  withTwoBookSessions,
} from "./native-books-harness";
import {
  FIRST_MOMENT,
  GIVEN,
  LAST_MOMENT_BEFORE,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  BANK,
  NET_ASSETS,
  SETTLE_ALL,
  attestationOf,
  callOpenings,
  carried,
  changeOfGift,
  findingsOf,
  giftToFund,
  givingKit,
  keep,
  kept,
  open,
  opened,
  openingOrg,
  packageAt,
  packageOf,
  rowsIn,
  sampleOpening,
  save,
  saved,
  simple,
  uploaded,
} from "./openings-harness";
import { linesFor, postedFor, released } from "./posted-gifts-harness";

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const STALE = { outcome: "stale" };

const SEPARATE =
  "SELECT public.set_contribution_approval_policy('separation_of_duties', '{}', '{}', 'We want two people.', true)";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: Native books open with the balances an organization has",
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

    const ready = async (extra: JsonObject = {}, started?: Org) => {
      const { org, fund } = await openingOrg(db, {}, started);

      const preparation = await saved(db, org, simple(fund), {
        attested: true,
        answers: extra,
      });

      return { org, fund, preparation };
    };

    it("opens with every balance of the sample organization and reads them back line by line", async () => {
      await inTx(db, async () => {
        const { org, lines, general, relief, endowment } =
          await sampleOpening(db);

        const preparation = await saved(db, org, lines, { attested: true });
        const shown = await packageAt(db, org, preparation);
        expect(shown.findings).toEqual([]);

        const entry = await opened(db, org);
        const one = await readEntry(db, org, entry);
        expect(
          rowsIn(one.lines).map((row) => [
            readRow(row).account_number,
            readRow(row).fund_id,
            readRow(row).debit_amount,
            readRow(row).credit_amount,
          ]),
        ).toEqual([
          ["1000", general, 1_250_000, null],
          ["1120", general, 5000, null],
          ["1300", general, 100_000, null],
          ["1500", general, 800_000, null],
          ["1590", general, null, 200_000],
          ["2100", general, null, 45_000],
          ["3000", general, null, 1_910_000],
          ["1000", relief, 600_000, null],
          ["2300", relief, null, 50_000],
          ["2400", relief, null, 30_000],
          ["2500", relief, null, 100_000],
          ["3100", relief, null, 300_000],
          ["3100", relief, null, 120_000],
          ["1400", endowment, 1_000_000, null],
          ["3100", endowment, null, 900_000],
          ["3000", endowment, null, 100_000],
        ]);
        expect(readText(one.origin)).toBe("opening");
      });
    });

    describe("the approval", () => {
      it("posts exactly one entry, by the approver, on the opening date, and says which", async () => {
        await inTx(db, async () => {
          const { org, preparation } = await ready();
          const entry = await opened(db, org);
          const rows = await rowsOf(db, ENTRIES, [org.tenant]);
          expect(rows).toEqual([
            expect.objectContaining({
              id: entry,
              origin: "opening",
              entry_kind: "ordinary",
              reason: "Opening balances",
              posted_by: org.finance.user,
            }),
          ]);
          await expect(readEntry(db, org, entry)).resolves.toMatchObject({
            entry_date: OPENING,
          });
          await expect(packageAt(db, org, preparation)).resolves.toMatchObject({
            state: "approved",
            entry_id: entry,
          });
          await expect(booksOf(db, org)).resolves.toMatchObject({
            state: "native",
          });
        });
      });

      it("answers a repeated approval with the same command once, and refuses a second one for good", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const args = await approval(db, org);

          const send = async (extra: JsonObject = {}) =>
            (
              await callBooks(db, org.finance, "approve_native_books", {
                ...args,
                ...extra,
              })
            ).data;

          await whileBooksCanStart(db, async () => {
            await expect(send()).resolves.toMatchObject({ outcome: "applied" });
            await expect(send()).resolves.toMatchObject({
              outcome: "exact_replay",
            });
            await expect(send({ p_command_id: randomUUID() })).resolves.toEqual(
              STALE,
            );
          });
          expect((await save(db, org, [])).data).toEqual(
            refused("native_books_started"),
          );
          expect((await prepare(db, org)).data).toEqual(
            refused("native_books_started"),
          );
          await expect(rowsOf(db, ENTRIES, [org.tenant])).resolves.toHaveLength(
            1,
          );
        });
      });

      it("stays refused while no organization can start", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          expect((await approve(db, org)).data).toEqual(
            refused("books_not_usable_yet"),
          );
        });
      });

      it("asks for the exact version the person saw", async () => {
        await inTx(db, async () => {
          const { org, fund, preparation } = await ready();
          const seen = await approval(db, org);
          await saved(db, org, simple(fund, 5), { attested: true });
          await whileBooksCanStart(db, async () => {
            expect(
              (await callBooks(db, org.finance, "approve_native_books", seen))
                .data,
            ).toEqual(STALE);
            expect(
              (
                await callBooks(db, org.finance, "approve_native_books", {
                  ...seen,
                  p_preparation: preparation + 1,
                })
              ).data,
            ).toEqual(STALE);
          });
        });
      });

      it.each(["missing", "old"] as const)(
        "asks for a fresh sign-in when the proof is %s",
        async (proof) => {
          await inTx(db, async () => {
            const { org } = await ready();
            await expect(
              callWithProof(
                db,
                org.finance,
                proof,
                "approve_native_books",
                await approval(db, org),
              ),
            ).resolves.toMatchObject({
              code: "42501",
              hint: "FRESH_PROOF_REQUIRED",
            });
          });
        },
      );

      it("asks for a second person where the organization wants two", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          const admin = await staff(db, org, "admin");
          expect((await asCaller(db, admin, SEPARATE)).ok).toBe(true);
          expect((await open(db, org)).data).toEqual(
            refused("opening_second_person_needed"),
          );
          const colleague = await staff(db, org, "finance");
          expect((await open(db, org, {}, colleague)).data).toMatchObject({
            outcome: "applied",
          });
        });
      });

      it("counts everyone who saved a version of these balances as the first person", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);
          const admin = await staff(db, org, "admin");
          expect((await asCaller(db, admin, SEPARATE)).ok).toBe(true);

          const [colleague, third] = [
            await staff(db, org, "finance"),
            await staff(db, org, "finance"),
          ];

          await saved(db, org, simple(fund), { who: colleague });
          await saved(db, org, simple(fund), { attested: true });

          await expect(open(db, org, {}, colleague)).resolves.toMatchObject({
            data: refused("opening_second_person_needed"),
          });
          await expect(open(db, org)).resolves.toMatchObject({
            data: refused("opening_second_person_needed"),
          });
          await expect(open(db, org, {}, third)).resolves.toMatchObject({
            data: { outcome: "applied" },
          });
        });
      });

      const threePeople = async () => {
        const { org, fund } = await openingOrg(db);
        const admin = await staff(db, org, "admin");
        expect((await asCaller(db, admin, SEPARATE)).ok).toBe(true);

        const [writer, other, third] = [
          await staff(db, org, "finance"),
          await staff(db, org, "finance"),
          await staff(db, org, "finance"),
        ];

        const givenUp = async (who: typeof writer, lines: JsonObject[]) => {
          const preparation = await saved(db, org, lines, { who });
          await expect(
            abandon(db, org, { p_preparation: preparation }, who),
          ).resolves.toMatchObject({ data: { outcome: "applied" } });
        };

        const approves = async (who: typeof writer) => {
          await db.query("SAVEPOINT unopened");
          const { data } = await open(db, org, {}, who);
          await role(db, null);
          await db.query("ROLLBACK TO SAVEPOINT unopened");

          return data;
        };

        return { org, fund, writer, other, third, givenUp, approves };
      };

      const SECOND = refused("opening_second_person_needed");

      it("counts who wrote the balances after they were given up and somebody else brought them in again", async () => {
        await inTx(db, async () => {
          const { org, fund, writer, other, third, givenUp, approves } =
            await threePeople();

          await givenUp(writer, simple(fund));
          await saved(db, org, simple(fund), { attested: true, who: other });

          await expect(approves(writer)).resolves.toEqual(SECOND);
          await expect(approves(other)).resolves.toEqual(SECOND);
          await expect(approves(third)).resolves.toMatchObject({
            outcome: "applied",
          });
        });
      });

      it("counts one line somebody wrote, however many others are new", async () => {
        await inTx(db, async () => {
          const { org, fund, writer, other, givenUp, approves } =
            await threePeople();

          await givenUp(writer, simple(fund));
          await givenUp(other, simple(fund, 300));
          await saved(
            db,
            org,
            [
              carried(BANK, fund, 100_000),
              carried("1050", fund, 5),
              carried(NET_ASSETS, fund, -100_005),
            ],
            { attested: true },
          );

          await expect(approves(writer)).resolves.toEqual(SECOND);
          await expect(approves(other)).resolves.toMatchObject({
            outcome: "applied",
          });
        });
      });

      it("doesn't count somebody who only carried another person's lines along", async () => {
        await inTx(db, async () => {
          const { org, fund, writer, other, givenUp, approves } =
            await threePeople();

          await saved(db, org, simple(fund), { who: writer });
          await givenUp(other, [...simple(fund), carried("1050", fund, 5)]);
          await saved(db, org, simple(fund), { attested: true });

          await expect(approves(other)).resolves.toMatchObject({
            outcome: "applied",
          });
          await expect(approves(writer)).resolves.toEqual(SECOND);
        });
      });

      it("leaves a new start free: other numbers, another Fund, another side, or nothing at all", async () => {
        await inTx(db, async () => {
          const { org, fund, writer, givenUp, approves } = await threePeople();
          const wells = await addFund(db, org);

          const noBalance = {
            ...carried("1050", fund, 0),
            closing_balance: 5,
            reason: "Closed last year.",
          };

          await givenUp(writer, [
            carried(BANK, fund, -100_000),
            carried(NET_ASSETS, fund, 100_000),
            carried(BANK, wells, 70_000),
            noBalance,
          ]);
          await saved(
            db,
            org,
            [
              ...simple(fund),
              ...simple(wells, 80_000),
              noBalance,
              {
                ...carried("1300", fund, 0),
                closing_balance: -5,
                reason: "Closed last year.",
              },
            ],
            { attested: true },
          );

          await expect(approves(writer)).resolves.toMatchObject({
            outcome: "applied",
          });
        });
      });

      it("lets one person do it all where the organization doesn't want two", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);
          await saved(db, org, simple(fund));
          await saved(db, org, simple(fund), { attested: true });
          await expect(open(db, org)).resolves.toMatchObject({
            data: { outcome: "applied" },
          });
        });
      });

      it("waits for the opening date", async () => {
        await inTx(db, async () => {
          const { org } = await ready({ opening_date: NEXT_OPENING });
          expect((await open(db, org)).data).toEqual(
            refused("opening_date_not_reached"),
          );
        });
      });

      it("checks the package again: evidence rules changed since the attestation stop it", async () => {
        await inTx(db, async () => {
          const { org, lines } = await sampleOpening(db);
          await saved(db, org, lines, { attested: true });
          await confirmNativePolicy(db, org, {
            opening_restriction_evidence: "donor_terms",
          });
          expect((await open(db, org)).data).toEqual(
            refused("package_unfinished"),
          );
        });
      });

      it("refuses while Core holds a gift dated on or after the opening, and never one before it", async () => {
        await inTx(db, async () => {
          const { org, fund } = await ready();
          await giftToFund(db, org, fund, "2025-06-30");
          await db.query("SAVEPOINT without_gift");
          await giftToFund(db, org, fund, OPENING);
          expect((await open(db, org)).data).toEqual(
            refused("gifts_since_opening"),
          );
          await db.query("ROLLBACK TO SAVEPOINT without_gift");
          expect((await open(db, org)).data).toMatchObject({
            outcome: "applied",
          });
        });
      });

      it.each([
        ["correction_delta", 100],
        ["void", -100],
        ["write_off", -100],
      ] as const)(
        "refuses while staff made a %s on an earlier gift since the opening, and not for one the day before (written by hand, as Giving dates it today)",
        async (kind, amount) => {
          await inTx(db, async () => {
            const started = await startedOrg(db);
            await setTaxTimeZone(db, started.entity, BOOKS_TIME_ZONE);
            const { org, fund } = await ready({}, started);
            const gift = await giftToFund(db, org, fund, "2025-06-30");
            await db.query("SAVEPOINT unchanged");
            await changeOfGift(db, gift, kind, amount, FIRST_MOMENT);
            expect((await open(db, org)).data).toEqual(
              refused("gift_changes_since_opening"),
            );
            await role(db, null);
            await db.query("ROLLBACK TO SAVEPOINT unchanged");
            await changeOfGift(db, gift, kind, amount, LAST_MOMENT_BEFORE);
            expect((await open(db, org)).data).toMatchObject({
              outcome: "applied",
            });
          });
        },
      );

      it.each([
        ["accounting_gift_disputes", "$1, $2, NULL"],
        ["accounting_gift_changes_since", "$1, $2, DATE '2026-01-01'"],
        ["accounting_gift_changes_unfinished", "$1, $2, NULL, NULL"],
        ["accounting_staged_gifts_left", "$1, $2, DATE '2026-01-01', NULL"],
        ["accounting_gifts_left", "$1, $2, DATE '2026-01-01', NULL"],
        ["accounting_gifts_before", "$1, $2, DATE '2026-01-01'"],
      ])(
        "answers %s only for the organization that is entered",
        async (name, given) => {
          await inTx(db, async () => {
            const { org } = await ready();
            const other = await ready();
            await role(db, null);
            await db.query(
              "SELECT set_config('app.current_tenant_id', $1, true)",
              [other.org.tenant],
            );
            await expect(
              db.query(`SELECT * FROM private.${name}(${given})`, [
                org.tenant,
                org.entity,
              ]),
            ).rejects.toThrow(`${name}: another organization is entered`);
          });
        },
      );

      it("refuses books that have been kept elsewhere through a connection", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          await insertOutsideBooks(db, org, "xero");
          expect((await open(db, org)).data).toEqual(
            refused("external_books_current"),
          );
          expect((await save(db, org, [])).data).toEqual(
            refused("external_books_current"),
          );
        });
      });

      it("refuses books that are kept elsewhere while the package says there were none", async () => {
        await inTx(db, async () => {
          const { org } = await openingOrg(db);
          const none = { outside: "none" } as const;
          await saved(db, org, [], none);
          await insertOutsideBooks(db, org, "xero");
          expect((await open(db, org)).data).toEqual(
            refused("external_books_current"),
          );
          expect((await save(db, org, [], none)).data).toEqual(
            refused("external_books_current"),
          );
        });
      });

      it("refuses books that are to be kept elsewhere from a later day", async () => {
        await inTx(db, async () => {
          const { org } = await ready();
          await role(db, null);
          await db.query(
            `INSERT INTO private.accounting_destinations
               (tenant_id, legal_entity_id, sequence, kind, effective_from)
             VALUES ($1, $2, 1, 'xero', clock_timestamp() + interval '30 days')`,
            [org.tenant, org.entity],
          );
          expect((await open(db, org)).data).toEqual(
            refused("earlier_activity"),
          );
          expect((await save(db, org, [])).data).toEqual(
            refused("earlier_activity"),
          );
        });
      });

      it("writes no reason, reference, label, name of a person or amount into the audit log", async () => {
        await inTx(db, async () => {
          const { org, lines } = await sampleOpening(db);
          await saved(db, org, lines, { attested: true });
          await opened(db, org);

          const audits = JSON.stringify(
            await rowsOf(db, "public.audit_logs", [org.tenant]),
          );

          expect(audits).toContain("native_books_approved");

          for (const words of [
            "Dispute DP-17",
            "Held gift",
            "Emergency food",
            "A van sold",
            "Schedule of restrictions",
            "Fixture donor",
            "1250000",
          ]) {
            expect(audits, words).not.toContain(words);
          }
        });
      });
    });

    describe("what an opening alone may do", () => {
      it("leaves net assets closed to an entry by hand", async () => {
        await inTx(db, async () => {
          const { org, fund } = await ready({
            ...opensIn(month(-3)),
          });

          await opened(db, org);

          const answer = await preview(db, org, {
            entry_date: month(-1),
            entry_kind: "ordinary",
            reason: "By hand.",
            reference: null,
            correction: null,
            corrects_entry_id: null,
            lines: [
              line(await accountFor(db, org, "bank"), fund, "debit", 5),
              line(
                await accountFor(
                  db,
                  org,
                  "net_assets_without_donor_restrictions",
                ),
                fund,
                "credit",
                5,
              ),
            ],
          });

          expect(rowsIn(readRow(answer.data).refusals)).toContainEqual(
            expect.objectContaining({ line: 2 }),
          );
        });
      });

      it("cannot be reversed or corrected by hand", async () => {
        await inTx(db, async () => {
          const { org } = await ready({ ...opensIn(month(-3)) });
          const entry = await opened(db, org);
          expect(
            readRow((await preview(db, org, reversing(entry))).data).refusals,
          ).toContainEqual({ reason: "entry_is_opening" });
        });
      });
    });

    describe("the proof at commit", () => {
      const changedApproval = async (from: string, to: string) => {
        await role(db, null);

        const source = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef('tenant_guard.approve_native_books(uuid, uuid, bigint, text, boolean, text, uuid, uuid)'::regprocedure) AS s",
              )
            ).rows[0],
          ).s,
        );

        const changed = source.replaceAll(from, to);
        expect(changed).not.toBe(source);
        await db.query(changed);
      };

      it.each([
        [
          "another date",
          "'entry_date', v_open.opening_date",
          "'entry_date', v_open.opening_date + 1",
        ],
        ["other amounts", "l.debit_amount", "l.debit_amount + 1"],
        ["another order", "ORDER BY l.ordinal", "ORDER BY l.ordinal DESC"],
      ])("refuses an entry with %s than its package", async (_, from, to) => {
        await inTx(db, async () => {
          const { org } = await ready();
          await changedApproval(from, to);

          if (from === "l.debit_amount") {
            await changedApproval("l.credit_amount", "l.credit_amount + 1");
          }

          await whileBooksCanStart(db, async () => {
            expect((await approve(db, org)).data).toMatchObject({
              outcome: "applied",
            });
            await role(db, null);
            await expect(attempt(db, SETTLE_ALL)).resolves.toMatchObject({
              code: "23514",
              message: "accounting_opening_differs_from_its_package",
            });
          });
        });
      });

      it("refuses an approved package without its entry, for a replica session too", async () => {
        await inTx(db, async () => {
          const { org, preparation } = await ready();
          await role(db, null);
          await db.query("SET LOCAL session_replication_role = replica");
          await db.query(
            `INSERT INTO ${DECISIONS}
               (tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
                decided_at, decided_by, decided_by_assignment_id, command_id, tax_time_zone)
             SELECT tenant_id, legal_entity_id, preparation, 'approved', content_sha256, 'By hand.',
                    now(), attested_by, attested_by_assignment_id, gen_random_uuid(), 'UTC'
               FROM private.accounting_native_preparations
              WHERE tenant_id = $1 AND preparation = $2`,
            [org.tenant, preparation],
          );
          await expect(attempt(db, SETTLE_ALL)).resolves.toMatchObject({
            code: "23514",
            message: "accounting_opening_missing",
          });
        });
      });

      it("refuses an opening entry in books that started from nothing", async () => {
        await inTx(db, async () => {
          const org = await preparedOrg(db);
          await start(db, org);
          await role(db, null);
          await db.query(SETTLE_ALL);
          await db.query("SET CONSTRAINTS ALL DEFERRED");
          const fund = await addFund(db, org);
          const bank = await accountFor(db, org, "bank");

          const planted = await plant(db, org, {
            origin: "opening",
            date: OPENING,
            lines: [
              { account: bank, fund, debit: 5 },
              { account: bank, fund, credit: 5 },
            ],
          });

          expect(planted.ok).toBe(true);
          await expect(attempt(db, SETTLE_ALL)).resolves.toMatchObject({
            code: "23514",
            message: "accounting_opening_not_prepared",
          });
        });
      });

      it("refuses a second opening entry, whoever writes it", async () => {
        await inTx(db, async () => {
          const { org, fund, preparation } = await ready();
          await opened(db, org);
          const bank = await accountFor(db, org, "bank");
          await expect(
            plant(db, org, {
              origin: "opening",
              date: OPENING,
              preparation,
              lines: [
                { account: bank, fund, debit: 5 },
                { account: bank, fund, credit: 5 },
              ],
            }),
          ).resolves.toMatchObject({
            code: "23505",
            constraint: "accounting_entries_one_opening_idx",
          });
        });
      });
    });

    describe("the largest opening", () => {
      it("posts 500 lines", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);

          const lines = Array.from({ length: 250 }, (_, index) => [
            carried(BANK, fund, index + 1),
            carried(NET_ASSETS, fund, -index - 1),
          ]).flat();

          await saved(db, org, lines, { attested: true });
          const entry = await opened(db, org);
          expect(rowsIn((await readEntry(db, org, entry)).lines)).toHaveLength(
            500,
          );
        });
      }, 30_000);
    });

    describe("other organizations and entities", () => {
      it("answers another organization's identifiers like ones that do not exist", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);
          const other = await openingOrg(db);
          const theirFile = await kept(db, other.org);

          const theirGift = await giftToFund(
            db,
            other.org,
            other.fund,
            "2025-06-30",
          );

          await expect(
            findingsOf(db, org, [
              carried(BANK, other.fund, 100),
              carried("2100", fund, -100, { file_id: theirFile }),
              carried("2300", fund, 0, { gift_id: theirGift }),
              carried("2300", fund, -100, { gift_id: theirGift }),
            ]),
          ).resolves.toEqual(
            expect.arrayContaining([
              { reason: "fund_unknown", line: 1 },
              { reason: "evidence_unknown", line: 2 },
              { reason: "gift_unknown", line: 4 },
            ]),
          );
          expect(
            (
              await callOpenings(db, org.finance, "read_opening_package", {
                p_tenant_id: org.tenant,
                p_legal_entity_id: other.org.entity,
                p_preparation: 1,
              })
            ).data,
          ).toEqual({ outcome: "not_found" });
          await expect(
            callOpenings(db, org.finance, "read_opening_package", {
              p_tenant_id: other.org.tenant,
              p_legal_entity_id: other.org.entity,
              p_preparation: 1,
            }),
          ).resolves.toMatchObject({ error: { code: "42501" } });
          expect((await keep(db, org, theirFile)).data).not.toMatchObject({
            outcome: "applied",
          });
          expect(
            (
              await callOpenings(db, org.finance, "open_opening_file", {
                p_file_id: theirFile,
              })
            ).data,
          ).toEqual({ opened: false, refusal: "not_found" });
          expect(
            (
              await callBooks(
                db,
                org.finance,
                "approve_native_books",
                await approval(db, other.org),
              )
            ).error,
          ).toMatchObject({ code: "42501" });
        });
      });

      it("keeps Funds, gifts and files of another entity of the same organization out", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);
          const near = { ...org, ...(await neighbourOf(db, org)) };
          const theirFund = await addFund(db, near);
          const theirGift = await giftToFund(db, near, theirFund, "2025-06-30");
          await expect(
            findingsOf(db, org, [
              carried(BANK, theirFund, 100),
              carried("2300", fund, -100, { gift_id: theirGift }),
            ]),
          ).resolves.toEqual(
            expect.arrayContaining([
              { reason: "fund_unknown", line: 1 },
              { reason: "gift_unknown", line: 2 },
            ]),
          );
          expect(
            (
              await callOpenings(db, near.finance, "read_opening_package", {
                p_tenant_id: org.tenant,
                p_legal_entity_id: org.entity,
                p_preparation: 1,
              })
            ).data,
          ).not.toMatchObject({ outcome: "found" });
        });
      });

      it("lets nobody without the right read, save or keep", async () => {
        await inTx(db, async () => {
          const { org, fund } = await openingOrg(db);
          const file = await uploaded(db, org.finance);
          const care = await staff(db, org, "member_care");

          for (const answer of [
            await callOpenings(db, care, "read_opening_package", {
              p_tenant_id: org.tenant,
              p_legal_entity_id: org.entity,
              p_preparation: 1,
            }),
            await save(db, org, simple(fund), { who: care }),
            await keep(db, org, file, {}, care),
            await callOpenings(db, care, "start_opening_file", {
              p_file_name: "opening-evidence.csv",
              p_content_type: "text/csv",
              p_byte_size: 10,
            }),
            await callOpenings(db, care, "pending_opening_file", {
              p_file_id: file,
            }),
          ]) {
            expect(answer.error).toMatchObject({ code: "42501" });
          }
        });
      });

      it("starts a file only under its fixed name", async () => {
        await inTx(db, async () => {
          const { org } = await openingOrg(db);

          const starting = async (name: string, type: string) =>
            await callOpenings(db, org.finance, "start_opening_file", {
              p_file_name: name,
              p_content_type: type,
              p_byte_size: 10,
            });

          expect(
            (await starting("opening-evidence.pdf", "application/pdf")).error,
          ).toBeNull();
          expect(
            (await starting("ada-giver.pdf", "application/pdf")).error,
          ).toMatchObject({ code: "22023" });
          expect(
            (await starting("opening-evidence.zip", "application/zip")).error,
          ).toMatchObject({ code: "22023" });
        });
      });
    });

    describe("two people at once", () => {
      const withPackage = async (
        run: (
          sessions: { org: Org; fund: string; preparation: number } & {
            s1: Client;
            s2: Client;
            pid: number;
          },
        ) => Promise<void>,
      ) =>
        await withTwoBookSessions(
          db,
          committed,
          { prepared: false },
          async (sessions) => {
            await db.query("BEGIN");
            const made = await ready({}, sessions.org);
            await role(db, null);
            await db.query("COMMIT");
            await run({ ...sessions, ...made });
          },
        );

      const look = async <Answer>(run: () => Promise<Answer>) => {
        await db.query("BEGIN");

        try {
          return await run();
        } finally {
          await db.query("ROLLBACK");
        }
      };

      const changing = async (client: Client, org: Org, fund: string) => {
        const args = await preparing(
          client,
          org,
          { outside_books: "exist", package: packageOf(simple(fund, 7)) },
          { p_attestation_sha256: await attestationOf(client, org, "exist") },
        );

        return async () =>
          await callBooks(client, org.finance, "prepare_native_books", args);
      };

      it("refuses an approval of a version that is being changed", async () => {
        await withPackage(async ({ org, fund, s1, s2, pid }) => {
          const seen = await approval(s2, org);
          expect((await (await changing(s1, org, fund))()).data).toMatchObject({
            outcome: "applied",
          });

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
          await expect(
            look(async () => await rowsOf(db, ENTRIES, [org.tenant])),
          ).resolves.toEqual([]);
        });
      });

      it("refuses a change of a version that is being approved", async () => {
        await withPackage(async ({ org, fund, s1, s2, pid }) => {
          const change = await changing(s2, org, fund);
          expect((await start(s1, org)).data).toMatchObject({
            outcome: "applied",
          });
          const waiting = change();
          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(refused("native_books_started"));
          await s2.query("COMMIT");
        });
      });

      it("opens once when two people approve at once", async () => {
        await withPackage(async ({ org, s1, s2, pid }) => {
          const two = await approval(s2, org);
          expect((await start(s1, org)).data).toMatchObject({
            outcome: "applied",
          });

          const waiting = callBooks(
            s2,
            org.finance,
            "approve_native_books",
            two,
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await launch(s1, "COMMIT");
          expect((await waiting).data).toEqual(STALE);
          await s2.query("COMMIT");
          await expect(
            look(async () => await rowsOf(db, ENTRIES, [org.tenant])),
          ).resolves.toHaveLength(1);
        });
      });

      it.each(["approve", "abandon"] as const)(
        "lets only the first through when %s comes first",
        async (first) => {
          await withPackage(async ({ org, preparation: last, s1, s2, pid }) => {
            const approving = await approval(s2, org);

            const winner =
              first === "approve"
                ? await start(s1, org)
                : await abandon(s1, org, { p_preparation: last });

            expect(winner.data).toMatchObject({ outcome: "applied" });

            const waiting =
              first === "approve"
                ? abandon(s2, org, { p_preparation: last })
                : callBooks(s2, org.finance, "approve_native_books", approving);

            await expect(blockedBy(db, pid)).resolves.toBe(true);
            await launch(s1, "COMMIT");
            expect((await waiting).data).toEqual(STALE);
            await s2.query("COMMIT");
            await expect(
              look(async () => await rowsOf(db, ENTRIES, [org.tenant])),
            ).resolves.toHaveLength(first === "approve" ? 1 : 0);
          });
        },
      );

      it("lets a gift dated before the opening post while an approval is open, and leaves the opening as it was", async () => {
        await withPackage(async ({ org, fund, s1, s2 }) => {
          expect((await start(s1, org)).data).toMatchObject({
            outcome: "applied",
          });
          await s2.query("SET LOCAL lock_timeout = '2s'");
          await giftToFund(s2, org, fund, "2025-06-30");
          await s2.query("COMMIT");
          await s1.query("COMMIT");
          await look(async () => {
            const [entry, ...others] = await rowsOf(db, ENTRIES, [org.tenant]);
            expect(others).toEqual([]);
            expect(readRow(entry).amount).toBe(100_000);
          });
        });
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)("AL-3702: work on top of an opening", () => {
  let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
  let db: Client;

  beforeAll(async () => {
    copy = await copyWithTermsOwner();
    db = new Client({ connectionString: copy.url });
    await db.connect();
  }, 300_000);

  afterAll(async () => {
    await db.end();
    await copy.drop();
  }, 60_000);

  it("posts an entry, its reversal and a release of a gift after the opening", async () => {
    await inTx(db, async () => {
      const org = await effectsKit(db).books({ confirmed: false });
      await saved(db, org, []);
      await confirmNativePolicy(db, org);
      const opening = opensIn(month(-3));
      await saved(db, org, simple(org.fund), {
        attested: true,
        answers: opening,
      });
      const first = await opened(db, org);
      await mapFunds(db, org);

      const entry = await posted(db, org, {
        entry_date: month(-1),
        entry_kind: "ordinary",
        reason: "Rent for the office.",
        reference: null,
        correction: null,
        corrects_entry_id: null,
        lines: [
          line(await accountFor(db, org, "expense"), org.fund, "debit", 500),
          line(await accountFor(db, org, "bank"), org.fund, "credit", 500),
        ],
      });

      const reversal = await posted(db, org, reversing(entry));
      const gift = await giftIn(db, org, -1);
      await released(db, org);
      await expect(postedFor(db, gift)).resolves.toMatchObject([
        { origin: "source_fact", kind: "release", amount: 5000 },
      ]);
      await expect(linesFor(db, gift)).resolves.toHaveLength(2);
      const ids = (await rowsOf(db, ENTRIES, [org.tenant])).map(({ id }) => id);
      expect(ids).toEqual(expect.arrayContaining([first, entry, reversal]));
      expect(ids).toHaveLength(4);
    });
  });

  const DISPUTES =
    "(SELECT count(*) FROM private.accounting_gift_disputes($1, $2, NULL))::text";

  const UNFINISHED =
    "(SELECT count(*) FROM private.accounting_gift_changes_unfinished($1, $2, NULL, NULL))::text";

  const SINCE =
    "private.accounting_gift_changes_since($1, $2, '2025-09-01')::text";

  it.each([
    ["the disputes first", DISPUTES, UNFINISHED, ["0", "1"]],
    ["the unfinished messages first", UNFINISHED, DISPUTES, ["1", "0"]],
    ["the changes since a day first", SINCE, UNFINISHED, ["false", "1"]],
    ["the changes since a day last", UNFINISHED, SINCE, ["1", "false"]],
  ])(
    "sees a dispute that is finished between two reads of one statement exactly once: %s",
    async (_name, first, second, expected) => {
      const reader = new Client({ connectionString: copy.url });
      await reader.connect();
      let reading: Promise<QueryResult> | undefined;

      try {
        await db.query("BEGIN");
        const { giving, ready } = disputesKit(db);
        const org = await ready();
        const stage = await giving.given(org, GIVEN);

        const { event } = await giving.dispute(org, stage, {
          ...disputed(5000),
          worked: false,
        });

        await role(db, null);
        await db.query("COMMIT");
        await db.query("SELECT pg_advisory_lock(3702)");

        const backend = await reader.query("SELECT pg_backend_pid() AS pid");

        await reader.query("BEGIN");
        await reader.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [org.tenant],
        );

        reading = reader.query(
          `SELECT ARRAY[${first}, pg_advisory_xact_lock(3702)::text, ${second}] AS seen`,
          [org.tenant, org.entity],
        );

        await expect(
          blockedBy(db, readInteger(readRow(backend.rows[0]).pid)),
        ).resolves.toBe(true);
        await db.query("BEGIN");
        await expect(
          givingKit(db).workedOff("dispute", event),
        ).resolves.not.toBe("needs_review");
        await role(db, null);
        await db.query("COMMIT");
        await db.query("SELECT pg_advisory_unlock(3702)");

        const answer = await reading;
        expect(readRow(answer.rows[0]).seen).toEqual([
          expected[0],
          "",
          expected[1],
        ]);
        await reader.query("COMMIT");
      } finally {
        await db.query("ROLLBACK");
        await role(db, null);
        await db.query("SELECT pg_advisory_unlock_all()");
        await Promise.allSettled([reading]);
        await reader.end();
      }
    },
  );
});
