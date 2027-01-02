import { createHash, randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyOfDatabase } from "../issue-1041/accounting-effects-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { line, posted } from "./accounting-entries-harness";
import {
  CHANGES,
  CLOSES,
  act,
  month,
  periodAt,
  revisionOf,
  softClose,
  tenantAdmin,
} from "./accounting-periods-harness";
import { linesOf, reportOf } from "./accounting-reports-harness";
import { auditsOf, bookkeeping } from "./chart-of-accounts-harness";
import {
  CONFIRMED,
  NO_CARDS,
  askForTwo,
  callClose,
  closed,
  closedForGood,
  closing,
  fillSlots,
  notClear,
  readClose,
  recordsOf,
  sendClose,
  settleClose,
  slotsNotBuilt,
  tryToClose,
  unfinished,
  unprovenIn,
  viewOf,
} from "./hard-close-harness";
import { rowsIn, workerFund } from "./openings-harness";
import { faultsIn } from "./restore-check-harness";
import {
  entryWith,
  mayOnlyLook,
  restrictionBooks,
} from "./restrictions-harness";
import type { Restricted } from "./restrictions-harness";

const SIXTH = month(-6);

const FIFTH = month(-5);

const FOURTH = month(-4);

const THIRD = month(-3);

const SECOND = month(-2);

const APPLIED = { outcome: "applied" };

const refusedBy = (reason: string) => ({ outcome: "refused", reason });

const PREPARATION = 2;

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-3702: a month closes for good", () => {
  let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
  let db: Client;

  beforeAll(async () => {
    copy = await copyOfDatabase();
    db = new Client({ connectionString: copy.url });
    await db.connect();
    await fillSlots(db);
  }, 300_000);

  afterAll(async () => {
    await db.end();
    await copy.drop();
  }, 60_000);

  const withBooks = (
    run: (books: Restricted) => Promise<void>,
    monthsAgo = 3,
  ) =>
    inTx(db, async () => {
      await run(
        await restrictionBooks(
          db,
          { earlier_expense: "can_release" },
          monthsAgo,
        ),
      );
    });

  const income = (books: Restricted, cents: number, date = THIRD) =>
    posted(
      db,
      books.org,
      entryWith(books, {
        entry_date: date,
        reason: "Interest of the bank.",
        lines: [
          line(books.bank, books.relief, "debit", cents),
          line(books.income, books.relief, "credit", cents, {
            donor_restriction: "without_donor_restrictions",
          }),
        ],
      }),
    );

  const statesOf = async ({ org }: Restricted, ...starts: string[]) => {
    const found = [];

    for (const start of starts) {
      const { state, out_of_date: late } = await periodAt(db, org, start);
      found.push(late === true ? `${readText(state)} out of date` : state);
    }

    return found;
  };

  it("has an answer for every reason, and none that says not built", async () => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT r.code, r.area, to_regprocedure('private.' || r.area || '(uuid, uuid, bigint, date)') IS NOT NULL AS there
         FROM private.accounting_close_reasons() AS r ORDER BY r.place`,
    );

    const reasons = readRows(rows);
    expect(reasons).toHaveLength(21);
    expect(
      reasons.filter(({ area, there }) => area !== null && there !== true),
    ).toStrictEqual([]);
    expect(
      reasons.filter(({ area }) => area === null).map(({ code }) => code),
    ).toStrictEqual(["card_debt", "attestation"]);

    await expect(slotsNotBuilt(db)).resolves.toStrictEqual([]);
  });

  it("looks at everything in one moment: no part of the view may look again later", async () => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT p.proname AS name FROM pg_proc AS p
        WHERE p.pronamespace = 'private'::regnamespace
          AND p.provolatile = 'v'
          AND (p.proname IN ('accounting_close_view', 'accounting_close_findings',
                             'accounting_close_chain', 'accounting_close_content')
               OR p.proname IN (SELECT r.area FROM private.accounting_close_reasons() AS r))`,
    );

    expect(rows).toStrictEqual([]);
  });

  it("keeps the names of Funds, but never of one that serves one missionary", () =>
    withBooks(async ({ org, relief }) => {
      const worker = await workerFund(db, org);
      await closedForGood(db, org, THIRD);
      const [record] = await recordsOf(db, org);
      const funds = rowsIn(record?.content.funds);
      expect(funds.find(({ fund_id: id }) => id === worker)).toStrictEqual({
        fund_id: worker,
        one_worker: true,
        name: null,
        code: null,
        kind: "missionary",
        restriction_class: "unrestricted",
        is_active: true,
      });
      await role(db, null);

      const { rows } = await db.query(
        "SELECT false AS one_worker, name, fund_code AS code FROM public.funds WHERE id = $1 AND fund_code IS NOT NULL",
        [relief],
      );

      expect(funds.find(({ fund_id: id }) => id === relief)).toMatchObject(
        readRow(rows[0]),
      );
      expect(JSON.stringify(record)).not.toContain("Worker of the north");
    }));

  it("closes a month, keeps what the person saw, and says so in the audit log", () =>
    withBooks(async (books) => {
      const { org } = books;
      await income(books, 12_345);
      await softClose(db, org, THIRD);
      const seen = await viewOf(db, org, THIRD);
      const answer = await closed(db, org, THIRD);
      expect(answer).toMatchObject({
        ...APPLIED,
        period_start: THIRD,
        revision: await revisionOf(db, org),
      });
      await expect(statesOf(books, THIRD)).resolves.toStrictEqual([
        "hard_closed",
      ]);
      const [record] = await recordsOf(db, org);
      expect(record).toMatchObject({
        period_start: THIRD,
        sequence: answer.revision,
        content: { ...seen, cards: { accounts: [], text: NO_CARDS } },
      });
      expect(
        rowsIn(record?.content.funds).some(({ name }) => name === null),
      ).toBe(false);
      await expect(
        auditsOf(db, org.tenant, "accounting_period_hard_closed"),
      ).resolves.toHaveLength(1);
      await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);
    }));

  it("tells an open report and its lines about every close and reopening", () =>
    withBooks(async (books) => {
      const { org } = books;
      await income(books, 100);

      const told = async () => {
        const report = await reportOf(db, org);

        const page = await linesOf(db, org, report, {
          accountId: books.bank.id,
        });

        return [report.periodRevision, page.periodRevision];
      };

      const now = async () => {
        const revision = await revisionOf(db, org);

        return [revision, revision];
      };

      const before = await told();
      expect(before).toStrictEqual(await now());
      await closedForGood(db, org, THIRD);
      const after = await told();
      expect(after).toStrictEqual(await now());
      expect(after).not.toStrictEqual(before);
      await act(db, org, "reopen_to_soft_closed", THIRD);
      const reopened = await told();
      expect(reopened).toStrictEqual(await now());
      expect(reopened).not.toStrictEqual(after);
    }));

  it("refuses an entry into a closed month until a person reopens it", () =>
    withBooks(async (books) => {
      const { org } = books;
      await closedForGood(db, org, THIRD);
      await expect(income(books, 100)).rejects.toThrow("period");
      await act(db, org, "reopen_to_open", THIRD, await tenantAdmin(db, org));
      await income(books, 100);
      await softClose(db, org, THIRD);
      await closed(db, org, THIRD);
    }));

  it("closes only what the person saw: an entry, a revision or a digest of before is out of date", () =>
    withBooks(async (books) => {
      const { org } = books;
      await income(books, 100);
      await softClose(db, org, THIRD);
      const args = await closing(db, org, THIRD);
      await expect(
        sendClose(db, org, { ...args, p_view_sha256: "0".repeat(64) }),
      ).resolves.toStrictEqual({ outcome: "stale" });
      await expect(
        sendClose(db, org, { ...args, p_expected_revision: 0 }),
      ).resolves.toStrictEqual({ outcome: "stale" });
      await act(db, org, "reopen_to_soft_closed", THIRD);
      await softClose(db, org, SECOND);
      await expect(sendClose(db, org, args)).resolves.toStrictEqual({
        outcome: "stale",
      });
      await closed(db, org, THIRD);
    }));

  it("answers a repeated command once, and another use of its number as a conflict", () =>
    withBooks(async ({ org }) => {
      await softClose(db, org, THIRD);
      const args = await closing(db, org, THIRD);
      const first = readRow(await sendClose(db, org, args));
      expect(first).toMatchObject(APPLIED);
      await expect(sendClose(db, org, args)).resolves.toStrictEqual({
        ...first,
        outcome: "exact_replay",
      });

      for (const extra of [
        {
          p_attestation: {
            confirmed: CONFIRMED,
            cards: [],
            cards_text: "I checked different accounts.",
          },
        },
        { p_attestation: { confirmed: [], cards: [], cards_text: NO_CARDS } },
        {
          p_attestation: {
            confirmed: CONFIRMED.slice(1),
            cards: [],
            cards_text: NO_CARDS,
          },
        },
        { p_reason: "Something else." },
        { p_period_start: SECOND },
        { p_view_sha256: "1".repeat(64) },
        { p_expected_revision: 7 },
        {
          p_attestation: {
            confirmed: CONFIRMED,
            cards: [randomUUID()],
            cards_text: NO_CARDS,
          },
        },
      ]) {
        await expect(
          sendClose(db, org, { ...args, ...extra }),
        ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
      }

      await expect(
        sendClose(db, org, args, await tenantAdmin(db, org)),
      ).resolves.toStrictEqual({ outcome: "semantic_conflict" });
      await expect(recordsOf(db, org)).resolves.toHaveLength(1);
    }));

  it("asks for each box and for a reason", () =>
    withBooks(async ({ org }) => {
      await softClose(db, org, THIRD);

      for (const left of CONFIRMED) {
        await expect(
          tryToClose(db, org, THIRD, {
            p_attestation: {
              confirmed: CONFIRMED.filter((code) => code !== left),
              cards: [],
              cards_text: NO_CARDS,
            },
          }),
        ).resolves.toStrictEqual(refusedBy("attestation_missing"));
      }

      for (const [reason, why] of [
        [" ", "reason_missing"],
        ["x".repeat(501), "reason_too_long"],
      ] as const) {
        await expect(
          tryToClose(db, org, THIRD, { p_reason: reason }),
        ).resolves.toStrictEqual(refusedBy(why));
      }

      for (const attestation of [
        null,
        {},
        [],
        { confirmed: "all", cards: [], cards_text: "" },
        { confirmed: CONFIRMED, cards: ["x"], cards_text: "" },
        { confirmed: CONFIRMED, cards: [null], cards_text: "" },
      ]) {
        await expect(
          tryToClose(db, org, THIRD, { p_attestation: attestation }),
        ).resolves.toStrictEqual({ error: "22023" });
      }
    }));

  it("lets one person do both unless the organization asks for two", () =>
    withBooks(async (books) => {
      const { org } = books;
      const other = await tenantAdmin(db, org);
      await income(books, 50_000);
      await softClose(db, org, THIRD);
      await db.query("SAVEPOINT ready");
      const debits = Number((await viewOf(db, org, THIRD)).debits);
      const two = refusedBy("close_needs_second_person");

      for (const [mode, above, answer] of [
        ["one_approver", null, APPLIED],
        ["one_approver", debits, APPLIED],
        ["one_approver", debits - 1, two],
        ["separation_of_duties", null, two],
      ] as const) {
        await askForTwo(db, org.tenant, mode, above);
        await expect(readClose(db, org, THIRD)).resolves.toMatchObject({
          prepared_by_you: true,
          second_person_asked: answer === two,
        });
        await expect(tryToClose(db, org, THIRD)).resolves.toMatchObject(answer);
        await db.query("ROLLBACK TO SAVEPOINT ready");
        await db.query("SAVEPOINT ready");
      }

      await askForTwo(db, org.tenant, "separation_of_duties");
      await expect(readClose(db, org, THIRD, other)).resolves.toMatchObject({
        prepared_by_you: false,
      });
      await expect(
        tryToClose(db, org, THIRD, {}, other),
      ).resolves.toMatchObject(APPLIED);
      await act(db, org, "reopen_to_soft_closed", THIRD);
      await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(two);
    }));

  it("closes three months again in order after the first of them was reopened", () =>
    withBooks(async (books) => {
      const { org } = books;
      const months = [FIFTH, FOURTH, THIRD];
      await closedForGood(db, org, SIXTH, ...months);
      await act(db, org, "reopen_to_soft_closed", FIFTH);
      await expect(statesOf(books, SIXTH, ...months)).resolves.toStrictEqual([
        "hard_closed",
        "soft_closed out of date",
        "hard_closed out of date",
        "hard_closed out of date",
      ]);
      await expect(tryToClose(db, org, THIRD)).resolves.toStrictEqual(
        unfinished("earlier_periods"),
      );

      for (const start of months) {
        await closed(db, org, start);
      }

      await expect(statesOf(books, SIXTH, ...months)).resolves.toStrictEqual(
        Array.from({ length: 4 }, () => "hard_closed"),
      );
      await expect(unprovenIn(db, org)).resolves.toStrictEqual([]);
      await expect(recordsOf(db, org)).resolves.toHaveLength(7);
    }, 6));

  it("closes a month that was soft closed twice", () =>
    withBooks(async (books) => {
      const { org } = books;
      await softClose(db, org, THIRD);
      await act(db, org, "reopen_to_open", THIRD);
      await softClose(db, org, THIRD);
      await closed(db, org, THIRD);
      await expect(statesOf(books, THIRD)).resolves.toStrictEqual([
        "hard_closed",
      ]);
    }));

  it("proves the entries of every closed month, one chained to the next", () =>
    withBooks(async (books) => {
      const { org } = books;
      const entry = await income(books, 7000);
      await income(books, 7000, SECOND);
      await closedForGood(db, org, THIRD, SECOND);
      const before = await faultsIn(db, org, PREPARATION);
      expect(
        before.filter(({ fault }) => fault === "period_change_differs"),
      ).toStrictEqual([]);
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query("SET CONSTRAINTS ALL DEFERRED");

      const changes = {
        "an entry of the month": [
          `UPDATE private.accounting_entries
              SET content = content || ' ',
                  content_sha256 = encode(sha256(convert_to(content || ' ', 'UTF8')), 'hex')
            WHERE id = $1`,
          [entry],
          [THIRD],
        ],
        "the text of the record": [
          `UPDATE ${CLOSES} SET content = replace(content, 'pay run', 'pay  run')
            WHERE tenant_id = $1 AND period_start = '${SECOND}'`,
          [org.tenant],
          [SECOND],
        ],
        "the number of entries": [
          `UPDATE ${CLOSES} SET entry_count = entry_count + 1
            WHERE tenant_id = $1 AND period_start = '${SECOND}'`,
          [org.tenant],
          [SECOND],
        ],
        "a missing record": [
          `DELETE FROM ${CLOSES} WHERE tenant_id = $1 AND period_start = '${SECOND}'`,
          [org.tenant],
          [SECOND],
        ],
      } as const;

      for (const [name, [sql, args, unproven]] of Object.entries(changes)) {
        await db.query("SAVEPOINT whole");
        await role(db, null);
        await db.query(
          "ALTER TABLE private.accounting_entries DISABLE TRIGGER ALL",
        );
        await db.query(`ALTER TABLE ${CLOSES} DISABLE TRIGGER ALL`);
        await db.query(
          `ALTER TABLE ${CLOSES} DROP CONSTRAINT accounting_closes_digest_check`,
        );
        const { rowCount } = await db.query(sql, [...args]);
        expect({ name, rowCount }).toStrictEqual({ name, rowCount: 1 });
        expect({ name, months: await unprovenIn(db, org) }).toStrictEqual({
          name,
          months: unproven,
        });

        const faults = (await faultsIn(db, org, PREPARATION)).filter(
          ({ fault, period_start: start }) =>
            fault === "period_change_differs" &&
            unproven.some((one) => one === start),
        );

        expect({ name, faults: faults.length }).toStrictEqual({
          name,
          faults: unproven.length,
        });
        await db.query("ROLLBACK TO SAVEPOINT whole");
      }
    }));

  it("chains every close to the one before it, and the first to the approved opening", () =>
    withBooks(async (books) => {
      const { org } = books;
      await income(books, 7000);
      await closedForGood(db, org, THIRD, SECOND);
      const [third, second] = await recordsOf(db, org);
      await role(db, null);

      const { rows } = await db.query(
        `SELECT content_sha256 AS digest FROM private.accounting_native_preparations
          WHERE tenant_id = $1 AND legal_entity_id = $2 AND preparation = $3`,
        [org.tenant, org.entity, PREPARATION],
      );

      const opening = readText(readRow(rows[0]).digest);
      expect(third?.chain_sha256).toBe(
        sha256(`${opening} ${third?.entries_sha256}`),
      );
      expect(second?.chain_sha256).toBe(
        sha256(`${third?.chain_sha256} ${second?.entries_sha256}`),
      );
    }));

  it("commits no close without its record and no record without its close", () =>
    withBooks(async ({ org }) => {
      await softClose(db, org, THIRD);
      await closed(db, org, THIRD);
      await role(db, null);
      await db.query("SAVEPOINT whole");

      const again = `INSERT INTO ${CHANGES}
        SELECT (jsonb_populate_record(c, jsonb_build_object(
                 'sequence', c.sequence + 1, 'from_state', 'hard_closed',
                 'command_id', gen_random_uuid()))).*
          FROM ${CHANGES} AS c WHERE c.tenant_id = $1 ORDER BY c.sequence DESC LIMIT 1`;

      await db.query(again, [org.tenant]);
      await expect(settleClose(db)).rejects.toThrow(
        "accounting_close_not_recorded",
      );
      await db.query("ROLLBACK TO SAVEPOINT whole");
      await db.query(again, [org.tenant]);
      await db.query(
        `INSERT INTO ${CLOSES}
         SELECT (jsonb_populate_record(r, jsonb_build_object('sequence', r.sequence + 1))).*
           FROM ${CLOSES} AS r WHERE r.tenant_id = $1`,
        [org.tenant],
      );
      await expect(settleClose(db)).rejects.toThrow(
        "accounting_close_not_proven",
      );
      await db.query("ROLLBACK TO SAVEPOINT whole");

      for (const sql of [
        `UPDATE ${CLOSES} SET entry_count = 0`,
        `DELETE FROM ${CLOSES}`,
        `TRUNCATE ${CLOSES}`,
      ]) {
        await expect(attempt(db, sql, [])).resolves.toMatchObject({
          ok: false,
          message: "posted_fact_immutable",
        });
      }
    }));

  it("answers only a person with the right, and only for their own organization", () =>
    withBooks(async ({ org }) => {
      await softClose(db, org, THIRD);
      const args = await closing(db, org, THIRD);
      const neighbour = await bookkeeping(db);

      for (const ids of [
        { p_tenant_id: neighbour.tenant },
        { p_legal_entity_id: neighbour.entity },
      ]) {
        const both: JsonObject = { ...args, ...ids };
        const closeAnswer = readRow(await sendClose(db, org, both));
        expect(closeAnswer.outcome).not.toBe("applied");

        const { data } = await callClose(
          db,
          org.finance,
          "read_accounting_close",
          {
            p_tenant_id: both.p_tenant_id ?? null,
            p_legal_entity_id: both.p_legal_entity_id ?? null,
            p_period_start: THIRD,
          },
        );

        expect(data === null || !("view" in readRow(data))).toBe(true);
      }

      await expect(notClear(db, org, THIRD)).resolves.toStrictEqual([]);
      await mayOnlyLook(db);
      await expect(readClose(db, org, THIRD)).resolves.toMatchObject({
        outcome: "found",
      });
      await expect(sendClose(db, org, args)).resolves.toStrictEqual({
        error: "42501",
      });
    }));
});
