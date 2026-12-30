import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import { readText } from "../issue-2681/postgres-result";
import { inTx, role } from "../issue-2681/wp8a-rest2a-harness";
import {
  CLOSED,
  COVERAGE,
  ENTRIES,
  NONE,
  OCCURRENCES,
  ONE,
  POLICIES,
  addCoverage,
  addEntry,
  append,
  atCommit,
  catchingSettler,
  countsOf,
  firstLine,
  giftWithLines,
  onAccount,
  onControl,
  received,
  supportOrg,
} from "./occurrences-harness";
import type { Gift, Scope } from "./occurrences-harness";

async function insertHeader(db: Client, org: Scope, gift: Gift) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO ${OCCURRENCES}
       (id, tenant_id, legal_entity_id, currency, kind, posted_gift_id,
        occurred_on, recorded_at, assessment_policy_id)
     SELECT $1, tenant_id, legal_entity_id, 'usd', 'gift', $2, CURRENT_DATE, now(), id
       FROM ${POLICIES} WHERE tenant_id = $3 AND legal_entity_id = $4 AND version = 1`,
    [id, gift.id, org.tenant, org.entity],
  );

  return id;
}

export function registerIntegrityTests(db: Client) {
  it("refuses a wrong occurrence in the call itself, so that a caller that catches it keeps the gift", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const settle = await catchingSettler(db);
      const gift = await giftWithLines(db, org, [100]);
      const line = firstLine(gift);
      const good = received(org.x, gift, 100);

      for (const [wrong, said] of [
        [
          { ...good, entries: [onAccount(org.x, line, 100)] },
          "field_account_occurrence_unbalanced",
        ],
        [
          {
            ...good,
            entries: [onAccount(org.x, line, 100), onControl(line, -99)],
          },
          "field_account_occurrence_unbalanced",
        ],
        [{ ...good, coverage: [] }, "field_account_occurrence_uncovered"],
      ] as const) {
        await expect(settle(org, wrong)).resolves.toBe(said);
      }

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);

      const { rows } = await db.query(
        "SELECT id FROM public.posted_gifts WHERE id = $1",
        [gift.id],
      );

      expect(rows).toEqual([{ id: gift.id }]);
      await expect(settle(org, { ...good, coverage: [] })).resolves.toBe(
        "field_account_occurrence_uncovered",
      );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(settle(org, good)).resolves.toBe("stored");
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
    });
  });

  it.each([
    ["entry", addEntry],
    ["coverage", addCoverage],
  ] as const)(
    "refuses extra %s before and after an early balance check",
    async (_, add) => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100]);
        const id = await append(db, org, received(org.x, gift, 100));
        const written = { id, gift, account: org.x };

        await expect(add(db, org, written)).resolves.toMatchObject(CLOSED);
        await db.query("SET CONSTRAINTS ALL IMMEDIATE");
        await expect(add(db, org, written)).resolves.toMatchObject(CLOSED);
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
      });
    },
  );

  it.each(["entry", "coverage"] as const)(
    "refuses extra %s after a balance check within one statement",
    async (extra) => {
      await inTx(db, async () => {
        const org = await supportOrg(db);
        const gift = await giftWithLines(db, org, [100, 100]);
        await role(db, null);
        await db.query(`
            CREATE FUNCTION pg_temp.check_balance_now(id uuid) RETURNS uuid
            LANGUAGE plpgsql VOLATILE AS $$
            BEGIN
              SET CONSTRAINTS ALL IMMEDIATE;
              RETURN id;
            END;
            $$`);

        const result = await atCommit(db, async () => {
          const id = await insertHeader(db, org, gift);

          const values = [org.tenant, org.entity, id, gift.id, firstLine(gift)];

          await db.query(
            `INSERT INTO ${COVERAGE}
                 (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                  posted_gift_line_id, source_kind, source_id)
               VALUES ($1, $2, 'usd', $3, $4, $5, 'line', $5)`,
            values,
          );

          const checked = `WITH pair AS (
              INSERT INTO ${ENTRIES}
                (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                 posted_gift_line_id, side, field_account_id, amount_minor)
              VALUES ($1, $2, 'usd', $3, $4, $5, 'account', $6, 100),
                     ($1, $2, 'usd', $3, $4, $5, 'control', NULL, -100)
              RETURNING occurrence_id
            ), checked AS MATERIALIZED (
              SELECT pg_temp.check_balance_now(occurrence_id) AS id
                FROM pair GROUP BY occurrence_id
            )`;

          const late =
            extra === "entry"
              ? {
                  text: `${checked} INSERT INTO ${ENTRIES}
                      (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                       posted_gift_line_id, side, field_account_id, amount_minor)
                      SELECT $1, $2, 'usd', id, $4, $5, 'account', $6, 5 FROM checked`,
                  values: [...values, org.x],
                }
              : {
                  text: `${checked} INSERT INTO ${COVERAGE}
                      (tenant_id, legal_entity_id, currency, occurrence_id, posted_gift_id,
                       posted_gift_line_id, source_kind, source_id)
                      SELECT $1, $2, 'usd', id, $4, $7, 'line', $7 FROM checked`,
                  values: [...values, org.x, readText(gift.lines[1])],
                };

          await db.query(late);

          return id;
        });

        expect(result).toBe(
          extra === "entry"
            ? "field_account_occurrence_unbalanced"
            : "field_account_coverage_amount",
        );
        await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
      });
    },
  );

  it("refuses an incomplete direct insert at commit", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      await expect(
        atCommit(db, async () => {
          const id = await insertHeader(db, org, gift);
          await expect(countsOf(db, [org.tenant])).resolves.toEqual({
            ...NONE,
            occurrences: 1,
          });

          return id;
        }),
      ).resolves.toBe("field_account_occurrence_unbalanced");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
    });
  });

  it.each([
    "gift",
    "gift_reversal",
    "gift_reinstated",
    "gift_correction",
    "gift_moved",
  ])("keeps an occurrence of the kind %s", async (kind) => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      await expect(
        atCommit(db, () =>
          append(db, org, { ...received(org.x, gift, 100), kind }),
        ),
      ).resolves.toBe("committed");
    });
  });

  it("reads the balance of an account from an index", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      await db.query("SET LOCAL enable_seqscan = off");

      const plan = await db.query(
        `EXPLAIN SELECT sum(amount_minor) FROM ${ENTRIES}
            WHERE tenant_id = $1 AND field_account_id = $2`,
        [org.tenant, org.x],
      );

      expect(JSON.stringify(plan.rows)).toContain(
        "field_account_entries_field_account_idx",
      );
    });
  });
}
