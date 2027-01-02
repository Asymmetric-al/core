import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  readColumn,
  readRows,
  readText,
  readStrings,
} from "../../../fixtures/pg-results";
import { migrationBody } from "../issue-2674/harness";
import { insertRelease } from "../issue-2680/public-admission-fixture";
import { copyOfDatabase } from "../shared/database-copy";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  checkSql,
  fixtureIds,
  fixtureSql,
  readPgFailure,
} from "./harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const COMPARE = "20270357366915_al2671_protected_name_joiners.sql";
const LEGAL_NAMES = "20270357366916_al2671_legal_name_joiners.sql";

const forward = (name: string) => `supabase/migrations/${name}`;
const rollback = (name: string) => `supabase/migrations/rollback_${name}`;

const ZWNJ = "\u200C";
const ZWJ = "\u200D";

const PERSIAN = `مهر${ZWNJ}داد رضایی`;
const PERSIAN_JOINED = "مهرداد رضایی";
const PERSIAN_SPACED = "مهر داد رضایی";

const SAME_NAME: readonly [string, string, string][] = [
  ["Persian, both with the joiner", PERSIAN, PERSIAN],
  ["Persian, joined on the page", PERSIAN, PERSIAN_JOINED],
  ["Persian, a space on the page", PERSIAN, PERSIAN_SPACED],
  ["Persian, a hyphen on the page", PERSIAN, "مهر-داد رضایی"],
  ["Persian, the joiner only on the page", PERSIAN_JOINED, PERSIAN],
  ["Persian, a space in the protected name", PERSIAN_SPACED, PERSIAN],
  ["Persian, the other joiner", PERSIAN, `مهر${ZWJ}داد رضایی`],
  [
    "Persian, two joiners written two ways",
    `سید${ZWNJ}علی حسینی${ZWNJ}نژاد`,
    "سیدعلی حسینی نژاد",
  ],
  [
    "Persian, two joiners only on the page",
    "سیدعلی حسینی نژاد",
    `سید${ZWNJ}علی حسینی${ZWNJ}نژاد`,
  ],
  ["Persian, a suffix after the name", PERSIAN, `${PERSIAN}${ZWNJ}ها`],
  ["Kurdish", `گوڵ${ZWNJ}باخ ئەحمەد`, "گوڵ باخ ئەحمەد"],
  ["Hindi, a joiner after a virama", `शक्${ZWJ}ति वर्मा`, "शक्ति वर्मा"],
  ["Sinhala", `ශ්${ZWJ}රී සිල්වා`, "ශ්රී සිල්වා"],
  ["Latin, a hyphen on the page", `Ana${ZWNJ}Reyes Jones`, "ANA-REYES JONES"],
  ["Latin, a hyphen in the name", "Ana-Reyes Jones", `Ana${ZWNJ}Reyes Jones`],
];

const OTHER_NAME: readonly [string, string, string][] = [
  ["a space where neither side has a joiner", PERSIAN_JOINED, PERSIAN_SPACED],
  ["another ending", PERSIAN, "مهر داد رضاییان"],
  ["another beginning", PERSIAN, "شاهمهر داد رضایی"],
  ["another split", `Ana${ZWNJ}Reyes Jones`, "An Areyes Jones"],
  ["only the joined word", PERSIAN, `مهر${ZWNJ}داد`],
];

type PageBody = {
  title: string;
  blocks?: { blockType?: string; heading?: string; buttonHref?: string }[];
};

const encoded = (text: string) =>
  `https://news.example.test/people/${encodeURIComponent(text)}`;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-226: the re-screen waits for work that began before it (real database copy, two sessions)",
  { timeout: 60_000 },
  () => {
    const id = fixtureIds();
    const site = randomUUID();
    const party = randomUUID();
    let copy: Awaited<ReturnType<typeof copyOfDatabase>> | undefined;
    let earlier: Client;
    let release: Client;
    let observer: Client;

    async function pidOf(db: Client) {
      return Number(
        readColumn(
          (await db.query("select pg_backend_pid() as pid")).rows[0],
          "pid",
        ),
      );
    }

    async function addWorker(level: "standard" | "restricted") {
      await observer.query(
        `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias)
         values ($1, $2, $3, $4, 'manual', 'North Friend')`,
        [party, id.TA, PERSIAN, level],
      );
      await observer.query(
        "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
        [id.TA, party],
      );
    }

    const publish = (db: Client) =>
      insertRelease(
        db,
        { user: id.US, assignment: id.mS },
        {
          kind: "page",
          path: "/team",
          tenant: id.TA,
          site,
          body: { title: PERSIAN_SPACED },
        },
      );

    async function releaseWhileEarlierWorkIsOpen() {
      const [waiting, holding] = await Promise.all([
        pidOf(release),
        pidOf(earlier),
      ]);

      let settled = false;

      const migrating = release
        .query(readFileSync(forward(COMPARE), "utf-8"))
        .finally(() => {
          settled = true;
        });

      const waitsForEarlierWork = async () =>
        readColumn(
          (
            await observer.query(
              "select $2::int = any (pg_blocking_pids($1)) as waits",
              [waiting, holding],
            )
          ).rows[0],
          "waits",
        ) === true;

      const finishEarlierWork = async () => {
        const waited = await vi.waitFor(
          async () => {
            const waits = await waitsForEarlierWork();
            expect(waits || settled).toBe(true);

            return waits;
          },
          { timeout: 20_000, interval: 10 },
        );

        await earlier.query("commit");

        return waited;
      };

      const [waited] = await Promise.all([finishEarlierWork(), migrating]);

      const { rows: heads } = await observer.query(
        "select status, withdrawal_cause from public.site_release_heads where tenant_id = $1",
        [id.TA],
      );

      const { rows: audits } = await observer.query(
        `select a.details->>'cause' as cause, a.details->>'migration' as migration
           from public.audit_logs a
           join public.site_release_heads h on h.tenant_id = a.tenant_id and h.id::text = a.resource_id
          where a.tenant_id = $1 and a.action = 'site_release.withdrawn_on_rescreen'`,
        [id.TA],
      );

      const { rows: workers } = await observer.query(
        "select party_id, basis from private.site_release_withdrawals where tenant_id = $1",
        [id.TA],
      );

      return { waited, heads, audits, workers };
    }

    const WITHDRAWN = {
      waited: true,
      heads: [{ status: "withdrawn", withdrawal_cause: "worker_restriction" }],
      audits: [{ cause: "worker_restriction", migration: "20270357366915" }],
      workers: [{ party_id: party, basis: "name" }],
    };

    beforeEach(async () => {
      copy = await copyOfDatabase();
      earlier = new Client({ connectionString: copy.url });
      release = new Client({ connectionString: copy.url });
      observer = new Client({ connectionString: copy.url });
      await Promise.all([
        earlier.connect(),
        release.connect(),
        observer.connect(),
      ]);
      await observer.query(readFileSync(rollback(LEGAL_NAMES), "utf-8"));
      await observer.query(readFileSync(rollback(COMPARE), "utf-8"));
      await observer.query(fixtureSql(id));
      await observer.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'A pages', false, 'active')",
        [site, id.TA],
      );
    });

    afterEach(async () => {
      try {
        await Promise.all([earlier?.end(), release?.end(), observer?.end()]);
      } finally {
        await copy?.drop();
        copy = undefined;
      }
    });

    it("withdraws the page when an organization's first restriction is not committed yet", async () => {
      await addWorker("standard");
      await publish(observer);
      await earlier.query("begin");
      await earlier.query(
        "update public.parties set security_level = 'restricted' where id = $1",
        [party],
      );

      await expect(releaseWhileEarlierWorkIsOpen()).resolves.toEqual(WITHDRAWN);
    });

    it("withdraws the page when an organization's first publish is not committed yet", async () => {
      await addWorker("restricted");
      await earlier.query("begin");
      await earlier.query(
        "select pg_advisory_xact_lock_shared(hashtextextended('site_publish_screen:' || $1::text, 0))",
        [id.TA],
      );
      await publish(earlier);

      await expect(releaseWhileEarlierWorkIsOpen()).resolves.toEqual(WITHDRAWN);
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-226: a protected name is one name however its joining characters are written (real database, rolled back)",
  { timeout: 60_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const site = randomUUID();

    type Known = {
      display?: string;
      legal?: string;
      alias?: string;
      level?: "standard" | "restricted";
      doNotPublish?: boolean;
    };

    async function aside(body: () => Promise<void>) {
      await db.query("savepoint aside");

      try {
        await body();
      } finally {
        await db.query("rollback to savepoint aside");
        await db.query("release savepoint aside");
      }
    }

    async function one(sql: string, params: unknown[] = []) {
      return readColumn((await db.query(sql, params)).rows[0], "value");
    }

    async function addWorker(known: Known) {
      const party = randomUUID();
      const tag = party.slice(0, 8);
      await db.query(
        `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias, do_not_publish)
         values ($1, $2, $3, $4, 'manual', $5, $6)`,
        [
          party,
          id.TA,
          known.display ?? `Label ${tag}`,
          known.level ?? "restricted",
          known.alias ?? `North ${tag}`,
          known.doNotPublish ?? false,
        ],
      );
      await db.query(
        "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
        [id.TA, party],
      );

      if (known.legal !== undefined) {
        await db.query(
          "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, $3)",
          [party, id.TA, known.legal],
        );
      }

      return party;
    }

    async function screened(body: PageBody, slug: string | null = null) {
      return readStrings(
        await one(
          "select private.screen_publish_withheld_names($1, $2, $3::jsonb, null) as value",
          [id.TA, slug, JSON.stringify(body)],
        ),
      );
    }

    async function addPage(body: PageBody, path?: string) {
      const release = await insertRelease(
        db,
        { user: id.US, assignment: id.mS },
        {
          kind: "page",
          path: path ?? `/${randomUUID()}`,
          tenant: id.TA,
          site,
          body,
        },
      );

      return readText(
        await one(
          "select id as value from public.site_release_heads where release_id = $1",
          [release],
        ),
      );
    }

    const statusOf = (head: string) =>
      one(
        "select status as value from public.site_release_heads where id = $1",
        [head],
      );

    async function enter() {
      await db.query(
        "select set_config('app.current_tenant_id', $1::text, true)",
        [id.TA],
      );
    }

    async function failureOf(sql: string, params: unknown[]) {
      await db.query("savepoint attempt");

      try {
        await db.query(sql, params);
        await db.query("release savepoint attempt");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint attempt");

        return readPgFailure(error);
      }
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, 'A pages', false, 'active')",
        [site, id.TA],
      );
    });

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    describe("what a page says", () => {
      it.each(SAME_NAME)("finds the name: %s", async (_, name, written) => {
        await aside(async () => {
          await addWorker({ display: name });
          await expect(
            screened({ title: `A letter: ${written}` }),
          ).resolves.toEqual(["page title"]);
          await expect(
            screened({
              title: "News",
              blocks: [{ blockType: "text", heading: written }],
            }),
          ).resolves.toEqual(["block heading"]);
        });
      });

      it.each(OTHER_NAME)("leaves alone: %s", async (_, name, written) => {
        await aside(async () => {
          await addWorker({ display: name });
          await expect(screened({ title: written })).resolves.toEqual([]);
        });
      });

      it("does not withhold a single word for its joiner, as one word is never withheld", async () => {
        await aside(async () => {
          await addWorker({ display: `کتاب${ZWNJ}ها` });
          await expect(
            screened({ title: `کتاب${ZWNJ}ها و کتاب ها` }),
          ).resolves.toEqual([]);
        });
      });
    });

    describe("what was compared before", () => {
      const TEXTS = [
        ...SAME_NAME.flatMap(([, name, written]) => [name, written]),
        ...OTHER_NAME.flatMap(([, name, written]) => [name, written]),
        `${ZWNJ}José${ZWJ}${ZWNJ}Ana ${ZWNJ} Jones${ZWNJ}`,
        `Straße${ZWNJ}n Æon${ZWJ}a 3${ZWNJ}4`,
        `e${ZWNJ}\u0301a \u0627${ZWJ}\u0654 \u1100${ZWNJ}\u1161`,
        `a\u200B${ZWNJ}\u2060b -${ZWNJ}- c`,
        ZWNJ,
        "",
      ];

      it("is the same text once the joints are taken out", async () => {
        const { rows } = await db.query(
          `select t as text from unnest($1::text[]) t
            where replace(private.fold_name_with_joints(t), $2, '') <> private.fold_name_for_screening(t)
               or replace(private.web_address_segment_with_joints(t), $2, '-') <> private.web_address_segment_for_screening(t)`,
          [TEXTS, ZWNJ],
        );

        expect(rows).toEqual([]);
      });

      it("is still found, for every pair of these texts", async () => {
        const { rows } = await db.query(
          `select a as line, b as name
             from unnest($1::text[]) a
            cross join unnest($1::text[]) b
            where private.fold_name_for_screening(b) <> ''
              and strpos(' ' || private.fold_name_for_screening(a) || ' ', ' ' || private.fold_name_for_screening(b) || ' ') > 0
              and not private.screened_line_names(
                    ' ' || private.fold_name_with_joints(a) || ' ', ' ' || private.fold_name_with_joints(b) || ' ')`,
          [TEXTS],
        );

        expect(rows).toEqual([]);
      });

      it("is answered the same for one name and for a list", async () => {
        const { rows } = await db.query(
          `select a as line, b as name
             from unnest($1::text[]) a
            cross join unnest($1::text[]) b
            cross join lateral (select ' ' || private.fold_name_with_joints(a) || ' ' as line,
                                       ' ' || private.fold_name_with_joints(b) || ' ' as name) f
            where private.fold_name_for_screening(b) <> ''
              and private.screened_line_names(f.line, f.name)
                  is distinct from private.screened_line_names_any(f.line, array[' zz zz ', f.name])`,
          [TEXTS],
        );

        expect(rows).toEqual([]);
      });

      it("keeps its form in a stored release", async () => {
        await expect(
          one(
            "select private.extract_release_screened_text('/a', $1::jsonb) as value",
            [
              JSON.stringify({
                title: PERSIAN,
                blocks: [{ buttonHref: encoded(`Ana${ZWNJ}Reyes`) }],
              }),
            ],
          ),
        ).resolves.not.toMatch(/[\u200C\u200D]/);
      });
    });

    describe("addresses", () => {
      it.each([
        ["hyphen", "مهر-داد-رضایی"],
        ["joined", "مهرداد-رضایی"],
        ["joiner", `مهر${ZWNJ}داد-رضایی`],
      ])("finds a name in an encoded link: %s", async (_, written) => {
        await aside(async () => {
          await addWorker({ display: PERSIAN });
          await expect(
            screened({
              title: "News",
              blocks: [{ buttonHref: encoded(written) }],
            }),
          ).resolves.toEqual(["link address"]);
        });
      });

      it("finds a hyphenated protected name in a link that keeps the joiner", async () => {
        await aside(async () => {
          await addWorker({ display: "مهر-داد رضایی" });
          await expect(
            screened({
              title: "News",
              blocks: [{ buttonHref: encoded(`مهر${ZWNJ}داد-رضایی`) }],
            }),
          ).resolves.toEqual(["link address"]);
        });
      });

      it.each(["/jose-ana-jones", "/joseana-jones", "/jos-ana-jones"])(
        "finds a name with an accent before its joiner in %s",
        async (slug) => {
          await aside(async () => {
            await addWorker({ display: `José${ZWNJ}Ana Jones` });
            await expect(screened({ title: "News" }, slug)).resolves.toEqual([
              "page address",
            ]);
          });
        },
      );

      it("leaves another address alone", async () => {
        await aside(async () => {
          await addWorker({ display: `José${ZWNJ}Ana Jones` });
          await expect(
            screened({ title: "News" }, "/jose-anna-jones"),
          ).resolves.toEqual([]);
        });
      });
    });

    describe("the worker's alias", () => {
      it("stays usable when it is the staff name without its joiner", async () => {
        await aside(async () => {
          await addWorker({ display: PERSIAN, alias: PERSIAN_JOINED });
          await expect(screened({ title: PERSIAN })).resolves.toEqual([]);
          await expect(screened({ title: PERSIAN_JOINED })).resolves.toEqual(
            [],
          );
        });
      });

      it("never makes a name public that was withheld before", async () => {
        await aside(async () => {
          await addWorker({ display: PERSIAN, alias: PERSIAN_SPACED });
          await expect(screened({ title: PERSIAN_JOINED })).resolves.toEqual([
            "page title",
          ]);
          await expect(screened({ title: PERSIAN_SPACED })).resolves.toEqual(
            [],
          );
        });
      });

      it.each([
        [PERSIAN_SPACED, PERSIAN],
        [PERSIAN_JOINED, PERSIAN],
        [`مهر${ZWNJ}داد رضایی`, PERSIAN_SPACED],
      ])("repeats the legal name: %s and %s", async (alias, legal) => {
        await expect(
          one("select private.alias_repeats_name($1, $2) as value", [
            alias,
            legal,
          ]),
        ).resolves.toBe(true);
        await expect(
          one("select private.alias_is_confirmable($1, $2) as value", [
            alias,
            legal,
          ]),
        ).resolves.toBe(false);
      });

      it("may share nothing with the legal name and be confirmed, as before", async () => {
        await expect(
          one("select private.alias_is_confirmable($1, $2) as value", [
            "North Friend",
            PERSIAN,
          ]),
        ).resolves.toBe(true);
      });
    });

    describe("funds and other public texts", () => {
      it("refuses a fund name or note, and lists a text, with the name split at its joiner", async () => {
        await aside(async () => {
          await addWorker({ display: PERSIAN });
          await enter();

          for (const args of [
            [PERSIAN_SPACED, null],
            ["Water", `For ${PERSIAN_SPACED}`],
          ]) {
            await expect(
              failureOf(
                "select private.refuse_worker_name_in_fund($1, $2, $3)",
                [id.TA, ...args],
              ),
            ).resolves.toMatchObject({ code: "23514" });
          }

          await expect(
            failureOf(
              "select private.refuse_worker_name_in_fund($1, 'Water', null)",
              [id.TA],
            ),
          ).resolves.toBeNull();
          await expect(
            one("select private.names_withheld_worker($1, $2) as value", [
              id.TA,
              PERSIAN_SPACED,
            ]),
          ).resolves.toBe(true);
        });
      });

      it("refuses a fund code with the words of a name in another order", async () => {
        await aside(async () => {
          await addWorker({ display: `Ana${ZWNJ}Reyes Jones` });
          await enter();
          await expect(
            one("select private.fund_code_names_worker($1, $2) as value", [
              id.TA,
              "JONES-REYES-ANA",
            ]),
          ).resolves.toBe(true);
          await expect(
            one("select private.fund_code_names_worker($1, $2) as value", [
              id.TA,
              "WATER-2027",
            ]),
          ).resolves.toBe(false);
        });
      });
    });

    describe("pages that are live", () => {
      it("go down when a worker with that name is restricted, and only those", async () => {
        await aside(async () => {
          const party = await addWorker({
            display: PERSIAN,
            level: "standard",
          });

          const spaced = await addPage({ title: PERSIAN_SPACED });
          const other = await addPage({ title: "مهر داد رضاییان" });
          await db.query(
            "update public.parties set security_level = 'restricted' where id = $1",
            [party],
          );
          await expect(statusOf(spaced)).resolves.toBe("withdrawn");
          await expect(statusOf(other)).resolves.toBe("live");
        });
      });

      it("are named by the judge that the preview and the restriction share", async () => {
        await aside(async () => {
          const party = await addWorker({
            display: PERSIAN,
            level: "standard",
          });

          const spaced = await addPage({ title: PERSIAN_SPACED });
          await addPage({ title: "مهر داد رضاییان" });

          const { rows } = await db.query(
            `select head_id, basis from private.judge_live_site_heads(
               $1, '{}', private.withheld_folded_names_as_if($1, null, $2, 'restricted', 'North Friend', false))`,
            [id.TA, party],
          );

          expect(rows).toEqual([{ head_id: spaced, basis: "name" }]);
        });
      });

      it("give up a withdrawn page's address when the text that was live had the name", async () => {
        await aside(async () => {
          const party = await addWorker({
            display: PERSIAN_SPACED,
            level: "standard",
          });

          const path = `/${randomUUID()}`;
          const head = await addPage({ title: PERSIAN }, path);
          await db.query(
            "update public.site_release_heads set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual' where id = $1",
            [head],
          );
          await db.query(
            "update public.parties set security_level = 'restricted' where id = $1",
            [party],
          );
          await expect(
            one(
              "select path as value from public.site_release_heads where id = $1",
              [head],
            ),
          ).resolves.toBeNull();
        });
      });
    });

    describe("the label shown to staff", () => {
      it.each([PERSIAN_JOINED, PERSIAN_SPACED, PERSIAN])(
        "hides a title with the legal name written as %s",
        async (title) => {
          await aside(async () => {
            const party = await addWorker({ legal: PERSIAN });
            const head = await addPage({ title });

            const release = await one(
              "select release_id as value from public.site_release_heads where id = $1",
              [head],
            );

            await expect(
              one(
                "select title as value from private.screened_release_labels($1, $2, array[$3]::uuid[])",
                [id.TA, party, release],
              ),
            ).resolves.toBeNull();
          });
        },
      );
    });

    it("keeps a worker's legal name as it was typed, and protects it with a hyphen too", async () => {
      await aside(async () => {
        const party = await addWorker({});
        await enter();
        await db.query(
          `select private.write_worker_identity(
             $1, $2, $3, $4, $5, null, null, null, null, null, 'Spelling', null, null)`,
          [id.TA, id.US, id.mS, party, `${ZWNJ}${PERSIAN} `],
        );
        await expect(
          one(
            "select legal_name as value from private.party_restricted where party_id = $1",
            [party],
          ),
        ).resolves.toBe(PERSIAN);
        await expect(
          screened({
            title: "News",
            blocks: [{ buttonHref: encoded("مهر-داد-رضایی") }],
          }),
        ).resolves.toEqual(["link address"]);
      });
    });

    describe("the migrations", () => {
      async function functions() {
        await db.query("set local search_path to ''");

        return readRows(
          (
            await db.query(
              `select p.oid::regprocedure::text as signature,
                      pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) as definition,
                      pg_catalog.pg_get_userbyid(p.proowner)::text as owner,
                      p.proacl::text as acl,
                      pg_catalog.obj_description(p.oid, 'pg_proc') as comment
                 from pg_catalog.pg_proc p
                where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace, 'tenant_guard'::regnamespace)
                  and p.prokind = 'f'
                order by p.oid::regprocedure::text collate "C"`,
            )
          ).rows,
        );
      }

      const committed = async (name: string) =>
        readColumn(
          (await db.query(checkSql(forward(name)))).rows[0],
          "committed",
        );

      async function back() {
        await db.query(migrationBody(rollback(LEGAL_NAMES)));
        await db.query(migrationBody(rollback(COMPARE)));
      }

      it("withdraws exactly the live pages that the new comparison finds, records them for staff, and changes no text", async () => {
        await aside(async () => {
          await back();
          const party = await addWorker({ display: PERSIAN });
          const bystander = await addWorker({ display: "Ines Duarte" });
          const title = await addPage({ title: PERSIAN_SPACED });

          const link = await addPage({
            title: "Link",
            blocks: [{ buttonHref: encoded("مهر-داد-رضایی") }],
          });

          const ordinary = await addPage({ title: `می${ZWNJ}خواهم` });
          const near = await addPage({ title: "مهر داد رضاییان" });

          const releases = () =>
            one(
              "select md5(string_agg(r::text, '|' order by r.id)) as value from public.site_releases r where tenant_id = $1",
              [id.TA],
            );

          const before = await releases();

          await db.query(migrationBody(forward(COMPARE)));

          await expect(
            Promise.all([title, link, ordinary, near].map(statusOf)),
          ).resolves.toEqual(["withdrawn", "withdrawn", "live", "live"]);
          await expect(releases()).resolves.toBe(before);

          const { rows: recorded } = await db.query(
            "select head_id, party_id, basis from private.site_release_withdrawals where tenant_id = $1",
            [id.TA],
          );

          expect(recorded).toHaveLength(2);
          expect(recorded).toEqual(
            expect.arrayContaining([
              { head_id: title, party_id: party, basis: "name" },
              { head_id: link, party_id: party, basis: "name" },
            ]),
          );
          expect(JSON.stringify(recorded)).not.toContain(bystander);

          const { rows: audits } = await db.query(
            "select resource_id, user_id, details from public.audit_logs where tenant_id = $1 and action = 'site_release.withdrawn_on_rescreen' order by resource_id",
            [id.TA],
          );

          expect(audits).toEqual(
            [title, link].toSorted().map((head) => ({
              resource_id: head,
              user_id: null,
              details: {
                migration: "20270357366915",
                cause: "worker_restriction",
                doc_kind: "page",
                site_id: site,
                head_revision: 2,
              },
            })),
          );
          await expect(
            one(
              "select display_name as value from public.parties where id = $1",
              [party],
            ),
          ).resolves.toBe(PERSIAN);

          await db.query(migrationBody(rollback(COMPARE)));
          await expect(statusOf(title)).resolves.toBe("withdrawn");
        });
      });

      it("go back to every earlier function byte for byte and forward to the same ones", async () => {
        await aside(async () => {
          const now = await functions();
          await expect(committed(COMPARE)).resolves.toBe(true);
          await expect(committed(LEGAL_NAMES)).resolves.toBe(true);
          await back();
          const earlier = await functions();
          expect(earlier).not.toEqual(now);
          await expect(committed(COMPARE)).resolves.toBe(false);
          await expect(committed(LEGAL_NAMES)).resolves.toBe(false);
          await db.query(migrationBody(forward(COMPARE)));
          await db.query(migrationBody(forward(LEGAL_NAMES)));
          await expect(functions()).resolves.toEqual(now);
          await back();
          await expect(functions()).resolves.toEqual(earlier);
        });
      });

      it.each([COMPARE, LEGAL_NAMES])(
        "a second run of %s stops and changes nothing",
        async (name) => {
          await aside(async () => {
            await expect(
              db.query(migrationBody(forward(name))),
            ).rejects.toThrow(/unexpected definition/i);
          });
        },
      );

      it("let no request role run the new private functions", async () => {
        const { rows } = await db.query(
          `select p.oid::regprocedure::text as fn
             from pg_catalog.pg_proc p
            cross join unnest(array['public', 'anon', 'authenticated', 'service_role']) r(role)
            where p.pronamespace = 'private'::regnamespace
              and p.proname = any ($1)
              and has_function_privilege(r.role, p.oid, 'execute')`,
          [
            [
              "fold_name_with_joints",
              "web_address_segment_with_joints",
              "plain_screened_line",
              "screened_line_names",
              "screened_line_names_any",
              "line_names_with_joints",
              "same_screened_name",
              "release_names_withheld",
            ],
          ],
        );

        expect(rows).toEqual([]);
      });
    });
  },
);
