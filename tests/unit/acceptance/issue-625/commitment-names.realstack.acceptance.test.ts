import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { z } from "zod";
import { party } from "../issue-570/harness";
import { graph, id, literal, tenant } from "../issue-608/harness";
import {
  otherPledge,
  pledges,
  seedAnonymousGifts,
} from "../issue-2677/anonymous-giver-fixture";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migration job supplies a database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

const record = z.object({
  recordId: z.string(),
  displayName: z.string().nullable(),
  primaryContactName: z.string().nullable(),
  location: z.string().nullable(),
  secondaryLabel: z.string().nullable(),
  dedupeKey: z.string().nullable(),
  recordKind: z.string(),
  donorId: z.string().nullable(),
  commitmentAmountCents: z.number().nullable(),
});

const documentSchema = z.object({
  totalCount: z.number(),
  rows: z.array(record),
  report: z.object({
    domainCounts: z.object({
      pledges: z.number(),
    }),
    activeCommitments: z.object({
      pledgeCount: z.number(),
      monthlyGiftCount: z.number(),
      unknownFrequencyCount: z.number(),
      monthlyByCurrency: z.array(
        z.object({
          currency: z.string(),
          monthlyCents: z.number(),
          pledgeCount: z.number(),
        }),
      ),
    }),
  }),
});

describe.skipIf(!ADMIN_URL)("AL-625 CRM commitment names", () => {
  const { db, read, setup } = graph();
  const donor = id.donorRecord;
  const otherTenant = id.otherOrganization;

  async function queryPage(
    term: string | null = null,
    who:
      | "finance"
      | "care"
      | "foreignStaff"
      | "administrator"
      | "fundraiser" = "care",
    domains = "{}",
    targetTenant = who === "foreignStaff" ? otherTenant : tenant,
  ) {
    const sql = `select public.crm_relationships_page('${targetTenant}',${literal(term)},'${domains}'::text[],'displayName',false,0,100,now()) as doc`;
    const result = await read(sql, who);

    return documentSchema.parse(result[0]?.doc);
  }

  async function page(
    term: string | null = null,
    who:
      | "finance"
      | "care"
      | "foreignStaff"
      | "administrator"
      | "fundraiser" = "care",
    domains = "{}",
    targetTenant = who === "foreignStaff" ? otherTenant : tenant,
  ) {
    return (await queryPage(term, who, domains, targetTenant)).rows;
  }

  async function name(
    displayName = "José Example",
    organization = "Orgmarker Corp",
  ) {
    await seedAnonymousGifts(db);
    await db.query(
      "update donors set name=$2,organization=$3,type='individual',spouse='Spousemarker',location='Townmarker' where id=$1",
      [donor, displayName, organization],
    );
    await db.query("update parties set display_name=$2 where id=$1", [
      donor,
      displayName,
    ]);
  }

  async function protect(
    person = donor,
    level: "restricted" | "high_risk" = "restricted",
    alias: string | null = "Team Birch",
  ) {
    await db.query("set local session_replication_role=replica");
    await db.query(
      "update parties set security_level=$2,security_level_source='manual',public_alias=$3 where id=$1",
      [person, level, alias],
    );
    await db.query("set local session_replication_role=origin");
  }

  async function insertMonthly(
    targetTenant: string,
    donorId: string,
    amountCents: number,
    groupId = randomUUID(),
    anonymous = false,
  ) {
    const lineId = randomUUID();
    const cohortId = randomUUID();
    const legId = randomUUID();
    const entityId = randomUUID();
    const bindingId = randomUUID();

    await db.query(
      `insert into recurring_groups(id,tenant_id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
       values ($1,$2,$3,$4,$5,'acct_al625',false,'usd','monthly',false,'card',$6,'website',$7,$8,false,'active',1)`,
      [
        groupId,
        targetTenant,
        donorId,
        entityId,
        bindingId,
        anonymous,
        `k_${groupId}`,
        `r_${groupId}`,
      ],
    );
    const targetWorker = randomUUID();

    await db.query(
      `insert into recurring_lines(id,tenant_id,group_id,legal_entity_id,missionary_id,line_num,is_fee_cover,status) values ($1,$2,$3,$4,$5,1,false,'active')`,
      [lineId, targetTenant, groupId, entityId, targetWorker],
    );
    await db.query(
      `insert into recurring_line_terms(tenant_id,group_id,line_id,missionary_id,term_rev,version_num,is_fee_cover,amount_cents,effective_date,by_kind) values ($1,$2,$3,$4,1,1,false,$5,current_date,'intake')`,
      [targetTenant, groupId, lineId, targetWorker, amountCents],
    );
    await db.query(
      `insert into recurring_cohorts(id,tenant_id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev) values ($1,$2,$3,$4,'acct_al625',false,'managed',1)`,
      [cohortId, targetTenant, groupId, bindingId],
    );
    await db.query(
      `insert into recurring_execution_legs(id,tenant_id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,is_current) values ($1,$2,$3,0,1,'acct_al625',false,$4,true)`,
      [legId, targetTenant, cohortId, `sub_${groupId.replaceAll("-", "")}`],
    );

    return groupId;
  }

  async function seedBookends() {
    await db.query("update donors set name='Aaron Open' where id=$1", [
      id.otherDonorRecord,
    ]);
    await db.query("update parties set display_name='Aaron Open' where id=$1", [
      id.otherDonorRecord,
    ]);

    const zora = await party(db, "person", tenant);
    const zoraPledge = randomUUID();
    const zoraMonthly = randomUUID();

    await db.query("set local session_replication_role=replica");
    await db.query(
      "insert into donors(id,tenant_id,party_id,name,type,status) values ($1,$2,$1,'Zora Open','individual','active')",
      [zora, tenant],
    );
    await db.query(
      "insert into donor_pledges(id,tenant_id,donor_id,amount,currency,frequency,status) values ($1,$2,$3,4100,'usd','monthly','active')",
      [zoraPledge, tenant, zora],
    );
    await insertMonthly(tenant, zora, 4200, zoraMonthly, false);
    await db.query("set local session_replication_role=origin");

    return { aaronPledge: otherPledge, zoraPledge, zoraMonthly };
  }

  async function seedForeignCommitments(level: "restricted" | "high_risk") {
    const openDonor = await party(db, "person", otherTenant);
    const hiddenDonor = await party(db, "person", otherTenant);
    const openPledgeId = randomUUID();
    const openMonthlyId = randomUUID();
    const hiddenPledgeId = randomUUID();
    const hiddenMonthlyId = randomUUID();

    await db.query("set local session_replication_role=replica");
    await db.query(
      "update parties set display_name='Foreign Standard',security_level='standard',security_level_source='manual' where id=$1",
      [openDonor],
    );
    await db.query(
      "update parties set display_name='Zzz Foreign Hidden',security_level=$2,security_level_source='manual',public_alias='Zzz Foreign Alias' where id=$1",
      [hiddenDonor, level],
    );
    await db.query(
      "insert into donors(id,tenant_id,party_id,name,organization,type,status) values ($1,$2,$1,'Foreign Standard','Foreign Open Org','individual','active'),($3,$2,$3,'Zzz Foreign Hidden','Foreign Secret Corp','individual','active')",
      [openDonor, otherTenant, hiddenDonor],
    );
    await db.query(
      "insert into donor_pledges(id,tenant_id,donor_id,amount,currency,frequency,status) values ($1,$2,$3,3100,'usd','monthly','active'),($4,$2,$5,3200,'usd','monthly','active')",
      [openPledgeId, otherTenant, openDonor, hiddenPledgeId, hiddenDonor],
    );
    await insertMonthly(otherTenant, openDonor, 3300, openMonthlyId, false);
    await insertMonthly(otherTenant, hiddenDonor, 3400, hiddenMonthlyId, false);
    await db.query("set local session_replication_role=origin");

    return {
      openDonor,
      hiddenDonor,
      openPledgeId,
      openMonthlyId,
      hiddenPledgeId,
      hiddenMonthlyId,
    };
  }

  it.each(["standard", "sensitive"])(
    "preserves the %s giver and contact across pledges and monthly gifts, even with decomposed accents",
    (level) =>
      setup(async () => {
        await name();
        await db.query(
          "update parties set security_level=$2,security_level_source='manual' where id=$1",
          [donor, level],
        );
        const result = await page("Jose\u0301");

        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: pledges.open,
            displayName: "José Example pledge",
            primaryContactName: "José Example",
            donorId: donor,
          }),
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: id.recurring,
            displayName: "José Example monthly gift",
            primaryContactName: "José Example",
            donorId: donor,
          }),
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: donor,
            recordKind: "person",
            donorId: donor,
            location: "Townmarker",
            primaryContactName: "Spousemarker",
          }),
        );
        expect(result).toContainEqual(
          expect.objectContaining({
            recordId: donor,
            recordKind: "household",
            donorId: donor,
          }),
        );
        await db.query("update donors set name='Νίκος' where id=$1", [donor]);

        const greek = await page("Νι\u0301κος");
        expect(greek).toContainEqual(
          expect.objectContaining({
            recordId: pledges.open,
            primaryContactName: "Νίκος",
            donorId: donor,
          }),
        );
        expect(greek).toContainEqual(
          expect.objectContaining({
            recordId: id.recurring,
            primaryContactName: "Νίκος",
            donorId: donor,
          }),
        );
      }),
  );

  it.each(["restricted", "high_risk"] as const)(
    "keeps a %s giver anonymous on both pledges and monthly gifts in both organizations, without alias, org name, donorId or sort hint",
    (level) =>
      setup(async () => {
        await name("Zzz Protected", "Orgmarker Corp");
        const { aaronPledge, zoraPledge } = await seedBookends();
        await protect(donor, level, "Zzz Birch");
        await db.query("update donors set type='church' where id=$1", [donor]);
        const foreign = await seedForeignCommitments(level);

        const careDoc = await queryPage(null, "care", "{pledges}");
        const financeDoc = await queryPage(null, "finance", "{pledges}");

        for (const doc of [careDoc, financeDoc]) {
          expect(
            doc.rows.find((row) => row.recordId === pledges.open),
          ).toMatchObject({
            displayName: "Anonymous pledge",
            primaryContactName: "Anonymous",
            donorId: null,
          });
          expect(
            doc.rows.find((row) => row.recordId === pledges.withheld),
          ).toMatchObject({
            displayName: "Anonymous pledge",
            primaryContactName: "Anonymous",
            donorId: null,
          });
          expect(
            doc.rows.find((row) => row.recordId === id.recurring),
          ).toMatchObject({
            displayName: "Anonymous monthly gift",
            primaryContactName: "Anonymous",
            donorId: null,
          });

          const order = doc.rows.map((row) => row.recordId);
          expect(order.indexOf(aaronPledge)).toBeLessThan(
            order.indexOf(pledges.open),
          );
          expect(order.indexOf(pledges.open)).toBeLessThan(
            order.indexOf(zoraPledge),
          );
          expect(order.indexOf(aaronPledge)).toBeLessThan(
            order.indexOf(id.recurring),
          );
          expect(order.indexOf(id.recurring)).toBeLessThan(
            order.indexOf(zoraPledge),
          );
          expect(
            doc.rows.some((row) => row.recordId === foreign.openPledgeId),
          ).toBe(false);
        }

        expect(careDoc.report.activeCommitments).toEqual(
          financeDoc.report.activeCommitments,
        );
        expect(careDoc.report.activeCommitments.pledgeCount).toBeGreaterThan(2);
        expect(careDoc.report.activeCommitments.monthlyGiftCount).toBe(2);

        for (const term of [
          "Zzz",
          "Protected",
          "Birch",
          "Orgmarker",
          "Spousemarker",
          "Townmarker",
        ]) {
          await expect(page(term, "care", "{pledges}")).resolves.toEqual([]);
          await expect(page(term, "finance", "{pledges}")).resolves.toEqual([]);
        }

        const donorMatches = await page("Birch", "care", "{}");
        expect(
          donorMatches.filter((row) => row.recordId === donor),
        ).toMatchObject([
          {
            displayName: "Zzz Birch",
            donorId: null,
            recordKind: "person",
            location: null,
            primaryContactName: null,
            secondaryLabel: null,
          },
        ]);

        for (const term of [
          "Protected",
          "Orgmarker",
          "Spousemarker",
          "Townmarker",
        ]) {
          await expect(page(term, "care", "{}")).resolves.toEqual([]);
          await expect(page(term, "finance", "{}")).resolves.toEqual([]);
        }

        await expect(page(null, "foreignStaff", "{}", tenant)).resolves.toEqual(
          [],
        );

        const foreignDoc = await queryPage(
          null,
          "foreignStaff",
          "{pledges}",
          otherTenant,
        );

        expect(
          foreignDoc.rows.find((row) => row.recordId === foreign.openPledgeId),
        ).toMatchObject({
          displayName: "Foreign Standard pledge",
          primaryContactName: "Foreign Standard",
          donorId: foreign.openDonor,
        });
        expect(
          foreignDoc.rows.find((row) => row.recordId === foreign.openMonthlyId),
        ).toMatchObject({
          displayName: "Foreign Standard monthly gift",
          primaryContactName: "Foreign Standard",
          donorId: foreign.openDonor,
        });
        expect(
          foreignDoc.rows.find(
            (row) => row.recordId === foreign.hiddenPledgeId,
          ),
        ).toMatchObject({
          displayName: "Anonymous pledge",
          primaryContactName: "Anonymous",
          donorId: null,
        });
        expect(
          foreignDoc.rows.find(
            (row) => row.recordId === foreign.hiddenMonthlyId,
          ),
        ).toMatchObject({
          displayName: "Anonymous monthly gift",
          primaryContactName: "Anonymous",
          donorId: null,
        });
        expect(foreignDoc.report.activeCommitments).toMatchObject({
          pledgeCount: 4,
          monthlyGiftCount: 2,
          monthlyByCurrency: [
            { currency: "USD", monthlyCents: 13_000, pledgeCount: 4 },
          ],
        });
        expect(
          foreignDoc.rows.some((row) => row.recordId === pledges.open),
        ).toBe(false);

        for (const term of [
          "Foreign Hidden",
          "Foreign Secret",
          "Foreign Alias",
        ]) {
          await expect(
            page(term, "foreignStaff", "{pledges}", otherTenant),
          ).resolves.toEqual([]);
        }

        const foreignAll = await page(null, "foreignStaff", "{}", otherTenant);
        expect(
          foreignAll.find((row) => row.recordId === foreign.hiddenDonor),
        ).toMatchObject({
          displayName: "Zzz Foreign Alias",
          donorId: null,
        });
      }),
  );

  it("withholds a name without an alias and groups by the donor ID", () =>
    setup(async () => {
      await name("José Example", "Orgmarker Corp");
      await protect(donor, "restricted", null);

      const result = await page();
      expect(result.find((row) => row.recordId === pledges.open)).toMatchObject(
        {
          displayName: "Anonymous pledge",
          primaryContactName: "Anonymous",
          donorId: null,
        },
      );
      expect(result.find((row) => row.recordId === id.recurring)).toMatchObject(
        {
          displayName: "Anonymous monthly gift",
          primaryContactName: "Anonymous",
          donorId: null,
        },
      );
      expect(result.filter((row) => row.recordId === donor)).toMatchObject([
        {
          displayName: "Name withheld",
          donorId: null,
          dedupeKey: `person:${donor}`,
          location: null,
          primaryContactName: null,
        },
      ]);
      await expect(page("Orgmarker")).resolves.toEqual([]);
    }));

  it("hides pledges and monthly gifts when the giver is protected only in the other organization through the same login", () =>
    setup(async () => {
      await name("Zzz Linked Giver", "Orgmarker Corp");
      const { aaronPledge, zoraPledge } = await seedBookends();
      const elsewhere = await party(db, "person", otherTenant);

      await db.query("set local session_replication_role=replica");
      await db.query(
        "update parties set security_level='restricted',security_level_source='manual',public_alias='Elsewhere Alias' where id=$1",
        [elsewhere],
      );
      await db.query(
        "insert into account_links(tenant_id,party_id,user_id,linked_via) values ($1,$2,$3,'account_claim'),($4,$5,$3,'account_claim') on conflict do nothing",
        [tenant, donor, id.foreignStaff, otherTenant, elsewhere],
      );
      await db.query("set local session_replication_role=origin");

      await expect(
        read(
          `select donor_id, giver_withheld from public.staff_pledge_givers() where pledge_id='${pledges.open}'`,
          "finance",
        ),
      ).resolves.toEqual([{ donor_id: null, giver_withheld: true }]);

      const careDoc = await queryPage(null, "care", "{pledges}");
      const financeDoc = await queryPage(null, "finance", "{pledges}");

      for (const doc of [careDoc, financeDoc]) {
        expect(
          doc.rows.find((row) => row.recordId === pledges.open),
        ).toMatchObject({
          displayName: "Anonymous pledge",
          primaryContactName: "Anonymous",
          donorId: null,
        });
        expect(
          doc.rows.find((row) => row.recordId === id.recurring),
        ).toMatchObject({
          displayName: "Anonymous monthly gift",
          primaryContactName: "Anonymous",
          donorId: null,
        });

        const order = doc.rows.map((row) => row.recordId);
        expect(order.indexOf(aaronPledge)).toBeLessThan(
          order.indexOf(pledges.open),
        );
        expect(order.indexOf(pledges.open)).toBeLessThan(
          order.indexOf(zoraPledge),
        );
        expect(order.indexOf(aaronPledge)).toBeLessThan(
          order.indexOf(id.recurring),
        );
        expect(order.indexOf(id.recurring)).toBeLessThan(
          order.indexOf(zoraPledge),
        );
      }

      expect(careDoc.report.activeCommitments).toEqual(
        financeDoc.report.activeCommitments,
      );

      for (const term of ["Zzz", "Linked", "Elsewhere", "Orgmarker"]) {
        await expect(page(term, "care", "{pledges}")).resolves.toEqual([]);
        await expect(page(term, "finance", "{pledges}")).resolves.toEqual([]);
      }
    }));

  it("names nobody on a pledge whose giver is on file in the other organization only", () =>
    setup(async () => {
      for (const [org, other, who] of [
        [tenant, otherTenant, "finance"],
        [otherTenant, tenant, "foreignStaff"],
      ] as const) {
        const elsewhere = await party(db, "person", other);
        const pledge = randomUUID();

        await db.query("set local session_replication_role=replica");
        await db.query(
          "insert into donors(id,tenant_id,party_id,name,type,status) values ($1,$2,$1,'Elsewhere Example','individual','active')",
          [elsewhere, other],
        );
        await db.query(
          "insert into donor_pledges(id,tenant_id,donor_id,amount,currency,frequency,status) values ($1,$2,$3,1400,'usd','monthly','active')",
          [pledge, org, elsewhere],
        );
        await db.query("set local session_replication_role=origin");

        await expect(
          read(
            `select donor_id, giver_withheld from public.staff_pledge_givers() where pledge_id='${pledge}'`,
            who,
          ),
        ).resolves.toEqual([{ donor_id: null, giver_withheld: false }]);

        const rows = await page(null, who, "{pledges}");

        expect(rows.find((row) => row.recordId === pledge)).toMatchObject({
          displayName: "Anonymous pledge",
          primaryContactName: "Anonymous",
          donorId: null,
        });
        await expect(page("Elsewhere", who, "{pledges}")).resolves.toEqual([]);
      }
    }));

  it.each([
    ["survivor", 1, 1, "restricted"],
    ["middle", 2, 1, "high_risk"],
    ["last", 2, 2, "restricted"],
  ] as const)(
    "withholds both commitments when a login at the %s merge step is protected elsewhere",
    (_step, length, linked, level) =>
      setup(async () => {
        for (const [org, other, who] of [
          [tenant, otherTenant, "finance"],
          [otherTenant, tenant, "foreignStaff"],
        ] as const) {
          const source = await party(db, "person", org);
          const middle = await party(db, "person", org);
          const last = length === 2 ? await party(db, "person", org) : middle;
          const elsewhere = await party(db, "person", other);
          const giverId = randomUUID();
          const pledge = randomUUID();
          const user = randomUUID();
          const stored = "Merged Example";

          await protect(elsewhere, level);
          await db.query("set local session_replication_role=replica");
          await db.query(
            "insert into donors(id,tenant_id,party_id,name,type,status) values ($1,$2,$3,$4,'individual','active')",
            [giverId, org, source, stored],
          );
          await db.query(
            "insert into donor_pledges(id,tenant_id,donor_id,amount,currency,frequency,status) values ($1,$2,$3,1400,'usd','monthly','active')",
            [pledge, org, giverId],
          );

          const monthly = await insertMonthly(org, giverId, 1500);

          await db.query(
            "update parties set merged_into_party_id=$2 where id=$1",
            [source, middle],
          );

          if (length === 2) {
            await db.query(
              "update parties set merged_into_party_id=$2 where id=$1",
              [middle, last],
            );
          }

          await db.query("set local session_replication_role=origin");

          const named = await page(stored, who, "{pledges}");
          expect(named.map((row) => row.recordId).sort()).toEqual(
            [pledge, monthly].sort(),
          );

          await db.query("set local session_replication_role=replica");
          await db.query("insert into auth.users(id,email) values ($1,$2)", [
            user,
            `${user}@example.test`,
          ]);
          await db.query(
            "insert into account_links(tenant_id,party_id,user_id,linked_via) values ($1,$2,$3,'account_claim'),($4,$5,$3,'account_claim')",
            [org, linked === 1 ? middle : last, user, other, elsewhere],
          );
          await db.query("set local session_replication_role=origin");

          const rows = await page(null, who, "{pledges}");

          for (const [key, noun] of [
            [pledge, "pledge"],
            [monthly, "monthly gift"],
          ] as const) {
            expect(rows.find((row) => row.recordId === key)).toMatchObject({
              displayName: `Anonymous ${noun}`,
              primaryContactName: "Anonymous",
              donorId: null,
            });
          }

          await expect(page(stored, who, "{pledges}")).resolves.toEqual([]);
          await expect(
            read(
              `select donor_id, giver_withheld from public.staff_pledge_givers() where pledge_id='${pledge}'`,
              who,
            ),
          ).resolves.toEqual([{ donor_id: null, giver_withheld: true }]);
          await expect(
            read(
              `select donor_id from public.staff_monthly_gifts() where group_id='${monthly}'`,
              who,
            ),
          ).resolves.toEqual([{ donor_id: null }]);
        }
      }),
  );

  it("checks every step of a merge before naming a giver on both pledges and monthly gifts", () =>
    setup(async () => {
      await name("Zzz Merged Giver", "Orgmarker Corp");
      const { aaronPledge, zoraPledge } = await seedBookends();
      const middle = await party(db, "person", tenant);
      const survivor = await party(db, "person", tenant);

      await db.query("update parties set merged_into_party_id=$2 where id=$1", [
        donor,
        middle,
      ]);
      await db.query("update parties set merged_into_party_id=$2 where id=$1", [
        middle,
        survivor,
      ]);
      const visible = await page("Merged Giver", "care", "{pledges}");
      expect(
        visible.find((row) => row.recordId === pledges.open),
      ).toMatchObject({
        displayName: "Zzz Merged Giver pledge",
        primaryContactName: "Zzz Merged Giver",
        donorId: donor,
      });
      expect(
        visible.find((row) => row.recordId === id.recurring),
      ).toMatchObject({
        displayName: "Zzz Merged Giver monthly gift",
        primaryContactName: "Zzz Merged Giver",
        donorId: donor,
      });

      await protect(survivor, "high_risk", "Survivor Alias");
      const careDoc = await queryPage(null, "care", "{pledges}");
      const financeDoc = await queryPage(null, "finance", "{pledges}");

      for (const doc of [careDoc, financeDoc]) {
        expect(
          doc.rows.find((row) => row.recordId === pledges.open),
        ).toMatchObject({
          displayName: "Anonymous pledge",
          primaryContactName: "Anonymous",
          donorId: null,
        });
        expect(
          doc.rows.find((row) => row.recordId === id.recurring),
        ).toMatchObject({
          displayName: "Anonymous monthly gift",
          primaryContactName: "Anonymous",
          donorId: null,
        });

        const order = doc.rows.map((row) => row.recordId);
        expect(order.indexOf(aaronPledge)).toBeLessThan(
          order.indexOf(pledges.open),
        );
        expect(order.indexOf(pledges.open)).toBeLessThan(
          order.indexOf(zoraPledge),
        );
        expect(order.indexOf(aaronPledge)).toBeLessThan(
          order.indexOf(id.recurring),
        );
        expect(order.indexOf(id.recurring)).toBeLessThan(
          order.indexOf(zoraPledge),
        );
      }

      expect(careDoc.report.activeCommitments).toEqual(
        financeDoc.report.activeCommitments,
      );

      for (const term of ["Merged", "Orgmarker", "Survivor"]) {
        await expect(page(term, "care", "{pledges}")).resolves.toEqual([]);
        await expect(page(term, "finance", "{pledges}")).resolves.toEqual([]);
      }

      const donorRows = await page(null, "care", "{}");
      expect(donorRows.find((row) => row.recordId === donor)).toMatchObject({
        displayName: "Name withheld",
        donorId: null,
      });
    }));

  it.each([
    ["absent", {}, false],
    [
      "false",
      { defaultAnonymousToPublic: false, defaultAnonymousToRecipient: false },
      false,
    ],
    ["public", { defaultAnonymousToPublic: true }, true],
    ["recipient", { defaultAnonymousToRecipient: true }, true],
    [
      "both",
      { defaultAnonymousToPublic: true, defaultAnonymousToRecipient: true },
      true,
    ],
  ] as const)(
    "applies the %s donor preference to monthly gifts and pledges with or without a named gift",
    (_setting, preference, anonymous) =>
      setup(async () => {
        const stored = "Quiet Example";
        await name(stored);
        await db.query(
          "update authz.memberships set staff_role='mobilizer' where id=$1",
          [id.fundraiserRow],
        );
        await db.query("update donors set giving_preferences=$2 where id=$1", [
          donor,
          preference,
        ]);

        for (const who of ["fundraiser", "finance", "administrator"] as const) {
          const rows = await page(null, who, "{pledges}");
          const withheld = who === "fundraiser" && anonymous;
          const contact = withheld ? "Anonymous" : stored;
          const matches = await page(stored, who, "{pledges}");

          for (const [key, noun] of [
            [pledges.open, "pledge"],
            [pledges.withoutGifts, "pledge"],
            [id.recurring, "monthly gift"],
          ] as const) {
            expect(matches.some((row) => row.recordId === key)).toBe(!withheld);
            expect(rows.find((row) => row.recordId === key)).toMatchObject({
              displayName: `${contact} ${noun}`,
              primaryContactName: contact,
              donorId: withheld ? null : donor,
            });
          }

          const filter = `where pledge_id in ('${pledges.open}', '${pledges.withoutGifts}')`;
          const named = { donor_id: donor, giver_withheld: false };

          const visible = withheld
            ? { donor_id: null, giver_withheld: true }
            : named;

          await expect(
            read(
              `select donor_id, giver_withheld from public.staff_pledge_givers() ${filter}`,
              who,
            ),
          ).resolves.toEqual([visible, visible]);
          await expect(
            read(
              `select donor_id, giver_withheld from public.staff_pledge_givers('${donor}') ${filter}`,
              who,
            ),
          ).resolves.toEqual([named, named]);
        }
      }),
  );

  it("names an anonymous giver's pledge and monthly gift to finance only, keeping totals equal", () =>
    setup(async () => {
      await name("Zzz Quiet Giver", "Orgmarker Corp");
      const { aaronPledge, zoraPledge } = await seedBookends();
      await db.query("set local session_replication_role=replica");

      const anonymousMonthly = await insertMonthly(
        tenant,
        donor,
        2900,
        randomUUID(),
        true,
      );

      await db.query("set local session_replication_role=origin");

      const financeDoc = await queryPage(null, "finance", "{pledges}");
      const careDoc = await queryPage(null, "care", "{pledges}");

      expect(
        financeDoc.rows.find((row) => row.recordId === pledges.withheld),
      ).toMatchObject({
        displayName: "Zzz Quiet Giver pledge",
        primaryContactName: "Zzz Quiet Giver",
        donorId: donor,
      });
      expect(
        financeDoc.rows.find((row) => row.recordId === anonymousMonthly),
      ).toMatchObject({
        displayName: "Zzz Quiet Giver monthly gift",
        primaryContactName: "Zzz Quiet Giver",
        donorId: donor,
      });

      expect(
        careDoc.rows.find((row) => row.recordId === pledges.withheld),
      ).toMatchObject({
        displayName: "Anonymous pledge",
        primaryContactName: "Anonymous",
        donorId: null,
      });
      expect(
        careDoc.rows.find((row) => row.recordId === anonymousMonthly),
      ).toMatchObject({
        displayName: "Anonymous monthly gift",
        primaryContactName: "Anonymous",
        donorId: null,
      });

      const careOrder = careDoc.rows.map((row) => row.recordId);
      expect(careOrder.indexOf(aaronPledge)).toBeLessThan(
        careOrder.indexOf(pledges.withheld),
      );
      expect(careOrder.indexOf(pledges.withheld)).toBeLessThan(
        careOrder.indexOf(zoraPledge),
      );
      expect(careOrder.indexOf(aaronPledge)).toBeLessThan(
        careOrder.indexOf(anonymousMonthly),
      );
      expect(careOrder.indexOf(anonymousMonthly)).toBeLessThan(
        careOrder.indexOf(zoraPledge),
      );

      expect(careDoc.report.activeCommitments).toEqual(
        financeDoc.report.activeCommitments,
      );

      const careFound = await page("Quiet Giver", "care", "{pledges}");
      expect(careFound.some((row) => row.recordId === pledges.withheld)).toBe(
        false,
      );
      expect(careFound.some((row) => row.recordId === anonymousMonthly)).toBe(
        false,
      );

      const financeFound = await page("Quiet Giver", "finance", "{pledges}");
      expect(
        financeFound.some((row) => row.recordId === pledges.withheld),
      ).toBe(true);
      expect(
        financeFound.some((row) => row.recordId === anonymousMonthly),
      ).toBe(true);
    }));

  it("omits all pledges, monthly gifts and commitment totals for a caller without contributions.view_detail", () =>
    setup(async () => {
      await name();
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid)
         returns text[] language sql stable parallel safe set search_path to ''
         as $$ select array['admin.dashboard.access', 'admin.crm.manage', 'admin.reports.view'] $$`,
      );

      const doc = await queryPage(null, "care", "{pledges}");
      expect(doc.rows).toEqual([]);
      expect(doc.totalCount).toBe(0);
      expect(doc.report.domainCounts.pledges).toBe(0);
      expect(doc.report.activeCommitments).toEqual({
        pledgeCount: 0,
        monthlyGiftCount: 0,
        unknownFrequencyCount: 0,
        monthlyByCurrency: [],
      });

      await expect(
        read("select * from public.staff_pledge_givers()", "care"),
      ).resolves.toEqual([]);

      const byDonor = await read(
        `select pledge_id from public.staff_pledge_givers('${donor}')`,
        "care",
      );

      expect(byDonor.length).toBeGreaterThan(0);
    }));

  it("leaves givers unnamed when row security hides public.parties from a caller who can read public.donors", () =>
    setup(async () => {
      await name("José Example", "Orgmarker Corp");
      await db.query(
        `drop policy "parties staff or own read" on public.parties;
         create policy "parties staff or own read" on public.parties for select to authenticated using (false);`,
      );

      const doc = await queryPage(null, "care", "{}");
      expect(doc.rows.find((row) => row.recordId === donor)).toMatchObject({
        displayName: "Name withheld",
        donorId: null,
        location: null,
        primaryContactName: null,
        secondaryLabel: null,
      });
      expect(
        doc.rows.find((row) => row.recordId === pledges.open),
      ).toMatchObject({
        displayName: "Anonymous pledge",
        primaryContactName: "Anonymous",
        donorId: null,
      });
      expect(
        doc.rows.find((row) => row.recordId === id.recurring),
      ).toMatchObject({
        displayName: "Anonymous monthly gift",
        primaryContactName: "Anonymous",
        donorId: null,
      });
      await expect(page("José", "care", "{}")).resolves.toEqual([]);
      await expect(page("Orgmarker", "care", "{}")).resolves.toEqual([]);
    }));
});
