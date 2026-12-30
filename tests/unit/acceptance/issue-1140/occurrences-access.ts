import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect, it } from "vitest";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  attempt,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  APPEND,
  CLOSED,
  MONEY_TABLES,
  NONE,
  ONE,
  POLICIES,
  addCoverage,
  addEntry,
  append,
  atCommit,
  both,
  countsOf,
  firstLine,
  giftWithLines,
  onAccount,
  onControl,
  openAccount,
  received,
  supportOrg,
} from "./occurrences-harness";
import type { Occurrence, Scope } from "./occurrences-harness";

export function registerAccessAndConcurrencyTests(db: Client) {
  it("keeps an account, a line and a gift of another legal entity or organization out", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const stranger = await supportOrg(db);
      const second = await addEntity(db, org.tenant);
      await db.query(
        "DELETE FROM authz.assignment_legal_entity_grants WHERE assignment_id = $1",
        [org.finance.assignment],
      );
      await grantAllEntities(db, org.finance);
      const sister = { ...org, entity: second };
      const elsewhere = await openAccount(db, sister, "Elsewhere");
      const gift = await giftWithLines(db, org, [100]);
      const sisterGift = await giftWithLines(db, sister, [100]);
      const foreignGift = await giftWithLines(db, stranger, [100]);
      const line = firstLine(gift);
      const another = await giftWithLines(db, org, [100]);

      const { rows } = await db.query(
        `WITH confirmed AS (
             INSERT INTO private.field_account_default_currencies
               (tenant_id, legal_entity_id, version, currency, effective_from,
                confirmed_by, confirmed_by_assignment_id, command_id)
             SELECT tenant_id, legal_entity_id, 2, 'eur', now(),
                    confirmed_by, confirmed_by_assignment_id, gen_random_uuid()
               FROM private.field_account_default_currencies WHERE legal_entity_id = $1)
           INSERT INTO private.field_accounts
             (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
           SELECT tenant_id, legal_entity_id, support_assignment_id, 'eur', 2
             FROM private.field_accounts WHERE id = $2 RETURNING id`,
        [org.entity, org.x],
      );

      const euros = readText(readRow(rows[0]).id);

      const tried: [Scope, Occurrence, string][] = [
        [
          org,
          received(elsewhere, gift, 1),
          "field_account_entries_field_account_fk",
        ],
        [
          org,
          received(stranger.x, gift, 1),
          "field_account_entries_field_account_fk",
        ],
        [
          org,
          received(randomUUID(), gift, 1),
          "field_account_entries_field_account_fk",
        ],
        [
          org,
          received(euros, gift, 1),
          "field_account_entries_field_account_fk",
        ],
        [
          org,
          {
            ...received(org.x, gift, 1),
            entries: [
              onAccount(org.x, firstLine(another), 1),
              onControl(line, -1),
            ],
          },
          "field_account_entries_line_fk",
        ],
        [
          org,
          received(org.x, sisterGift, 1),
          "field_account_occurrences_gift_fk",
        ],
        [
          org,
          received(org.x, foreignGift, 1),
          "field_account_occurrences_gift_fk",
        ],
        [
          sister,
          received(elsewhere, gift, 1),
          "field_account_occurrences_gift_fk",
        ],
        [
          stranger,
          received(stranger.x, gift, 1),
          "field_account_occurrences_gift_fk",
        ],
        [
          org,
          {
            ...received(org.x, gift, 1),
            entries: [
              onAccount(org.x, firstLine(foreignGift), 1),
              onControl(line, -1),
            ],
          },
          "field_account_entries_line_fk",
        ],
      ];

      for (const [scope, occurrence, said] of tried) {
        await expect(
          atCommit(db, () => append(db, scope, occurrence)),
        ).resolves.toBe(said);
      }

      await expect(
        countsOf(db, [org.tenant, stranger.tenant]),
      ).resolves.toEqual(NONE);
    });
  });

  it("lets no role but the owner append, and none read or write the tables", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);

      for (const denied of [
        "anon",
        "authenticated",
        "service_role",
        "tenant_guard",
      ]) {
        await role(db, denied);
        expect(
          (
            await attempt(
              db,
              "SELECT private.check_field_account_occurrence($1, $1)",
              [org.tenant],
            )
          ).code,
          denied,
        ).toBe("42501");

        for (const table of MONEY_TABLES) {
          for (const sql of [
            `SELECT * FROM ${table}`,
            `INSERT INTO ${table} DEFAULT VALUES`,
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table}`,
          ]) {
            await role(db, denied);
            expect((await attempt(db, sql)).code, `${denied}: ${sql}`).toBe(
              "42501",
            );
          }
        }

        await role(db, denied);
        expect(
          (
            await attempt(db, APPEND, [
              org.tenant,
              org.entity,
              "usd",
              "gift",
              randomUUID(),
              "2026-03-04",
              "[]",
              "[]",
            ])
          ).code,
          denied,
        ).toBe("42501");
        expect(
          (
            await attempt(
              db,
              "SELECT private.field_accounts_started_at($1, $2, 'usd')",
              [org.tenant, org.entity],
            )
          ).code,
          denied,
        ).toBe("42501");
      }

      for (const denied of ["anon", "authenticated", "service_role"]) {
        await role(db, denied);
        expect(
          (await attempt(db, `SELECT * FROM ${POLICIES}`)).code,
          denied,
        ).toBe("42501");
      }
    });
  });

  it("never changes or removes a row, and checks the balance in a replica session too", async () => {
    await inTx(db, async () => {
      const org = await supportOrg(db);
      const gift = await giftWithLines(db, org, [100]);
      const later = await giftWithLines(db, org, [100]);
      await expect(
        atCommit(db, () => append(db, org, received(org.x, gift, 100))),
      ).resolves.toBe("committed");

      for (const mode of ["origin", "replica"]) {
        await db.query(`SET LOCAL session_replication_role = ${mode}`);

        for (const table of [...MONEY_TABLES, POLICIES]) {
          for (const sql of [
            `UPDATE ${table} SET tenant_id = tenant_id`,
            `DELETE FROM ${table}`,
            `TRUNCATE ${table} CASCADE`,
          ]) {
            await expect(
              attempt(db, sql),
              `${mode}: ${sql}`,
            ).resolves.toMatchObject({
              ok: false,
              message: "posted_fact_immutable",
            });
          }
        }

        await expect(
          atCommit(db, () =>
            append(db, org, {
              ...received(org.x, later, 100),
              entries: [onAccount(org.x, firstLine(later), 100)],
            }),
          ),
          mode,
        ).resolves.toBe("field_account_occurrence_unbalanced");
      }

      await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);
    });
  });

  it("lets one of two writers of the same fact through, and closes an occurrence with its transaction", async () => {
    await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
      await db.query("BEGIN");
      const account = await openAccount(db, org, "Ana and Bo, Tirana");
      const gift = await giftWithLines(db, org, [100]);
      await db.query("COMMIT");
      const id = await append(s1, org, received(account, gift, 100));

      const appended = async () => {
        try {
          return await append(s2, org, received(account, gift, 100));
        } catch (error) {
          return readRow(error).constraint;
        }
      };

      const waiting = appended();

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
      await expect(waiting).resolves.toBe("field_account_coverage_once_key");
      await s2.query("ROLLBACK");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(ONE);

      await inTx(db, async () => {
        for (const mode of ["origin", "replica"]) {
          await db.query(`SET LOCAL session_replication_role = ${mode}`);

          for (const add of [addEntry, addCoverage]) {
            await expect(
              add(db, org, { id, gift, account }),
              mode,
            ).resolves.toMatchObject(CLOSED);
          }
        }
      });
    });
  });

  it("closes an occurrence to a transaction that began before it", async () => {
    await withTwoSessions(db, async ({ org, s1 }) => {
      await s1.query("SELECT pg_current_xact_id()");
      await db.query("BEGIN");
      const account = await openAccount(db, org, "Ana and Bo, Tirana");
      const gift = await giftWithLines(db, org, [100]);
      const id = await append(db, org, received(account, gift, 100));
      await db.query("COMMIT");

      for (const add of [addEntry, addCoverage]) {
        await expect(
          add(s1, org, { id, gift, account }),
        ).resolves.toMatchObject(CLOSED);
      }

      await s1.query("ROLLBACK");
    });
  });

  it("takes the facts in one order, so that two writers wait and never lock each other out", async () => {
    await withTwoSessions(db, async ({ org, s1, s2, pid }) => {
      await db.query("BEGIN");
      const account = await openAccount(db, org, "Ana and Bo, Tirana");
      const posted = await giftWithLines(db, org, [100, 100]);
      await db.query("COMMIT");
      const [a = "", b = ""] = posted.lines.toSorted();

      const one = (line: string) =>
        received(account, { id: posted.id, lines: [line] }, 100);

      const half = { account, amount: 100 };
      await append(s1, org, one(a));

      const waiting = append(
        s2,
        org,
        both(half, half, { id: posted.id, lines: [b, a] }),
      );

      await expect(blockedBy(db, pid)).resolves.toBe(true);
      await inTx(db, async () => {
        await db.query("SET LOCAL lock_timeout = '2s'");
        await expect(append(db, org, one(b))).resolves.toEqual(
          expect.any(String),
        );
      });
      await s1.query("ROLLBACK");
      await waiting;
      await s2.query("ROLLBACK");
      await expect(countsOf(db, [org.tenant])).resolves.toEqual(NONE);
    });
  });
}
