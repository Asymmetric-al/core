import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const readers = {
  "private.crm_match_kind: type":
    "Historical organization types exclude unclassified imports from first-name matching.",
  "private.crm_present_name: organization":
    "Import comparison keeps the original blank-name fallback for existing rows.",
  "private.fill_party_kinds: organization, organization, type":
    "Backfill uses historical evidence and skips reversible imports.",
  "private.giving_report_rows: organization, organization":
    "Giving reports keep their current donor label.",
  "private.import_create_person_or_fund: type": "Imports write a donor type.",
  "private.insert_crm_donor: type":
    "CRM inserts a donor with a compatible type.",
  "private.insert_crm_organization_donor: organization, type":
    "CRM inserts the organization donor and its previous label.",
  "private.record_donor_party_kind: organization, type":
    "The insert trigger records supported donor facts.",
  "public.crm_donor_rows: organization, organization, type":
    "Staff CRM rows still expose the previous columns.",
  "public.crm_donor_text_page: type, type":
    "CRM text pagination still filters on type.",
  "public.crm_donors_by_giving: organization, type, type":
    "CRM giving filters serve the same grid.",
  "public.crm_donors_list: organization, type":
    "Staff CRM listing still returns both fields.",
  "public.crm_relationships_page: organization, spouse, spouse, spouse, spouse, spouse, spouse, spouse, type":
    "The existing relationship page awaits the relationship graph.",
  "public.missionary_own_partners: organization, spouse":
    "The previous RPC contract remains available. Workspace queries omit these columns.",
  "public.missionary_workspace_donor_write: organization, organization, spouse, spouse, type, type":
    "The previous workspace write path keeps its existing signature.",
  "public.search_crm_donors: organization, organization, organization, type, type":
    "CRM search filters and returns the previous fields.",
  "public.search_donor_ids: organization":
    "CRM search includes organization text.",
  "public.staff_crm_person_record: organization, type":
    "The CRM detail record retains its existing contract.",
  "public.staff_giving_report_snapshot: organization":
    "Giving report snapshots keep the original label.",
  "tenant_guard.add_partner: type":
    "The write stores Individual for compatibility with earlier readers.",
  "tenant_guard.set_crm_party_kind: organization, organization, organization, type, type, type, type":
    "Staff commands keep the previous donor fields consistent on write.",
  "tenant_guard.update_crm_organization: organization, organization, organization, type, type, type":
    "Staff commands maintain the previous organization label.",
  "tenant_guard.update_missionary_partner: organization, organization, spouse, spouse":
    "The existing command accepts earlier payloads. The route no longer forwards these fields.",
};

describe.skipIf(!ADMIN_URL)("AL-2279 live donor field inventory", () => {
  const { db } = migrated();

  it("accounts for each remaining routine using legacy donor fields", async () => {
    const result = await db.query<{ routine: string; fields: string[] }>(`
      with sources as (
        select p.oid, n.nspname||'.'||p.proname as routine,
               regexp_replace(regexp_replace(p.prosrc||coalesce(pg_get_function_sqlbody(p.oid),''),'--[^\\n]*','','g'),'''(''''|[^''])*''','','g') as body
          from pg_proc p join pg_namespace n on n.oid=p.pronamespace
         where p.prokind='f' and n.nspname in ('public','private','tenant_guard','authz','platform')
           and ((p.prosrc||coalesce(pg_get_function_sqlbody(p.oid),'')) ~* '\\mdonors\\M|\\mcrm_donor_rows\\M|\\mcrm_donors_list\\M'
             or pg_get_function_identity_arguments(p.oid) like '%donors%'
             or exists(select from pg_trigger t where t.tgfoid=p.oid and t.tgrelid='public.donors'::regclass))
      )
      , bodies as (
        select oid, routine, regexp_replace(body,
          'donor_id,\\s*type,\\s*title,\\s*description,\\s*date|organization AS \\(|FROM organization AS o', '', 'gi') as body
        from sources
      )
      select routine, array_agg(lower(m[1]) order by lower(m[1])) fields
        from bodies cross join lateral regexp_matches(body,'\\m(organization|spouse|type)\\M','gi') m
       group by oid,routine`);

    expect(
      result.rows
        .map(({ routine, fields }) => `${routine}: ${fields.join(", ")}`)
        .sort(),
    ).toEqual(Object.keys(readers).sort());
  });
});
