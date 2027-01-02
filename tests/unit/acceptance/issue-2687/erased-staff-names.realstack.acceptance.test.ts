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

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import { bankRow } from "../issue-1086/bank-evidence-harness";
import { linkLogin, partyOf } from "../issue-1133/people-harness";
import { named } from "../issue-1184/expense-program-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  maskedWords,
  workerNames,
} from "../issue-2678/worker-name-sweep.fixture";
import type { Org } from "../issue-2678/worker-name-sweep.fixture";
import { role, staff, worker } from "../issue-2681/wp8a-rest1-harness";
import {
  authServerDeletes,
  donorLogin,
  donorLoginZone,
  login,
} from "../issue-2683/identity-harness";
import { month, softClose } from "../issue-3702/accounting-periods-harness";
import { day, desk, imported } from "../issue-3702/bank-reconciliation-harness";
import {
  bookkeeping,
  chartOf,
  designate,
  designating,
} from "../issue-3702/chart-of-accounts-harness";
import { closed } from "../issue-3702/hard-close-harness";
import {
  OPENED_WITH,
  accept,
  changesOf,
  finishedMonth,
} from "../issue-3702/year-end-harness";
import { readColumn } from "../../../fixtures/pg-results";
import {
  accountingName,
  adminOf,
  alsoStaffInB,
  erasePerson,
  erasureWorld,
  openErasure,
  withheldIn,
} from "./erased-staff-names-harness";
import { q, uuids } from "./staff-names-harness";
import type { StaffNames } from "./staff-names-harness";

const WITHHELD = "Name withheld";

const sideOf = (f: StaffNames, org: Org) => ({
  ...f.ids[org],
  otherEntity: f.ids[org].entity,
  fund: f.ids[org].organizationFund,
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: an organization that erased a protected worker no longer shows the name of their login",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(() => db.query("begin"));

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    const rowsOf = async (f: StaffNames, org: Org, sql: string) => {
      const said = await f.ask(f.staff(org, "admin"), sql);
      expect(said.code, said.message).toBeNull();

      return said.rows;
    };

    const shownIn = async (f: StaffNames, org: Org, user: string) => {
      const [directory] = await rowsOf(
        f,
        org,
        `select display_name from public.tenant_member_directory(${q(f.ids[org].tenant)}, ${uuids([user])})`,
      );

      const [support] = await rowsOf(
        f,
        org,
        `select first_name, last_name from public.support_member_names(${q(f.ids[org].tenant)}, ${uuids([user])})`,
      );

      const [comments] = await rowsOf(
        f,
        org,
        `select first_name, last_name, full_name, avatar_url from public.admin_comment_authors(${uuids([user])})`,
      );

      return {
        directory,
        support,
        comments,
        accounting: await accountingName(db, f.ids[org].tenant, user),
      };
    };

    const memberAgain = async (f: StaffNames, org: Org, user: string) => {
      const { rowCount } = await db.query(
        "update authz.memberships set is_active = true where tenant_id = $1 and user_id = $2 and not is_active",
        [f.ids[org].tenant, user],
      );

      expect(rowCount).toBe(1);
    };

    const withheld = {
      directory: undefined,
      support: { first_name: WITHHELD, last_name: null },
      comments: {
        first_name: WITHHELD,
        last_name: null,
        full_name: WITHHELD,
        avatar_url: null,
      },
      accounting: WITHHELD,
    };

    it.each(["restricted", "high_risk"] as const)(
      "a %s worker whose login goes on in another organization",
      async (level) => {
        const f = await erasureWorld(db);
        const user = await alsoStaffInB(db, f, level);
        const names = workerNames("A", level);
        const elsewhere = await shownIn(f, "B", user);
        expect(elsewhere.accounting).toBe(names.loginDisplay);

        await expect(accountingName(db, f.ids.A.tenant, user)).resolves.toBe(
          names.publicName,
        );

        await erasePerson(db, adminOf(f, "A"), f.ids.A.workers[level].party);

        await expect(shownIn(f, "A", user)).resolves.toEqual(withheld);
        await expect(shownIn(f, "B", user)).resolves.toEqual(elsewhere);

        await db.query("savepoint member_again");
        await memberAgain(f, "A", user);
        await expect(shownIn(f, "A", user)).resolves.toEqual({
          ...withheld,
          directory: { display_name: WITHHELD },
        });

        const everybody = JSON.stringify(
          await rowsOf(
            f,
            "A",
            `select display_name from public.tenant_member_directory(${q(f.ids.A.tenant)})`,
          ),
        );

        expect(everybody).toContain(WITHHELD);
        expect(everybody).not.toContain(names.loginDisplay);
        await db.query("rollback to savepoint member_again");

        const agents = JSON.stringify(
          await rowsOf(
            f,
            "A",
            `select public.list_agents(${q(f.ids.A.tenant)}) as agents`,
          ),
        );

        expect(agents).toContain(`Agent ${level}`);
        expect(agents).toContain(WITHHELD);

        for (const word of maskedWords(names)) {
          expect(agents).not.toContain(word);
        }

        await expect(withheldIn(db, f.ids.A.tenant)).resolves.toEqual([user]);
        await expect(withheldIn(db, f.ids.B.tenant)).resolves.toEqual([]);

        const { rows: notes } = await db.query(
          "select author_profile_id from public.crm_notes where tenant_id = $1 and author_profile_id = $2",
          [f.ids.A.tenant, user],
        );

        expect(notes).toHaveLength(1);
      },
    );

    it("but shows an ordinary erased person, and keeps nothing about their login", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "sensitive");
      const before = await shownIn(f, "A", user);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.sensitive.party);
      await expect(shownIn(f, "A", user)).resolves.toMatchObject({
        support: before.support,
        accounting: before.accounting,
      });
      await expect(withheldIn(db, f.ids.A.tenant)).resolves.toEqual([]);
    });

    it("when the login was on a record merged into the protected one", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "standard");
      await db.query(
        "update public.parties set merged_into_party_id = $2 where id = $1",
        [f.ids.A.workers.standard.party, f.ids.A.workers.restricted.party],
      );
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);

      await expect(shownIn(f, "A", user)).resolves.toEqual(withheld);
      await expect(withheldIn(db, f.ids.A.tenant)).resolves.toEqual(
        [user, f.ids.A.workers.restricted.user].toSorted(),
      );
    });

    it("by any login of theirs, also after the auth server deleted the linked one, and without keeping another organization's donor login", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      const mailbox = `sweep-${user}@example.test`;
      await donorLoginZone(db);

      const here = await donorLogin(db, sideOf(f, "A"), mailbox);

      const there = await donorLogin(db, sideOf(f, "B"), mailbox);

      await db.query(
        "update public.account_links set user_id = $2 where user_id = $1 and tenant_id = $3",
        [user, here.id, f.ids.A.tenant],
      );
      await expect(accountingName(db, f.ids.A.tenant, user)).resolves.toBe(
        workerNames("A", "restricted").publicName,
      );

      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      await expect(withheldIn(db, f.ids.A.tenant)).resolves.toEqual(
        [user, here.id].toSorted(),
      );
      expect(there.id).not.toBe(here.id);

      await authServerDeletes(db, here.id);
      await expect(shownIn(f, "A", user)).resolves.toEqual({
        ...withheld,
        directory: { display_name: WITHHELD },
      });
      await expect(accountingName(db, f.ids.B.tenant, user)).resolves.toBe(
        workerNames("A", "restricted").loginDisplay,
      );
    });

    it("when the login comes back on an ordinary record, while a new protected record gives its own alias", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);

      const side = { tenant: f.ids.A.tenant, entity: f.ids.A.entity };

      const party = await partyOf(
        db,
        await worker(db, side, "standard", "Birch"),
      );

      await linkLogin(db, side.tenant, user, party);
      await memberAgain(f, "A", user);
      await expect(shownIn(f, "A", user)).resolves.toEqual({
        ...withheld,
        directory: { display_name: WITHHELD },
      });

      await db.query(
        "update public.parties set security_level = 'restricted' where id = $1",
        [party],
      );
      await expect(shownIn(f, "A", user)).resolves.toMatchObject({
        directory: { display_name: "Birch" },
        accounting: "Birch",
      });
    });

    it("in what Accounting recorded, with the author, amounts and dates unchanged", async () => {
      await openErasure(db);
      const org = await bookkeeping(db);
      const author = org.finance;
      await named(db, author.user, "Real Name");

      const party = await partyOf(
        db,
        await worker(db, org, "restricted", "Birch"),
      );

      await linkLogin(db, org.tenant, author.user, party);
      await expect(designate(db, org, designating(org))).resolves.toMatchObject(
        {
          outcome: "applied",
        },
      );

      const reader = await staff(db, org, "finance");
      const admin = await staff(db, org, "admin");
      const before = JSON.stringify(await chartOf(db, org, reader));
      expect(before).toContain('"recorded_by_name":"Birch"');

      await erasePerson(db, admin, party);

      expect(JSON.stringify(await chartOf(db, org, reader))).toBe(
        before.replaceAll('_by_name":"Birch"', `_by_name":"${WITHHELD}"`),
      );
    });

    it("lets a command read only its own organization's rows, and no role write one", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);

      for (const [org, seen] of [
        ["A", [{ user_id: user }]],
        ["B", []],
      ] as const) {
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          f.ids[org].tenant,
        ]);
        await role(db, "tenant_guard");

        const { rows } = await db.query(
          "select user_id from private.withheld_logins",
        );

        await role(db, null);
        expect(rows).toEqual(seen);
      }

      const { rows } = await db.query(
        `select r as role, p as privilege
           from unnest(array['anon','authenticated','service_role','tenant_guard']) as r,
                unnest(array['select','insert','update','delete','truncate']) as p
          where has_table_privilege(r, 'private.withheld_logins', p)
         union all
         select r, 'execute' from unnest(array['anon','authenticated','service_role','tenant_guard']) as r
          where has_function_privilege(r, 'private.withhold_logins(uuid,uuid[],uuid[])', 'execute')`,
      );

      expect(rows).toEqual([{ role: "tenant_guard", privilege: "select" }]);
    });

    it("drops the row with a login that is deleted for good", async () => {
      const f = await erasureWorld(db);
      const gone = await login(db);
      await db.query("delete from authz.memberships where user_id = $1", [
        gone.id,
      ]);
      await db.query(
        "insert into private.withheld_logins (tenant_id, user_id) values ($1, $2)",
        [f.ids.A.tenant, gone.id],
      );
      await db.query("delete from auth.users where id = $1", [gone.id]);
      await expect(withheldIn(db, f.ids.A.tenant)).resolves.toEqual([]);

      const { rows } = await db.query(
        "select count(*)::int as n from public.profiles where id = $1",
        [gone.id],
      );

      expect(readColumn(rows[0], "n")).toBe(0);
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 and AL-2683: who accepted a bank change stays withheld after an erasure that ends no login",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
      await db.query("begin");
    }, 300_000);

    afterAll(async () => {
      await db?.end();
      await copy?.drop();
    }, 60_000);

    it("in read_bank_evidence_changes and in the staff lists' own names", async () => {
      await openErasure(db);
      const books = await desk(db);
      const { org } = books;
      const { user } = org.finance;
      const { id } = await finishedMonth(db, books, -3, OPENED_WITH);
      await softClose(db, org, month(-3));
      await closed(db, org, month(-3));
      await imported(db, books, [
        bankRow(day(-3, 27), -40, "Late, a fee"),
        bankRow(day(-3, 28), 40, "Late, given back"),
      ]);
      await expect(accept(db, org, id)).resolves.toMatchObject({
        outcome: "applied",
      });
      await named(db, user, "Real Name");

      const party = await partyOf(
        db,
        await worker(db, org, "restricted", "Field partner"),
      );

      await linkLogin(db, org.tenant, user, party);

      const { rows: donorLogins } = await db.query(
        "select user_id from private.donor_logins where user_id = $1",
        [user],
      );

      expect(donorLogins).toEqual([]);

      const reader = await staff(db, org, "finance");
      const admin = await staff(db, org, "admin");

      const acceptedBy = async () =>
        JSON.stringify(await changesOf(db, org, id, reader)).match(
          /"accepted_by_name":"[^"]*"/gu,
        );

      const staffName = async () => {
        await role(db, null);

        const { rows } = await db.query(
          "select name from private.withheld_member_names($1) where user_id = $2",
          [org.tenant, user],
        );

        return rows.map((row) => readColumn(row, "name"));
      };

      await expect(acceptedBy()).resolves.toEqual([
        '"accepted_by_name":"Field partner"',
      ]);
      await expect(staffName()).resolves.toEqual(["Field partner"]);

      await expect(erasePerson(db, admin, party)).resolves.toMatchObject({
        logins_ended: 0,
      });

      await expect(acceptedBy()).resolves.toEqual([
        `"accepted_by_name":"${WITHHELD}"`,
      ]);
      await expect(staffName()).resolves.toEqual([WITHHELD]);
    });
  },
);
