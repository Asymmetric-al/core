import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import { addMember, callAs } from "../issue-2557/real-world";
import { addPerson, mergeInto } from "../issue-2569/live-people";
import { ADMIN_URL } from "../issue-2678/harness";
import { denied, migrated } from "../issue-570/harness";
import { rowsPerTable } from "../issue-620/harness";
import {
  anchor,
  candidates,
  due,
  filed,
  finishExistingSearches,
  matching,
  mergeParty,
  organization,
  person,
  scan,
  share,
} from "./harness";

describe.skipIf(!ADMIN_URL)("AL-513 who can search and who appears", () => {
  const { db, rollback } = migrated();

  it("requires the live CRM assignment, answers counts only and changes no underlying records", () =>
    rollback(async () => {
      const a = await organization(db);
      const b = await organization(db);
      const staff = await addMember(db, a);
      const donor = await addMember(db, a, { kind: "donor" });
      const revoked = await addMember(db, a, { active: false });
      await matching(db, a);
      await matching(db, b);
      await due(db);

      const now = (caller: typeof staff, tenant = a) =>
        callAs(db, caller, "scan_crm_duplicates_now", {
          p_tenant_id: tenant,
          p_limit: 10,
        });

      await expect(now(staff, b)).resolves.toMatchObject({ code: "42501" });
      await expect(now(donor)).resolves.toMatchObject({ code: "42501" });
      await expect(now(revoked)).resolves.toMatchObject({ code: "42501" });
      const before = await rowsPerTable(db, a);

      const records = () =>
        db
          .query<{
            donors: unknown;
            parties: unknown;
            gifts: unknown;
            pledges: unknown;
          }>(
            `select (select jsonb_agg(d order by id) from public.donors d where tenant_id=$1) as donors,
      (select jsonb_agg(p order by id) from public.parties p where tenant_id=$1) as parties,
      (select jsonb_agg(g order by id) from public.donations g where tenant_id=$1) as gifts,
      (select jsonb_agg(p order by id) from public.donor_pledges p where tenant_id=$1) as pledges`,
            [a],
          )
          .then((result) => result.rows);

      const original = await records();
      await expect(now(staff)).resolves.toEqual(filed(0, 1));
      await expect(records()).resolves.toEqual(original);
      before.set("donor_merge_candidates", 1);
      await expect(rowsPerTable(db, a)).resolves.toEqual(before);
      await expect(candidates(db, b)).resolves.toEqual([]);
      const id = await anchor(db, a);
      await expect(due(db)).resolves.not.toContain(id);
    }));

  it("refuses staff whose assignment lost only CRM management at the command itself", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const staff = await addMember(db, tenant);
      await matching(db, tenant);
      await db.query(
        "alter function authz.assignment_capabilities(uuid) rename to fixture_capabilities",
      );
      await db.query(`create function authz.assignment_capabilities(p_id uuid) returns text[]
        language sql stable set search_path='' as
        $$ select pg_catalog.array_remove(authz.fixture_capabilities(p_id),'admin.crm.manage') $$`);
      await db.query(
        "grant execute on function authz.assignment_capabilities(uuid) to tenant_guard",
      );
      await expect(
        db.query(
          "select 'admin.dashboard.access'=any(authz.assignment_capabilities($1)) as active, 'admin.crm.manage'=any(authz.assignment_capabilities($1)) as crm",
          [staff.assignment],
        ),
      ).resolves.toMatchObject({ rows: [{ active: true, crm: false }] });
      await expect(
        callAs(db, staff, "scan_crm_duplicates_now", {
          p_tenant_id: tenant,
          p_limit: 10,
        }),
      ).resolves.toMatchObject({ code: "42501" });
      await expect(candidates(db, tenant)).resolves.toEqual([]);
      await expect(
        db.query(
          "select id from private.crm_duplicate_scans where tenant_id=$1",
          [tenant],
        ),
      ).resolves.toMatchObject({ rows: [] });
    }));

  it("keeps the worker in one organization, refuses foreign anchors and shares nothing with a browser", () =>
    rollback(async () => {
      const a = await organization(db);
      const b = await organization(db);
      await matching(db, a);
      await matching(db, b);
      await due(db);
      const id = await anchor(db, b);
      await db.query("set local role service_role");
      await denied(
        db,
        "42501",
        "select tenant_guard.scan_crm_duplicates($1,$2,10)",
        [a, id],
      );
      await denied(
        db,
        "42501",
        "select public.scan_crm_duplicates_now($1,10)",
        [a],
      );
      await db.query("reset role; set local role authenticated");
      await denied(
        db,
        "42501",
        "select * from public.crm_duplicate_scan_anchors",
      );
      await denied(db, "42501", "select * from private.crm_duplicate_scans");
      await denied(
        db,
        "42501",
        "select * from public.crm_duplicate_scans_due(10)",
      );
      await denied(db, "42501", "select public.scan_crm_duplicates($1,10)", [
        id,
      ]);
      await db.query("reset role");
      await expect(scan(db, randomUUID())).resolves.toMatchObject({
        code: "42501",
      });
      await expect(scan(db, id, 0)).resolves.toMatchObject({ code: "22023" });
      await db.query(
        "update public.tenants set status='suspended' where id=$1",
        [b],
      );
      await expect(due(db)).resolves.not.toContain(id);
      await expect(scan(db, id)).resolves.toMatchObject({ code: "42501" });
      await expect(candidates(db, b)).resolves.toEqual([]);
    }));

  it("only visits active organizations with people, longest waiting first after twenty hours", () =>
    rollback(async () => {
      await finishExistingSearches(db);
      const a = await organization(db);
      const b = await organization(db);
      const empty = await organization(db);
      await matching(db, a);
      await matching(db, b);
      await due(db);
      const idA = await anchor(db, a);
      const idB = await anchor(db, b);
      await db.query(
        "update private.crm_duplicate_scans set last_finished_at=now()-interval '21 hours' where tenant_id=$1",
        [a],
      );
      await db.query(
        "update private.crm_duplicate_scans set last_finished_at=now()-interval '23 hours' where tenant_id=$1",
        [b],
      );
      await expect(due(db, 1)).resolves.toEqual([idB]);
      await db.query(
        "update private.crm_duplicate_scans set last_finished_at=now()-interval '19 hours' where tenant_id=$1",
        [a],
      );
      await expect(due(db)).resolves.not.toContain(idA);
      await expect(
        db.query(
          "select id from private.crm_duplicate_scans where tenant_id=$1",
          [empty],
        ),
      ).resolves.toMatchObject({ rows: [] });
    }));

  it("offers every organization by the second night even if none finish", () =>
    rollback(async () => {
      await finishExistingSearches(db);

      for (let i = 0; i < 46; i += 1) {
        await matching(db, await organization(db));
      }

      const first = await due(db, 40);
      const second = await due(db, 40);
      expect(first).toHaveLength(40);
      expect(second).toHaveLength(40);
      expect(new Set([...first, ...second])).toHaveLength(46);
    }));

  it("makes unfinished staff searches due even after a recent scan", () =>
    rollback(async () => {
      await finishExistingSearches(db);
      const tenant = await organization(db);
      const staff = await addMember(db, tenant);

      const now = () =>
        callAs(db, staff, "scan_crm_duplicates_now", {
          p_tenant_id: tenant,
          p_limit: 1,
        });

      await expect(now()).resolves.toEqual(filed());
      await matching(db, tenant);
      await addPerson(db, tenant, person);
      const id = await anchor(db, tenant);
      await expect(due(db)).resolves.not.toContain(id);
      await expect(now()).resolves.toEqual(filed(0, 1, 0, true));
      await expect(due(db)).resolves.toContain(id);
      await expect(scan(db, id)).resolves.toEqual(filed(0, 2));
    }));

  it.each(["open", "resolved_rejected", "resolved_merged"])(
    "leaves an existing %s pair untouched in either order",
    (status) =>
      rollback(async () => {
        const tenant = await organization(db);
        const { a, b } = await matching(db, tenant);
        await db.query(
          `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence,status)
     select $1,greatest(d.id,e.id),least(d.id,e.id),'low',$2 from public.donors d,public.donors e where d.party_id=$3 and e.party_id=$4`,
          [tenant, status, a, b],
        );
        const original = await candidates(db, tenant);
        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(),
        );
        await expect(candidates(db, tenant)).resolves.toEqual(original);
      }),
  );

  it("files a survivor's own pair when the earlier pair is still open", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const { a, b } = await matching(db, tenant);
      await due(db);
      const id = await anchor(db, tenant);
      await expect(scan(db, id)).resolves.toEqual(filed(0, 1));

      const survivor = await addPerson(db, tenant, person);
      await mergeInto(db, tenant, a, survivor);
      await expect(scan(db, id)).resolves.toEqual(filed(0, 1));
      const rows = await candidates(db, tenant);
      expect(rows).toHaveLength(2);

      const sortPair = (pair: [string, string]) =>
        pair.toSorted((left, right) => left.localeCompare(right));

      expect(rows.map((row) => sortPair([row.a, row.b]))).toEqual(
        expect.arrayContaining([sortPair([a, b]), sortPair([survivor, b])]),
      );
    }));

  it("respects rejections through both chains of survivors and skips tombstoned donors", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const { a, b } = await matching(db, tenant);
      const old = await matching(db, tenant);
      const between = await addPerson(db, tenant, person);
      await db.query(
        `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence,status)
     select $1,d.id,e.id,'low','resolved_rejected' from public.donors d,public.donors e where d.party_id=$2 and e.party_id=$3`,
        [tenant, old.b, old.a],
      );
      await mergeInto(db, tenant, old.a, between);
      await mergeInto(db, tenant, between, a);
      await mergeInto(db, tenant, old.b, b);
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
      await expect(candidates(db, tenant)).resolves.toHaveLength(1);
    }));

  it("excludes a merged party without a donor redirect", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const { a } = await matching(db, tenant);
      await mergeParty(
        db,
        tenant,
        a,
        await addPerson(db, tenant, { name: "Unrelated" }),
      );
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
    }));

  it.each(["archived", "inactive", "deceased"])(
    "checks party lifecycle before choosing a pair (%s)",
    (state) =>
      rollback(async () => {
        const tenant = await organization(db);
        const { a } = await matching(db, tenant);

        await db.query(
          "update public.parties set lifecycle_status=$2 where id=$1",
          [a, state],
        );
        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(0, Number(state === "inactive" || state === "deceased")),
        );
      }),
  );

  it("carries rejections through both party pointers and donor redirects", () =>
    rollback(async () => {
      const tenant = await organization(db);
      const old = await matching(db, tenant);
      const current = await matching(db, tenant);
      const middle = await addPerson(db, tenant, person);
      await db.query(
        `insert into public.donor_merge_candidates(tenant_id,existing_donor_id,incoming_donor_id,confidence,status)
        select $1,d.id,e.id,'low','resolved_rejected' from public.donors d, public.donors e where d.party_id=$2 and e.party_id=$3`,
        [tenant, old.a, old.b],
      );
      await mergeParty(db, tenant, old.a, middle);
      await mergeInto(db, tenant, middle, current.a);
      await mergeParty(db, tenant, old.b, current.b);
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
    }));

  it.each([
    "restricted",
    "archived",
    "kind",
    "different first names",
    "unusable",
    "a single donor with repeated phone numbers",
    "organization initials",
  ])("excludes %s even with shared contact details", (reason) =>
    rollback(async () => {
      const tenant = await organization(db);
      const a = await addPerson(db, tenant, person);

      if (reason !== "a single donor with repeated phone numbers") {
        const b = await addPerson(db, tenant, {
          ...person,
          name:
            {
              "different first names": "Jane Hale",
              unusable: "   ",
              "organization initials": "J. Hale",
            }[reason] ?? person.name,
          status: reason === "archived" ? "archived" : "active",
        });

        if (reason === "restricted") {
          await db.query(
            "update public.parties set security_level='restricted', public_alias='Alias' where id=$1",
            [b],
          );
        }

        if (reason === "kind" || reason === "organization initials") {
          await db.query(
            "update public.parties set party_kind=case when id=$1 and $3 then 'person' else 'org' end,party_kind_source='staff' where id in ($1,$2)",
            [a, b, reason === "kind"],
          );
        }
      }

      await db.query(
        "update public.donors set mobile=phone,work_phone=phone where tenant_id=$1",
        [tenant],
      );
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
      await expect(candidates(db, tenant)).resolves.toEqual([]);
    }),
  );

  it.each([
    "earlier holder",
    "two markers",
    "different name",
    "plus",
    "dot",
    "no name",
  ])("does not infer a mailbox pair for %s", (reason) =>
    rollback(async () => {
      const tenant = await organization(db);
      const email = "j.hale+gift@example.org";
      const a = await addPerson(db, tenant, { name: person.name });

      if (reason !== "earlier holder") {
        await share(db, tenant, a, email);
      }

      const b = await addPerson(db, tenant, {
        name:
          { "different name": "J. Hale", "no name": "" }[reason] ?? person.name,
        email:
          { plus: "j.hale@example.org", dot: "jhale+gift@example.org" }[
            reason
          ] ?? email,
      });

      if (reason === "earlier holder") {
        await share(db, tenant, a, email);
      }

      if (reason === "two markers") {
        await share(db, tenant, b, email, 2);
      }

      if (reason === "earlier holder" || reason === "two markers") {
        await db.query(
          "update public.donors set phone='5551234567' where tenant_id=$1",
          [tenant],
        );
      }

      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(),
      );
    }),
  );

  it("uses all three phone columns, ignores short or incomplete keys and accepts exact single names only", () =>
    rollback(async () => {
      const tenant = await organization(db);

      for (const name of [
        "J. Hale",
        "Jordan Hale",
        "Sue",
        "Sue",
        "Kim",
        "Kim",
      ]) {
        await addPerson(db, tenant, {
          name,
          address: name === "Sue" ? person.address : { street: "10 Oak" },
          phone: "123456",
        });
      }

      await db.query(
        "update public.donors set mobile='123-4567' where tenant_id=$1 and name='J. Hale'",
        [tenant],
      );
      await db.query(
        "update public.donors set work_phone='1234567' where tenant_id=$1 and name='Jordan Hale'",
        [tenant],
      );
      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, 0, 2),
      );
      await expect(candidates(db, tenant)).resolves.toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            signals: ["people_search", "same_address", "same_name"],
          }),
          expect.objectContaining({
            signals: ["people_search", "same_phone", "similar_name"],
          }),
        ]),
      );
    }));

  it("counts crowded keys once each and still files on another key", () =>
    rollback(async () => {
      const tenant = await organization(db);

      for (let i = 0; i < 51; i++) {
        await addPerson(db, tenant, {
          ...person,
          address: i < 2 ? person.address : null,
        });
      }

      await due(db);
      await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
        filed(0, 0, 1, false, 1),
      );
      await expect(candidates(db, tenant)).resolves.toEqual([
        expect.objectContaining({
          signals: ["people_search", "same_address", "same_name"],
        }),
      ]);
    }));

  it.each([
    "different number",
    "restricted",
    "archived",
    "withdrawn",
    "merged",
  ])(
    "does not count a hidden 51st person against 50 visible people (%s)",
    (reason) =>
      rollback(async () => {
        const tenant = await organization(db);

        const visible = await addPerson(db, tenant, {
          ...person,
          address: null,
        });

        for (let i = 1; i < 50; i++) {
          await addPerson(db, tenant, {
            name: i === 1 ? person.name : `Else ${i}`,
            phone: person.phone,
          });
        }

        const hidden = await addPerson(db, tenant, {
          name: person.name,
          phone: reason === "different number" ? "6505555555" : person.phone,
          status: reason === "archived" ? "archived" : "active",
        });

        if (reason === "merged") {
          await mergeInto(db, tenant, hidden, visible);
        } else if (reason === "withdrawn") {
          await db.query(
            "update public.parties set import_archived_at=now() where id=$1",
            [hidden],
          );
        } else if (reason !== "archived") {
          await db.query(
            "update public.parties set security_level='restricted',public_alias='Alias' where id=$1",
            [hidden],
          );
        }

        await due(db);
        await expect(scan(db, await anchor(db, tenant))).resolves.toEqual(
          filed(0, 1),
        );
      }),
  );
});
