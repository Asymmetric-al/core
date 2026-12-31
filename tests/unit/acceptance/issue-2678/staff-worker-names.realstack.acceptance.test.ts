import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import { laterWorkflowReaders, migrationBody } from "../issue-2674/harness";
import { ADMIN_URL, IN_MIGRATE_JOB, MIG, asRole } from "./harness";
import { withAccents } from "../shared/with-accents";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const MIGRATION = "20270357290000_al2671_staff_worker_names.sql";

const STAFF_SEARCH = "20270357366401_al2671_search_without_accents.sql";

const LATER_PAGES = [
  "20270357475160_al625_commitment_names.sql",
  "20270357366694_al2671_missionary_named_givers.sql",
  "20270357366584_al2671_note_author_on_record.sql",
  "20270357366546_al2671_person_record_notes.sql",
  "20270357366405_al2671_r36b_task_search_without_accents.sql",
  STAFF_SEARCH,
  "20270357364356_al2671_monthly_commitments.sql",
];

const CARE = "public.member_care_directory_rows(uuid,uuid,integer)";
const DIRECTORY = "public.admin_missionary_directory_rows(integer,integer)";

const RELATIONSHIPS =
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamp with time zone)";

const READERS = [CARE, DIRECTORY, RELATIONSHIPS] as const;

const ORGS = ["A", "B"] as const;
const LEVELS = ["standard", "sensitive", "restricted", "high_risk"] as const;
const LOGINS = ["none", "member", "lapsed"] as const;

type Org = (typeof ORGS)[number];

type Level = (typeof LEVELS)[number];

type Login = (typeof LOGINS)[number];

const STAFF = ["development", "finance", "member_care"] as const;

type Person = (typeof STAFF)[number] | "donor" | "missionary";

const PEOPLE: readonly Person[] = [...STAFF, "donor", "missionary"];

const isNamed = (level: Level) => level === "standard" || level === "sensitive";

const WORKERS = ORGS.flatMap((org) =>
  LEVELS.flatMap((level) =>
    LOGINS.map((login) => {
      const tag = `${level.replace("_", "")}${login}${org}`.toLowerCase();

      return {
        id: randomUUID(),
        party: randomUUID(),
        user: randomUUID(),
        org,
        level,
        login,
        display: `Party${tag}`,
        alias: `Alias${tag}`,
        loginWord: `login${tag}`,
      };
    }),
  ),
);

type Worker = (typeof WORKERS)[number];

const workersOf = (org: Org) => WORKERS.filter((worker) => worker.org === org);

function workerOf(org: Org, level: Level, login: Login): Worker {
  const found = workersOf(org).find(
    (worker) => worker.level === level && worker.login === login,
  );

  if (!found) {
    throw new Error(`No ${level} worker with login ${login}`);
  }

  return found;
}

const staffSee = (worker: Worker) =>
  isNamed(worker.level) ? worker.display : worker.alias;

const users: Record<string, string> = {};
const tenants = { A: randomUUID(), B: randomUUID() };
const memberships: Record<string, string> = {};

for (const org of ORGS) {
  for (const person of PEOPLE) {
    users[`${person}${org}`] = randomUUID();
    memberships[`${person}${org}`] = randomUUID();
  }
}

type Shown = {
  names: object;
  dedupeKey?: string;
};

describe.skipIf(!ADMIN_URL)(
  "FR-35: Member Care, the worker directory and CRM Relationships name a worker from the worker's own record, and a restricted or high-risk worker by the alias (real Postgres, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const as = asRole(db, users);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");

      for (const org of ORGS) {
        const tenant = tenants[org];

        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'fr35', 'fr35-' || $1::text)",
          [tenant],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'L', 'US', 'usd', 'L')",
          [tenant],
        );

        const logins = [
          ...PEOPLE.map((person) => users[`${person}${org}`]),
          ...workersOf(org)
            .filter((worker) => worker.login !== "none")
            .map((worker) => worker.user),
        ];

        await db.query(
          "insert into auth.users (id, email, email_confirmed_at) select u, 'fr35-' || u || '@example.test', now() from unnest($1::uuid[]) u",
          [logins],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [logins],
        );

        for (const person of PEOPLE) {
          const isStaff = person !== "donor" && person !== "missionary";

          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ($1, $2, $3, $4, $5, true)",
            [
              memberships[`${person}${org}`],
              users[`${person}${org}`],
              tenant,
              isStaff ? "staff" : person,
              isStaff ? person : null,
            ],
          );
        }

        for (const worker of workersOf(org)) {
          await db.query(
            "insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source) values ($1, $2, $3, $4, $5, 'manual')",
            [worker.party, tenant, worker.display, worker.alias, worker.level],
          );
          await db.query(
            "insert into public.missionaries (id, tenant_id, party_id, legal_entity_id) values ($1, $2, $3, $2)",
            [worker.id, tenant, worker.party],
          );

          if (worker.login === "none") {
            continue;
          }

          await db.query(
            "update public.profiles set first_name = 'First' || $2, last_name = 'Last' || $2, full_name = 'Full' || $2, display_name = 'Shown' || $2 where user_id = $1",
            [worker.user, worker.loginWord],
          );
          await db.query(
            "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, 'missionary', $3)",
            [worker.user, tenant, worker.login === "member"],
          );
          await db.query(
            "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
            [tenant, worker.user, worker.party],
          );
        }
      }

      await db.query("set constraints all immediate");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    async function during(
      change: () => Promise<void>,
      work: () => Promise<void>,
    ) {
      await db.query("savepoint fr35");

      try {
        await change();
        await work();
      } finally {
        await db.query("rollback to savepoint fr35");
      }
    }

    const outcome = async (org: Org, person: Person, sql: string) =>
      await as(
        "authenticated",
        {
          sub: `${person}${org}`,
          headers: {
            "x-asym-tenant": tenants[org],
            "x-asym-assignment": readText(memberships[`${person}${org}`]),
          },
        },
        sql,
      );

    async function read(org: Org, person: Person, sql: string) {
      const answer = await outcome(org, person, sql);
      expect(answer.code, answer.message).toBeNull();

      return answer.rows;
    }

    const relationshipsSql = (
      tenant: string,
      search: string | null = null,
      offset = 0,
    ) =>
      `select public.crm_relationships_page('${tenant}', ${search ? `'${search}'` : "null"}, null, 'displayName', false, ${offset}, 100, now()) as page`;

    async function relationships(
      org: Org,
      person: Person,
      search: string | null = null,
      tenant = tenants[org],
    ) {
      const [row] = await read(org, person, relationshipsSql(tenant, search));
      const page = readRow(readColumn(row, "page"));
      const { rows } = page;

      if (!Array.isArray(rows)) {
        throw new TypeError("Expected relationship rows");
      }

      return { ...page, rows: readRows(rows) };
    }

    const careSql = (tenant: string, worker: string | null = null) =>
      `select id, first_name, last_name, full_name, display_name, total_count::int as total
         from public.member_care_directory_rows('${tenant}', ${worker ? `'${worker}'` : "null"}, 250)`;

    const directorySql =
      "select id, full_name, display_name, has_profile from public.admin_missionary_directory_rows(200, 0)";

    const readShown = {
      [CARE]: async (org: Org, person: Person) =>
        Object.fromEntries(
          (await read(org, person, careSql(tenants[org]))).map(
            ({ id, total: _total, ...names }): [string, Shown] => [
              readText(id),
              { names },
            ],
          ),
        ),
      [DIRECTORY]: async (org: Org, person: Person) =>
        Object.fromEntries(
          (await read(org, person, directorySql)).map(
            ({ id, ...names }): [string, Shown] => [readText(id), { names }],
          ),
        ),
      [RELATIONSHIPS]: async (org: Org, person: Person) =>
        Object.fromEntries(
          (await relationships(org, person)).rows.map(
            (row): [string, Shown] => [
              readText(row.recordId),
              {
                names: { displayName: row.displayName },
                dedupeKey: readText(row.dedupeKey),
              },
            ],
          ),
        ),
    } satisfies Record<
      (typeof READERS)[number],
      (org: Org, person: Person) => Promise<Record<string, Shown>>
    >;

    const expected = {
      [CARE]: (worker: Worker): Shown => ({
        names: {
          first_name: null,
          last_name: null,
          full_name: isNamed(worker.level) ? worker.display : null,
          display_name: staffSee(worker),
        },
      }),
      [DIRECTORY]: (worker: Worker): Shown => ({
        names: {
          full_name: isNamed(worker.level) ? worker.display : null,
          display_name: staffSee(worker),
          has_profile: worker.login !== "none",
        },
      }),
      [RELATIONSHIPS]: (worker: Worker): Shown => ({
        names: { displayName: staffSee(worker) },
        dedupeKey: `person:${staffSee(worker).toLowerCase()}`,
      }),
    } satisfies Record<(typeof READERS)[number], (worker: Worker) => Shown>;

    const admitted = {
      [CARE]: ["member_care"],
      [DIRECTORY]: STAFF,
      [RELATIONSHIPS]: STAFF,
    } satisfies Record<(typeof READERS)[number], readonly Person[]>;

    const wordsHiddenFrom = (org: Org) =>
      WORKERS.flatMap((worker) =>
        worker.org === org
          ? [
              worker.loginWord,
              ...(isNamed(worker.level) ? [] : [worker.display]),
            ]
          : [worker.loginWord, worker.display, worker.alias],
      );

    it.each(READERS)(
      "%s: each worker of both organizations by the rule, at every level, with no login, a login and a login that lost its membership",
      async (reader) => {
        for (const org of ORGS) {
          for (const person of admitted[reader]) {
            const shown = await readShown[reader](org, person);

            expect(shown, `${person} of ${org}`).toEqual(
              Object.fromEntries(
                workersOf(org).map((worker) => [
                  worker.id,
                  expected[reader](worker),
                ]),
              ),
            );

            const text = JSON.stringify(shown);

            expect(
              wordsHiddenFrom(org).filter((word) => text.includes(word)),
            ).toEqual([]);
          }
        }
      },
    );

    const asOwner = async (sql: string, values: unknown[]) => {
      await db.query("set local session_replication_role = 'replica'");
      await db.query(sql, values);
      await db.query("set local session_replication_role = 'origin'");
    };

    const shownFor = async (org: Org, worker: Worker) => {
      const care = await readShown[CARE](org, "member_care");
      const directory = await readShown[DIRECTORY](org, "development");
      const page = await readShown[RELATIONSHIPS](org, "development");

      return {
        care: care[worker.id]?.names,
        directory: directory[worker.id]?.names,
        relationships: page[worker.id],
      };
    };

    it.each(LOGINS)(
      "a worker whose name is blank is 'Name not set', and never the login's name or the alias (login: %s)",
      async (login) => {
        const worker = workerOf("A", "standard", login);

        await during(
          async () => {
            await db.query(
              "update public.parties set display_name = ' ' where id = $1",
              [worker.party],
            );
          },
          async () => {
            await expect(shownFor("A", worker)).resolves.toEqual({
              care: {
                first_name: null,
                last_name: null,
                full_name: " ",
                display_name: " ",
              },
              directory: {
                full_name: " ",
                display_name: "Name not set",
                has_profile: login !== "none",
              },
              relationships: {
                names: { displayName: "Name not set" },
                dedupeKey: `person:${worker.id}`,
              },
            });
          },
        );
      },
    );

    it.each([
      ["restricted", "none"],
      ["restricted", "member"],
      ["high_risk", "none"],
      ["high_risk", "member"],
    ] as const)(
      "a %s worker with no alias is 'Name withheld' (login: %s)",
      async (level, login) => {
        const worker = workerOf("A", level, login);

        await during(
          async () => {
            await asOwner(
              "update public.parties set public_alias = null where id = $1",
              [worker.party],
            );
          },
          async () => {
            await expect(shownFor("A", worker)).resolves.toEqual({
              care: {
                first_name: null,
                last_name: null,
                full_name: null,
                display_name: "Name withheld",
              },
              directory: {
                full_name: null,
                display_name: "Name withheld",
                has_profile: login !== "none",
              },
              relationships: {
                names: { displayName: "Name withheld" },
                dedupeKey: `person:${worker.id}`,
              },
            });
          },
        );
      },
    );

    it.each(["none", "member"] as const)(
      "a worker at a level the rule does not know is named by the alias (login: %s)",
      async (login) => {
        const worker = workerOf("A", "standard", login);

        await during(
          async () => {
            await db.query(
              "alter table public.parties drop constraint parties_security_level_check",
            );
            await asOwner(
              "update public.parties set security_level = 'not_reviewed' where id = $1",
              [worker.party],
            );
          },
          async () => {
            await expect(shownFor("A", worker)).resolves.toEqual({
              care: {
                first_name: null,
                last_name: null,
                full_name: null,
                display_name: worker.alias,
              },
              directory: {
                full_name: null,
                display_name: worker.alias,
                has_profile: login !== "none",
              },
              relationships: {
                names: { displayName: worker.alias },
                dedupeKey: `person:${worker.alias.toLowerCase()}`,
              },
            });
          },
        );
      },
    );

    it("a restricted or high-risk worker has one name on the page and in the shared alias helper", async () => {
      for (const org of ORGS) {
        const masked = workersOf(org).filter(
          (worker) => !isNamed(worker.level),
        );

        const { rows } = await db.query(
          "select w as id, private.worker_public_name_for($1, w) as name from unnest($2::uuid[]) w",
          [tenants[org], masked.map((worker) => worker.id)],
        );

        const shown = await readShown[RELATIONSHIPS](org, "finance");

        expect(
          masked.map((worker) =>
            readColumn(shown[worker.id]?.names, "displayName"),
          ),
        ).toEqual(rows.map((row) => readColumn(row, "name")));
      }
    });

    it("a masked worker stands in the list at the alias's place, not at the real name's", async () => {
      const worker = workerOf("A", "restricted", "none");
      const alias = "Zephyr";

      const others = workersOf("A").filter(({ id }) => id !== worker.id);

      await during(
        () =>
          asOwner("update public.parties set public_alias = $2 where id = $1", [
            worker.party,
            alias,
          ]),
        async () => {
          const { rows } = await relationships("A", "development");

          expect(rows.map((row) => row.displayName)).toEqual([
            ...others.map(staffSee).sort(),
            alias,
          ]);
        },
      );
    });

    const duplicates = async (org: Org) =>
      readInteger(
        readColumn(
          await relationships(org, "development"),
          "report",
          "duplicatePersonCandidates",
        ),
      );

    it("workers without a name are not duplicates of each other, and two workers with one name are", async () => {
      await expect(duplicates("A")).resolves.toBe(0);

      const named = [
        workerOf("A", "standard", "none"),
        workerOf("A", "sensitive", "none"),
        workerOf("A", "standard", "member"),
      ].map((worker) => worker.party);

      const masked = [
        workerOf("A", "restricted", "none"),
        workerOf("A", "high_risk", "none"),
      ].map((worker) => worker.party);

      await during(
        async () => {
          await db.query(
            "update public.parties set display_name = '' where id = any($1::uuid[])",
            [named],
          );
          await asOwner(
            "update public.parties set public_alias = null where id = any($1::uuid[])",
            [masked],
          );
        },
        async () => {
          await expect(duplicates("A")).resolves.toBe(0);
        },
      );
      await during(
        async () => {
          await db.query(
            "update public.parties set display_name = 'Same Name' where id = any($1::uuid[])",
            [named],
          );
        },
        async () => {
          await expect(duplicates("A")).resolves.toBe(2);
        },
      );
    });

    it("a search finds a worker by the name shown, and not by a name that is hidden", async () => {
      const found = async (search: string) => {
        const { rows } = await relationships("A", "finance", search);

        return rows.map((row) => row.recordId);
      };

      for (const worker of workersOf("A")) {
        for (const spelled of [String, withAccents]) {
          await expect(found(spelled(staffSee(worker)))).resolves.toEqual([
            worker.id,
          ]);
          await expect(found(spelled(worker.loginWord))).resolves.toEqual([]);
          await expect(
            found(
              spelled(isNamed(worker.level) ? worker.alias : worker.display),
            ),
          ).resolves.toEqual([]);
        }
      }
    });

    it("answers the same people as before: Care for care staff, the directory and the page for staff, nothing of another organization (guard)", async () => {
      const all = workersOf("A").length;

      const careRows = async (person: Person, tenant = tenants.A) =>
        await read("A", person, careSql(tenant));

      const listed = await careRows("member_care");
      expect(listed.map((row) => row.total)).toEqual(
        Array.from({ length: all }, () => all),
      );

      for (const person of [
        "development",
        "finance",
        "donor",
        "missionary",
      ] as const) {
        await expect(careRows(person), person).resolves.toEqual([]);
      }

      await expect(careRows("member_care", tenants.B)).resolves.toEqual([]);

      const theirs = workerOf("B", "standard", "none");
      await expect(
        read("A", "member_care", careSql(tenants.A, theirs.id)),
      ).resolves.toEqual([]);

      for (const person of ["donor", "missionary"] as const) {
        await expect(read("A", person, directorySql)).resolves.toEqual([]);
        await expect(relationships("A", person)).resolves.toMatchObject({
          totalCount: 0,
          rows: [],
        });
      }

      await expect(relationships("A", "finance")).resolves.toMatchObject({
        totalCount: all,
        report: { totalRows: all, domainCounts: { people: all } },
      });
      await expect(
        relationships("A", "finance", null, tenants.B),
      ).resolves.toMatchObject({ totalCount: 0, rows: [] });
    });

    it.each(LEVELS)(
      "a signed-in %s worker who asks for the Relationships page is refused, not shown a page that hides their own name (guard)",
      async (level) => {
        const worker = workerOf("A", level, "member");

        const membership = await db.query(
          "select id from authz.memberships where user_id = $1 and tenant_id = $2",
          [worker.user, tenants.A],
        );

        users.linkedWorker = worker.user;

        await expect(
          as(
            "authenticated",
            {
              sub: "linkedWorker",
              headers: {
                "x-asym-tenant": tenants.A,
                "x-asym-assignment": readText(
                  readColumn(membership.rows[0], "id"),
                ),
              },
            },
            relationshipsSql(tenants.A),
          ),
        ).resolves.toMatchObject({ rows: [], code: "42501" });
      },
    );

    it("refuses to drop the shared search functions while the Tasks page still uses them", async () => {
      await db.query("SAVEPOINT task_search");

      try {
        await expect(
          db.query(migrationBody(`${MIG}/rollback_${STAFF_SEARCH}`)),
        ).rejects.toMatchObject({ code: "2BP01" });
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT task_search");
      }
    });

    it("the rollback restores the three readers as they were, and the migration applies again", async () => {
      const definitions = async () =>
        (
          await db.query<{ text: string; body: string }>(
            `select pg_get_functiondef(p.oid) || coalesce(obj_description(p.oid), '') || coalesce(p.proacl::text, '') || p.proowner::regrole as text,
                    md5(p.prosrc) as body
               from unnest($1::text[]) with ordinality as f(signature, n)
               join pg_proc p on p.oid = f.signature::regprocedure
              order by f.n`,
            [READERS],
          )
        ).rows;

      await during(
        async () => {
          await db.query(laterWorkflowReaders.back);

          for (const later of LATER_PAGES) {
            await db.query(migrationBody(`${MIG}/rollback_${later}`));
          }
        },
        async () => {
          const installed = await definitions();

          await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));

          const before = await definitions();

          expect(before.map((row) => row.body)).toEqual([
            "80decc5d72000f2cfd2a4cd22b5fff2a",
            "1e0fa5460d1657c75757fe1424d0e002",
            "98123145da3d0ca9e7be6269cb928aa5",
          ]);
          await db.query(migrationBody(`${MIG}/${MIGRATION}`));
          await expect(definitions()).resolves.toEqual(installed);
        },
      );
    });
  },
);
