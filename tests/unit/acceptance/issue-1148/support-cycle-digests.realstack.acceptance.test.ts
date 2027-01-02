import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  chosenOn,
  flush,
  give,
  monthStart,
  startedOrg,
  supportAccount,
} from "./support-cycle-harness";
import type { Started } from "./support-cycle-harness";

interface Sums {
  readonly opening: number;
  readonly increase: number;
  readonly items: number;
}

const NOTHING: Sums = { opening: 0, increase: 0, items: 0 };

const digestOfLines = (lines: ReadonlyMap<string, Sums>) =>
  createHash("sha256")
    .update(
      [...lines]
        .toSorted(([one], [other]) => (one < other ? -1 : 1))
        .map(([account, { opening, increase, items }]) =>
          [account, opening, increase, 0, opening + increase, items, 0, 0].join(
            ":",
          ),
        )
        .join(","),
    )
    .digest("hex");

const withGift = (
  lines: ReadonlyMap<string, Sums>,
  account: string,
  amount: number,
) => {
  const { opening, increase, items } = lines.get(account) ?? NOTHING;

  return new Map(lines).set(account, {
    opening,
    increase: increase + amount,
    items: items + 1,
  });
};

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-1148 digests that don't tell which account a gift was for",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const ask = async (
      { finance, tenant, entity }: Started["org"],
      name: string,
      args: Parameters<typeof callFieldAccounts>[3],
    ) => {
      await flush(db);

      const { data, error } = await callFieldAccounts(db, finance, name, {
        p_tenant_id: tenant,
        p_legal_entity_id: entity,
        p_currency: "usd",
        ...args,
      });

      expect(error).toBeNull();

      return data;
    };

    const answersFor = async ({ org }: Started, closes: number) => {
      const answers = [
        await ask(org, "read_field_account_cycles", { p_before: null }),
      ];

      for (let number = 1; number <= closes; number += 1) {
        answers.push(
          await ask(org, "read_field_account_close", {
            p_number: number,
            p_after: null,
          }),
        );
      }

      return JSON.stringify(answers);
    };

    const closeAndAnswer = async ({ org, cycles }: Started) => {
      const { review, reviewedSha256 } = await cycles.review();

      const answer = JSON.stringify(
        await ask(org, "close_field_account_cycle", {
          p_number: review?.number ?? null,
          p_reviewed_sha256: reviewedSha256,
          p_command_id: randomUUID(),
          p_correlation_id: randomUUID(),
        }),
      );

      expect(answer).toContain("applied");

      return answer;
    };

    const occurrencesOf = async (tenant: string) => {
      await flush(db);
      await role(db, null);

      const { rows } = await db.query(
        "SELECT id FROM private.field_account_occurrences WHERE tenant_id = $1",
        [tenant],
      );

      return readRows(rows).map(({ id }) => readText(id));
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("gives no account away to somebody who tries a gift's amount on each of them", () =>
      inTx(db, async () => {
        const started = await startedOrg(db, monthStart(1));
        const { org, ana, water, cycles } = started;

        const carla = await supportAccount(db, org, "Carla", {
          first: false,
          openedOn: monthStart(1),
        });

        const accounts = [ana, water, carla];

        let lines: ReadonlyMap<string, Sums> = new Map(
          accounts.map(({ account }) => [account, NOTHING]),
        );

        const giveAndTry = async (
          { account, fund }: typeof ana,
          amount: number,
          day: string,
          closes: number,
        ) => {
          const known = lines;
          await give(db, org, fund, amount, day);
          const answers = await answersFor(started, closes);
          lines = withGift(known, account, amount);

          return accounts.filter((tried) =>
            answers.includes(
              digestOfLines(withGift(known, tried.account, amount)),
            ),
          );
        };

        for (const [who, amount] of [
          [carla, 700],
          [ana, 250],
          [carla, 50],
          [water, 99],
        ] as const) {
          await expect(
            giveAndTry(who, amount, monthStart(1), 0),
          ).resolves.toEqual([]);
        }

        const ready = await cycles.review();

        expect(ready).toMatchObject({
          state: "ready_for_close",
          reviewedSha256: expect.stringMatching(/^[0-9a-f]{64}$/u) as unknown,
          review: { audit: { linesSha256: null, itemsSha256: null } },
        });
        const closed = await closeAndAnswer(started);
        await expect(cycles.read()).resolves.toMatchObject({
          answer: {
            closed: [
              { review: { audit: { linesSha256: digestOfLines(lines) } } },
            ],
          },
        });

        lines = new Map(
          [...lines].map(([account, { increase }]) => [
            account,
            { ...NOTHING, opening: increase },
          ]),
        );

        for (const [who, amount] of [
          [carla, 300],
          [water, 20],
        ] as const) {
          await expect(
            giveAndTry(who, amount, monthStart(0), 1),
          ).resolves.toEqual([]);
        }

        await expect(cycles.review()).resolves.toMatchObject({
          state: "collecting",
          review: { audit: { linesSha256: null, itemsSha256: null } },
        });

        const answers = `${closed} ${await answersFor(started, 1)}`;
        const occurrences = await occurrencesOf(org.tenant);
        expect(occurrences).toHaveLength(6);
        expect(occurrences.filter((id) => answers.includes(id))).toEqual([]);
      }));

    it("puts a value that nobody is told into the digest of every close, also of an empty cycle", () =>
      inTx(db, async () => {
        const started = await startedOrg(db, monthStart(2));
        const { org, water } = started;
        await chosenOn(db, org, 1, "biweekly", monthStart(3));
        await give(db, org, water.fund, 700, monthStart(2));
        const first = await closeAndAnswer(started);
        const second = await closeAndAnswer(started);
        const answers = `${first} ${second} ${await answersFor(started, 2)}`;
        await role(db, null);

        const { rows } = await db.query(
          `SELECT c.content::jsonb ->> 'salt' AS salt, c.content::jsonb #>> '{review,items_sha256}' AS items,
                  (SELECT string_agg(to_jsonb(l)::text, ' ') FROM public.audit_logs AS l
                    WHERE l.tenant_id = c.tenant_id) AS audited
             FROM private.field_account_closes AS c WHERE c.tenant_id = $1 ORDER BY c.number`,
          [org.tenant],
        );

        const closes = readRows(rows);
        const audited = readText(readRow(rows[0]).audited);
        expect(audited).toContain("field_account_cycle_closed");
        expect(closes.map(({ items }) => items === null)).toEqual([
          false,
          true,
        ]);
        expect(new Set(closes.map(({ salt }) => salt)).size).toBe(2);

        for (const { salt } of closes) {
          expect(salt).toMatch(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
          );
          expect(answers).not.toContain(salt);
          expect(audited).not.toContain(salt);
        }
      }));
  },
);
