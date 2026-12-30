import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asRole,
  IN_MIGRATE_JOB,
  MIG,
  migrationBody,
} from "../issue-2674/harness";
import { REOPEN_DIRECT_READS } from "../issue-2678/close-direct-reads";
import {
  activities,
  correctGift,
  linkGift,
  makeEveryGiftPublic,
  otherPledge,
  pledges,
  quote,
  seedAnonymousGifts,
  WITHOUT_FINANCE,
} from "./anonymous-giver-fixture";
import {
  callers,
  fixtureIds,
  GIFT_CENTS,
  GIVER,
  seedPrivateRecords,
} from "./private-reads-fixture";

import type { CallerName } from "./private-reads-fixture";
import { withAccents } from "../shared/with-accents";

const MIGRATION = "20270356510000_al3552_staff_gift_giver_readers.sql";
const LATER_PAGE = "20270357290000_al2671_staff_worker_names.sql";
const MONTHLY_GIFTS = "20270357364356_al2671_monthly_commitments.sql";
const COMMITMENT_NAMES = "20270357475160_al625_commitment_names.sql";

const PAGE =
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)";

const READERS = [
  "public.staff_pledge_givers(uuid)",
  "public.staff_donor_activities(uuid,integer)",
];

const SEES_EVERY_GIVER = [
  "finance",
  "administrator",
  "operatorWithSecondFactor",
] as const;

const giver = fixtureIds.donorRecord;

const sorted = (ids: unknown[]) => ids.map(String).toSorted();

const EVERY_PLEDGE = [fixtureIds.pledge, ...Object.values(pledges)];

const NAMED_TO_EVERYONE = EVERY_PLEDGE.filter((id) => id !== pledges.withheld);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-3552: staff readers name the giver of an anonymous gift to finance staff and administrators only (real Postgres, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const as = asRole(db, fixtureIds);

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedPrivateRecords(db);
      await seedAnonymousGifts(db);
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const outcome = async (person: CallerName, sql: string) =>
      await as(
        callers[person].sub === null ? "anon" : "authenticated",
        callers[person],
        sql,
      );

    async function read(person: CallerName, sql: string) {
      const answer = await outcome(person, sql);
      expect(answer.code, `${person}: ${answer.message}`).toBeNull();

      return answer.rows;
    }

    async function during(
      change: () => Promise<void>,
      work: () => Promise<void>,
    ) {
      await db.query("savepoint al3552");

      try {
        await change();
        await work();
      } finally {
        await db.query("rollback to savepoint al3552");
      }
    }

    const setRole = async (staffRole: string) => {
      await db.query(
        "update authz.memberships set staff_role = $1::authz.staff_role where id = $2",
        [staffRole, fixtureIds.fundraiserRow],
      );
    };

    const takeAwayGiftManagement = async () => {
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
         returns text[] language sql stable parallel safe set search_path to ''
         as $$ select array['admin.dashboard.access', 'admin.crm.manage', 'admin.reports.view'] $$`,
      );
    };

    const revokeFundraiser = async () => {
      await db.query(
        "update authz.memberships set is_active = false where id = $1",
        [fixtureIds.fundraiserRow],
      );
    };

    const donorsPledges = async (person: CallerName, given = quote(giver)) =>
      sorted(
        (
          await read(
            person,
            `select pledge_id from public.staff_pledge_givers(${given}) where donor_id = ${quote(giver)}`,
          )
        ).map((row) => row.pledge_id),
      );

    const donorActivities = async (person: CallerName, limit = 50) =>
      sorted(
        (
          await read(
            person,
            `select id from public.staff_donor_activities(${quote(giver)}, ${limit})`,
          )
        ).map((row) => row.id),
      );

    describe("a pledge", () => {
      it.each(SEES_EVERY_GIVER)("names its donor to %s", async (person) => {
        await expect(donorsPledges(person)).resolves.toEqual(
          sorted(EVERY_PLEDGE),
        );
        await expect(donorsPledges(person, "")).resolves.toEqual(
          sorted(EVERY_PLEDGE),
        );
      });

      it.each(WITHOUT_FINANCE)(
        "does not name its donor to %s when every gift that names them is anonymous",
        async (staffRole) => {
          await during(
            async () => await setRole(staffRole),
            async () => {
              const open = sorted(NAMED_TO_EVERYONE);
              await expect(donorsPledges("fundraiser")).resolves.toEqual(open);
              await expect(donorsPledges("fundraiser", "")).resolves.toEqual(
                open,
              );
              await expect(
                read(
                  "fundraiser",
                  `select pledge_id, donor_id from public.staff_pledge_givers() where giver_withheld`,
                ),
              ).resolves.toEqual([
                { pledge_id: pledges.withheld, donor_id: null },
              ]);
            },
          );
        },
      );

      it("follows the same rule for a role that may not manage gifts", async () => {
        await during(takeAwayGiftManagement, async () => {
          await expect(donorsPledges("fundraiser")).resolves.toEqual(
            sorted(NAMED_TO_EVERYONE),
          );
          await expect(donorsPledges("finance")).resolves.toEqual(
            sorted(EVERY_PLEDGE),
          );
        });
      });

      const named = async (pledge: string) => {
        const [ofDonor, ofAll] = [
          await donorsPledges("fundraiser"),
          await donorsPledges("fundraiser", ""),
        ];

        expect(ofDonor).toEqual(ofAll);

        return ofDonor.includes(pledge);
      };

      it("is named while it has no gift, and follows the corrections of its only gift", async () => {
        await expect(named(pledges.withoutGifts)).resolves.toBe(true);

        for (const [name, before] of [
          ["madePublic", true],
          ["madeAnonymous", false],
        ] as const) {
          await during(
            async () => await linkGift(db, name, pledges.withoutGifts),
            async () => {
              await expect(named(pledges.withoutGifts)).resolves.toBe(before);
              await correctGift(db, name, before);
              await expect(named(pledges.withoutGifts)).resolves.toBe(!before);
            },
          );
        }
      });

      it.each([
        ["its own donor", fixtureIds.donorRecord, true],
        ["another donor", fixtureIds.otherDonorRecord, false],
        ["no donor", null, false],
      ] as const)(
        "with an anonymous gift, and an open gift of %s",
        async (_whose, donor, expected) => {
          await during(
            async () =>
              await linkGift(db, "madePublic", pledges.withheld, donor),
            async () => {
              await expect(named(pledges.withheld)).resolves.toBe(expected);
            },
          );
        },
      );

      it("is found among the pledges of the organization exactly as the rule says for each gift", async () => {
        const { rows } = await db.query(
          `select (select array_agg(distinct a.pledge_id order by a.pledge_id) from private.anonymous_gifts_of_pledges($1) a) as found,
                    (select array_agg(distinct d.pledge_id order by d.pledge_id) from public.donations d
                      where d.tenant_id = $1 and d.pledge_id is not null
                        and private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous)) as expected`,
          [fixtureIds.organization],
        );

        expect(rows).toEqual([
          {
            found: sorted([pledges.withheld, pledges.mixed]),
            expected: sorted([pledges.withheld, pledges.mixed]),
          },
        ]);
      });
    });

    describe("a donor's activities", () => {
      it.each(SEES_EVERY_GIVER)("are all listed for %s", async (person) => {
        await expect(donorActivities(person)).resolves.toEqual(
          sorted(Object.values(activities)),
        );
      });

      it.each(WITHOUT_FINANCE)(
        "leave out records of money for %s while a gift of the donor is anonymous",
        async (staffRole) => {
          await during(
            async () => await setRole(staffRole),
            async () => {
              await expect(donorActivities("fundraiser")).resolves.toEqual([
                activities.talk,
              ]);
            },
          );
          await during(
            async () => {
              await setRole(staffRole);
              await makeEveryGiftPublic(db);
            },
            async () => {
              await expect(donorActivities("fundraiser")).resolves.toEqual(
                sorted(Object.values(activities)),
              );
            },
          );
        },
      );

      it("stop at the asked number, and refuse a number that is not one", async () => {
        await expect(donorActivities("finance", 2)).resolves.toHaveLength(2);

        for (const limit of ["0", "1001", "null"]) {
          await expect(
            outcome(
              "finance",
              `select * from public.staff_donor_activities(${quote(giver)}, ${limit})`,
            ),
          ).resolves.toMatchObject({ code: "22023" });
        }
      });
    });

    describe("who is answered", () => {
      it("refuses a donor's activities to anyone but staff", async () => {
        const sql = `select * from public.staff_donor_activities(${quote(giver)})`;

        for (const person of [
          "donor",
          "worker",
          "outsider",
          "donorNamingStaffAssignment",
          "foreignStaffNamingThisOrganization",
          "visitor",
        ] as const) {
          await expect(outcome(person, sql), person).resolves.toMatchObject({
            code: "42501",
          });
        }

        await during(revokeFundraiser, async () => {
          await expect(outcome("fundraiser", sql)).resolves.toMatchObject({
            code: "42501",
          });
        });
      });

      it("names no pledge's donor to anyone but the organization's staff", async () => {
        const all = "select * from public.staff_pledge_givers()";

        for (const person of ["donor", "worker", "outsider"] as const) {
          await expect(read(person, all), person).resolves.toEqual([]);
        }

        await during(revokeFundraiser, async () => {
          await expect(read("fundraiser", all)).resolves.toEqual([]);
        });
        await expect(read("foreignStaff", all)).resolves.toEqual([]);
        await expect(outcome("visitor", all)).resolves.toMatchObject({
          code: "42501",
        });
      });

      it("gives staff of another organization none of this donor's activities", async () => {
        await expect(donorActivities("foreignStaff")).resolves.toEqual([]);
      });

      it.each(READERS)("%s is for signed-in people only", async (signature) => {
        const { rows } = await db.query(
          `select p.prosecdef, pg_get_userbyid(p.proowner)::text as owner, p.proconfig,
                    (select array_agg(r order by r) from unnest(array['anon','authenticated','service_role','tenant_guard']) r
                      where has_function_privilege(r, p.oid, 'execute')) as grantees
               from pg_proc p where p.oid = $1::regprocedure`,
          [signature],
        );

        expect(rows).toEqual([
          {
            prosecdef: true,
            owner: "postgres",
            proconfig: ['search_path=""'],
            grantees: ["authenticated"],
          },
        ]);
      });
    });

    describe("the relationships page", () => {
      const call = (search: string | null, domains: string | null) =>
        `public.crm_relationships_page(${quote(fixtureIds.organization)}, ${search ? quote(search) : "null"}, ${domains ? `array['${domains}']` : "null"}, 'createdAt', true, 0, 100, now())`;

      const pledgeRows = async (person: CallerName) =>
        await read(
          person,
          `select row ->> 'recordId' as id, row ->> 'donorId' as donor, row ->> 'displayName' as label,
                  row ->> 'primaryContactName' as contact, (row ->> 'commitmentAmountCents')::int as cents
             from jsonb_array_elements(${call(null, "pledges")} -> 'rows') as row
            where row ->> 'recordId' = any(array[${[pledges.withheld, pledges.mixed, pledges.open, otherPledge].map(quote).join(",")}])`,
        );

      const shown = (id: string, name: string, donor: string | null) => ({
        id,
        donor,
        label: `${name} pledge`,
        contact: name,
        cents: GIFT_CENTS,
      });

      it("shows every pledge and its money, and a withheld donor as Anonymous", async () => {
        const named = [pledges.open, pledges.mixed].map((id) =>
          shown(id, GIVER, giver),
        );

        const other = shown(
          otherPledge,
          "Another Giver",
          fixtureIds.otherDonorRecord,
        );

        for (const person of SEES_EVERY_GIVER) {
          await expect(pledgeRows(person)).resolves.toEqual([
            ...named,
            shown(pledges.withheld, GIVER, giver),
            other,
          ]);
        }

        for (const staffRole of WITHOUT_FINANCE) {
          await during(
            async () => await setRole(staffRole),
            async () => {
              await expect(pledgeRows("fundraiser")).resolves.toEqual([
                ...named,
                shown(pledges.withheld, "Anonymous", null),
                other,
              ]);
            },
          );
        }
      });

      it("finds a withheld pledge by its donor's name for finance only, and the open monthly gift for both", async () => {
        for (const name of [GIVER, withAccents(GIVER)]) {
          const found = `select (${call(name, "pledges")} ->> 'totalCount')::int as commitments,
                              (select array_agg(row ->> 'recordId')
                                 from jsonb_array_elements(${call(name, "pledges")} -> 'rows') as row) as ids`;

          const [finance] = await read("finance", found);
          const [fundraiser] = await read("fundraiser", found);

          expect(finance).toMatchObject({ commitments: 6 });
          expect(finance?.ids).toEqual(
            expect.arrayContaining([pledges.withheld, fixtureIds.recurring]),
          );
          expect(fundraiser).toMatchObject({ commitments: 5 });
          expect(fundraiser?.ids).toContain(fixtureIds.recurring);
          expect(fundraiser?.ids).not.toContain(pledges.withheld);
        }
      });

      it("counts and adds up the same for every staff member as before the change", async () => {
        const report = `select ${call(null, null)} -> 'report' as report, ${call(null, null)} -> 'totalCount' as n`;
        const people = ["finance", "administrator", "fundraiser"] as const;

        const reports = async () => {
          const found: unknown[] = [];

          for (const person of people) {
            found.push(await read(person, report));
          }

          return found;
        };

        const installed = await reports();

        await during(
          async () => {
            await db.query(
              migrationBody(`${MIG}/rollback_${COMMITMENT_NAMES}`),
            );
            await db.query(migrationBody(REOPEN_DIRECT_READS));
            await db.query(migrationBody(`${MIG}/rollback_${MONTHLY_GIFTS}`));
          },
          async () => {
            const now = await reports();

            await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));
            await expect(reports()).resolves.toEqual(now);
            expect(now[2]).toEqual(now[0]);
            expect(now[0]).toMatchObject([
              { report: { domainCounts: { pledges: 6 } } },
            ]);
          },
        );
        expect(installed[1]).toEqual(installed[0]);
        expect(installed[2]).toEqual(installed[0]);
        expect(installed[0]).toMatchObject([
          {
            report: {
              domainCounts: { pledges: 7 },
              activeCommitments: { monthlyGiftCount: 1 },
            },
          },
        ]);
      });
    });

    it("the rollback takes the readers away, restores the page, and the migration applies again", async () => {
      const definition = async () =>
        (
          await db.query<{ text: string }>(
            "select pg_get_functiondef($1::regprocedure) as text",
            [PAGE],
          )
        ).rows[0]?.text;

      const left = async () =>
        (
          await db.query(
            "select s from unnest($1::text[]) s where to_regprocedure(s) is not null",
            [[...READERS, "private.anonymous_gifts_of_pledges(uuid,uuid)"]],
          )
        ).rowCount;

      await during(
        async () => {
          await db.query(migrationBody(`${MIG}/rollback_${COMMITMENT_NAMES}`));
          await db.query(migrationBody(`${MIG}/rollback_${LATER_PAGE}`));
        },
        async () => {
          const installed = await definition();
          expect(installed).toContain("public.staff_pledge_givers()");

          await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));
          await expect(left()).resolves.toBe(0);
          await expect(definition()).resolves.not.toContain(
            "staff_pledge_givers",
          );
          await db.query(migrationBody(`${MIG}/${MIGRATION}`));
          await expect(left()).resolves.toBe(3);
          await expect(definition()).resolves.toBe(installed);
        },
      );
    });
  },
);
