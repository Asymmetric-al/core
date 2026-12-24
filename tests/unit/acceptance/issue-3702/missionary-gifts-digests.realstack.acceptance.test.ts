import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  INTENTS,
  copyOfDatabase,
} from "../issue-1041/accounting-effects-harness";
import {
  RELEASES,
  giftIn,
  listOf,
} from "../issue-1041/accounting-release-harness";
import { addMissionary, mappingOf } from "../issue-1055/fund-mapping-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  inTx,
  role,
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
  NO_WORDS_TO_MISSIONARIES,
  assigned,
  decided,
  missionBooks,
} from "./missionary-gifts-harness";
import { released } from "./posted-gifts-harness";

const READERS = `
  SELECT p.proname AS name, p.proargnames::text[] AS args
    FROM pg_proc AS p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname ~ '^read_(accounting|bank)_'
     AND has_function_privilege('authenticated', p.oid, 'execute')
   ORDER BY 1`;

const TABLES = `
  SELECT format('%I.%I', n.nspname, c.relname) AS name,
         string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) AS columns
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relkind IN ('r', 'v', 'm', 'p')
     AND n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND has_schema_privilege('authenticated', n.oid, 'usage')
     AND has_column_privilege('authenticated', c.oid, a.attnum, 'select')
   GROUP BY 1 ORDER BY 1`;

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

    const rowsOf = async (sql: string, args: unknown[] = []) => {
      await role(db, null);

      return readRows((await db.query(sql, args)).rows);
    };

    const sha256 = async (text: string) => {
      const [row] = await rowsOf(
        "SELECT encode(sha256(convert_to($1, 'UTF8')), 'hex') AS digest",
        [text],
      );

      return readText(row?.digest);
    };

    async function booked() {
      const { org, program, ada, ben } = await missionBooks(db);

      const quiet = await addMissionary(db, org, "Quiet Worker", {
        level: "restricted",
        alias: "Friend",
      });

      await assigned(db, org, { [quiet]: program });
      await giftIn(db, org, -1, [{ amount: 7500, missionary: quiet }]);
      await decided(db, org, program, NO_WORDS_TO_MISSIONARIES);
      const release = await released(db, org);

      const [entry] = await rowsOf(
        `SELECT id, content, content_sha256 AS digest FROM ${ENTRIES} WHERE tenant_id = $1`,
        [org.tenant],
      );

      const [made] = await rowsOf(
        `SELECT r.review_content, r.review_sha256, i.intent_content, i.effect_content
           FROM ${RELEASES} AS r JOIN ${INTENTS} AS i ON i.tenant_id = r.tenant_id
          WHERE r.tenant_id = $1`,
        [org.tenant],
      );

      const lines = await rowsOf(
        `SELECT id, posted_gift_id FROM public.posted_gift_lines WHERE tenant_id = $1`,
        [org.tenant],
      );

      return {
        org,
        quiet,
        others: [ada, ben],
        release,
        entry: readRow(entry),
        made: readRow(made),
        shownInContributions: JSON.stringify(lines),
      };
    }

    type Booked = Awaited<ReturnType<typeof booked>>;

    async function readableBy(who: Staff, { org, release, entry }: Booked) {
      const given = new Map(
        Object.entries({
          p_tenant_id: org.tenant,
          p_legal_entity_id: org.entity,
          p_release_id: release,
          p_entry_id: readText(entry.id),
          p_source_family: "posted_contributions",
          p_contract_version: 1,
          p_first_month: month(-1),
          p_last_month: month(-1),
          p_first_day: month(-1),
          p_last_day: month(0),
          p_mark_entry_id: readText(entry.id),
          p_mark_entries: 1,
          p_chart_roles: ["contribution_income"],
          p_with_earlier: true,
          p_limit: 50,
        }),
      );

      const seen: string[] = [];
      const readers = await rowsOf(READERS);
      expect(readers.length).toBeGreaterThan(14);

      for (const { name, args } of readers) {
        const names = (Array.isArray(args) ? args : []).map(readText);

        const answer = await asCaller(
          db,
          who,
          `SELECT public.${readText(name)}(${names.map((one, index) => `${one} => $${index + 1}`).join(", ")}) AS r`,
          names.map((one) => given.get(one) ?? null),
        );

        expect(answer, readText(name)).toMatchObject({ ok: true });
        seen.push(JSON.stringify(answer.rows));
      }

      for (const { name, columns } of await rowsOf(TABLES)) {
        const answer = await asCaller(
          db,
          who,
          `SELECT to_jsonb(t) AS r FROM (SELECT ${readText(columns)} FROM ${readText(name)}) AS t`,
        );

        if (answer.ok) {
          seen.push(JSON.stringify(answer.rows));
        }
      }

      const text = seen.join("\n");
      expect(text).toContain("accounting_entry_posted");

      return text;
    }

    const WORKED_OUT = new Set([
      "missionary_id",
      "request_sha256",
      "lines_sha256",
      "intent_sha256",
      "effect_sha256",
      "line_key",
      "format",
    ]);

    const VALUES = /"(\w+)": "([^"]*\d[^"]*)"/gu;

    const isKnown = (value: string, known: string) =>
      known.includes(value) ||
      known.includes(value.replace(/\.?0*Z$/u, "+00:00"));

    const unknownIn = (content: string, known: string) =>
      [...content.matchAll(VALUES)].flatMap(([, name = "", value = ""]) =>
        WORKED_OUT.has(name) || isKnown(value, known) ? [] : [name],
      );

    const guessed = (content: string, known: string, missionary: string) =>
      content
        .replaceAll(VALUES, (all, name: string, value: string) =>
          WORKED_OUT.has(name) || isKnown(value, known)
            ? all
            : `"${name}": null`,
        )
        .replaceAll(
          /"missionary_id": "[^"]*"/gu,
          `"missionary_id": "${missionary}"`,
        );

    const withDigest = (content: string, name: string, digest: string) =>
      content.replaceAll(
        new RegExp(`"${name}": "[0-9a-f]{64}"`, "gu"),
        `"${name}": "${digest}"`,
      );

    async function entryDigest(
      { entry }: Booked,
      known: string,
      missionary: string,
    ) {
      const content = guessed(readText(entry.content), known, missionary);

      const [row] = await rowsOf(
        `SELECT private.native_entry_request(jsonb_build_object(
                  'entry_date', c.content -> 'entry_date', 'entry_kind', c.content -> 'entry_kind',
                  'reason', c.content -> 'reason', 'posting_intent_id', c.content -> 'posting_intent_id',
                  'lines', (SELECT jsonb_agg(
                              l - ARRAY['ordinal', 'account_id', 'expense_function', 'activity_region']
                                || CASE WHEN l ->> 'credit_amount' IS NULL
                                     THEN '{"donor_restriction": null}'::jsonb ELSE '{}'::jsonb END
                              ORDER BY n)
                              FROM jsonb_array_elements(c.content -> 'lines') WITH ORDINALITY AS a(l, n))
                ))::text AS request
           FROM (SELECT $1::jsonb AS content) AS c`,
        [content],
      );

      return await sha256(
        withDigest(
          content,
          "request_sha256",
          await sha256(readText(row?.request)),
        ),
      );
    }

    async function reviewDigest(
      { made }: Booked,
      known: string,
      missionary: string,
    ) {
      const intent = await sha256(
        guessed(readText(made.intent_content), known, missionary),
      );

      const effect = await sha256(
        withDigest(
          guessed(readText(made.effect_content), known, missionary),
          "intent_sha256",
          intent,
        ),
      );

      return await sha256(
        withDigest(
          withDigest(
            guessed(readText(made.review_content), known, missionary),
            "intent_sha256",
            intent,
          ),
          "effect_sha256",
          effect,
        ),
      );
    }

    async function matches(
      world: Booked,
      digestFor: typeof entryDigest,
      digest: string,
      known: string,
    ) {
      const { missionaries } = await mappingOf(db, world.org);
      const ids = listOf(missionaries).map(({ id }) => readText(id));
      expect(ids.toSorted()).toStrictEqual(
        [...world.others, world.quiet].toSorted(),
      );
      const found: string[] = [];

      for (const id of ids) {
        if ((await digestFor(world, known, id)) === digest) {
          found.push(id);
        }
      }

      return found;
    }

    it.each(["finance", "admin"] as const)(
      "lets a person of %s rebuild neither the digest of an entry nor that of a review from all they can read",
      (kind) =>
        inTx(db, async () => {
          const world = await booked();
          const entrySha = readText(world.entry.digest);
          const reviewSha = readText(world.made.review_sha256);

          const known = `${await readableBy(world.org[kind], world)}${world.shownInContributions}`;

          expect(known).toContain(entrySha);
          expect(known).toContain(reviewSha);

          await expect(
            matches(world, entryDigest, entrySha, known),
          ).resolves.toStrictEqual([]);
          await expect(
            matches(world, reviewDigest, reviewSha, known),
          ).resolves.toStrictEqual([]);

          expect(
            unknownIn(readText(world.entry.content), known).toSorted(),
          ).toStrictEqual(["content_seal", "posting_intent_id"]);
          expect(
            unknownIn(readText(world.made.intent_content), known),
          ).toStrictEqual(["id", "sha256"]);

          const everything = `${known}${readText(world.entry.content)}${readText(world.made.intent_content)}${readText(world.made.review_content)}`;

          await expect(
            matches(world, entryDigest, entrySha, everything),
          ).resolves.toStrictEqual([world.quiet]);
          await expect(
            matches(world, reviewDigest, reviewSha, everything),
          ).resolves.toStrictEqual([world.quiet]);
        }),
      120_000,
    );

    it("gives every entry a random value of its own, also one without a missionary, and lets nobody but the owner read it", () =>
      inTx(db, async () => {
        const { org } = await booked();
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

    it("refuses an entry of this version without the value or with another one than its text, and still takes the text of an older version", () =>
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
