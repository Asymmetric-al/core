const BOOKKEEPING = new Map([
  [
    "cms.principal_links",
    "Payload identities link users across organizations.",
  ],
  ["cms.payload_migrations", "The migration ledger tracks the schema version."],
  ["cms.payload_kv", "Payload stores instance settings by key."],
  ["cms.payload_locked_documents", "Edit locks track a user and a document."],
  [
    "cms.payload_locked_documents_rels",
    "Payload links locks to the documents and users involved.",
  ],
  ["cms.payload_preferences", "Editor preferences belong to a user."],
  ["cms.payload_preferences_rels", "Payload links preferences to their user."],
]);

export const CMS_CATALOG_SQL = `with recursive
  relations as (
    select c.oid, c.relname, c.relkind, c.relowner, c.relacl
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'cms' and c.relkind in ('r','p','f','v','m','S')
  ),
  -- AL-1347 needs FOR UPDATE SKIP LOCKED without granting UPDATE to cms_runtime.
  -- Pin the trigger from 20261231_100000_save_receipts_limit, including its only use.
  receipt_pruner as (
    select p.oid
    from pg_proc p
    join pg_language l on l.oid = p.prolang
    join pg_trigger t on t.tgfoid = p.oid
    join relations c on c.oid = t.tgrelid
    where p.pronamespace = to_regnamespace('cms') and p.proname = 'prune_save_receipts'
      and p.prokind = 'f' and p.pronargs = 0 and p.prorettype = 'trigger'::regtype
      and p.provolatile = 'v' and p.proparallel = 'u' and not p.proleakproof
      and p.prosecdef and p.proowner = c.relowner and pg_get_userbyid(p.proowner) = 'cms_owner'
      and l.lanname = 'plpgsql' and p.proconfig = array['search_path=""']
      and encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') =
          '641d323f79fc76c98bf16e238d6048958a74245e3fba15085e01b37b25f753ea'
      and not exists (
        select from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        where a.grantee <> p.proowner
      )
      and c.relname = 'save_receipts' and c.relkind = 'r'
      and t.tgname = 'prune_save_receipts' and t.tgtype = 5 -- AFTER INSERT FOR EACH ROW
      and t.tgenabled = 'O' and not t.tgisinternal and t.tgconstraint = 0
      and t.tgnargs = 0 and t.tgqual is null
      and not exists (select from pg_trigger other where other.tgfoid = p.oid and other.oid <> t.oid)
      and array(
        select a.privilege_type from aclexplode(c.relacl) a
        where pg_get_userbyid(a.grantee) = 'cms_runtime' order by 1
      ) = array['DELETE','INSERT','SELECT']
      and not exists (select from aclexplode(c.relacl) a where a.grantee <> c.relowner and a.is_grantable)
      and not exists (
        select from pg_attribute a where a.attrelid = c.oid and not a.attisdropped and a.attacl is not null
      )
  ),
  rejected_definers(name) as (
    select format('cms.%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'cms' and p.prosecdef and not exists (select from receipt_pruner r where r.oid = p.oid)
    union
    select 'cms.prune_save_receipts()'
    where to_regclass('cms.save_receipts') is not null and not exists (select from receipt_pruner)
  ),
  scoped(oid) as (
    select c.oid from relations c join pg_attribute a on a.attrelid = c.oid
    where c.relkind in ('r','p','f') and not a.attisdropped and a.attnum > 0
      and a.attname in ('tenant','version_tenant') and a.atttypid in ('text'::regtype,'varchar'::regtype)
    union
    select c.oid from scoped s
    join pg_constraint fk on fk.confrelid = s.oid and fk.contype = 'f' and fk.convalidated
    join relations c on c.oid = fk.conrelid
    join pg_attribute a on a.attrelid = c.oid and fk.conkey = array[a.attnum]
    join pg_attribute parent on parent.attrelid = s.oid and fk.confkey = array[parent.attnum]
    where a.attname in ('_parent_id','parent_id') and a.attnotnull and parent.attname = 'id'
  ),
  objects(kind, name, owner, acl, scoped) as (
    select 'schema', 'cms', nspowner, nspacl, false from pg_namespace where nspname = 'cms'
    union all
    select case when c.relkind = 'S' then 'sequence' when c.relkind in ('v','m') then 'view' else 'table' end,
      'cms.' || c.relname, c.relowner, c.relacl, c.oid in (select oid from scoped)
    from relations c
    union all
    select 'column', 'cms.' || c.relname || '.' || a.attname, c.relowner, a.attacl, false
    from relations c join pg_attribute a on a.attrelid = c.oid
    where a.attnum > 0 and not a.attisdropped and a.attacl is not null
  ),
  facts as (
    select jsonb_build_object('kind', kind, 'name', name, 'owner', pg_get_userbyid(owner), 'scoped', scoped) as fact
    from objects
    union all
    select jsonb_build_object('kind','grant','name',name,'privilege',a.privilege_type,
      'grantee',case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)
    from objects cross join lateral aclexplode(acl) a where a.grantee <> owner
    union all
    select jsonb_build_object('kind','role','name',rolname,'bypass',rolsuper or rolbypassrls)
    from pg_roles where rolname in ('cms_runtime','cms_owner')
    union all
    select jsonb_build_object('kind','grant','name',r.rolname,'grantee',member.rolname,'privilege','MEMBER')
    from pg_auth_members m join pg_roles r on r.oid = m.roleid join pg_roles member on member.oid = m.member
    where (r.rolname in ('cms_owner','cms_runtime') and member.rolname <> 'postgres')
       or member.rolname in ('cms_owner','cms_runtime')
    union all
    select jsonb_build_object('kind','definer','name',name) from rejected_definers
    union all
    select jsonb_build_object('kind','grant','name',r.rolname,'grantee',member.rolname,'privilege','MEMBER')
    from pg_roles member cross join pg_roles r
    where member.rolname in ('anon','authenticated','service_role','tenant_guard')
      and r.rolname in ('pg_read_all_data','pg_write_all_data','pg_maintain')
      and pg_has_role(member.oid,r.oid,'MEMBER')
  )
  select coalesce(jsonb_agg(fact), '[]'::jsonb) from facts`;

export function evaluateCmsCatalog(rows, requirePayload = false) {
  const failures = [];
  const fail = (code, table, detail) => failures.push({ code, table, detail });

  for (const role of ["cms_owner", "cms_runtime"]) {
    const login = rows.find((row) => row.kind === "role" && row.name === role);

    if (!login) {
      fail("CMS_ROLE", role, "missing CMS login");
    } else if (login.bypass !== false) {
      fail("CMS_ROLE", role, "CMS login has superuser or BYPASSRLS rights");
    }
  }

  if (!rows.some((row) => row.kind === "schema" && row.name === "cms")) {
    fail("CMS_OWNER", "cms", "missing schema");
  }

  if (
    requirePayload &&
    !rows.some(
      (row) => row.kind === "table" && row.name === "cms.payload_migrations",
    )
  ) {
    fail(
      "CMS_NOT_INSTALLED",
      "cms.payload_migrations",
      "Payload did not create its ledger",
    );
  }

  for (const row of rows) {
    if (row.kind === "role") {
      continue;
    }

    if (row.kind === "definer") {
      fail(
        "CMS_DEFINER",
        row.name,
        row.name === "cms.prune_save_receipts()"
          ? "expected the reviewed save receipt trigger, owner, body and grants"
          : "CMS functions must run as the caller",
      );
      continue;
    }

    if (row.kind === "grant") {
      if (
        (row.grantee !== "cms_runtime" && row.grantee !== "cms_owner") ||
        row.privilege === "MEMBER"
      ) {
        fail("CMS_GRANT", row.name, `${row.grantee} holds ${row.privilege}`);
      }

      continue;
    }

    if (row.owner !== "cms_owner") {
      fail("CMS_OWNER", row.name, `expected cms_owner, found ${row.owner}`);
    }

    if (
      row.kind === "table" &&
      row.scoped !== true &&
      !BOOKKEEPING.has(row.name)
    ) {
      fail(
        "CMS_TENANT_MISSING",
        row.name,
        "expected tenant or version_tenant as text, or a required, validated parent key to a scoped table. See scripts/lib/catalog-cms.mjs",
      );
    }
  }

  return failures;
}
