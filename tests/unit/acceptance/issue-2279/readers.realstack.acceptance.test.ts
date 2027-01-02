import { describe, expect, it, test } from "vitest";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { migrated } from "../issue-570/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies the database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const readers = {
  "private.check_crm_people: calls crm_people_at_email, whole row":
    "Import checks revalidate each matched donor before writing.",
  "private.crm_address_now: calls crm_people_at_email, calls crm_people_by_email":
    "The import checks who holds or shares an email address.",
  "private.crm_people_at_email: calls crm_people_by_email, whole row":
    "Mailbox matching pairs each donor row with its sharing status.",
  "private.crm_people_by_email: whole row":
    "The import returns existing donors at a normalized address.",
  "private.crm_record_separation: calls crm_people_at_email":
    "A shared mailbox records the other parties at that address in the same organization.",
  "private.donor_is_restricted_by_id: whole row":
    "The restriction check passes the donor to the existing visibility rule.",
  "private.donor_organization_evidence: type, type":
    "Staff commands and import matching check creation-time organization evidence without exposing private tables.",
  "private.find_crm_people: calls crm_people_at_email, calls crm_people_by_email":
    "Import matching compares donors found by their email addresses.",
  "private.crm_present_name: organization":
    "Import comparison keeps the original blank-name fallback for existing rows.",
  "private.fill_party_kinds: organization, organization, type":
    "Backfill uses historical evidence and skips reversible imports.",
  "private.import_address_confirmed: calls crm_people_at_email, type":
    "Imported donor claim confirmation excludes non-individual donors and shared email addresses.",
  "private.import_create_person_or_fund: type": "Imports write a donor type.",
  "private.insert_crm_donor: type":
    "CRM inserts a donor with a compatible type.",
  "private.insert_crm_organization_donor: organization, type":
    "CRM inserts the organization donor and its previous label.",
  "private.keep_donor_erased: organization, spouse":
    "Erasure clears legacy donor contact columns and keeps them empty on later updates.",
  "private.record_donor_party_kind: organization, type, type, type":
    "The donor trigger records supported creation facts and excludes later type edits from backfill.",
  "public.crm_donor_rows: organization, organization, type":
    "Staff CRM rows still expose the previous columns.",
  "public.crm_donor_text_page: type, type, whole row":
    "CRM text pagination filters on type and returns complete donor rows.",
  "public.crm_donors_by_giving: organization, type, type":
    "CRM giving filters serve the same grid.",
  "public.crm_donors_list: organization, type":
    "Staff CRM listing still returns both fields.",
  "public.crm_duplicate_pair: whole row":
    "The comparison reads both visible donor rows for contact details and the source of each record.",
  "public.crm_relationships_page: organization, spouse, spouse, spouse, spouse, spouse, spouse, spouse, type":
    "The existing relationship page awaits the relationship graph.",
  "public.missionary_own_partners: organization, spouse":
    "The previous RPC contract remains available. Workspace queries omit these columns.",
  "public.missionary_supporters: organization, spouse":
    "The supporter RPC keeps organization and spouse for compatibility. Workspace queries omit these columns.",
  "public.missionary_workspace_donor_write: organization, organization, spouse, spouse, type, type":
    "The previous workspace write path keeps its existing signature.",
  "public.search_crm_donors: organization, organization, organization, type, type":
    "CRM search filters and returns the previous fields.",
  "public.search_donor_ids: organization":
    "CRM search includes organization text.",
  "public.staff_crm_person_record: organization, type, whole row":
    "The CRM detail record retains its existing contract.",
  "public.staff_giving_report_snapshot: organization":
    "Giving report snapshots keep the original label.",
  "tenant_guard.add_partner: type":
    "The write stores Individual for compatibility with earlier readers.",
  "tenant_guard.set_crm_party_kind: organization, organization, organization, type, type, type, type, type":
    "Staff commands keep the previous donor fields consistent on write.",
  "tenant_guard.update_crm_organization: organization, organization, organization, type, type, type":
    "Staff commands maintain the previous organization label.",
  "tenant_guard.update_missionary_partner: organization, organization, spouse, spouse":
    "The existing command accepts earlier payloads. The route no longer forwards these fields.",
};

function hasJsonBuildObjectAlias(sql: string, alias: string) {
  for (const match of sql.matchAll(/\bjsonb?_build_object\s*\(/g)) {
    let depth = 1;
    let start = match.index + match[0].length;

    for (let i = start; i < sql.length && depth > 0; i += 1) {
      const char = sql[i];

      if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        depth -= 1;

        if (depth === 0 && sql.slice(start, i).trim() === alias) {
          return true;
        }
      } else if (char === "," && depth === 1) {
        if (sql.slice(start, i).trim() === alias) {
          return true;
        }

        start = i + 1;
      }
    }
  }

  return false;
}

describe.skipIf(!ADMIN_URL)("AL-2279 live donor field inventory", () => {
  const { db, rollback } = migrated();

  async function inventory() {
    const result = await db.query<{
      routine: string;
      body: string;
      rows: boolean;
      calls: string[];
    }>(`
      with routines as (
        select p.oid, n.nspname||'.'||p.proname as routine, p.proname,
               p.prosrc||coalesce(pg_get_function_sqlbody(p.oid),'') as definition,
               pg_get_function_identity_arguments(p.oid) as arguments,
               coalesce(pg_get_function_result(p.oid),'') ~* '\\mdonors\\M' as rows
        from pg_proc p join pg_namespace n on n.oid=p.pronamespace
        where p.prokind in ('f','p') and n.nspname in ('public','private','tenant_guard','authz','platform')
      ), sources as (
        select routine, definition||' '||arguments||
          case when exists(select from pg_trigger t where t.tgfoid=r.oid and t.tgrelid='public.donors'::regclass)
            then ' donors' else '' end as body, rows from routines r
        union all select schemaname||'.'||viewname, definition, false from pg_views
        union all select schemaname||'.'||matviewname, definition, false from pg_matviews
        union all select schemaname||'.'||tablename||'.'||policyname, concat_ws(' ',tablename,qual,with_check), false from pg_policies
      )
      select routine, body, rows, array(
        select proname::text from routines r where r.rows and position(r.proname::text in lower(body))>0
      ) calls
      from sources
      where rows or body ~* (
        select '\\m(donors|'||string_agg(proname,'|')||')\\M' from pg_proc p
         where p.prokind in ('f','p') and pg_get_function_result(p.oid) ~* '\\m(donors|organization|spouse)\\M'
      )`);

    return result.rows
      .flatMap(({ routine, body, rows, calls }) => {
        const sql = body
          .replaceAll(/--[^\n]*|'(?:''|[^'])*'/g, "")
          .replaceAll(
            /donor_id,\s*type,\s*title,\s*description,\s*date|organization AS \(|FROM organization AS o/gi,
            "",
          )
          .toLowerCase();

        const fields: string[] =
          sql.match(/\b(?:organization|spouse|type)\b/g) ?? [];

        const aliases = new Set(["donors"]);

        for (const match of sql.matchAll(
          /\b(?:from|join|update|into)\s+(?:public\.)?donors\s+(?:as\s+)?(\w+)/g,
        )) {
          if (match[1]) {
            aliases.add(match[1]);
          }
        }

        const whole = [...aliases].some(
          (alias) =>
            sql.includes(`${alias}.*`) ||
            new RegExp(
              `\\b(?:row_to_json|to_jsonb?|jsonb?_agg)\\s*\\(\\s*(?:distinct\\s+)?${alias}\\s*(?:[),]|order\\b)`,
            ).test(sql) ||
            hasJsonBuildObjectAlias(sql, alias),
        );

        if (
          rows ||
          whole ||
          /\bselect\s+(?:distinct\s+)?(?:(?:(?!\bfrom\b)[^;])*?,\s*)?\*(?:\s*,(?:(?!\bfrom\b)[^;])*?)?(?:\s+into\s+(?:strict\s+)?[\w.,\s]+?)?\s+from\s+(?:public\.)?donors\b|(?<!\b(?:alter|create|drop|truncate|lock|on)\s+)\btable\s+(?:only\s+)?(?:public\.)?donors\b|\bdonors%rowtype|\bexecute\b/i.test(
            sql,
          )
        ) {
          fields.push("whole row");
        }

        fields.push(...calls.map((name) => `calls ${name}`));

        return fields.length ? [`${routine}: ${fields.sort().join(", ")}`] : [];
      })
      .sort();
  }

  it("detects whole rows, indirect and dynamic reads, procedures, policies and views", () =>
    rollback(async () => {
      await db.query(`
        create function private.probe_rowtype() returns void language plpgsql as $$declare d public.donors%rowtype; begin return; end$$;
        create function private.probe_star() returns setof public.donors language sql as $$select d.* from public.donors d$$;
        create function private.probe_select_into() returns void language plpgsql as $$declare v record; begin select * into v from public.donors limit 1; end$$;
        create function private.probe_comma_star() returns void language plpgsql as $$begin perform 1 from (select 1, * from public.donors) x; end$$;
        create function private.probe_table() returns void language plpgsql as $$begin perform 1 from (table public.donors) x; end$$;
        create function private.probe_json() returns setof jsonb language sql as $$select to_jsonb(d) from public.donors d$$;
        create function private.probe_to_json() returns setof json language sql as $$select to_json(d) from public.donors d$$;
        create function private.probe_jsonb_agg() returns jsonb language sql as $$select jsonb_agg(d) from public.donors d$$;
        create function private.probe_json_agg() returns json language sql as $$select json_agg(d) from public.donors d$$;
        create function private.probe_jsonb_build_object() returns setof jsonb language sql as $$select jsonb_build_object('donor', d) from public.donors d$$;
        create function private.probe_row() returns setof json language sql as $$select row_to_json(d) from public.donors d$$;
        create function private.probe_call() returns setof text language sql as $$select d.type from private.crm_people_by_email(null,null) d$$;
        create function private.probe_partner() returns setof text language sql as $$select d.organization from public.missionary_own_partners() d$$;
        create function private.probe_dynamic() returns void language plpgsql as $$begin execute 'select type from public.donors'; end$$;
        create procedure private.probe_procedure() language plpgsql as $$begin perform spouse from public.donors; end$$;
        create view private.probe_view as select organization from public.donors;
        create materialized view private.probe_materialized as select type from public.donors with no data;
        create policy probe_policy on public.donors using (type='church');
      `);

      const names = (await inventory()).map((entry) => entry.split(":")[0]);
      expect(names).toEqual(
        expect.arrayContaining([
          "private.probe_rowtype",
          "private.probe_star",
          "private.probe_select_into",
          "private.probe_comma_star",
          "private.probe_table",
          "private.probe_json",
          "private.probe_to_json",
          "private.probe_jsonb_agg",
          "private.probe_json_agg",
          "private.probe_jsonb_build_object",
          "private.probe_row",
          "private.probe_call",
          "private.probe_partner",
          "private.probe_dynamic",
          "private.probe_procedure",
          "private.probe_view",
          "private.probe_materialized",
          "public.donors.probe_policy",
        ]),
      );
    }));

  it("accounts for each remaining database reader of legacy donor fields. Cannot see a row variable filled first and handed on later, to_jsonb(NEW) in a trigger, or schemas outside the five inspected.", async () => {
    await expect(inventory()).resolves.toEqual(Object.keys(readers).sort());
  });
});
