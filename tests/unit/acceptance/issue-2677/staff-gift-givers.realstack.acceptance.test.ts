import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  asRole,
  IN_MIGRATE_JOB,
  MIG,
  migrationBody,
} from "../issue-2674/harness";
import {
  activities,
  gifts,
  linkPostedGift,
  makeEveryGiftPublic,
  OPEN_GIFTS,
  otherPledge,
  pledges,
  quote,
  seedAnonymousGifts,
  WITHHELD_GIFTS,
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

const MIGRATION = "20270312100000_al3552_staff_gift_giver_readers.sql";

const PAGE =
  "public.crm_relationships_page(uuid,text,text[],text,boolean,integer,integer,timestamptz)";

const READERS = [
  "public.staff_donor_gifts(uuid)",
  "public.staff_pledge_givers(uuid)",
  "public.staff_donor_activities(uuid,integer)",
  "public.staff_gift_command_history(uuid)",
  "public.staff_pledge_gift_history(uuid)",
];

const SEES_EVERY_GIVER = [
  "finance",
  "administrator",
  "operatorWithSecondFactor",
] as const;

const giver = fixtureIds.donorRecord;

const sorted = (ids: unknown[]) => ids.map(String).toSorted();

const giftIds = (names: readonly (keyof typeof gifts)[]) =>
  names.map((name) => gifts[name]);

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

    const donorGifts = async (person: CallerName) =>
      sorted(
        (
          await read(
            person,
            `select id from public.staff_donor_gifts(${quote(giver)})`,
          )
        ).map((row) => row.id),
      );

    const everyoneSees = [
      fixtureIds.donation,
      fixtureIds.legacyDonation,
      ...giftIds(OPEN_GIFTS),
    ];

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

    describe("a donor's gifts", () => {
      it.each(SEES_EVERY_GIVER)("are all listed for %s", async (person) => {
        await expect(donorGifts(person)).resolves.toEqual(
          sorted([...everyoneSees, ...giftIds(WITHHELD_GIFTS)]),
        );
      });

      it.each(WITHOUT_FINANCE)(
        "are listed for %s without the ones that are anonymous now",
        async (staffRole) => {
          await during(
            async () => await setRole(staffRole),
            async () => {
              await expect(donorGifts("fundraiser")).resolves.toEqual(
                sorted(everyoneSees),
              );
            },
          );
        },
      );

      it("follow the same rule for a role that may not manage gifts", async () => {
        await during(takeAwayGiftManagement, async () => {
          await expect(donorGifts("fundraiser")).resolves.toEqual(
            sorted(everyoneSees),
          );
          await expect(donorGifts("finance")).resolves.toEqual(
            sorted([...everyoneSees, ...giftIds(WITHHELD_GIFTS)]),
          );
        });
      });

      it("say which are posted and which belong to a pledge, without naming the pledge", async () => {
        const facts = await read(
          "fundraiser",
          `select id, is_posted, pledge_linked, amount::int as cents, to_jsonb(g) ? 'pledge_id' as names_pledge
             from public.staff_donor_gifts(${quote(giver)}) g
            where id = any(array[${giftIds(OPEN_GIFTS).map(quote).join(",")}]::uuid[])`,
        );

        expect(
          Object.fromEntries(facts.map(({ id, ...rest }) => [id, rest])),
        ).toEqual({
          [gifts.madePublic]: {
            is_posted: true,
            pledge_linked: false,
            cents: GIFT_CENTS,
            names_pledge: false,
          },
          [gifts.openUnderWithheldPledge]: {
            is_posted: false,
            pledge_linked: true,
            cents: GIFT_CENTS,
            names_pledge: false,
          },
          [gifts.openWithPledge]: {
            is_posted: false,
            pledge_linked: true,
            cents: GIFT_CENTS,
            names_pledge: false,
          },
        });
      });

      it("agree with the Contributions list about whose giver is withheld", async () => {
        const listed = async (person: CallerName) =>
          sorted(
            (
              await read(
                person,
                `select id from public.staff_contribution_list() where donor_id = ${quote(giver)}`,
              )
            ).map((row) => row.id),
          );

        const beingStarted: string = gifts.startedAnonymous;

        for (const person of ["finance", "fundraiser"] as const) {
          const own = await donorGifts(person);

          await expect(listed(person)).resolves.toEqual(
            own.filter((id) => id !== beingStarted),
          );
        }
      });

      it("a gift from the old intake cannot be anonymous", async () => {
        await expect(
          outcome(
            "finance",
            `select conname from pg_catalog.pg_constraint
              where conname = 'donations_identity_inputs_check' and convalidated
                and pg_catalog.pg_get_constraintdef(oid) like '%is_anonymous IS NULL%'`,
          ),
        ).resolves.toMatchObject({ rows: [{}] });

        await during(
          async () => {},
          async () => {
            await expect(
              db.query(
                "update public.donations set is_anonymous = true where id = $1",
                [fixtureIds.legacyDonation],
              ),
            ).rejects.toMatchObject({ code: "23514" });
          },
        );
      });
    });

    describe("a pledge", () => {
      it.each(SEES_EVERY_GIVER)("names its donor to %s", async (person) => {
        await expect(donorsPledges(person)).resolves.toEqual(
          sorted([fixtureIds.pledge, pledges.withheld, pledges.open]),
        );
        await expect(donorsPledges(person, "")).resolves.toEqual(
          sorted([fixtureIds.pledge, pledges.withheld, pledges.open]),
        );
      });

      it.each(WITHOUT_FINANCE)(
        "does not name its donor to %s when one of its gifts is anonymous",
        async (staffRole) => {
          await during(
            async () => await setRole(staffRole),
            async () => {
              const open = sorted([fixtureIds.pledge, pledges.open]);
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

      it.each([
        ["madeAnonymous", []],
        ["madePublic", [pledges.open]],
      ] as const)(
        "follows a correction of its gift (%s)",
        async (name, expected) => {
          await during(
            async () => await linkPostedGift(db, name, pledges.open),
            async () => {
              const named = await donorsPledges("fundraiser");

              const linked: string = pledges.open;
              expect(named.filter((id) => id === linked)).toEqual(expected);
            },
          );
        },
      );

      it("is found among the pledges of the organization exactly as the rule says for each gift", async () => {
        const [answer] = (
          await db.query(
            `select (select array_agg(p order by p) from private.pledges_with_anonymous_gift($1) p) as found,
                    (select array_agg(distinct d.pledge_id order by d.pledge_id) from public.donations d
                      where d.tenant_id = $1 and d.pledge_id is not null
                        and private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous)) as expected`,
            [fixtureIds.organization],
          )
        ).rows;

        expect(answer).toEqual({
          found: [pledges.withheld],
          expected: [pledges.withheld],
        });
      });

      it("has the same number of gifts and the same last date for every staff member", async () => {
        const history = `select gift_count::int as gifts, last_gift_date = current_date as today from public.staff_pledge_gift_history(${quote(pledges.withheld)})`;

        for (const person of ["finance", "fundraiser"] as const) {
          await expect(read(person, history)).resolves.toEqual([
            { gifts: 2, today: true },
          ]);
        }

        await expect(read("foreignStaff", history)).resolves.toEqual([
          { gifts: 0, today: null },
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

    it("the history of a gift tells what was done to it, not to whose", async () => {
      const history = `select to_jsonb(entry) - 'id' - 'created_at' as entry from public.staff_gift_command_history(${quote(gifts.postedAnonymous)}) entry`;

      const done = [
        {
          entry: {
            action: "staged_gift_donor_relinked",
            source_surface: "web",
          },
        },
      ];

      await expect(read("fundraiser", history)).resolves.toEqual(done);
      await expect(read("finance", history)).resolves.toEqual(done);
      await expect(read("foreignStaff", history)).resolves.toEqual([]);
    });

    describe("who is answered", () => {
      const calls = [
        `select * from public.staff_donor_gifts(${quote(giver)})`,
        `select * from public.staff_donor_activities(${quote(giver)})`,
        `select * from public.staff_gift_command_history(${quote(gifts.postedAnonymous)})`,
        `select * from public.staff_pledge_gift_history(${quote(pledges.withheld)})`,
      ];

      it.each(calls)("refuses anyone but staff: %s", async (sql) => {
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

      it("gives staff of another organization none of this donor's gifts and activities", async () => {
        await expect(donorGifts("foreignStaff")).resolves.toEqual([]);
        await expect(donorActivities("foreignStaff")).resolves.toEqual([]);
      });

      it.each(READERS)("%s is for signed-in people only", async (signature) => {
        const [grants] = (
          await db.query(
            `select p.prosecdef, pg_get_userbyid(p.proowner)::text as owner, p.proconfig,
                    (select array_agg(r order by r) from unnest(array['anon','authenticated','service_role','tenant_guard']) r
                      where has_function_privilege(r, p.oid, 'execute')) as grantees
               from pg_proc p where p.oid = $1::regprocedure`,
            [signature],
          )
        ).rows;

        expect(grants).toEqual({
          prosecdef: true,
          owner: "postgres",
          proconfig: ['search_path=""'],
          grantees: ["authenticated"],
        });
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
            where row ->> 'recordId' = any(array[${[pledges.withheld, pledges.open, otherPledge].map(quote).join(",")}])`,
        );

      const shown = (id: string, name: string, donor: string | null) => ({
        id,
        donor,
        label: `${name} pledge`,
        contact: name,
        cents: GIFT_CENTS,
      });

      it("shows every pledge and its money, and a withheld donor as Anonymous", async () => {
        const open = shown(pledges.open, GIVER, giver);

        const other = shown(
          otherPledge,
          "Another Giver",
          fixtureIds.otherDonorRecord,
        );

        for (const person of SEES_EVERY_GIVER) {
          await expect(pledgeRows(person)).resolves.toEqual([
            open,
            shown(pledges.withheld, GIVER, giver),
            other,
          ]);
        }

        for (const staffRole of WITHOUT_FINANCE) {
          await during(
            async () => await setRole(staffRole),
            async () => {
              await expect(pledgeRows("fundraiser")).resolves.toEqual([
                open,
                shown(pledges.withheld, "Anonymous", null),
                other,
              ]);
            },
          );
        }
      });

      it("finds a withheld pledge by its donor's name for finance only", async () => {
        const found = `select (${call(GIVER, "pledges")} ->> 'totalCount')::int as pledges`;

        await expect(read("finance", found)).resolves.toEqual([{ pledges: 3 }]);
        await expect(read("fundraiser", found)).resolves.toEqual([
          { pledges: 2 },
        ]);
      });

      it("counts and adds up the same for every staff member as before the change", async () => {
        const report = `select ${call(null, null)} -> 'report' as report, ${call(null, null)} -> 'totalCount' as n`;
        const people = ["finance", "administrator", "fundraiser"] as const;
        const now: unknown[] = [];

        for (const person of people) {
          now.push(await read(person, report));
        }

        await during(
          async () => {
            await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));
          },
          async () => {
            const before: unknown[] = [];

            for (const person of people) {
              before.push(await read(person, report));
            }

            expect(now).toEqual(before);
          },
        );
        expect(now[2]).toEqual(now[0]);
        expect(now[0]).toMatchObject([
          { report: { domainCounts: { pledges: 4 } } },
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
            [[...READERS, "private.pledges_with_anonymous_gift(uuid,uuid)"]],
          )
        ).rowCount;

      const installed = await definition();
      expect(installed).toContain("public.staff_pledge_givers()");

      await during(
        async () => {
          await db.query(migrationBody(`${MIG}/rollback_${MIGRATION}`));
        },
        async () => {
          await expect(left()).resolves.toBe(0);
          await expect(definition()).resolves.not.toContain(
            "staff_pledge_givers",
          );
          await db.query(migrationBody(`${MIG}/${MIGRATION}`));
          await expect(left()).resolves.toBe(6);
          await expect(definition()).resolves.toBe(installed);
        },
      );
    });
  },
);
