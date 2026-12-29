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

const SMALL_LETTERS = [
  ...Array.from({ length: 26 }, (_, i) => String.fromCodePoint(0x61 + i)),
  "σ",
  "ς",
  "α",
  "и",
  "е",
  ...LATIN_LETTERS.filter((letter) => letter === letter.toLowerCase()),
];

const MARKS = Array.from({ length: 0x70 }, (_, i) =>
  String.fromCodePoint(0x3_00 + i),
);

const NAMES_WITH_SEVERAL_FORMS = {
  Bengali: "\u099C\u09DF \u09B0\u09BE\u09DF",
  Hindi: "\u0938\u093E\u095C\u0940",
  Cyrillic: "\u0418\u0432\u0430\u043D \u0419\u043E\u0432\u043A\u043E\u0432",
  Korean: "\uAC01\uD558",
};

const formsOf = (text: string) => [
  ...new Set([text, text.normalize("NFC"), text.normalize("NFD")]),
];

const STORED_FORMS = Object.values(NAMES_WITH_SEVERAL_FORMS).flatMap(formsOf);

const PEOPLE: {
  name: string | null;
  organization?: string;
  spouse?: string;
}[] = [
  { name: "Ana Quiñones" },
  { name: "Jose Quinones" },
  { name: "Luis Quin\u0303ones" },
  { name: "Ana Quintero" },
  { name: "Grace Church", spouse: "Zoë Ibáñez" },
  { name: null, organization: "Fundación Quiñones" },
  { name: "Юрий Андреев" },
  { name: "100% a_b\\c [d] (e)" },
  ...STORED_FORMS.map((name) => ({ name })),
];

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
        for (const { name, organization, spouse } of PEOPLE) {
          await db.query(
            "insert into public.donors (tenant_id, party_id, name, organization, spouse, type) values ($1, public.donor_party_for_insert($1, null, null, null), $2, $3, $4, 'individual')",
            [tenant, name, organization, spouse],
          );
        }

        for (const [title, author, label, visibility] of [
          ["Visit", "María Quiñones", null, "standard"],
          ["Call", "Casey", "Ana Quiñones", "standard"],
          ["Lunch", "Casey", "Ana Quintero", "standard"],
          ["Private", "Inés Quiñones", null, "restricted"],
          ...STORED_FORMS.map((name) => [name, "Casey", null, "standard"]),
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
          ...STORED_FORMS.map((name) => [name, name, "Question", []]),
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
      `select public_id as shown from public.search_support_tickets('${tenant}', ${escapeLiteral(term)}, array[${escapeLiteral(tag)}], null, null, null, null) order by 1`;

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

    it.each(
      Object.entries(NAMES_WITH_SEVERAL_FORMS).flatMap(([script, name]) =>
        formsOf(name).map((typed, form) => ({ script, name, typed, form })),
      ),
    )(
      "finds a $script name in every stored form when it is typed in form $form",
      async ({ name, typed }) => {
        const stored = formsOf(name).toSorted();

        expect(stored.length).toBeGreaterThan(1);

        for (const [search, sql] of Object.entries({
          ...donorSearches(TA, typed),
          relationships: relationships(TA, typed),
          notes: notes(TA, typed),
          tickets: tickets(TA, typed, "none"),
        })) {
          const found = await read(STAFF, sql);
          expect([search, found.toSorted()]).toEqual([search, stored]);
        }
      },
    );

    it("finds a church, and its household, by the name of its primary contact", async () => {
      for (const term of ["zoe ibanez", "Zoë Ibáñez"]) {
        await expect(read(STAFF, relationships(TA, term))).resolves.toEqual([
          "Grace Church",
          "Grace Church Household",
        ]);
      }
    });

    it("gives the donors of an organization to its staff only, not even their own record to a donor", async () => {
      await db.query("savepoint own_record");

      try {
        await db.query(
          "with own as (insert into public.donors (tenant_id, party_id, name, type) values ($1, public.donor_party_for_insert($1, null, null, null), 'Drew Donor', 'individual') returning tenant_id, party_id) insert into public.account_links (tenant_id, user_id, party_id, linked_via) select tenant_id, $2, party_id, 'account_claim' from own",
          [TA, ids.UDON],
        );

        const search = donorSearches(TA, "drew").search_donor_ids;

        await expect(
          read(
            DONOR,
            "select count(*)::text as shown from authz.caller_donor_ids()",
          ),
        ).resolves.toEqual(["1"]);
        await expect(
          read(DONOR, "select name as shown from public.donors"),
        ).resolves.toEqual([]);
        await expect(read(STAFF, search)).resolves.toEqual(["Drew Donor"]);
        await expect(
          read(
            DONOR,
            `select id as shown from public.search_donor_ids('${TA}', 'drew', 50)`,
          ),
        ).resolves.toEqual([]);
      } finally {
        await db.query("rollback to savepoint own_record");
      }
    });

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

    it("caps each search at the page size the application reads, even without a limit", async () => {
      await db.query("savepoint search_limits");

      try {
        await db.query(
          `insert into public.donors (tenant_id, party_id, name, type)
           select $1, public.donor_party_for_insert($1, null, null, null), 'Págecheck ' || n, 'individual'
             from generate_series(1, 202) as n`,
          [TA],
        );
        await db.query(
          `insert into public.support_tickets (tenant_id, public_id, created_by, queue_id, subject, summary)
           select $1, 'PAGE-' || n, $2, 'donor_care', 'Págecheck', 'Text'
             from generate_series(1, 501) as n`,
          [TA, ids.UADM],
        );

        for (const limit of ["null", "1000", "2"]) {
          const donors = await read(
            STAFF,
            `select id as shown from public.search_donor_ids('${TA}', 'pagecheck', ${limit})`,
          );

          const found = await read(
            STAFF,
            `select id as shown from public.search_support_tickets('${TA}', 'pagecheck', array[]::text[], null, null, null, ${limit})`,
          );

          expect([donors.length, found.length]).toEqual(
            limit === "2" ? [2, 2] : [201, 500],
          );
        }
      } finally {
        await db.query("rollback to savepoint search_limits");
      }
    });

    it.each([
      { plan: "the planner's own plan", settings: "select 1" },
      {
        plan: "a plan without an index",
        settings:
          "set local enable_indexscan = off; set local enable_indexonlyscan = off; set local enable_bitmapscan = off",
      },
    ])(
      "compares each ticket with the term once for all pages together, never one of another queue, status or organization, under $plan",
      async ({ settings }) => {
        await db.query("savepoint pages");

        try {
          await db.query(
            `insert into public.support_tickets (tenant_id, public_id, created_by, queue_id, status, subject, summary)
             select tenant, 'P-' || queue || '-' || status || '-' || n, $3, queue, status, 'Quiñones asks again', 'Text'
               from unnest(array[$1, $2]::uuid[]) as tenant
              cross join unnest(array['mobilization', 'missionary_support']) as queue
              cross join unnest(array['waiting', 'resolved']) as status
              cross join generate_series(1, 7) as n`,
            [TA, TB, ids.UADM],
          );

          const { rows: stored } = await db.query(
            "select id from public.support_tickets where tenant_id = $1 and queue_id = 'mobilization' and status = 'waiting' order by id",
            [TA],
          );

          await db.query(
            "alter function authz.search_matches(text, text, text) set search_path = ''",
          );
          await db.query("set local track_functions = 'all'");
          await db.query(settings);

          const comparisons = async () => {
            const { rows } = await db.query(
              "select coalesce(sum(calls), 0)::int as calls from pg_catalog.pg_stat_xact_user_functions where schemaname = 'authz' and funcname = 'search_matches'",
            );

            return Number(readColumn(rows[0], "calls"));
          };

          const pages: { found: string[]; compared: number }[] = [];
          let after: string | undefined;

          do {
            const before = await comparisons();

            const found = await read(
              STAFF,
              `select id as shown from public.search_support_tickets('${TA}', 'quinones', array['none'], 'mobilization', 'waiting', ${after === undefined ? "null" : escapeLiteral(after)}, 3)`,
            );

            pages.push({ found, compared: (await comparisons()) - before });
            after = found.at(-1);
          } while (after !== undefined && pages.length < 9);

          const all = stored.map((row) => readText(readColumn(row, "id")));

          expect(pages).toEqual([
            { found: all.slice(0, 3), compared: 3 },
            { found: all.slice(3, 6), compared: 3 },
            { found: all.slice(6), compared: 1 },
            { found: [], compared: 0 },
          ]);
        } finally {
          await db.query("rollback to savepoint pages");
        }
      },
    );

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

      const everyone = PEOPLE.map(
        ({ name, organization }) => name ?? organization ?? "",
      ).toSorted();

      for (const [search, sql] of Object.entries({
        ...donorSearches(TA, ""),
        missing: `select coalesce(name, organization) as shown from public.crm_donor_rows('${TA}', null)`,
      })) {
        const found = await read(STAFF, sql);
        expect([search, found.toSorted()]).toEqual([search, everyone]);
      }

      await expect(read(STAFF, relationships(TA, ""))).resolves.toHaveLength(
        everyone.length + 1,
      );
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
        .map(
          (row) =>
            `${readText(readColumn(row, "letter"))} ${readText(readColumn(row, "typed"))}`,
        );

      const inApplication = LATIN_LETTERS.flatMap((letter) => {
        const folded = foldForSearch(letter);

        return /^[a-z]$/.test(folded) ? [`${letter} ${folded}`] : [];
      });

      expect(inDatabase.toSorted()).toEqual(inApplication.toSorted());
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

    it("finds a name typed as it is stored when a mark stands on a letter without a plain form", async () => {
      const name = "N\u0259\u0301t\u0259 \u00C6\u0300\u0323bi";

      await db.query("savepoint marked");

      try {
        await db.query(
          "insert into public.donors (tenant_id, party_id, name, type) values ($1, public.donor_party_for_insert($1, null, null, null), $2, 'individual')",
          [TA, name],
        );

        for (const [search, sql] of Object.entries({
          ...donorSearches(TA, name),
          relationships: relationships(TA, name),
        })) {
          expect([search, await read(STAFF, sql)]).toEqual([search, [name]]);
        }
      } finally {
        await db.query("rollback to savepoint marked");
      }
    });

    it.each([
      { marks: "one mark", second: "" },
      { marks: "a second mark above", second: "\u0301" },
      { marks: "a second mark below", second: "\u0323" },
    ])(
      "treats every Latin letter with $marks as the application does, alone and inside a word",
      async ({ second }) => {
        const pairs = SMALL_LETTERS.flatMap((letter) =>
          MARKS.flatMap((mark) => {
            const marked = `${letter}${mark}${second}`;
            const word = `x${marked}y`;
            const bare = `x${letter}y`;

            return [
              { value: marked, typed: marked },
              { value: word, typed: word },
              { value: word, typed: bare },
              { value: bare, typed: word },
            ];
          }),
        );

        const { rows: differing } = await db.query(
          `with terms as materialized (
             select t.typed, s.plain, s.pattern
               from (select distinct typed from unnest($2::text[]) as typed) as t
              cross join lateral authz.search_term(t.typed) as s
           )
           select p.value, p.typed, p.expected
             from unnest($1::text[], $2::text[], $3::boolean[]) as p (value, typed, expected)
             left join terms as t on t.typed = p.typed
            where authz.search_matches(p.value, t.plain, t.pattern) is distinct from p.expected`,
          [
            pairs.map(({ value }) => value),
            pairs.map(({ typed }) => typed),
            pairs.map(({ value, typed }) =>
              foldForSearch(value).includes(foldForSearch(typed)),
            ),
          ],
        );

        expect(pairs.length).toBeGreaterThan(150_000);
        expect(differing).toEqual([]);
      },
    );

    it("finds a text typed as it is stored when two marks stand in either order", async () => {
      const texts = Array.from({ length: 0x10_ff_ff }, (_, i) => i + 1)
        .filter((code) => code < 0xd8_00 || code > 0xdf_ff)
        .map((code) => String.fromCodePoint(code))
        .filter((letter) => /\p{M}/u.test(letter))
        .flatMap((mark) => [
          `\u0915${mark}\u094D\u0916`,
          `\u0915\u094D${mark}\u0916`,
        ]);

      const { rows: lost } = await db.query(
        `select t.value
           from unnest($1::text[]) as t (value)
          cross join lateral authz.search_term(t.value) as s
          where unicode_assigned(t.value)
            and not authz.search_matches(t.value, s.plain, s.pattern)`,
        [texts],
      );

      expect(texts.length).toBeGreaterThan(4000);
      expect(lost).toEqual([]);
    });

    it("folds every character of Unicode as the application does, and finds it in every form", async () => {
      const { rows } = await db.query(
        `select t.typed, s.plain
           from (select string_agg(chr(c), e'\\n' order by c) as typed
                   from generate_series(1, 1114111) as c
                  where c <> 10
                    and c not between 55296 and 57343
                    and unicode_assigned(chr(c))) as t
          cross join lateral authz.search_term(t.typed) as s`,
      );

      const row = readRow(rows[0]);
      const letters = readText(row.typed).split("\n");
      const folded = readText(row.plain).slice(1, -1).split("\n");

      expect(letters.length).toBeGreaterThan(100_000);
      expect(folded).toHaveLength(letters.length);
      expect(
        letters.filter(
          (letter, i) =>
            foldForSearch(letter).replaceAll(/[\\%_]/g, "\\$&") !== folded[i],
        ),
      ).toEqual([]);

      const pairs = letters.flatMap((letter) => {
        const forms = [...new Set([...formsOf(letter), letter.toUpperCase()])];

        return forms.length > 1
          ? forms.flatMap((value) => forms.map((typed) => ({ value, typed })))
          : [];
      });

      const { rows: differing } = await db.query(
        `select p.value, p.typed
           from unnest($1::text[], $2::text[], $3::boolean[]) as p (value, typed, expected)
          cross join lateral authz.search_term(p.typed) as s
          where unicode_assigned(p.value)
            and unicode_assigned(p.typed)
            and authz.search_matches(p.value, s.plain, s.pattern) is distinct from p.expected`,
        [
          pairs.map(({ value }) => value),
          pairs.map(({ typed }) => typed),
          pairs.map(({ value, typed }) =>
            foldForSearch(value).includes(foldForSearch(typed)),
          ),
        ],
      );

      expect(pairs.length).toBeGreaterThan(20_000);
      expect(differing).toEqual([]);
    });
  },
);
