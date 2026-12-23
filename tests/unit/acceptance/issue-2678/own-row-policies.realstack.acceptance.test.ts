import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  caller,
  fixtureIds,
  fixtureSql,
} from "./harness";
import type { Ids } from "./harness";
import {
  readColumn,
  readText,
  readRowId,
  readStrings,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const OLD_OWN_DONOR =
  "donor_id IN (SELECT d.id FROM public.donors AS d WHERE d.tenant_id = (SELECT authz.current_tenant_id()) AND d.profile_id IN (SELECT authz.caller_profile_ids()))";

const OLD_OWN_MISSIONARY =
  "missionary_id IN (SELECT m.id FROM public.missionaries AS m WHERE m.profile_id IN (SELECT authz.caller_profile_ids()))";

const OLD_POLICIES = {
  donors: [
    "donors owner or staff select",
    "(tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')) OR ((SELECT authz.assignment_is('donor')) AND profile_id IN (SELECT authz.caller_profile_ids()))))",
    null,
  ],
  donations: [
    "donations owner or staff select",
    `(tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')) OR ((SELECT authz.assignment_is('donor')) AND ${OLD_OWN_DONOR}) OR ((SELECT authz.assignment_is('missionary')) AND ${OLD_OWN_MISSIONARY})))`,
    null,
  ],
  donor_pledges: [
    "donor pledges owner or staff select",
    `(tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')) OR ((SELECT authz.assignment_is('donor')) AND ${OLD_OWN_DONOR}) OR ((SELECT authz.assignment_is('missionary')) AND ${OLD_OWN_MISSIONARY})))`,
    null,
  ],
  donor_activities: [
    "donor activities owner or staff select",
    "EXISTS (SELECT 1 FROM public.donors AS d WHERE d.id = donor_activities.donor_id AND d.tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')) OR ((SELECT authz.assignment_is('donor')) AND d.profile_id IN (SELECT authz.caller_profile_ids()))))",
    null,
  ],
  missionaries: [
    "missionaries own row key read",
    "tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('missionary')) AND profile_id IN (SELECT authz.caller_profile_ids())",
    null,
  ],
  follows: [
    "tenant scoped own or staff read",
    `tenant_id = (SELECT authz.current_tenant_id()) AND ((SELECT authz.assignment_is('staff')) OR ((SELECT authz.assignment_is('donor')) AND ${OLD_OWN_DONOR}))`,
    null,
  ],
  donor_feed_preferences: [
    "donor_feed_preferences_own_select",
    `tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.assignment_is('donor')) AND ${OLD_OWN_DONOR}`,
    null,
  ],
} satisfies Record<string, [string, string, string | null]>;

const CLOSED_READS: Partial<Record<keyof typeof OLD_POLICIES, string[]>> = {
  donations: ["donor", "missionary"],
  donor_pledges: ["donor"],
  donor_activities: ["donor"],
};

const FIXTURE_ROWS = {
  donors: ["dA", "dAB", "dC", "d2"],
  donations: ["gA", "gC", "g2", "gB"],
  donor_pledges: ["plA", "plC", "pl2", "plB"],
  donor_activities: ["aA", "aC", "a2", "aB"],
  missionaries: ["mA", "mB", "m2"],
  follows: ["fA", "fC", "f2", "fB"],
  donor_feed_preferences: ["pfA", "pfC", "pf2", "pfB"],
  parties: ["pDA", "pDAB", "pDC", "pD2", "pMA", "pMB", "pM2"],
} satisfies Record<string, (keyof Ids)[]>;

describe.skipIf(!ADMIN_URL)(
  "AL-2678 own-row policies through account links (plan WP5, brief section B)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = fixtureIds();
    const queryAs = asRole(db, id);

    const name = Object.fromEntries(Object.entries(id).map(([k, v]) => [v, k]));

    const who = {
      donorA: caller(id, "UDA", "mDA", "TA"),
      donorAinB: caller(id, "UDA", "mDAB", "TB"),
      donorAforgedB: caller(id, "UDA", "mDAB", "TA"),
      claimed: caller(id, "UDC", "mDC", "TA"),
      donor2: caller(id, "UD2", "mD2", "TA"),
      missionary: caller(id, "UM", "mM", "TA"),
      missionaryInB: caller(id, "UM", "mMB", "TB"),
      missionary2: caller(id, "UM2", "mM2", "TA"),
      staff: caller(id, "US", "mS", "TA"),
      staffB: caller(id, "UBS", "mBS", "TB"),
    };

    type Who = keyof typeof who;

    const roleOf = {
      donorA: "donor",
      donorAinB: "donor",
      donorAforgedB: "donor",
      claimed: "donor",
      donor2: "donor",
      missionary: "missionary",
      missionaryInB: "missionary",
      missionary2: "missionary",
      staff: "staff",
      staffB: "staff",
    } satisfies Record<Who, string>;

    function closedRoles(table: string): string[] {
      return Object.entries(CLOSED_READS).flatMap(([closed, roles]) =>
        closed === table ? roles : [],
      );
    }

    function isCallerName(label: string): label is Who {
      return Object.hasOwn(who, label);
    }

    function callerName(label: string) {
      if (!isCallerName(label)) {
        throw new Error(`Unknown caller ${label}`);
      }

      return label;
    }

    async function visible(person: Who, table: string) {
      function isFixtureTable(
        tableName: string,
      ): tableName is keyof typeof FIXTURE_ROWS {
        return Object.hasOwn(FIXTURE_ROWS, tableName);
      }

      if (!isFixtureTable(table)) {
        throw new Error(`No rows for ${table}`);
      }

      const fixture = FIXTURE_ROWS[table];

      const rows = fixture.map((k) => `'${id[k]}'`).join(", ");

      const result = await queryAs(
        "authenticated",
        who[person],
        `select id from public.${table} where id in (${rows})`,
      );

      expect(
        result.code,
        `${person} on ${table}: ${result.message}`,
      ).toBeNull();

      return result.rows.map((r) => readText(name[readRowId(r)])).sort();
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const expected = {
      donors: {
        donorA: ["dA"],
        claimed: ["dC"],
        donor2: ["d2"],
        donorAinB: ["dAB"],
        donorAforgedB: [],
        missionary: [],
        staff: ["d2", "dA", "dC"],
        staffB: ["dAB"],
      },
      donations: {
        donorA: [],
        claimed: [],
        donor2: [],
        donorAinB: [],
        donorAforgedB: [],
        missionary: [],
        missionary2: [],
        missionaryInB: [],
        staff: ["g2", "gA", "gC"],
        staffB: ["gB"],
      },
      donor_pledges: {
        donorA: [],
        claimed: [],
        donor2: [],
        donorAinB: [],
        donorAforgedB: [],
        missionary: ["plA"],
        missionary2: ["pl2", "plC"],
        missionaryInB: ["plB"],
        staff: ["pl2", "plA", "plC"],
        staffB: ["plB"],
      },
      donor_activities: {
        donorA: [],
        claimed: [],
        donor2: [],
        donorAinB: [],
        donorAforgedB: [],
        missionary: [],
        staff: ["a2", "aA", "aC"],
        staffB: ["aB"],
      },
      missionaries: {
        missionary: ["mA"],
        missionary2: ["m2"],
        missionaryInB: ["mB"],
        donorA: [],
        staff: ["m2", "mA"],
        staffB: ["mB"],
      },
      follows: {
        donorA: ["fA"],
        claimed: ["fC"],
        donor2: ["f2"],
        donorAinB: ["fB"],
        donorAforgedB: [],
        missionary: [],
        staff: ["f2", "fA", "fC"],
        staffB: ["fB"],
      },
      donor_feed_preferences: {
        donorA: ["pfA"],
        claimed: ["pfC"],
        donor2: ["pf2"],
        donorAinB: ["pfB"],
        donorAforgedB: [],
        missionary: [],
        staff: [],
        staffB: [],
      },
      parties: {
        donorA: ["pDA"],
        claimed: ["pDC"],
        donor2: ["pD2"],
        donorAinB: ["pDAB"],
        donorAforgedB: [],
        missionary: ["pMA"],
        missionary2: ["pM2"],
        missionaryInB: ["pMB"],
        staff: ["pD2", "pDA", "pDC", "pM2", "pMA"],
        staffB: ["pDAB", "pMB"],
      },
    } satisfies Record<string, Partial<Record<Who, string[]>>>;

    it("account_links: the owner reads their own link (claimed and backfilled), another user of the tenant and the same user in another tenant read none of it, a forged header reads nothing, and staff read every link of their own tenant only", async () => {
      const cells: Partial<Record<Who, string[]>> = {
        donorA: ["pDA"],
        claimed: ["pDC"],
        donor2: ["pD2"],
        donorAinB: ["pDAB"],
        donorAforgedB: [],
        missionary: ["pMA"],
        missionary2: ["pM2"],
        missionaryInB: ["pMB"],
        staff: ["pD2", "pDA", "pDC", "pM2", "pMA"],
        staffB: ["pDAB", "pMB"],
      };

      for (const [person, rows] of Object.entries(cells)) {
        const result = await queryAs(
          "authenticated",
          who[callerName(person)],
          `select party_id from public.account_links where tenant_id in ('${id.TA}', '${id.TB}')`,
        );

        expect(result.code, `${person}: ${result.message}`).toBeNull();
        expect(
          result.rows
            .map((r) => readText(name[readText(readColumn(r, "party_id"))]))
            .sort(),
          person,
        ).toEqual(rows);
      }
    });

    it.each(Object.entries(expected))(
      "%s: the owner reads their row (claimed with profile_id empty, and backfilled), another user of the tenant and the same user in another tenant read none of it, and the staff branch keeps its tenant (AL-2671: donations, donor_activities and donor_pledges answer a donor no row, and donations a missionary none; they read them through the gated readers)",
      async (table, cells) => {
        for (const [person, rows] of Object.entries(cells)) {
          await expect(
            visible(callerName(person), table),
            person,
          ).resolves.toEqual(rows);
        }
      },
    );

    it("the claimed donor's row names no profile; every own-row policy names account_links and party_id, never profile_id (AL-2671: the donations and donor_activities policies have no own-row branch left, and donor_pledges has the missionary's alone)", async () => {
      const donor = await db.query(
        "select profile_id from public.donors where id = $1",
        [id.dC],
      );

      expect(donor.rows).toEqual([{ profile_id: null }]);

      const policies = await db.query<{
        tablename: string;
        policyname: string;
        text: string;
      }>(`select tablename, policyname, coalesce(qual, '') || ' ' || coalesce(with_check, '') as text
        from pg_policies where schemaname = 'public' and (tablename, policyname) in (
          ('donors', 'donors owner or staff select'),
          ('donations', 'donations owner or staff select'),
          ('donor_pledges', 'donor pledges owner or staff select'),
          ('donor_activities', 'donor activities owner or staff select'),
          ('missionaries', 'missionaries own row key read'),
          ('follows', 'tenant scoped own or staff read'),
          ('donor_feed_preferences', 'donor_feed_preferences_own_select'),
          ('donor_feed_preferences', 'donor_feed_preferences_own_insert'),
          ('donor_feed_preferences', 'donor_feed_preferences_own_update'))
        order by policyname`);

      expect(policies.rows).toHaveLength(9);

      for (const p of policies.rows) {
        expect(p.text, p.policyname).not.toMatch(
          /profile_id|caller_profile_ids/,
        );
      }

      const ownRowSources = policies.rows.map((p) => [
        p.policyname,
        ...new Set(
          p.text.match(/account_links|caller_missionary_ids|caller_donor_ids/g),
        ),
      ]);

      expect(ownRowSources).toEqual([
        ["donations owner or staff select"],
        ["donor activities owner or staff select"],
        ["donor pledges owner or staff select", "caller_missionary_ids"],
        ["donor_feed_preferences_own_insert", "caller_donor_ids"],
        ["donor_feed_preferences_own_select", "caller_donor_ids"],
        ["donor_feed_preferences_own_update", "caller_donor_ids"],
        ["donors owner or staff select", "account_links"],
        ["missionaries own row key read", "account_links"],
        ["tenant scoped own or staff read", "caller_donor_ids"],
      ]);
    });

    it("compared with the policies of the base, every caller but the claimed donor reads exactly the same rows, and the claimed donor gains only their own (D-18, AL-2675: the base's texts lose their super-admin branch, whose function WP2c rest B dropped; no fixture caller's profile says super_admin, so each comparison reads the same rows with or without it; AL-2671: a donor or missionary whose direct read is closed reads no row now, and their own under the base's text)", async () => {
      for (const [table, [policy, using]] of Object.entries(OLD_POLICIES)) {
        const closed = closedRoles(table);
        const people = Object.keys(who).map(callerName);
        const now: Record<string, string[]> = {};

        for (const person of people) {
          now[person] = await visible(person, table);
        }

        await db.query("savepoint old_policy");
        const before: Record<string, string[]> = {};

        try {
          await db.query(
            `alter policy "${policy}" on public.${table} using (${using})`,
          );

          for (const person of people) {
            before[person] = await visible(person, table);
          }
        } finally {
          await db.query("rollback to savepoint old_policy");
        }

        const { claimed, ...unchanged } = before;
        expect(claimed, `${table} claimed before`).toEqual([]);
        expect(
          readStrings(now.claimed).length,
          `${table} claimed now`,
        ).toBeLessThanOrEqual(1);

        for (const [person, rows] of Object.entries(unchanged)) {
          expect(now[person], `${table} ${person}`).toEqual(
            closed.includes(roleOf[callerName(person)]) ? [] : rows,
          );
        }

        for (const role of closed) {
          expect(
            Object.entries(before).filter(
              ([person, rows]) =>
                roleOf[callerName(person)] === role && rows.length > 0,
            ).length,
            `${table} ${role} before`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    });

    it("for every seeded membership, each own-row table reads the same rows under the base's policy and the new one, except the seeded donor record linked without a profile, which only its own login gains (D-18, AL-2675: the base's texts lose their super-admin branch, as above; AL-2671: a donor or missionary whose direct read is closed loses every row of it)", async () => {
      const seeded = {
        owner: "11111111-1111-1111-1111-111111111111",
        morgan: "33333333-3333-3333-3333-333333333333",
        riley: "44444444-4444-4444-4444-444444444444",
        sam: "57000000-0000-4000-8000-000000000001",
      };

      const linkOnlyDonor = "30000000-0000-0000-0000-000000000016";
      const seededAs = asRole(db, seeded);

      const rows = await db.query<{
        user_id: string;
        tenant_id: string;
        id: string;
        role: string;
      }>(
        "select user_id, tenant_id, id, role::text from authz.memberships where user_id = any($1::uuid[]) and is_active order by user_id, tenant_id, role",
        [Object.values(seeded)],
      );

      expect(rows.rows.length).toBeGreaterThanOrEqual(8);

      const byUser = Object.fromEntries(
        Object.entries(seeded).map(([k, v]) => [v, k]),
      );

      const read = async (table: string) => {
        const out: Record<string, string[]> = {};

        for (const m of rows.rows) {
          const result = await seededAs(
            "authenticated",
            {
              sub: byUser[m.user_id],
              headers: {
                "x-asym-tenant": m.tenant_id,
                "x-asym-assignment": m.id,
              },
            },
            `select id from public.${table} order by id`,
          );

          expect(result.code, result.message).toBeNull();
          out[m.id] = result.rows.map((r) => readRowId(r));
        }

        return out;
      };

      for (const [table, [policy, using]] of Object.entries(OLD_POLICIES)) {
        const now = await read(table);
        await db.query("savepoint seeded_old_policy");
        let before: Record<string, string[]> = {};

        try {
          await db.query(
            `alter policy "${policy}" on public.${table} using (${using})`,
          );
          before = await read(table);
        } finally {
          await db.query("rollback to savepoint seeded_old_policy");
        }

        for (const m of rows.rows) {
          const gained = readStrings(now[m.id]).filter(
            (r) => !readStrings(before[m.id]).includes(r),
          );

          const lost = readStrings(before[m.id]).filter(
            (r) => !readStrings(now[m.id]).includes(r),
          );

          expect(lost, `${table} ${byUser[m.user_id]} lost`).toEqual(
            closedRoles(table).includes(m.role) ? before[m.id] : [],
          );
          expect(gained, `${table} ${byUser[m.user_id]} gained`).toEqual(
            table === "donors" &&
              m.user_id === seeded.riley &&
              readStrings(now[m.id]).includes(linkOnlyDonor)
              ? [linkOnlyDonor]
              : [],
          );
        }
      }
    });

    it("donor_feed_preferences writes: the owner inserts and updates their own row; another donor's, another tenant's and a staff member's are refused", async () => {
      const write = (person: Who, sql: string) =>
        queryAs("authenticated", who[person], sql);

      await db.query("savepoint writes");

      try {
        await db.query(
          `delete from public.donor_feed_preferences where id in ('${id.pfC}', '${id.pfA}')`,
        );
        expect(
          (
            await write(
              "claimed",
              `insert into public.donor_feed_preferences (tenant_id, donor_id) values ('${id.TA}', '${id.dC}') returning donor_id`,
            )
          ).rows,
        ).toEqual([{ donor_id: id.dC }]);

        for (const [person, tenant, donor] of [
          ["claimed", id.TA, id.d2],
          ["claimed", id.TB, id.dAB],
          ["claimed", id.TB, id.dC],
          ["staff", id.TA, id.dA],
          ["missionary", id.TA, id.dA],
        ] satisfies [Who, string, string][]) {
          expect(
            (
              await write(
                person,
                `insert into public.donor_feed_preferences (tenant_id, donor_id) values ('${tenant}', '${donor}')`,
              )
            ).code,
            `${person} inserts for ${name[donor]} in ${name[tenant]}`,
          ).toBe("42501");
        }

        expect(
          (
            await write(
              "donor2",
              `update public.donor_feed_preferences set updated_at = now() where id = '${id.pf2}' returning id`,
            )
          ).rows,
        ).toEqual([{ id: id.pf2 }]);

        for (const person of [
          "claimed",
          "staff",
          "missionary",
          "donorAinB",
        ] satisfies Who[]) {
          const updated = await write(
            person,
            `update public.donor_feed_preferences set updated_at = now() where id = '${id.pf2}' returning id`,
          );

          expect(
            updated.code,
            `${person} updates the second donor's row: ${updated.message}`,
          ).toBeNull();
          expect(
            updated.rows,
            `${person} updates the second donor's row`,
          ).toEqual([]);
        }

        for (const set of [
          `donor_id = '${id.dC}'`,
          `tenant_id = '${id.TB}'`,
          `tenant_id = '${id.TB}', donor_id = '${id.dAB}'`,
        ]) {
          expect(
            (
              await write(
                "donor2",
                `update public.donor_feed_preferences set ${set} where id = '${id.pf2}'`,
              )
            ).code,
            set,
          ).toBe("42501");
        }
      } finally {
        await db.query("rollback to savepoint writes");
      }
    });
  },
);
