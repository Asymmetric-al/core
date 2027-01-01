import { randomUUID } from "node:crypto";
import { describe, expect, it, test } from "vitest";
import { CAPABILITY_REGISTRY } from "../../../../packages/auth/capabilities/registry";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { insertRow } from "../issue-2675/no-super-admin-fixture";
import { GIFT_CENTS } from "../issue-2677/private-reads-fixture";
import { party } from "../issue-570/harness";
import {
  graph,
  tenant,
  worker,
  id,
  giver,
  legacy,
  mergedGiver,
  literal,
} from "../issue-608/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const roles = (person: string | null = giver, organization = tenant) =>
  `select * from public.crm_derived_roles('${organization}',${literal(person)}) order by role_key`;

describe.skipIf(!ADMIN_URL)("AL-609 display facts", () => {
  const { db, read, run, setup } = graph();

  async function rights(who: "care" | "otherDonor") {
    const assignment = who === "care" ? id.careRow : id.otherDonorRow;

    const caps = await db.query<{ caps: string[] }>(
      "select authz.assignment_capabilities($1) caps",
      [assignment],
    );

    const answers = await read(
      `select authz.current_tenant_id() tenant,authz.staff_read() staff,
      (select jsonb_object_agg(k,authz.assignment_holds(k)) from unnest(array[${Object.keys(CAPABILITY_REGISTRY).map(literal).join(",")}]) k) decisions,
      array(select id from public.parties order by id) visible`,
      who,
    );

    expect(answers).toMatchObject([{ tenant, staff: who === "care" }]);

    return JSON.stringify([caps.rows, answers]);
  }

  async function link(user: string) {
    await db.query(
      "insert into account_links(tenant_id,user_id,party_id,linked_via) values ($1,$2,$3,'account_claim')",
      [tenant, user, giver],
    );
  }

  async function edge(
    key: string,
    target: string,
    start = "2020-01-01",
    end: string | null = null,
  ) {
    const result = await db.query(
      `insert into crm_relationships(tenant_id,from_party_id,to_party_id,relationship_type_id,staff_from,relationship_role,started_at,ended_at)
      select tenant_id,$2,$3,id,false,case key when 'family' then 'sibling' end,$5,$6
      from crm_relationship_types where tenant_id=$1 and key=$4`,
      [tenant, giver, target, key, start, end],
    );

    expect(result.rowCount).toBe(1);
  }

  async function tag(subject: string) {
    await db.query(
      "update parties set tags='{applicant,partner}' where tenant_id=$1 and id=$2",
      [tenant, subject],
    );
  }

  it.each(["care", "otherDonor"] as const)(
    "changes no capability, tenant, staff read or visible party for %s",
    (who) =>
      setup(async () => {
        const org = await party(db, "org", tenant);

        if (who === "care") {
          await link(id.care);
        }

        const before = await rights(who);
        await legacy(db);
        await db.query(
          "insert into missionaries(tenant_id,party_id,legal_entity_id) values ($1,$2,$3)",
          [tenant, giver, id.entity],
        );
        await edge("board_member", org);
        await edge("volunteer", org);
        await edge("family", worker);
        await tag(giver);
        await tag(org);
        await db.query(
          `insert into crm_relationship_types(tenant_id,key,forward_label,inverse_label,from_party_kinds,to_party_kinds)
        values ($1,'applicant_reference','Reference for','Has reference','{person}','{person}')`,
          [tenant],
        );
        await edge("applicant_reference", worker);
        await expect(rights(who)).resolves.toBe(before);
        const facts = await read(roles());
        expect(facts.map((row) => [row.role_key, row.provenance])).toEqual([
          ["board_member", "edge"],
          ["donor", "ledger"],
          ["missionary", "record"],
          ["reference", "edge"],
          ...(who === "care" ? [["staff", "membership"]] : []),
          ["volunteer", "edge"],
        ]);
        await expect(read(roles(org))).resolves.toEqual([
          {
            tenant_id: tenant,
            party_id: org,
            role_key: "partner",
            since: null,
            until: null,
            provenance: "tag",
          },
        ]);
        await expect(read(roles(worker))).resolves.toMatchObject([
          { role_key: "missionary", provenance: "record" },
        ]);
      }),
  );

  it.each(["moved to", "opened with"])(
    "keeps the staff role of a giver whose account was %s a separate login",
    (way) =>
      setup(async () => {
        const separate = randomUUID();
        const address = `${randomUUID().replaceAll("-", "")}@donor-login.invalid`;
        await db.query(
          `insert into private.core_surface_hosts(surface,host,account_zone)
         values ('donor_account','shared.move.test','give.move.test')
         on conflict (surface) do update set account_zone=excluded.account_zone`,
        );
        await db.query(
          `insert into private.donor_logins(tenant_id,mailbox,login_address,move_source,move_target,move_kind,moved_from,move_applied)
         values ($1,'care-giver@example.test',$2,$3,$4,'other_role',$3,true)`,
          [tenant, address, id.care, separate],
        );

        if (way === "opened with") {
          await db.query(
            "update private.donor_logins set move_source=null,move_target=null,move_kind=null,moved_from=null,move_applied=false where tenant_id=$1",
            [tenant],
          );
          await db.query(
            "update auth.users set email='care-giver@example.test',email_confirmed_at=now() where id=$1",
            [id.care],
          );
        }

        await db.query(
          "insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())",
          [separate, address],
        );
        await link(separate);
        await expect(read(roles())).resolves.toContainEqual(
          expect.objectContaining({
            role_key: "staff",
            provenance: "membership",
          }),
        );
        await db.query(
          "update authz.memberships set is_active=false where tenant_id=$1 and user_id=$2 and role='staff'",
          [tenant, id.care],
        );
        await expect(read(roles(), "finance")).resolves.not.toContainEqual(
          expect.objectContaining({ role_key: "staff" }),
        );
      }),
  );

  it.each(["board_member", "volunteer"])(
    "folds %s across orgs, ends and reopens without a mirror",
    (key) =>
      setup(async () => {
        const a = await party(db, "org", tenant);
        const b = await party(db, "org", tenant);
        await edge(key, a, "2019-01-01", "2020-03-01");
        await edge(key, b);

        const open = {
          tenant_id: tenant,
          party_id: giver,
          role_key: key,
          since: new Date("2019-01-01Z"),
          until: null,
          provenance: "edge",
        };

        await expect(read(roles())).resolves.toEqual([open]);
        await expect(read(roles(a))).resolves.toEqual([]);
        await expect(read(roles(b))).resolves.toEqual([]);
        await db.query(
          "update crm_relationships set ended_at='2022-01-01' where to_party_id=$1",
          [b],
        );
        await expect(read(roles())).resolves.toEqual([
          { ...open, until: new Date("2022-01-01Z") },
        ]);
        await edge(key, b, "2023-01-01");
        await expect(read(roles())).resolves.toEqual([open]);
      }),
  );

  it("counts only active local staff, from their earliest linked membership", () =>
    setup(async () => {
      await link(id.foreignStaff);
      await expect(read(roles())).resolves.toEqual([]);
      await link(id.finance);
      await link(id.care);
      await db.query(
        "update authz.memberships set created_at='2010-01-01' where id=$1",
        [id.financeRow],
      );
      await expect(read(roles())).resolves.toMatchObject([
        {
          role_key: "staff",
          since: new Date("2010-01-01Z"),
          until: null,
          provenance: "membership",
        },
      ]);
      await db.query(
        "update authz.memberships set is_active=false where id in ($1,$2)",
        [id.financeRow, id.careRow],
      );
      await expect(read(roles(), "administrator")).resolves.toEqual([]);
    }));

  it("excludes applicant, inert reference and staff for donor and missionary logins", () =>
    setup(async () => {
      await tag(giver);
      await expect(read(roles())).resolves.toEqual([]);
      const record = randomUUID();
      await db.query(
        "insert into missionaries(tenant_id,id,party_id,legal_entity_id,created_at) values ($1,$2,$3,$4,'2015-07-01')",
        [tenant, record, giver, id.entity],
      );
      await expect(read(roles())).resolves.toMatchObject([
        {
          role_key: "missionary",
          since: new Date("2015-07-01Z"),
          until: null,
          provenance: "record",
        },
      ]);
      await expect(read(roles(record))).resolves.toEqual([]);
      await expect(read(roles(worker))).resolves.toMatchObject([
        { role_key: "missionary" },
      ]);
    }));

  it("checks assignment and CRM capability before looking up a party in the selected tenant", () =>
    setup(async () => {
      await legacy(db);

      for (const who of [
        "worker",
        "donor",
        "foreignStaff",
        "foreignStaffNamingThisOrganization",
        "donorNamingStaffAssignment",
        "visitor",
      ] as const) {
        expect((await run(roles(), who)).code).toBe("42501");
      }

      expect((await run(roles(giver, id.otherOrganization))).code).toBe(
        "42501",
      );
      await expect(
        read(roles(giver, id.otherOrganization), "foreignStaff"),
      ).resolves.toEqual([]);
      await expect(read(roles(randomUUID()))).resolves.toEqual([]);
      await expect(read(roles(null))).resolves.toEqual([]);
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select array['contributions.view_detail'] $$`,
      );
      expect((await run(roles())).code).toBe("42501");
    }));

  it("requires contribution detail while retaining non-ledger facts", () =>
    setup(async () => {
      await legacy(db);
      await link(id.finance);
      await expect(read(roles())).resolves.toHaveLength(2);
      await db.query(
        `create or replace function authz.assignment_capabilities(p_assignment_id uuid) returns text[] language sql stable parallel safe set search_path='' as $$ select array['admin.crm.manage'] $$`,
      );
      await expect(read(roles())).resolves.toMatchObject([
        { role_key: "staff" },
      ]);
    }));

  it("uses the earliest visible legacy balance, even outside the supports window or without a worker", () =>
    setup(async () => {
      await db.query("set local time zone 'Pacific/Kiritimati'");
      const gift = await legacy(db, giver, null);
      await db.query(
        "update donations set gift_date='2000-01-01' where id=$1",
        [gift],
      );
      await db.query("update donations set status='failed' where id=$1", [
        await legacy(db),
      ]);
      await db.query("update donations set refund_amount=amount where id=$1", [
        await legacy(db),
      ]);
      await db.query(
        `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
values($1,$2,'edit','Correct amount','api','applied','{"amountCents":0}')`,
        [tenant, gift],
      );
      await expect(read(roles())).resolves.toEqual([]);
      await db.query("set local session_replication_role=replica");
      await db.query(
        `with gift as (
          insert into posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode,is_anonymous)
          values($1,'role-date','manual',$2,$3,100,'usd','2004-05-06','eligible','human',true) returning id
        ) insert into posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,amount,missionary_id)
          select $1,id,$3,'usd',1,100,$4 from gift`,
        [tenant, giver, id.entity, worker],
      );
      await db.query("set local session_replication_role=origin");
      await expect(read(roles())).resolves.toEqual([]);

      const donor = {
        tenant_id: tenant,
        party_id: giver,
        role_key: "donor",
        since: new Date("2004-05-06Z"),
        until: null,
        provenance: "ledger",
      };

      await expect(read(roles(), "finance")).resolves.toEqual([donor]);
      await db.query(
        "update donations set gift_date='2007-01-01' where id=$1",
        [await legacy(db, giver, null)],
      );
      await expect(read(roles(), "administrator")).resolves.toEqual([donor]);
      await expect(read(roles())).resolves.toEqual([
        { ...donor, since: new Date("2007-01-01Z") },
      ]);
    }));

  it.each(["login", "circle", "missing"] as const)(
    "keeps a visible chain despite a protected predecessor, then hides the donor role (%s)",
    (ending) =>
      setup(async () => {
        await legacy(db);
        const hide = await mergedGiver(db, ending);
        await expect(read(roles(), "finance")).resolves.toMatchObject([
          { role_key: "donor" },
        ]);
        await hide();
        await expect(read(roles(), "finance")).resolves.toEqual([]);
      }),
  );

  it.each([
    ["legacy", "defaultAnonymousToRecipient"],
    ["legacy", "defaultAnonymousToPublic"],
    ["posted", "defaultAnonymousToRecipient"],
    ["posted", "defaultAnonymousToPublic"],
  ])("respects a %s giver's %s choice", (ledger, preference) =>
    setup(async () => {
      const person = ledger === "legacy" ? giver : id.donorRecord;

      await (ledger === "legacy"
        ? legacy(db)
        : db.query("update donations set status='pending' where id=$1", [
            id.legacyDonation,
          ]));

      await expect(read(roles(person))).resolves.toMatchObject([
        { role_key: "donor" },
      ]);
      await db.query(
        "update donors set giving_preferences=jsonb_build_object($1::text,true) where party_id=$2",
        [preference, person],
      );
      await expect(read(roles(person))).resolves.toEqual([]);
      await expect(read(roles(person), "finance")).resolves.toMatchObject([
        { role_key: "donor" },
      ]);
    }),
  );

  it.each([
    ["care", null],
    ["administrator", "55000"],
  ] as const)(
    "reads an unreadable correction only when %s may see the giver",
    (who, code) =>
      setup(async () => {
        await db.query(
          `update donors set giving_preferences='{"defaultAnonymousToPublic":true}' where id=$1`,
          [giver],
        );
        await db.query(
          `insert into contribution_adjustments(tenant_id,donation_id,adjustment_type,reason,source_surface,status,effective_values)
          values($1,$2,'edit','Unreadable amount','api','applied','{"amountCents":"12"}')`,
          [tenant, await legacy(db)],
        );
        await expect(run(roles(), who)).resolves.toMatchObject({
          code,
          rows: [],
        });
      }),
  );

  it("ignores a completed line-based donation without a posting", () =>
    setup(async () => {
      const donation = randomUUID();
      await db.query("set local session_replication_role=replica");
      await db.query(
        `insert into donations(tenant_id,id,donor_id,amount,currency,intake_format,legal_entity_id,payment_account_binding_id,
          provider_account_ref,livemode,is_anonymous,entry_surface,payment_method,status,gift_date)
          values($1,$2,$3,100,'usd','line_based',$4,$5,'acct_al3552',false,false,'donor_account','card','completed',current_date)`,
        [tenant, donation, giver, id.entity, id.binding],
      );
      await insertRow(db, "donation_intake_lines", {
        tenant_id: literal(tenant),
        donation_id: literal(donation),
        line_number: "1",
        amount: "100",
        missionary_id: literal(worker),
        legal_entity_id: literal(id.entity),
      });
      await db.query("set local session_replication_role=origin");
      await expect(read(roles(), "finance")).resolves.toEqual([]);
    }));

  it("folds posted balances and anonymity", () =>
    setup(async () => {
      await db.query("set local session_replication_role=replica");
      await db.query("update donations set status='pending' where id=$1", [
        id.legacyDonation,
      ]);
      await insertRow(db, "posted_gift_successors", {
        tenant_id: literal(tenant),
        posted_gift_id: literal(id.posted),
        revision: "1",
        action: "'anonymity_correction'",
        command_digest: "sha256('609'::bytea)",
        is_anonymous: "true",
      });
      await db.query("set local session_replication_role=origin");

      const date = await db.query<{ since: Date }>(
        "select gift_date::timestamp at time zone 'UTC' since from posted_gifts where id=$1",
        [id.posted],
      );

      expect(date.rowCount).toBe(1);
      await expect(read(roles(id.donorRecord))).resolves.toEqual([]);
      await expect(
        read(roles(id.donorRecord), "finance"),
      ).resolves.toMatchObject([
        { role_key: "donor", since: date.rows[0]?.since, provenance: "ledger" },
      ]);
      await db.query("set local session_replication_role=replica");
      await insertRow(db, "posted_gift_entries", {
        tenant_id: literal(tenant),
        legal_entity_id: literal(id.entity),
        currency: "'usd'",
        posted_gift_id: literal(id.posted),
        posted_gift_line_id: `(select id from posted_gift_lines where posted_gift_id=${literal(id.posted)})`,
        entry_kind: "'refund_reversal'",
        amount_delta_cents: String(-GIFT_CENTS),
      });
      await db.query("set local session_replication_role=origin");
      await expect(read(roles(id.donorRecord), "finance")).resolves.toEqual([]);
    }));

  it("keeps a merged party's own facts and protects every link including the survivor", () =>
    setup(async () => {
      const middle = await party(db, "person", tenant);
      await legacy(db);
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        middle,
        giver,
      ]);
      await db.query("update parties set merged_into_party_id=$1 where id=$2", [
        worker,
        middle,
      ]);
      await expect(read(roles())).resolves.toMatchObject([
        { role_key: "donor" },
      ]);
      await expect(read(roles(middle))).resolves.toEqual([]);
      await expect(read(roles(worker))).resolves.toMatchObject([
        { role_key: "missionary" },
      ]);

      for (const person of [worker, middle, giver]) {
        await db.query(
          "update parties set security_level='restricted',security_level_source='manual',public_alias='Withheld' where id=$1",
          [person],
        );

        for (const who of ["care", "finance", "administrator"] as const) {
          await expect(read(roles(), who)).resolves.toEqual([]);
        }

        await db.query(
          "update parties set security_level='standard' where id=$1",
          [person],
        );
      }
    }));
});
