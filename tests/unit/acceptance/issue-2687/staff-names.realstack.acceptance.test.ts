import { randomUUID } from "node:crypto";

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
} from "vitest";
import { z } from "zod";

import { q, seedStaffNames, shownName, uuids } from "./staff-names-harness";
import type { StaffNames } from "./staff-names-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import type { Outcome } from "../issue-2674/harness";
import {
  LEVELS,
  ORGS,
  STAFF_ROLES,
  maskedWords,
  workerNames,
  words,
} from "../issue-2678/worker-name-sweep.fixture";
import type { Level, Org } from "../issue-2678/worker-name-sweep.fixture";
import { staffWorkerName } from "../../../../packages/api/src/shared/staff-worker-name";
import { readColumn } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const partySchema = z.object({
  display_name: z.string().nullable(),
  public_alias: z.string().nullable(),
  security_level: z.string().nullable(),
});

const other = (org: Org): Org => (org === "A" ? "B" : "A");

const READERS = {
  tenant_member_directory: (f: StaffNames, org: Org) =>
    `select * from public.tenant_member_directory(${q(f.ids[org].tenant)})`,
  "tenant_member_directory of given profiles": (f: StaffNames, org: Org) =>
    `select * from public.tenant_member_directory(${q(f.ids[org].tenant)}, ${uuids(f.users(org))})`,
  support_member_names: (f: StaffNames, org: Org) =>
    `select * from public.support_member_names(${q(f.ids[org].tenant)}, ${uuids(f.users(org))})`,
  admin_comment_authors: (f: StaffNames, org: Org) =>
    `select * from public.admin_comment_authors(${uuids(f.users(org))})`,
};

const AGENTS = {
  list_agents: (f: StaffNames, org: Org) =>
    `select a ->> 'name' as agent, a ->> 'owner_name' as name
       from jsonb_array_elements(public.list_agents(${q(f.ids[org].tenant)}) -> 'agents') as a`,
  list_agent_connections: (f: StaffNames, org: Org) =>
    `select a ->> 'name' as agent, c ->> 'allowed_by_name' as name
       from jsonb_array_elements(public.list_agents(${q(f.ids[org].tenant)}) -> 'agents') as a,
            jsonb_array_elements(public.list_agent_connections(${q(f.ids[org].tenant)}, (a ->> 'agent_id')::uuid) -> 'connections') as c`,
};

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14 (FR-124): staff directories, support, comments and agents name a restricted or high-risk worker by the public alias",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let f: StaffNames;

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      f = await seedStaffNames(db);
    });

    beforeEach(async () => {
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_test");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const rowsFor = async (
      org: Org,
      sql: string,
      caller = f.staff(org, "admin"),
    ) => {
      const answer = await f.ask(caller, sql);
      expect(answer.code, answer.message).toBeNull();

      return answer.rows;
    };

    const byUser = (
      org: Org,
      level: Level,
      rows: Outcome["rows"],
      key = "profile_id",
    ) => rows.find((row) => row[key] === f.ids[org].workers[level].user);

    const noteNamed = (org: Org, level: Level) => {
      const name = workerNames(org, level).publicName;

      return { user_id: f.ids[org].workers[level].user, name, note_name: name };
    };

    it.each(Object.entries({ ...READERS, ...AGENTS }))(
      "%s shows nobody's legal name and no staff, login, designation or fund name of a protected worker, in either organization",
      async (_reader, sql) => {
        for (const org of ORGS) {
          const text = JSON.stringify(await rowsFor(org, sql(f, org)));

          for (const level of LEVELS) {
            const names = workerNames(org, level);

            for (const word of names.masked
              ? maskedWords(names)
              : words(names.legal)) {
              expect(text).not.toContain(word);
            }

            expect(text.includes(names.publicName)).toBe(names.masked);
          }
        }
      },
    );

    it("gives every staff role the same masked names, clearance or not", async () => {
      for (const role of STAFF_ROLES) {
        for (const sql of Object.values(READERS)) {
          await expect(
            rowsFor("A", sql(f, "A"), f.staff("A", role)),
          ).resolves.toEqual(await rowsFor("A", sql(f, "A")));
        }
      }
    });

    it("keeps every other field of both member directories, and the names of ordinary logins", async () => {
      for (const org of ORGS) {
        const all = await rowsFor(org, READERS.tenant_member_directory(f, org));

        const given = await rowsFor(
          org,
          READERS["tenant_member_directory of given profiles"](f, org),
        );

        expect(all).toHaveLength(1 + STAFF_ROLES.length + LEVELS.length);
        expect(given).toHaveLength(LEVELS.length);

        for (const level of LEVELS) {
          const { user, membership } = f.ids[org].workers[level];

          expect(byUser(org, level, all)).toMatchObject({
            membership_id: membership,
            user_id: user,
            display_name: shownName(org, level),
            email: `sweep-${user}@example.test`,
            role: "missionary",
            staff_role: null,
            is_tenant_admin: false,
          });
          expect(byUser(org, level, given)).toEqual({
            profile_id: user,
            display_name: shownName(org, level),
            email: `sweep-${user}@example.test`,
          });
        }

        expect(
          all.filter((row) => row.display_name === `Giver Sweep${org}`),
        ).toMatchObject([{ user_id: f.ids[org].donorUser }]);
      }
    });

    it("sorts the directory by the name it shows, so its order does not give the login name away", async () => {
      await db.query(
        "update public.profiles set display_name = 'Aaaa Login' where id = $1",
        [f.ids.A.workers.restricted.user],
      );
      await db.query(
        "update public.parties set public_alias = 'Zzzz Alias' where id = $1",
        [f.ids.A.workers.restricted.party],
      );

      const names = (
        await rowsFor("A", READERS.tenant_member_directory(f, "A"))
      ).flatMap((row) => row.display_name ?? []);

      expect(names.at(-1)).toBe("Zzzz Alias");
    });

    it("leaves a login with no name without one", async () => {
      await db.query(
        "update public.profiles set display_name = null, full_name = null, first_name = null, last_name = null where id = $1",
        [f.ids.A.workers.standard.user],
      );

      for (const [sql, key] of [
        [READERS.tenant_member_directory, "display_name"],
        [READERS["tenant_member_directory of given profiles"], "display_name"],
        [READERS.support_member_names, "first_name"],
        [READERS.admin_comment_authors, "full_name"],
      ] as const) {
        expect(
          byUser("A", "standard", await rowsFor("A", sql(f, "A"))),
        ).toMatchObject({ [key]: null });
      }

      for (const sql of Object.values(AGENTS)) {
        await expect(rowsFor("A", sql(f, "A"))).resolves.toContainEqual({
          agent: "Agent standard",
          name: null,
        });
      }
    });

    it("gives Support and comment moderation the alias in place of both name parts, and comment moderation no login photo", async () => {
      for (const org of ORGS) {
        const support = await rowsFor(
          org,
          READERS.support_member_names(f, org),
        );

        const authors = await rowsFor(
          org,
          READERS.admin_comment_authors(f, org),
        );

        for (const level of LEVELS) {
          const { user } = f.ids[org].workers[level];
          const n = workerNames(org, level);

          const parts = n.masked
            ? { first_name: n.publicName, last_name: null }
            : { first_name: n.loginFirst, last_name: n.loginLast };

          expect(byUser(org, level, support)).toEqual({
            profile_id: user,
            ...parts,
          });
          expect(byUser(org, level, authors)).toEqual({
            user_id: user,
            profile_id: user,
            ...parts,
            full_name: n.masked
              ? n.publicName
              : `${n.loginFirst} ${n.loginLast}`,
            avatar_url: n.masked
              ? null
              : `https://photos.example.test/${user}.png`,
          });
        }
      }
    });

    it.each(Object.entries(AGENTS))(
      "%s names a protected owner by the alias and every other owner by the login",
      async (_reader, sql) => {
        for (const org of ORGS) {
          const rows = await rowsFor(org, sql(f, org));
          expect(rows).toHaveLength(LEVELS.length);

          for (const level of LEVELS) {
            expect(rows).toContainEqual({
              agent: `Agent ${level}`,
              name: shownName(org, level),
            });
          }
        }
      },
    );

    it("follows the level: raising it hides the login name at once, lowering it shows it again", async () => {
      const { user, party } = f.ids.A.workers.sensitive;

      const name = async () =>
        byUser(
          "A",
          "sensitive",
          await rowsFor(
            "A",
            READERS["tenant_member_directory of given profiles"](f, "A"),
          ),
        );

      const n = workerNames("A", "sensitive");

      for (const [level, display_name] of [
        ["high_risk", n.publicName],
        ["standard", n.loginDisplay],
      ]) {
        await db.query(
          "update public.parties set security_level = $2, security_level_source = 'manual' where id = $1",
          [party, level],
        );
        await expect(name()).resolves.toMatchObject({
          profile_id: user,
          display_name,
        });
      }
    });

    it("says Name withheld for a protected worker who has no alias", async () => {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.parties set public_alias = null where id = $1",
        [f.ids.A.workers.high_risk.party],
      );
      await db.query("set local session_replication_role = origin");

      for (const sql of Object.values(READERS)) {
        expect(
          JSON.stringify(
            byUser("A", "high_risk", await rowsFor("A", sql(f, "A"))),
          ),
        ).toContain("Name withheld");
      }

      for (const sql of Object.values(AGENTS)) {
        await expect(rowsFor("A", sql(f, "A"))).resolves.toContainEqual({
          agent: "Agent high_risk",
          name: "Name withheld",
        });
      }
    });

    it("masks the separate donor login of the same protected person, and uses only the record of the organization asked", async () => {
      const { user } = f.ids.A.workers.restricted;
      const login = randomUUID();

      const address = `${login.replaceAll("-", "")}@donor-login.invalid`;

      await db.query(
        `insert into private.core_surface_hosts as h (surface, host, account_zone) values ('donor_account', 'give.example.test', 'give.example.test')
         on conflict (surface) do update set account_zone = excluded.account_zone`,
      );
      await db.query(
        "insert into private.donor_logins (tenant_id, mailbox, login_address) values ($1, $2, $3)",
        [f.ids.A.tenant, `sweep-${user}@example.test`, address],
      );
      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
        [login, address],
      );
      await db.query("delete from authz.memberships where user_id = $1", [
        login,
      ]);
      await db.query(
        "insert into authz.memberships (user_id, tenant_id, role, is_active) values ($1, $2, 'donor', true), ($3, $4, 'donor', true)",
        [login, f.ids.A.tenant, user, f.ids.B.tenant],
      );
      await db.query(
        "update public.profiles set first_name = 'Secondlogin', last_name = 'Secondlogin', full_name = 'Secondlogin', display_name = 'Secondlogin' where id = $1",
        [login],
      );

      for (const sql of [
        `select * from public.tenant_member_directory(${q(f.ids.A.tenant)})`,
        `select * from public.tenant_member_directory(${q(f.ids.A.tenant)}, ${uuids([login])})`,
        `select * from public.support_member_names(${q(f.ids.A.tenant)}, ${uuids([login])})`,
        `select * from public.admin_comment_authors(${uuids([login])})`,
      ]) {
        const text = JSON.stringify(await rowsFor("A", sql));
        expect(text).toContain(workerNames("A", "restricted").publicName);
        expect(text).not.toContain("Secondlogin");
      }

      await expect(
        rowsFor(
          "B",
          `select display_name from public.tenant_member_directory(${q(f.ids.B.tenant)}, ${uuids([user])})`,
        ),
      ).resolves.toEqual([
        { display_name: workerNames("A", "restricted").loginDisplay },
      ]);
    });

    it("names the same people by the same name as the CRM notes do", async () => {
      for (const org of ORGS) {
        const { rows } = await db.query(
          `select w.user_id, w.name, n.name as note_name
             from private.withheld_member_names($1) as w
             join private.crm_note_author_names($1, $2::uuid[]) as n on n.profile_id = w.user_id
            order by w.name`,
          [f.ids[org].tenant, f.users(org)],
        );

        expect(rows).toEqual([
          noteNamed(org, "high_risk"),
          noteNamed(org, "restricted"),
        ]);
      }
    });

    it("admits whom it admitted before: no donor, no worker, no other organization, and agents only for who manages members", async () => {
      for (const sql of Object.values({ ...READERS, ...AGENTS })) {
        for (const caller of [f.donor("A"), f.worker("A", "restricted")]) {
          await expect(f.ask(caller, sql(f, "A"))).resolves.toMatchObject({
            code: "42501",
            rows: [],
          });
        }

        const crossed = await f.ask(f.staff("A", "admin"), sql(f, other("A")));
        expect(crossed.rows).toEqual([]);
      }

      for (const sql of Object.values(AGENTS)) {
        await expect(
          f.ask(f.staff("A", "finance"), sql(f, "A")),
        ).resolves.toMatchObject({ code: "42501" });
      }
    });

    it("keeps the new projection away from every request role", async () => {
      const { rows } = await db.query(
        `select r as role from unnest(array['anon','authenticated','service_role','tenant_guard']) as r
          where has_function_privilege(r, 'private.withheld_member_names(uuid)', 'execute')`,
      );

      expect(rows).toEqual([{ role: "tenant_guard" }]);
    });

    it("has no crm_missionary_labels reader left, and the Party columns its replacement reads give staff the alias", async () => {
      const gone = await db.query(
        "select to_regprocedure('public.crm_missionary_labels(uuid,uuid[])') as reader",
      );

      expect(readColumn(gone.rows[0], "reader")).toBeNull();

      for (const level of LEVELS) {
        const [row] = await rowsFor(
          "A",
          `select p.display_name, p.public_alias, p.security_level
             from public.missionaries m join public.parties p on p.tenant_id = m.tenant_id and p.id = m.party_id
            where m.id = ${q(f.ids.A.workers[level].worker)}`,
        );

        const n = workerNames("A", level);

        expect(staffWorkerName(partySchema.parse(row))).toBe(
          n.masked ? n.publicName : n.staff,
        );
      }
    });
  },
);
