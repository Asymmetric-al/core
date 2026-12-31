import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { GIVER } from "../issue-2677/private-reads-fixture";
import { FUNCTION_READS } from "../issue-2677/private-reads-readers";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { household, party } from "../issue-570/harness";
import { giver, graph, id, legacy, tenant, worker } from "../issue-608/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-609 household membership and organization contact",
  () => {
    const { db, setup, read } = graph();

    const readableColumns = async (table: string) => {
      const { rows } = await db.query<{ name: string }>(
        `select quote_ident(a.attname) as name
           from pg_attribute a
          where a.attrelid = $1::regclass
            and a.attnum > 0
            and not a.attisdropped
            and has_column_privilege('authenticated', a.attrelid, a.attnum, 'select')
          order by a.attnum`,
        [`public.${table}`],
      );

      expect(rows.length, table).toBeGreaterThan(0);

      return rows.map((row) => row.name).join(", ");
    };

    async function portal(
      who: "donor" | "worker" | "otherDonor",
      orgDonor: string,
      hidden: string[],
    ) {
      const results = new Map<string, string>();
      const scope = who === "worker" ? "missionary_" : "donor_";

      const calls = FUNCTION_READS.filter((call) =>
        call.routine.startsWith(scope),
      );

      for (const { routine, given, reveals } of calls) {
        const rows = await read(
          `select to_jsonb(r) answer from public.${routine}(${given}) r order by 1`,
          who,
        );

        const answer = JSON.stringify(rows);

        expect(who === "otherDonor" || reveals.test(answer), routine).toBe(
          true,
        );
        results.set(routine, answer);
      }

      const reads =
        who === "worker"
          ? [
              "missionary_own_tasks()",
              `missionary_own_partners(array['${giver}','${orgDonor}']::uuid[])`,
            ]
          : [
              "donor_own_news_opt_out()",
              "donor_own_feed_context()",
              "follows",
              "donor_feed_preferences",
            ];

      for (const source of [
        ...reads,
        "profiles",
        "account_links",
        "donors",
        "parties",
        "household_members",
        "org_contacts",
      ]) {
        const relation = source.includes("(")
          ? `public.${source}`
          : `(select ${await readableColumns(source)} from public.${source})`;

        const rows = await read(
          `select to_jsonb(r) answer from ${relation} r order by 1`,
          who,
        );

        results.set(source, JSON.stringify(rows));
      }

      for (const [source, answer] of results) {
        for (const value of hidden) {
          expect(answer, source).not.toContain(value);
        }
      }

      const own = {
        worker: id.workerRecord,
        donor: id.donorRecord,
        otherDonor: giver,
      }[who];

      expect(results.get("account_links")).toContain(own);

      return JSON.stringify([...results]);
    }

    it(
      "keeps every donor portal and missionary read identical before, during and after the links",
      () =>
        setup(async () => {
          const home = await household(db, tenant);
          const org = await party(db, "org", tenant);
          const orgDonor = randomUUID();

          await db.query(
            "insert into org_profiles(tenant_id,id,org_type) values ($1,$2,'school')",
            [tenant, org],
          );
          await db.query(
            "insert into donors(tenant_id,id,party_id,ministry_assignment_id,name) values($1,$2,$3,$4,'Unrelated organization')",
            [tenant, orgDonor, org, worker],
          );

          const hidden = [
            giver,
            orgDonor,
            org,
            home,
            id.otherDonor,
            "Another Giver",
            "Unrelated organization",
            await legacy(db),
            await legacy(db, orgDonor),
          ];

          await db.query(
            "insert into follows(tenant_id,donor_id,ministry_assignment_id,status) values ($1,$2,$3,'approved')",
            [tenant, id.donorRecord, worker],
          );
          await db.query(
            "insert into follows(tenant_id,donor_id,ministry_assignment_id,status) values ($1,$2,$4,'approved'),($1,$3,$4,'approved')",
            [tenant, giver, orgDonor, worker],
          );

          const others = [
            GIVER,
            id.donorRecord,
            id.donation,
            id.legacyDonation,
            id.donor,
            id.posted,
            id.facts,
            id.file,
            id.recurring,
            orgDonor,
            org,
            home,
          ];

          const secondary = await portal("otherDonor", orgDonor, others);
          const before = await portal("donor", orgDonor, hidden);
          const workspace = await portal("worker", orgDonor, hidden);
          expect(before).toContain(id.recurring);
          expect(before).toContain(id.posted);
          expect(before).toContain(id.workerRecord);
          expect(workspace).toContain(id.donorRecord);

          const edges = await db.query(
            `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role,started_at)
        select t.tenant_id,p.id,case when t.key='family' then $4::uuid else $5::uuid end,t.id,false,
          case when t.key='family' then 'sibling' end,now()-interval '1 day'
        from crm_relationship_types t cross join unnest(array[$2,$3]::uuid[]) p(id)
        where t.tenant_id=$1 and t.key in ('board_member','volunteer','family')`,
            [tenant, id.donorRecord, id.workerRecord, giver, org],
          );

          expect(edges.rowCount).toBe(6);
          await db.query(
            `insert into household_members(tenant_id,household_id,member_party_id,role,started_at)
      values ($1,$2,$3,'partner',now()-interval '1 day'),($1,$2,$4,'partner',now()-interval '1 day')`,
            [tenant, home, id.donorRecord, giver],
          );
          await db.query(
            `insert into org_contacts(tenant_id,org_party_id,contact_party_id,started_at)
      values ($1,$2,$3,now()-interval '1 day'),($1,$2,$4,now()-interval '1 day')`,
            [tenant, org, id.donorRecord, id.workerRecord],
          );
          await expect(portal("otherDonor", orgDonor, others)).resolves.toBe(
            secondary,
          );
          await expect(portal("donor", orgDonor, hidden)).resolves.toBe(before);
          await expect(portal("worker", orgDonor, hidden)).resolves.toBe(
            workspace,
          );
          await db.query(
            "update crm_relationships set ended_at=now() where tenant_id=$1",
            [tenant],
          );
          await db.query(
            "update household_members set ended_at=now() where household_id=$1",
            [home],
          );
          await db.query(
            "update org_contacts set ended_at=now() where org_party_id=$1",
            [org],
          );
          await expect(portal("otherDonor", orgDonor, others)).resolves.toBe(
            secondary,
          );
          await expect(portal("donor", orgDonor, hidden)).resolves.toBe(before);
          await expect(portal("worker", orgDonor, hidden)).resolves.toBe(
            workspace,
          );
        }),
      60_000,
    );
  },
);
