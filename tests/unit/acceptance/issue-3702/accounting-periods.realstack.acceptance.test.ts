import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { startedOrg } from "../issue-1041/accounting-policy-harness";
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
  CHANGES,
  KINDS,
  PERIOD_CALLS,
  act,
  booksSince,
  callPeriods,
  changing,
  hardClose,
  insertChange,
  mayTake,
  month,
  periodAt,
  periodParams,
  periodSql,
  periodsOf,
  readPeriods,
  revisionOf,
  send,
  softClose,
  standing,
  tenantAdmin,
} from "./accounting-periods-harness";
import type { Action } from "./accounting-periods-harness";
import { asGuard, auditsOf } from "./chart-of-accounts-harness";
import type { Org } from "./chart-of-accounts-harness";
import {
  abandon,
  addDonor,
  insertOutsideBooks,
  postGift,
  prepare,
  rowsOf,
  runWithProof,
  setTaxTimeZone,
} from "./native-books-harness";

const AN_INSTANT: unknown = expect.stringMatching(/^\d{4}-\d\d-\d\d/u);

const TO_THE_MICROSECOND: unknown = expect.stringMatching(
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/u,
);

const committed: CommittedFixtures = { tenants: [], users: [] };

const refused = (reason: string) => ({ outcome: "refused", reason });

const APPLIED = { outcome: "applied" };

const STALE = { outcome: "stale" };

const CONFLICT = { outcome: "semantic_conflict" };

const DENIED = { code: "42501" };

const FOURTH = month(-4);

const THIRD = month(-3);

const SECOND = month(-2);

const LAST = month(-1);

const NOW = month(0);

const calendar = async (db: Client, org: Org, today: string) => {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT period_start::text, period_end::text, fiscal_year_start::text, number_in_year
       FROM private.native_periods($1, $2, 1, $3)`,
    [org.tenant, org.entity, today],
  );

  return readRows(rows);
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-3702: the periods of Native books", () => {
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

  describe("the calendar", () => {
    it("has one period for each month from the opening through the end of the fiscal year, all open", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const answer = await readPeriods(db, org);
        expect(answer).toMatchObject({
          outcome: "found",
          state: "native",
          revision: 0,
          two_people: false,
          may_open_fully: false,
        });
        const periods = await periodsOf(db, org);
        expect(periods.map((one) => one.period_start)).toEqual(
          Array.from({ length: 12 }, (_, place) => month(place - 4)),
        );
        expect(periods.map((one) => one.number_in_year)).toEqual(
          Array.from({ length: 12 }, (_, place) => place + 1),
        );
        expect(new Set(periods.map((one) => one.state))).toEqual(
          new Set(["open"]),
        );
        expect(new Set(periods.map((one) => one.fiscal_year_start))).toEqual(
          new Set([FOURTH]),
        );
        expect(periods[0]).toMatchObject({
          out_of_date: false,
          soft_close_refusal: null,
          changes: [],
        });
        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toEqual([]);
      });
    });

    it.each(Array.from({ length: 12 }, (_, monthsAgo) => [monthsAgo]))(
      "follows a fiscal year that began %i months ago, across leap years",
      async (monthsAgo) => {
        await inTx(db, async () => {
          const org = await booksSince(db, monthsAgo);
          const opening = month(-monthsAgo);
          const year = Number(opening.slice(0, 4));
          const monthOfYear = opening.slice(5, 7);
          const dayBefore = `${year + 5}-${monthOfYear}-01`;
          const periods = await calendar(db, org, dayBefore);
          expect(periods).toHaveLength(72);
          expect(periods.at(-1)).toMatchObject({ number_in_year: 12 });

          const februaries = periods
            .map((one) => readText(one.period_end))
            .filter((end) => end.slice(5, 7) === "02");

          for (const end of februaries) {
            const leap = Number(end.slice(0, 4)) % 4 === 0;
            expect(end.slice(8), end).toBe(leap ? "29" : "28");
          }

          expect(februaries.some((end) => end.endsWith("29"))).toBe(true);
          expect(new Set(periods.map((one) => one.fiscal_year_start))).toEqual(
            new Set(
              Array.from(
                { length: 6 },
                (_, later) => `${year + later}-${monthOfYear}-01`,
              ),
            ),
          );

          for (const [index, one] of periods.entries()) {
            expect(one.number_in_year).toBe((index % 12) + 1);
          }
        });
      },
    );

    it("adds the next fiscal year on its first day and not before", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const next = month(8);

        const lastDay = new Date(Date.parse(next) - 86_400_000)
          .toISOString()
          .slice(0, 10);

        await expect(calendar(db, org, lastDay)).resolves.toHaveLength(12);
        await expect(calendar(db, org, next)).resolves.toHaveLength(24);
      });
    });

    it("counts today in the entity's own time zone, and closes no month that is not over there", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);

        for (const zone of ["Pacific/Kiritimati", "Etc/GMT+12", "UTC"]) {
          await setTaxTimeZone(db, org.entity, zone);

          const { rows } = await db.query(
            "SELECT (clock_timestamp() AT TIME ZONE $1)::date::text AS today",
            [zone],
          );

          const today = readText(readRow(rows[0]).today);
          await expect(readPeriods(db, org), zone).resolves.toMatchObject({
            today,
          });
        }

        await role(db, null);

        for (const [today, refusal] of [
          [month(-3), null],
          [
            new Date(Date.parse(month(-3)) - 86_400_000)
              .toISOString()
              .slice(0, 10),
            "period_not_over",
          ],
        ] as const) {
          const { rows } = await db.query(
            "SELECT soft_close_refusal AS refusal FROM private.native_periods($1, $2, 1, $3) ORDER BY period_start LIMIT 1",
            [org.tenant, org.entity, today],
          );

          expect(rows, today).toEqual([{ refusal }]);
        }
      });
    });

    it("gives none to an entity that is Not managed, External, only preparing or abandoned", async () => {
      await inTx(db, async () => {
        const outside = await startedOrg(db);
        await insertOutsideBooks(db, outside, "xero");
        const preparing = await startedOrg(db);
        await prepare(db, preparing);
        const abandoned = await startedOrg(db);
        await prepare(db, abandoned);
        await abandon(db, abandoned);

        for (const org of [
          await startedOrg(db),
          outside,
          preparing,
          abandoned,
        ]) {
          await expect(readPeriods(db, org)).resolves.toMatchObject({
            outcome: "found",
            periods: [],
          });
          await expect(
            send(db, org, changing(org, "soft_close", LAST, 0)),
          ).resolves.toEqual(refused("books_not_started"));
          await expect(mayTake(db, org, LAST, "ordinary")).resolves.toEqual({
            status: "books_not_native",
            native_preparation: null,
            period_start: null,
            period_state: null,
          });
          await expect(
            insertChange(db, org, {
              sequence: 1,
              start: LAST,
              from: "open",
              to: "soft_closed",
            }),
          ).resolves.toMatchObject({ ok: false });
        }
      });
    });
  });

  describe("the soft close", () => {
    it("closes one period, and keeps who did it, when and why", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);

        const command = changing(org, "soft_close", FOURTH, 0, {
          p_reason: "  Bank and card are reconciled. \n",
        });

        await expect(send(db, org, command)).resolves.toEqual({
          outcome: "applied",
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          period_start: FOURTH,
          revision: 1,
        });
        await expect(readPeriods(db, org)).resolves.toMatchObject({
          revision: 1,
        });
        await expect(periodAt(db, org, FOURTH)).resolves.toMatchObject({
          state: "soft_closed",
          out_of_date: false,
          soft_close_refusal: "period_is_soft_closed",
          changes: [
            {
              sequence: 1,
              from_state: "open",
              to_state: "soft_closed",
              reason: "Bank and card are reconciled.",
              changed_at: AN_INSTANT,
              command_id: command.p_command_id,
            },
          ],
        });
        const [row, ...more] = await rowsOf(db, CHANGES, [org.tenant]);
        expect(more).toEqual([]);
        expect(row).toMatchObject({
          changed_by: org.finance.user,
          changed_by_assignment_id: org.finance.assignment,
          command_id: command.p_command_id,
        });
        await expect(
          auditsOf(db, org.tenant, "accounting_period_%"),
        ).resolves.toEqual([
          {
            action: "accounting_period_soft_closed",
            user_id: org.finance.user,
            resource_type: "legal_entity",
            resource_id: org.entity,
            details: {
              assignment_id: org.finance.assignment,
              native_preparation: 1,
              period_start: FOURTH,
              from_state: "open",
              to_state: "soft_closed",
              revision: 1,
              reason: "Bank and card are reconciled.",
              changed_at: TO_THE_MICROSECOND,
              command_id: command.p_command_id,
              correlation_id: command.p_correlation_id,
            },
          },
        ]);
      });
    });

    it("closes in order, and never a month that is not over", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await expect(act(db, org, "soft_close", THIRD)).resolves.toEqual(
          refused("earlier_period_open"),
        );
        await softClose(db, org, FOURTH, THIRD, SECOND, LAST);
        await expect(act(db, org, "soft_close", NOW)).resolves.toEqual(
          refused("period_not_over"),
        );
        await expect(act(db, org, "soft_close", LAST)).resolves.toEqual(
          refused("period_is_soft_closed"),
        );
        await expect(standing(db, org, 5)).resolves.toEqual([
          "soft_closed",
          "soft_closed",
          "soft_closed",
          "soft_closed",
          "open",
        ]);
      });
    });

    it.each<[string, JsonObject, string]>([
      [
        "a day inside a month",
        { p_period_start: `${LAST.slice(0, 8)}02` },
        "period_unknown",
      ],
      [
        "a month before the opening",
        { p_period_start: month(-5) },
        "period_unknown",
      ],
      [
        "a month after this fiscal year",
        { p_period_start: month(8) },
        "period_unknown",
      ],
      ["no reason", { p_reason: null }, "reason_missing"],
      ["an empty reason", { p_reason: " \n\t" }, "reason_missing"],
      [
        "a reason that is too long",
        { p_reason: "a".repeat(501) },
        "reason_too_long",
      ],
    ])("refuses %s", async (_, extra, reason) => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await expect(
          send(db, org, changing(org, "soft_close", FOURTH, 0, extra)),
        ).resolves.toEqual(refused(reason));
        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toEqual([]);
        await expect(
          auditsOf(db, org.tenant, "accounting_period_%"),
        ).resolves.toEqual([]);
      });
    });

    it("refuses a request that does not say what it is", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);

        for (const extra of [
          { p_action: "hard_close" },
          { p_action: null },
          { p_period_start: null },
          { p_expected_revision: null },
          { p_expected_revision: -1 },
          { p_command_id: null },
          { p_correlation_id: null },
        ]) {
          expect(
            (
              await callPeriods(
                db,
                org.finance,
                "change_accounting_period",
                changing(org, "soft_close", LAST, 0, extra),
              )
            ).error,
            JSON.stringify(extra),
          ).toMatchObject({
            code: "22023",
            message: "accounting_period_invalid",
          });
        }
      });
    });

    it("may be done by the person who does everything else, also where two people are asked for, and says so", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await role(db, null);
        await db.query(
          "INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode) VALUES ($1, 'separation_of_duties') ON CONFLICT (tenant_id) DO UPDATE SET ownership_mode = 'separation_of_duties'",
          [org.tenant],
        );
        await softClose(db, org, FOURTH);
        await expect(readPeriods(db, org)).resolves.toMatchObject({
          two_people: true,
        });
      });
    });

    it("answers a repeated request once, and refuses its id for anything else", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const command = changing(org, "soft_close", FOURTH, 0);
        await expect(send(db, org, command)).resolves.toMatchObject(APPLIED);
        await softClose(db, org, THIRD);

        const replay = {
          outcome: "exact_replay",
          period_start: FOURTH,
          revision: 1,
        };

        await expect(send(db, org, command)).resolves.toMatchObject(replay);

        for (const extra of [
          { p_action: "reopen_to_open" },
          { p_action: "reopen_to_soft_closed" },
          { p_period_start: THIRD },
          { p_expected_revision: 1 },
          { p_reason: "Another reason." },
          { p_reason: null },
        ]) {
          await expect(
            send(db, org, { ...command, ...extra }),
            JSON.stringify(extra),
          ).resolves.toEqual(CONFLICT);
        }

        const other = await staff(db, org, "finance");
        await expect(send(db, org, command, other)).resolves.toEqual(CONFLICT);
        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toHaveLength(
          2,
        );
        await expect(
          auditsOf(db, org.tenant, "accounting_period_%"),
        ).resolves.toHaveLength(2);
      });
    });

    it("keeps neither the change nor its audit row when one of them fails", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await role(db, null);
        await db.query(
          `CREATE FUNCTION pg_temp.fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
             IF NEW.action LIKE 'accounting_period_%' THEN RAISE EXCEPTION 'no audit'; END IF; RETURN NEW; END $$`,
        );
        await db.query(
          "CREATE TRIGGER fail BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION pg_temp.fail()",
        );
        expect(
          (
            await callPeriods(
              db,
              org.finance,
              "change_accounting_period",
              changing(org, "soft_close", FOURTH, 0),
            )
          ).error,
        ).toMatchObject({ message: "no audit" });
        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toEqual([]);
      });
    });
  });

  describe("the reopening", () => {
    it("marks the reopened close and every later one out of date until they are closed again in order", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD, SECOND);
        await expect(act(db, org, "reopen_to_open", THIRD)).resolves.toEqual({
          outcome: "applied",
          tenant_id: org.tenant,
          legal_entity_id: org.entity,
          period_start: THIRD,
          revision: 4,
        });
        await expect(standing(db, org, 4)).resolves.toEqual([
          "soft_closed",
          "open (out of date)",
          "soft_closed (out of date)",
          "open",
        ]);
        await expect(act(db, org, "soft_close", SECOND)).resolves.toEqual(
          refused("earlier_period_open"),
        );
        await softClose(db, org, THIRD);
        await expect(standing(db, org, 4)).resolves.toEqual([
          "soft_closed",
          "soft_closed",
          "soft_closed (out of date)",
          "open",
        ]);
        await softClose(db, org, SECOND);
        await expect(standing(db, org, 4)).resolves.toEqual([
          "soft_closed",
          "soft_closed",
          "soft_closed",
          "open",
        ]);
        await expect(
          auditsOf(db, org.tenant, "accounting_period_reopened"),
        ).resolves.toMatchObject([
          {
            details: { from_state: "soft_closed", to_state: "open" },
          },
        ]);
      });
    });

    it("closes several outdated periods again only from the first one on", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD, SECOND);
        await act(db, org, "reopen_to_open", FOURTH);
        await softClose(db, org, FOURTH);
        await expect(act(db, org, "soft_close", SECOND)).resolves.toEqual(
          refused("earlier_period_out_of_date"),
        );
        await softClose(db, org, THIRD, SECOND);
        await expect(standing(db, org, 3)).resolves.toEqual([
          "soft_closed",
          "soft_closed",
          "soft_closed",
        ]);
      });
    });

    it("returns a hard-closed period to soft closed, and opens it fully only for a person who may", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const administrator = await tenantAdmin(db, org);
        await expect(
          readPeriods(db, org, administrator),
        ).resolves.toMatchObject({ may_open_fully: true });
        await softClose(db, org, FOURTH, THIRD);
        await hardClose(db, org, FOURTH, THIRD);
        await expect(act(db, org, "soft_close", FOURTH)).resolves.toEqual(
          refused("period_is_hard_closed"),
        );
        await expect(act(db, org, "reopen_to_open", FOURTH)).resolves.toEqual(
          refused("full_opening_not_allowed"),
        );
        await expect(
          act(db, org, "reopen_to_soft_closed", FOURTH),
        ).resolves.toMatchObject(APPLIED);
        await expect(standing(db, org, 2)).resolves.toEqual([
          "soft_closed (out of date)",
          "hard_closed (out of date)",
        ]);
        await expect(act(db, org, "soft_close", FOURTH)).resolves.toEqual(
          refused("period_is_soft_closed"),
        );
        await expect(
          act(db, org, "reopen_to_open", THIRD, administrator),
        ).resolves.toMatchObject(APPLIED);
        await hardClose(db, org, FOURTH);
        await softClose(db, org, THIRD);
        await hardClose(db, org, THIRD);
        await expect(standing(db, org, 2)).resolves.toEqual([
          "hard_closed",
          "hard_closed",
        ]);
      });
    });

    it("asks for the right and a fresh proof to open fully what went from hard closed to soft closed", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const administrator = await tenantAdmin(db, org);
        await softClose(db, org, FOURTH);
        await hardClose(db, org, FOURTH);
        await act(db, org, "reopen_to_soft_closed", FOURTH);
        await expect(act(db, org, "reopen_to_open", FOURTH)).resolves.toEqual(
          refused("full_opening_not_allowed"),
        );

        const opening = async (proof: "missing" | "old") =>
          await runWithProof(
            db,
            administrator,
            proof,
            periodSql("change_accounting_period"),
            periodParams(
              "change_accounting_period",
              changing(org, "reopen_to_open", FOURTH, 3),
            ),
          );

        for (const proof of ["missing", "old"] as const) {
          await expect(opening(proof), proof).resolves.toMatchObject({
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
        }

        await expect(revisionOf(db, org)).resolves.toBe(3);
        await expect(
          act(db, org, "reopen_to_open", FOURTH, administrator),
        ).resolves.toMatchObject(APPLIED);
        await softClose(db, org, FOURTH);
        await expect(
          act(db, org, "reopen_to_open", FOURTH),
        ).resolves.toMatchObject(APPLIED);
      });
    });

    it("closes no further month while an earlier one can be closed again", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD, SECOND);
        await act(db, org, "reopen_to_open", FOURTH);
        await softClose(db, org, FOURTH);

        for (const again of [THIRD, SECOND]) {
          await expect(
            act(db, org, "soft_close", LAST),
            again,
          ).resolves.toEqual(refused("earlier_period_out_of_date"));
          await softClose(db, org, again);
        }

        await softClose(db, org, LAST);
        await expect(standing(db, org, 4)).resolves.toEqual([
          "soft_closed",
          "soft_closed",
          "soft_closed",
          "soft_closed",
        ]);
      });
    });

    it("closes further months while the earlier one waits for a new hard close", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD);
        await hardClose(db, org, FOURTH);
        await act(db, org, "reopen_to_soft_closed", FOURTH);
        await softClose(db, org, SECOND, LAST);
        await expect(standing(db, org, 4)).resolves.toEqual([
          "soft_closed (out of date)",
          "soft_closed (out of date)",
          "soft_closed",
          "soft_closed",
        ]);
      });
    });

    it("refuses to reopen what is not closed, or is soft closed already", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH);

        for (const [action, start, reason] of [
          ["reopen_to_open", THIRD, "period_is_open"],
          ["reopen_to_soft_closed", THIRD, "period_is_open"],
          ["reopen_to_soft_closed", FOURTH, "period_is_soft_closed"],
        ] as const) {
          await expect(act(db, org, action, start), reason).resolves.toEqual(
            refused(reason),
          );
        }

        await expect(
          send(
            db,
            org,
            changing(org, "reopen_to_open", FOURTH, 1, { p_reason: " " }),
          ),
        ).resolves.toEqual(refused("reason_missing"));
        await expect(revisionOf(db, org)).resolves.toBe(1);
      });
    });

    it("asks for a fresh proof of identity before it reopens a hard-closed period", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD);
        await hardClose(db, org, FOURTH);

        for (const proof of ["missing", "old"] as const) {
          await expect(
            runWithProof(
              db,
              org.finance,
              proof,
              periodSql("change_accounting_period"),
              periodParams(
                "change_accounting_period",
                changing(org, "reopen_to_soft_closed", FOURTH, 3),
              ),
            ),
            proof,
          ).resolves.toMatchObject({
            code: "42501",
            hint: "FRESH_PROOF_REQUIRED",
          });
        }

        await expect(
          runWithProof(
            db,
            org.finance,
            "old",
            periodSql("change_accounting_period"),
            periodParams(
              "change_accounting_period",
              changing(org, "reopen_to_open", THIRD, 3),
            ),
          ),
        ).resolves.toMatchObject({ ok: true });
        await expect(revisionOf(db, org)).resolves.toBe(4);
      });
    });

    it("reaches only the present books", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH);
        await expect(
          insertOutsideBooks(db, org, "xero", 2),
        ).resolves.toMatchObject({
          ok: true,
        });
        await expect(
          send(db, org, changing(org, "reopen_to_open", FOURTH, 1)),
        ).resolves.toEqual(refused("books_not_started"));
        await expect(
          mayTake(db, org, FOURTH, "ordinary"),
        ).resolves.toMatchObject({ status: "books_not_native" });
      });
    });
  });

  describe("what a posting asks about its date", () => {
    it("takes every kind of entry in an open period, and none before the opening", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);

        const before = new Date(Date.parse(FOURTH) - 86_400_000)
          .toISOString()
          .slice(0, 10);

        for (const kind of KINDS) {
          await expect(mayTake(db, org, FOURTH, kind), kind).resolves.toEqual({
            status: "admitted",
            native_preparation: 1,
            period_start: FOURTH,
            period_state: "open",
          });
          await expect(
            mayTake(db, org, before, kind),
            kind,
          ).resolves.toMatchObject({ status: "before_opening" });
        }
      });
    });

    it("lets only adjusting and reconciling entries and accepted releases into a soft-closed period", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH);
        const other = await staff(db, org, "development");
        const { finance } = org;
        const day = `${FOURTH.slice(0, 8)}28`;
        const why = "The bank corrected a fee.";

        for (const [kind, person, reason, status] of [
          ["ordinary", finance, why, "period_soft_closed"],
          ["ordinary", null, null, "period_soft_closed"],
          ["adjusting", finance, why, "admitted"],
          ["reconciling", finance, why, "admitted"],
          ["adjusting", finance, " ", "reason_missing"],
          ["reconciling", finance, null, "reason_missing"],
          ["adjusting", other, why, "permission_needed"],
          ["reconciling", null, why, "permission_needed"],
          ["release", null, null, "release_waits"],
          ["release", other, null, "release_waits"],
          ["release", finance, null, "admitted"],
        ] as const) {
          await expect(
            mayTake(db, org, day, kind, person, reason),
            `${kind} ${status}`,
          ).resolves.toEqual({
            status,
            native_preparation: 1,
            period_start: FOURTH,
            period_state: "soft_closed",
          });
        }

        await expect(
          mayTake(db, org, THIRD, "ordinary"),
        ).resolves.toMatchObject({ status: "admitted" });
      });
    });

    it("takes nothing in a hard-closed period, whoever asks", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const administrator = await tenantAdmin(db, org);
        await softClose(db, org, FOURTH);
        await hardClose(db, org, FOURTH);

        for (const kind of KINDS) {
          await expect(
            mayTake(db, org, FOURTH, kind, administrator, "A reason."),
            kind,
          ).resolves.toMatchObject({
            status: "period_hard_closed",
            period_state: "hard_closed",
          });
        }
      });
    });

    it("no longer counts a person whose assignment has ended", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const second = await staff(db, org, "finance");
        await softClose(db, org, FOURTH);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [second.assignment],
        );
        await expect(
          mayTake(db, org, FOURTH, "adjusting", second, "A reason."),
        ).resolves.toMatchObject({ status: "permission_needed" });
      });
    });

    it("is asked with a date, a known kind and a person of the same organization, or not at all", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const other = await startedOrg(db);

        for (const [date, kind, person] of [
          [null, "ordinary", null],
          ["infinity", "ordinary", null],
          [LAST, "correcting", null],
          [LAST, null, null],
          [LAST, "adjusting", other.finance],
        ] as const) {
          await expect(
            mayTake(db, org, date, kind, person, "A reason."),
            `${date} ${kind}`,
          ).resolves.toEqual({
            code: "22023",
            message: "native_period_invalid",
          });
        }
      });
    });
  });

  describe("the rows", () => {
    it("lets nobody change or remove a change, the owner included", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH);
        await role(db, null);

        for (const mode of ["origin", "replica"]) {
          await db.query(
            "SELECT set_config('session_replication_role', $1, true)",
            [mode],
          );

          for (const sql of [
            `UPDATE ${CHANGES} SET reason = 'Other' WHERE tenant_id = '${org.tenant}'`,
            `DELETE FROM ${CHANGES} WHERE tenant_id = '${org.tenant}'`,
            `TRUNCATE ${CHANGES}`,
          ]) {
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
            });
          }
        }

        await db.query(
          "SELECT set_config('session_replication_role', 'origin', true)",
        );
        await expect(standing(db, org, 1)).resolves.toEqual(["soft_closed"]);
      });
    });

    it("refuses, also from the owner, a row that does not follow from the ones before it", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH);

        const next = {
          sequence: 2,
          start: THIRD,
          from: "open",
          to: "soft_closed",
        };

        for (const [extra, message] of [
          [{ sequence: 1 }, "accounting_period_change_out_of_order"],
          [{ sequence: 3 }, "accounting_period_change_out_of_order"],
          [{ start: month(-5) }, "accounting_period_unknown"],
          [{ start: `${THIRD.slice(0, 8)}02` }, "accounting_period_unknown"],
          [{ preparation: 2 }, "accounting_period_unknown"],
          [
            { from: "soft_closed", to: "open" },
            "accounting_period_state_differs",
          ],
          [{ start: FOURTH }, "accounting_period_state_differs"],
        ] as const) {
          await expect(
            insertChange(db, org, { ...next, ...extra }),
            JSON.stringify(extra),
          ).resolves.toMatchObject({ ok: false, code: "23514", message });
        }

        await expect(
          insertChange(db, org, { ...next, to: "hard_closed" }),
        ).resolves.toMatchObject({
          ok: false,
          constraint: "accounting_period_changes_state_check",
        });
        await expect(insertChange(db, org, next)).resolves.toMatchObject({
          ok: true,
        });
      });
    });

    it("keeps the periods of one organization from another", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const other = await booksSince(db, 4);
        await softClose(db, org, FOURTH);
        await expect(standing(db, other, 1)).resolves.toEqual(["open"]);
        await expect(
          mayTake(db, other, FOURTH, "ordinary"),
        ).resolves.toMatchObject({ status: "admitted" });
        await asGuard(db, other.tenant, async () => {
          const { rows } = await db.query(
            `SELECT 1 FROM ${CHANGES} WHERE tenant_id = $1`,
            [org.tenant],
          );

          expect(rows).toEqual([]);
        });
      });
    });
  });

  describe("rights and boundaries", () => {
    it("refuses everyone without the right or from another organization, with no effect", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        const { B } = await seedTwoTenants(db);

        const commands = {
          read_accounting_periods: {
            p_tenant_id: org.tenant,
            p_legal_entity_id: org.entity,
          },
          change_accounting_period: changing(org, "soft_close", FOURTH, 0),
        };

        const people = [
          await staff(db, org, "development"),
          await staff(db, org, "member_care"),
          await staff(db, B, "finance"),
        ];

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
          [org.finance.assignment],
        );

        for (const call of PERIOD_CALLS) {
          for (const who of [...people, org.finance]) {
            expect(
              (await callPeriods(db, who, call, commands[call])).error,
              call,
            ).toMatchObject(DENIED);
          }
        }

        await expect(rowsOf(db, CHANGES, [org.tenant])).resolves.toEqual([]);
        await expect(
          auditsOf(db, org.tenant, "accounting_period_%"),
        ).resolves.toEqual([]);
      });
    });

    it("answers no request role but a signed-in person, so no agent or job closes or reopens", async () => {
      await inTx(db, async () => {
        const { rows } = await db.query(
          `SELECT DISTINCT p.proname AS name, r.rolname::text AS who
             FROM pg_proc AS p CROSS JOIN pg_roles AS r
            WHERE p.pronamespace IN ('public'::regnamespace, 'tenant_guard'::regnamespace)
              AND p.proname = ANY($1) AND NOT r.rolsuper
              AND r.rolname NOT IN ('tenant_guard', 'postgres')
              AND NOT pg_has_role(r.oid, 'authenticated', 'USAGE')
              AND has_function_privilege(r.oid, p.oid, 'EXECUTE')`,
          [PERIOD_CALLS],
        );

        expect(rows).toEqual([]);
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
          [PERIOD_CALLS],
        );

        expect(rows).toEqual([
          {
            name: "change_accounting_period",
            asked: [
              "accounting.manage_setup",
              "accounting.manage_setup",
              "accounting.open_closed_periods",
            ],
          },
          {
            name: "read_accounting_periods",
            asked: ["accounting.view", "accounting.open_closed_periods"],
          },
        ]);
      });
    });

    it("closes the table and helpers to every request role, the service role included", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        const ids = `'${org.tenant}', '${org.entity}'`;

        for (const sql of [
          `SELECT * FROM ${CHANGES}`,
          `DELETE FROM ${CHANGES}`,
          `SELECT private.native_period_state(${ids}, 1, '2026-01-01')`,
          `SELECT * FROM private.native_periods(${ids}, 1, '2026-01-01')`,
          `SELECT * FROM private.native_period_admission(${ids}, '2026-01-01', 'ordinary', NULL, NULL)`,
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
      });
    });

    it("changes no gift or other record", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 4);
        await seedTodaysRecords(db, await startedOrg(db));
        const before = await rowCounts(db);
        await softClose(db, org, FOURTH);
        await act(db, org, "reopen_to_open", FOURTH);
        const after = await rowCounts(db);
        expect(
          Object.keys(after)
            .filter((name) => after[name] !== before[name])
            .filter((name) => !name.includes("staff_session"))
            .toSorted(),
        ).toEqual([CHANGES, "public.audit_logs"]);
      });
    });
  });

  describe("two people at once", () => {
    const twoSessions = async (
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
        const org = await booksSince(db, 4);
        await softClose(db, org, FOURTH, THIRD);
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

    const committedStanding = async (org: Org) => {
      await db.query("BEGIN");

      try {
        return await standing(db, org, 3);
      } finally {
        await db.query("ROLLBACK");
      }
    };

    it.each<[string, [Action, string], [Action, string], string[]]>([
      [
        "a soft close before a reopening",
        ["soft_close", SECOND],
        ["reopen_to_open", FOURTH],
        ["soft_closed", "soft_closed", "soft_closed"],
      ],
      [
        "a reopening before a later soft close",
        ["reopen_to_open", FOURTH],
        ["soft_close", SECOND],
        ["open (out of date)", "soft_closed (out of date)", "open"],
      ],
      [
        "two soft closes of one period",
        ["soft_close", SECOND],
        ["soft_close", SECOND],
        ["soft_closed", "soft_closed", "soft_closed"],
      ],
      [
        "two reopenings",
        ["reopen_to_open", THIRD],
        ["reopen_to_open", FOURTH],
        ["soft_closed", "open (out of date)", "open"],
      ],
    ])("lets only the first through: %s", async (_, first, second, after) => {
      await twoSessions(async ({ org, s1, s2, pid }) => {
        await expect(
          send(s1, org, changing(org, ...first, 2)),
        ).resolves.toMatchObject(APPLIED);
        const waiting = send(s2, org, changing(org, ...second, 2));
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toEqual(STALE);
        await s2.query("COMMIT");
        await expect(committedStanding(org)).resolves.toEqual(after);
      });
    });

    it("answers the same request sent twice at once with one change", async () => {
      await twoSessions(async ({ org, s1, s2, pid }) => {
        const command = changing(org, "soft_close", SECOND, 2);
        await expect(send(s1, org, command)).resolves.toMatchObject(APPLIED);
        const waiting = send(s2, org, command);
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject({
          outcome: "exact_replay",
          revision: 3,
        });
        await s2.query("COMMIT");
      });
    });

    it("makes a close wait for a posting that asked, and a posting see a close that came first", async () => {
      await twoSessions(async ({ org, s1, s2, pid }) => {
        const asker = await pidOf(s1);
        await expect(
          mayTake(s1, org, SECOND, "ordinary"),
        ).resolves.toMatchObject({ status: "admitted" });
        const waiting = send(s2, org, changing(org, "soft_close", SECOND, 2));
        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await launch(s1, "COMMIT");
        await expect(waiting).resolves.toMatchObject(APPLIED);
        await s1.query("BEGIN");
        const asking = mayTake(s1, org, SECOND, "ordinary");
        await expect(blockedBy(db, asker)).resolves.toBe(true);
        await launch(s2, "COMMIT");
        await expect(asking).resolves.toMatchObject({
          status: "period_soft_closed",
        });
        await s1.query("COMMIT");
      });
    });

    it("lets a gift be posted while a period is closed", async () => {
      await twoSessions(async ({ org, s1, s2 }) => {
        await send(s1, org, changing(org, "soft_close", SECOND, 2));
        await s2.query("SET LOCAL lock_timeout = '2s'");
        const donor = await addDonor(s2, org.tenant);
        await expect(postGift(s2, org, donor, SECOND)).resolves.toBeUndefined();
        await s2.query("ROLLBACK");
        await s1.query("ROLLBACK");
      });
    });

    it("commits no change under another isolation level", async () => {
      await inTx(db, async () => {
        const org = await booksSince(db, 1);
        await role(db, null);
        await db.query("COMMIT");
        committed.tenants.push(org.tenant);
        committed.users.push(org.finance.user);
        await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        expect(
          (
            await callPeriods(
              db,
              org.finance,
              "change_accounting_period",
              changing(org, "soft_close", LAST, 0, {
                p_command_id: randomUUID(),
              }),
            )
          ).error,
        ).toMatchObject({ code: "25001" });
        await expect(mayTake(db, org, LAST, "ordinary")).resolves.toMatchObject(
          { code: "25001" },
        );
      });
    });
  });
});
