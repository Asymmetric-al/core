import type { Client } from "pg";

import { DATA_TOOLS_KEYS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";

export async function giveImportRights(
  db: Client,
  user: string,
  tenant: string,
  rights: readonly DataToolsKey[] = DATA_TOOLS_KEYS,
) {
  await db.query(`
    do $install$
    begin
      if to_regclass('authz.import_test_rights') is null then
        create table authz.import_test_rights (
          assignment_id uuid primary key references authz.memberships(id) on delete cascade,
          rights text[] not null
        );
        grant select on authz.import_test_rights to tenant_guard;
        alter function authz.assignment_capabilities(uuid) rename to before_import_test;
        create function authz.assignment_capabilities(p_assignment_id uuid) returns text[]
          language sql stable set search_path = '' as $$
            select authz.before_import_test(p_assignment_id) || coalesce((
              select r.rights from authz.import_test_rights r
                join authz.memberships m on m.id = r.assignment_id
               where m.id = p_assignment_id and m.is_active and m.revoked_at is null
            ), '{}'::text[]) $$;
        grant execute on function authz.assignment_capabilities(uuid) to tenant_guard;
      end if;
    end $install$`);
  await db.query(
    `insert into authz.import_test_rights
       values ((select id from authz.memberships where user_id = $1 and tenant_id = $2 and role = 'staff'), $3)
       on conflict (assignment_id) do update set rights = excluded.rights`,
    [user, tenant, rights],
  );
}

export async function removeImportRights(db: Client) {
  await db.query(`
    do $restore$
    begin
      if to_regclass('authz.import_test_rights') is not null then
        if not exists (select from authz.import_test_rights) then
          drop function authz.assignment_capabilities(uuid);
          alter function authz.before_import_test(uuid) rename to assignment_capabilities;
          drop table authz.import_test_rights;
        end if;
      end if;
    end $restore$`);
}
