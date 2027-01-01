import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyOfDatabase,
} from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  EVIDENCE,
  RELEASES,
  giftIn,
  release,
  releasing,
  reviewOf,
  settle,
} from "../issue-1041/accounting-release-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import {
  ENTRIES,
  entryBooks,
  plant,
  plantedSpending,
} from "./accounting-entries-harness";
import { month } from "./accounting-periods-harness";
import {
  FUNCTIONS,
  REACHES_A_BOOKED_GIFT,
  TOUCHES_ANOTHER_DIGEST,
  answerHadItBeenOn,
  bookedOn,
  callOfOn,
  callsFor,
  digestOf,
  digestsIn,
  heldForOn,
  missionariesOfOn,
  rowsOfOn,
  tablesOfOn,
  told,
  unknownIn,
  whoFitsOn,
} from "./missionary-gifts-digests-harness";
import type { Booked, Call, Held } from "./missionary-gifts-digests-harness";
import { decided } from "./missionary-gifts-harness";
import { released } from "./posted-gifts-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3702: no digest tells which worker a gift was for",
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

    const missionariesOf = (world: Booked) => missionariesOfOn(db, world);

    const heldFor = (world: Booked) => heldForOn(db, world);

    const whoFits = (
      world: Booked,
      held: Held,
      digest: string,
      known: string,
    ) => whoFitsOn(db, world, held, digest, known);

    const answerHadItBeen = (
      world: Booked,
      who: Staff,
      call: Call,
      missionary: string,
    ) => answerHadItBeenOn(db, world, who, call, missionary);

    const tablesOf = (who: Staff) => tablesOfOn(db, who);

    it("knows every function a signed-in person may call that reaches a booked gift or touches a digest", async () => {
      const functions = await rowsOf(FUNCTIONS);

      const named = (rows: typeof functions) =>
        [...new Set(rows.map(({ name }) => readText(name)))].toSorted();

      expect(
        named(functions.filter(({ books }) => books === true)),
      ).toStrictEqual(REACHES_A_BOOKED_GIFT);
      expect(
        named(
          functions.filter(
            ({ books, digest }) => digest === true && books !== true,
          ),
        ).filter((name) => !TOUCHES_ANOTHER_DIGEST.has(name)),
        "a new function digests something: read of what, then name it in TOUCHES_ANOTHER_DIGEST",
      ).toStrictEqual([]);
    });

    it.each(["finance", "admin"] as const)(
      "gives a person of %s no digest that fits one missionary better than another",
      (kind) =>
        inTx(db, async () => {
          const world = await booked();
          const { org, quiet, gift } = world;
          const who = org[kind];
          const functions = await rowsOf(FUNCTIONS);

          const answers = [
            JSON.stringify(await reviewOf(db, org, null, null, who)),
          ];

          const asked = releasing(org, await reviewOf(db, org), {
            p_posted_gift_ids: [gift],
          });

          const made = await release(db, org, asked, who);
          expect(made).toMatchObject({ outcome: "applied" });
          answers.push(
            JSON.stringify(made),
            JSON.stringify(await release(db, org, asked, who)),
          );
          await settle(db);

          const [entry] = await rowsOf(
            `SELECT id, content FROM ${ENTRIES} WHERE tenant_id = $1`,
            [org.tenant],
          );

          const [stored] = await rowsOf(
            `SELECT r.review_sha256, i.intent_content, a.content AS evidence, a.content_sha256 AS evidence_sha256
               FROM ${RELEASES} AS r
               JOIN ${INTENTS} AS i ON i.tenant_id = r.tenant_id
               JOIN ${EVIDENCE} AS a ON a.tenant_id = r.tenant_id
              WHERE r.tenant_id = $1`,
            [org.tenant],
          );

          const calls = callsFor(
            world,
            functions,
            readText(readRow(made).release_id),
            readText(entry?.id),
          );

          const called = new Set(calls.map(({ name }) => name));

          expect(
            REACHES_A_BOOKED_GIFT.filter((name) => !called.has(name)),
          ).toStrictEqual([]);

          const given: { call: Call; digests: Set<string> }[] = [];

          for (const call of calls) {
            const answer = await callOf(who, call);
            const text = JSON.stringify(answer);
            expect(text, call.name).toContain(call.expected);
            answers.push(text);
            given.push({ call, digests: digestsIn(text) });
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
          const ids = await missionariesOf(world);
          const found: [string, string[]][] = [];

          for (const digest of digestsIn(known)) {
            const fits = await whoFits(world, held, digest, known);

            if (fits.length > 0) {
              found.push([digest, fits]);
            }
          }

          for (const { call, digests } of given) {
            const madeNow = [...digests].filter(
              (digest) => !held.given.has(digest) && !held.written.has(digest),
            );

            if (madeNow.length > 0) {
              const each = new Map<string, Set<string>>();

              for (const id of ids) {
                each.set(id, await answerHadItBeen(world, who, call, id));
              }

              for (const digest of madeNow) {
                const fits = told(
                  ids.filter((id) => each.get(id)?.has(digest)),
                  ids,
                );

                if (fits.length > 0) {
                  found.push([call.name, fits]);
                }
              }
            }
          }

          expect(found).toStrictEqual([]);

          expect(
            given.some(
              ({ call, digests }) =>
                call.name === "preview_accounting_entry" && digests.size > 0,
            ),
          ).toBe(true);

          const content = readText(entry?.content);
          const intent = readText(stored?.intent_content);
          const evidence = readText(stored?.evidence);

          expect(unknownIn(content, known, quiet)).toStrictEqual(
            expect.arrayContaining(["content_seal", "posting_intent_id"]),
          );
          expect(unknownIn(intent, known, quiet)).toStrictEqual(["id"]);
          expect(unknownIn(evidence, known, quiet)).toStrictEqual(
            expect.arrayContaining(["posting_intent_id"]),
          );

          const everything = `${known}${content}${intent}${evidence}`;

          for (const digest of [
            digestOf(content),
            readText(stored?.review_sha256),
            readText(stored?.evidence_sha256),
          ]) {
            expect(known).toContain(digest);
            await expect(
              whoFits(world, held, digest, everything),
            ).resolves.toStrictEqual([quiet]);
          }

          const withoutText = [
            ...known.matchAll(/"(\w+)":"([0-9a-f]{64})"/gu),
          ].flatMap(([, name, digest = ""]) =>
            held.written.has(digest) && !held.stored.has(digest) ? [name] : [],
          );

          expect([...new Set(withoutText)]).toStrictEqual(["reason_sha256"]);
        }),
      180_000,
    );

    it("gives every entry a random value of its own, also one without a missionary, and lets nobody but the owner read it", () =>
      inTx(db, async () => {
        const { org } = await booked();
        await released(db, org);
        await giftIn(db, org, -2, [{ amount: 900 }]);
        await decided(db, org, org.fund, "no_words_saved");
        await released(db, org, {}, month(-2));

        const seals = await rowsOf(
          `SELECT content_seal AS seal, content::jsonb ->> 'content_seal' AS written
             FROM ${ENTRIES} WHERE tenant_id = $1`,
          [org.tenant],
        );

        expect(seals).toHaveLength(2);
        expect(new Set(seals.map(({ seal }) => seal)).size).toBe(2);
        expect(seals.every(({ seal, written: text }) => seal === text)).toBe(
          true,
        );

        const { rows } = await db.query(
          `SELECT r.rolname AS role, c.name AS column
             FROM pg_roles AS r, unnest(ARRAY['content', 'content_seal']) AS c(name)
            WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
              AND has_column_privilege(r.oid, '${ENTRIES}'::regclass, c.name, 'select')`,
        );

        expect(rows).toStrictEqual([]);

        for (const change of [
          "content_seal = gen_random_uuid()",
          "content_seal = NULL",
        ]) {
          await expect(
            attempt(
              db,
              `UPDATE ${ENTRIES} SET ${change} WHERE tenant_id = $1`,
              [org.tenant],
            ),
          ).resolves.toMatchObject({ ok: false });
        }
      }));

    it("refuses an entry of this version without the value or with another one than its text, and a text of an older version for a new entry", () =>
      inTx(db, async () => {
        const books = await entryBooks(db);
        const lines = plantedSpending(books, books.general);

        await expect(
          plant(db, books.org, { lines, seal: null }),
        ).resolves.toMatchObject({
          ok: false,
          constraint: "accounting_entries_seal_check",
        });

        const other = randomUUID();

        await expect(
          plant(db, books.org, {
            lines,
            text: (content) =>
              content.replace(
                /"content_seal": "[^"]+"/u,
                `"content_seal": "${other}"`,
              ),
          }),
        ).resolves.toMatchObject({
          ok: false,
          message: "accounting_entry_differs_from_its_text",
        });

        const older = await plant(db, books.org, {
          lines,
          seal: null,
          text: (content) =>
            content.replace('"native_entry.v4"', '"native_entry.v3"'),
        });

        expect(older).toMatchObject({
          ok: false,
          message: "accounting_entry_differs_from_its_text",
        });
      }));
  },
);
