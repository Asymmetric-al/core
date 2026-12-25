import { foldForSearch } from "@asym/lib/search-text";
import { Client, escapeLiteral } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  fixtureIds,
  fixtureSql,
} from "../issue-2675/harness";
import { readMembershipIds } from "../issue-2676/membership-ids";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrate database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const SPELLINGS = ["quinones", "Quiñones", "QUIÑONES", "Quin\u0303ones"];

const LATIN_LETTERS = [
  [0xc0, 0x2_af],
  [0x1e_00, 0x1e_ff],
].flatMap(([first = 0, last = 0]) =>
  Array.from({ length: last - first + 1 }, (_, i) =>
    String.fromCodePoint(first + i),
  ),
);

const OTHER_SCRIPTS: [string, string][] = [
  ["и", "й"],
  ["е", "ё"],
  ["α", "ά"],
  ["か", "が"],
  ["가", "각"],
  ["ا", "أ"],
  ["ש", "ת"],
  ["王", "玉"],
  ["n", "п"],
] as const;

describe.skipIf(!ADMIN_URL)(
  "staff searches by name ignore accents (AL-2671, FR-76)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const ids = readMembershipIds(fixtureIds());
    const { TA, TB } = ids;

    const STAFF = {
      sub: "UDEV",
      headers: { "x-asym-tenant": TA, "x-asym-assignment": ids.mDev },
    };

    const ADMINISTRATOR = {
      sub: "UADM",
      headers: { "x-asym-tenant": TA, "x-asym-assignment": ids.mAdm },
    };

    const OTHER_STAFF = {
      sub: "UB",
      headers: { "x-asym-tenant": TB, "x-asym-assignment": ids.mB },
    };

    const DONOR = {
      sub: "UDON",
      headers: { "x-asym-tenant": TA, "x-asym-assignment": ids.mDonA },
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(ids));

      for (const tenant of [TA, TB]) {
        for (const [name, organization] of [
          ["Ana Quiñones", null],
          ["Jose Quinones", null],
          ["Luis Quin\u0303ones", null],
          ["Ana Quintero", null],
          [null, "Fundación Quiñones"],
          ["Юрий Андреев", null],
          ["100% a_b\\c [d] (e)", null],
        ]) {
          await db.query(
            "insert into public.donors (tenant_id, party_id, name, organization, type) values ($1, public.donor_party_for_insert($1, null, null, null), $2, $3, 'individual')",
            [tenant, name, organization],
          );
        }

        for (const [title, author, label, visibility] of [
          ["Visit", "María Quiñones", null, "standard"],
          ["Call", "Casey", "Ana Quiñones", "standard"],
          ["Lunch", "Casey", "Ana Quintero", "standard"],
          ["Private", "Inés Quiñones", null, "restricted"],
        ]) {
          await db.query(
            "insert into public.crm_notes (tenant_id, title, body, visibility, author_name, linked_record_label) values ($1, $2, 'It’s fine', $4, $3, $5)",
            [tenant, title, author, visibility, label],
          );
        }

        for (const [number, contact, subject, tags] of [
          ["T-1", "Ana Quiñones", "Question", []],
          ["T-2", "Ana Quintero", "A receipt for Quiñones", []],
          ["T-3", "Ana Quintero", "Question", ["quinones"]],
          ["T-4", "Ana Quintero", "Question", ["other"]],
        ]) {
          await db.query(
            "insert into public.support_tickets (tenant_id, public_id, contact_name_snapshot, created_by, queue_id, subject, summary, tags) values ($1, $2, $3, $4, 'donor_care', $5, 'Text', $6)",
            [tenant, number, contact, ids.UADM, subject, tags],
          );
        }
      }
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const read = async (caller: typeof STAFF, sql: string) => {
      const answer = await asRole(db, ids)("authenticated", caller, sql);
      expect(answer.code, answer.message).toBeNull();

      return answer.rows.map((row) => readText(readColumn(row, "shown")));
    };

    const donorSearches = (tenant: string, term: string) => {
      const args = `'${tenant}', ${escapeLiteral(term)}`;
      const name = "coalesce(d.name, d.organization) as shown";
      const named = `select ${name} from public.donors d where d.id in`;

      return {
        crm_donor_rows: `select ${name} from public.crm_donor_rows(${args}) d order by 1`,
        search_crm_donors: `select ${name} from public.search_crm_donors(${args}) d order by 1`,
        crm_donors_by_giving: `select ${name} from public.crm_donors_by_giving('${tenant}', 'total_given', true, 50, null, null, ${escapeLiteral(term)}, null, null, null, null) d where d.id is not null order by 1`,
        search_donor_ids: `${named} (select id from public.search_donor_ids(${args}, 50)) order by 1`,
      };
    };

    const relationships = (tenant: string, term: string) =>
      `select row ->> 'displayName' as shown from jsonb_array_elements(public.crm_relationships_page('${tenant}', ${escapeLiteral(term)}, null, 'displayName', false, 0, 50, now()) -> 'rows') as row`;

    const notes = (tenant: string, term: string) =>
      `select row ->> 'title' as shown from jsonb_array_elements(public.crm_notes_page('${tenant}', ${escapeLiteral(term)}, 'title', false, 0, 50) -> 'rows') as row`;

    const tickets = (tenant: string, term: string, tag = term) =>
      `select public_id as shown from public.search_support_tickets('${tenant}', ${escapeLiteral(term)}, array[${escapeLiteral(tag)}]) order by 1`;

    const QUINONES = [
      "Ana Quiñones",
      "Fundación Quiñones",
      "Jose Quinones",
      "Luis Quin\u0303ones",
    ];

    it.each(SPELLINGS)(
      "%s finds the same people in every search, in the caller's organization only",
      async (term) => {
        for (const caller of [STAFF, OTHER_STAFF]) {
          const own = caller === STAFF ? TA : TB;
          const other = own === TA ? TB : TA;

          for (const [search, sql] of Object.entries(
            donorSearches(own, term),
          )) {
            const found = await read(caller, sql);
            expect([search, found.sort()]).toEqual([search, QUINONES]);
          }

          for (const [search, sql] of Object.entries(
            donorSearches(other, term),
          )) {
            expect([search, await read(caller, sql)]).toEqual([search, []]);
          }

          const people = await read(caller, relationships(own, term));
          expect(people.sort()).toEqual(QUINONES);
          await expect(read(caller, notes(own, term))).resolves.toEqual([
            "Call",
            "Visit",
          ]);
          await expect(
            read(caller, tickets(own, term, "none")),
          ).resolves.toEqual(["T-1", "T-2"]);

          for (const sql of [
            relationships(other, term),
            notes(other, term),
            tickets(other, term),
          ]) {
            await expect(read(caller, sql)).resolves.toEqual([]);
          }
        }
      },
    );

    it("finds a ticket by its exact tag, and never confirms a restricted note or anything to a donor", async () => {
      await expect(read(STAFF, tickets(TA, "quinones"))).resolves.toEqual([
        "T-1",
        "T-2",
        "T-3",
      ]);
      await expect(read(STAFF, notes(TA, "ines"))).resolves.toEqual([]);
      await expect(read(ADMINISTRATOR, notes(TA, "ines"))).resolves.toEqual([
        "Private",
      ]);

      for (const sql of [
        ...Object.values(donorSearches(TA, "quinones")),
        relationships(TA, "quinones"),
        notes(TA, "quinones"),
        tickets(TA, "quinones"),
      ]) {
        await expect(read(DONOR, sql)).resolves.toEqual([]);
      }
    });

    it("takes every character of the term as text, and an empty or missing term as before", async () => {
      const odd = "100% a_b\\c [d] (e)";

      for (const [term, expected] of [
        ["%", [odd]],
        ["_", [odd]],
        ["a_b\\c", [odd]],
        ["[D] (E)", [odd]],
        ["quin.nes", []],
        ["quin%nes", []],
        ["[n]", []],
        ["q*", []],
      ] as const) {
        for (const sql of Object.values(donorSearches(TA, term))) {
          expect([term, await read(STAFF, sql)]).toEqual([term, expected]);
        }
      }

      const all = await read(
        STAFF,
        `select count(*) as shown from public.crm_donor_rows('${TA}', null)`,
      );

      expect(all).toEqual(["7"]);
    });

    it("gives the same answer in the database as in the application for every Latin letter, and keeps the letters of other scripts apart", async () => {
      const { rows } = await db.query(
        `select v.letter, t.typed,
                authz.search_matches('x' || v.letter || 'y', s.plain, s.pattern) as found
           from unnest($1::text[]) as v (letter)
          cross join pg_catalog.string_to_table($2, null) as t (typed)
          cross join lateral authz.search_term('x' || t.typed || 'y') as s`,
        [LATIN_LETTERS, "abcdefghijklmnopqrstuvwxyz"],
      );

      const inDatabase = rows
        .filter((row) => readRow(row).found === true)
        .map((row) => [readColumn(row, "letter"), readColumn(row, "typed")]);

      const inApplication = LATIN_LETTERS.flatMap((letter) => {
        const folded = foldForSearch(letter);

        return /^[a-z]$/.test(folded) ? [[letter, folded]] : [];
      });

      expect(inDatabase).toEqual(inApplication);
      expect(inApplication.length).toBeGreaterThan(500);

      const itself = await db.query(
        `select v.letter
           from unnest($1::text[]) as v (letter)
          cross join lateral authz.search_term(v.letter) as s
          where authz.search_matches(v.letter, s.plain, s.pattern) is not true`,
        [LATIN_LETTERS],
      );

      expect(itself.rows).toEqual([]);

      for (const [one, other] of OTHER_SCRIPTS) {
        const pairs: [string, string][] = [
          [one, other],
          [other, one],
        ];

        for (const [value, typed] of pairs) {
          const answer = await db.query(
            "select authz.search_matches($1, s.plain, s.pattern) as found from authz.search_term($2) as s",
            [value, typed],
          );

          expect([value, typed, answer.rows]).toEqual([
            value,
            typed,
            [{ found: false }],
          ]);
          expect(foldForSearch(value)).not.toBe(foldForSearch(typed));
        }
      }
    });
  },
);
