import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyOfDatabase,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { release, settle } from "../issue-1041/accounting-release-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  giftOn,
  refundReview,
  refunded,
  releasingRefunds,
} from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { ENTRIES } from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  FUNCTIONS,
  bookedOn,
  callOfOn,
  callsFor,
  digestOf,
  digestsIn,
  heldForOn,
  rowsOfOn,
  tablesOfOn,
  whoFitsOn,
} from "./missionary-gifts-digests-harness";
import type { Booked, Call, Held } from "./missionary-gifts-digests-harness";
import { released } from "./posted-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: no digest tells which worker a refund was for",
  () => {
    let copy: Awaited<ReturnType<typeof copyOfDatabase>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyOfDatabase();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    const rowsOf = (sql: string, args: unknown[] = []) =>
      rowsOfOn(db, sql, args);

    const booked = (
      give?: (
        org: Books,
        lines: { amount: number; missionary: string }[],
      ) => Promise<string>,
    ) => bookedOn(db, give);

    const callOf = (who: Staff, call: Call) => callOfOn(db, who, call);

    const heldFor = (world: Booked) => heldForOn(db, world);

    const whoFits = (
      world: Booked,
      held: Held,
      digest: string,
      known: string,
    ) => whoFitsOn(db, world, held, digest, known);

    const tablesOf = (who: Staff) => tablesOfOn(db, who);

    it.each(["finance", "admin"] as const)(
      "gives a person of %s no digest of a refund that fits one missionary better than another",
      (kind) =>
        inTx(db, async () => {
          const given: Gift[] = [];

          const world = await booked(async (books, lines) => {
            const gift = await giftOn(
              db,
              books,
              `${month(-1).slice(0, 8)}10`,
              lines,
            );

            given.push(gift);

            return gift.gift;
          });

          const { org, quiet } = world;
          const [posted] = given;

          if (!posted) {
            throw new Error("Expected the gift to be posted");
          }

          const who = org[kind];
          await confirmCorrections(db, org, FIRST_OPEN);
          await released(db, org);
          await refunded(db, org, posted, 3000, `${month(-1).slice(0, 8)}28`);

          const answers = [
            JSON.stringify(await refundReview(db, org, {}, who)),
          ];

          const asked = releasingRefunds(org, await refundReview(db, org));
          const made = await release(db, org, asked, who);
          expect(made).toMatchObject({ outcome: "applied" });
          answers.push(
            JSON.stringify(made),
            JSON.stringify(await release(db, org, asked, who)),
          );
          await settle(db);

          const texts = await rowsOf(
            `SELECT e.id, e.content, i.intent_content
               FROM ${ENTRIES} AS e
               JOIN ${INTENTS} AS i ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
              WHERE e.tenant_id = $1 AND i.source_event = 'refund'`,
            [org.tenant],
          );

          expect(texts).toHaveLength(1);

          const calls = callsFor(
            world,
            await rowsOf(FUNCTIONS),
            readText(readRow(made).release_id),
            readText(texts[0]?.id),
          );

          for (const call of calls) {
            answers.push(JSON.stringify(await callOf(who, call)));
          }

          const shown = await rowsOf(
            "SELECT id, posted_gift_id FROM public.posted_gift_lines WHERE tenant_id = $1",
            [org.tenant],
          );

          const known = [
            ...answers,
            await tablesOf(who),
            JSON.stringify(shown),
            JSON.stringify(calls),
          ].join("\n");

          const held = await heldFor(world);
          const found: string[][] = [];

          for (const digest of digestsIn(known)) {
            const fits = await whoFits(world, held, digest, known);

            if (fits.length > 0) {
              found.push(fits);
            }
          }

          expect(found).toStrictEqual([]);

          const content = readText(texts[0]?.content);
          const intent = readText(texts[0]?.intent_content);
          expect(known).toContain(digestOf(content));

          const everything = `${known}${content}${intent}${JSON.stringify(await rowsOf(`SELECT intent_content FROM ${INTENTS} WHERE tenant_id = $1`, [org.tenant]))}`;

          await expect(
            whoFits(world, held, digestOf(content), everything),
          ).resolves.toStrictEqual([quiet]);
        }),
      180_000,
    );
  },
);
