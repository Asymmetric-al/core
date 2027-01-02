import { queryJson, runPsql } from "./postgres.mjs";
import { ReleaseStopError } from "./release-environment.mjs";

function stop(message) {
  throw new ReleaseStopError(message);
}

export const FIXTURE_ORGANIZATION = Object.freeze({
  id: "00000000-0000-0000-0000-000000000001",
  name: "GiveHope Organization",
  slug: "give-hope",
});

export const REFERENCE_TABLES = Object.freeze([
  "cms.payload_migrations",
  "platform.environment",
  "private.attachment_retry_capture",
  "private.ended_payment_policy",
  "private.file_kinds",
  "private.import_purge_settings",
  "private.mail_failure_history_result",
  "private.receipt_reissue_rollout",
  "private.reserved_domain_hosts",
  "private.storage_bucket_limits_20261027100000",
  "private.storage_bucket_limits_20261028100000",
  "private.wp8b_contract_down",
  "private.wp8d_1_org_funds_down",
  "public.currency_metadata",
  "public.eve_action_policy_catalog",
  "public.eve_approval_policies",
  "public.eve_governance_state",
  "public.eve_operational_budgets",
  "public.eve_retention_categories",
  "public.field_policies",
]);

const PEOPLE_TABLES = Object.freeze([
  "auth.users",
  "auth.identities",
  "storage.objects",
  "authz.memberships",
  "public.profiles",
  "public.parties",
  "public.donors",
  "public.donations",
]);

const REQUIRED_TABLES = Object.freeze([...PEOPLE_TABLES, "public.tenants"]);

const MANAGED_SCHEMAS = Object.freeze([
  "_realtime",
  "auth",
  "cron",
  "extensions",
  "graphql",
  "graphql_public",
  "information_schema",
  "net",
  "pgbouncer",
  "pgsodium",
  "pgsodium_masks",
  "realtime",
  "storage",
  "supabase_functions",
  "supabase_migrations",
  "vault",
]);

const literals = (names) => names.map((name) => `'${name}'`).join(", ");

const APPLICATION_SCHEMA = `n.nspname NOT LIKE 'pg\\_%' AND n.nspname NOT IN (${literals(MANAGED_SCHEMAS)})`;

const notExtension = (catalog, alias) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass AND d.objid = ${alias}.oid AND d.deptype = 'e')`;

const countIfPresent = (
  table,
) => `CASE WHEN to_regclass('${table}') IS NULL THEN NULL
    ELSE (xpath('/row/n/text()', query_to_xml('SELECT count(*) AS n FROM ${table}', false, true, '')))[1]::text::bigint END`;

const STATE_SQL = `SELECT json_build_object(
  'markerTable', to_regclass('platform.environment') IS NOT NULL,
  'marker', CASE WHEN to_regclass('platform.environment') IS NULL THEN NULL
    ELSE (xpath('/row/kind/text()', query_to_xml('SELECT kind FROM platform.environment', false, true, '')))[1]::text END,
  'heads', coalesce(${countIfPresent("platform.migration_heads")}, 0),
  'ledger', to_regclass('supabase_migrations.schema_migrations') IS NOT NULL,
  'relations', (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND ${notExtension("pg_class", "c")}),
  'routines', (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND ${notExtension("pg_proc", "p")}),
  'buckets', coalesce(${countIfPresent("storage.buckets")}, 0),
  'schemas', (SELECT coalesce(json_agg(n.nspname ORDER BY n.nspname), '[]'::json) FROM pg_namespace n
    WHERE n.nspname <> 'public' AND ${APPLICATION_SCHEMA}),
  'people', json_build_object(${PEOPLE_TABLES.map((table) => `'${table}', ${countIfPresent(table)}`).join(", ")}),
  'seedFiles', ${countIfPresent("supabase_migrations.seed_files")}
)::text;`;

const TENANTS_EXIST_SQL =
  "SELECT json_build_object('exists', to_regclass('public.tenants') IS NOT NULL)::text;";

const TENANTS_SQL =
  "SELECT coalesce(json_agg(json_build_object('id', id, 'name', name, 'slug', slug)), '[]'::json)::text FROM public.tenants;";

const SCAN_SQL = `WITH tables AS (
  SELECT n.nspname || '.' || c.relname AS name,
    CASE WHEN has_schema_privilege(n.oid, 'USAGE') AND has_table_privilege(c.oid, 'SELECT')
      THEN query_to_xml(format('SELECT count(*) AS n, %s AS t FROM %I.%I',
        CASE WHEN EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped)
          THEN 'count(tenant_id)' ELSE '0' END, n.nspname, c.relname), false, true, '') END AS counted
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition AND ${APPLICATION_SCHEMA}
), counts AS (
  SELECT name, (xpath('/row/n/text()', counted))[1]::text::bigint AS rows,
    (xpath('/row/t/text()', counted))[1]::text::bigint AS tenant_rows
  FROM tables
)
SELECT json_build_object(
  'tables', (SELECT coalesce(json_agg(json_build_object('name', name, 'rows', rows, 'tenantRows', tenant_rows) ORDER BY name), '[]'::json)
    FROM counts WHERE rows IS DISTINCT FROM 0),
  'missing', (SELECT coalesce(json_agg(required), '[]'::json)
    FROM unnest(ARRAY[${literals(REQUIRED_TABLES)}]) AS required WHERE to_regclass(required) IS NULL),
  'people', json_build_object(${PEOPLE_TABLES.map((table) => `'${table}', ${countIfPresent(table)}`).join(", ")}),
  'seedFiles', ${countIfPresent("supabase_migrations.seed_files")}
)::text;`;

export function inspectCandidate({ databaseUrl, query = queryJson }) {
  return query({
    databaseUrl,
    sql: STATE_SQL,
    label: "inspect the production candidate",
  });
}

export function readOrganizations({ databaseUrl, query = queryJson }) {
  const { exists } = query({
    databaseUrl,
    sql: TENANTS_EXIST_SQL,
    label: "look for organizations",
  });

  return exists
    ? query({ databaseUrl, sql: TENANTS_SQL, label: "read the organizations" })
    : [];
}

export function scanCandidateData({ databaseUrl, query = queryJson }) {
  return query({
    databaseUrl,
    sql: SCAN_SQL,
    label: "check the candidate holds no data",
  });
}

function peopleProblems(people = {}) {
  return Object.entries(people)
    .filter(([, rows]) => rows !== null && rows !== 0)
    .map(([table, rows]) => `${table} holds ${rows} row(s)`);
}

const seedProblems = (seedFiles) =>
  (seedFiles ?? 0) === 0 ? [] : ["the Supabase CLI recorded a seed run"];

export function classifyCandidate(state) {
  if (state.marker !== null && state.marker !== "disposable") {
    stop(
      `The candidate is marked ${state.marker}; the bootstrap never touches it.`,
    );
  }

  const problems = [
    ...peopleProblems(state.people),
    ...seedProblems(state.seedFiles),
  ];

  if (problems.length > 0) {
    stop(`The candidate is not empty: ${problems.join("; ")}.`);
  }

  if (state.heads > 0) {
    return "closed";
  }

  if (state.markerTable && state.marker === null) {
    stop(
      "The candidate has a marker table without a marker, so it held people or gifts when it was migrated. Discard this project.",
    );
  }

  const untouched =
    !state.markerTable &&
    state.relations === 0 &&
    state.routines === 0 &&
    state.buckets === 0 &&
    state.schemas.length === 0;

  if (untouched) {
    return state.ledger ? "partial" : "pristine";
  }

  if (!state.ledger) {
    stop(
      `The candidate is not pristine and has no migration ledger: ${state.relations} relation(s) and ${state.routines} routine(s) in public, ${state.buckets} storage bucket(s), schemas ${state.schemas.join(", ") || "none"}. Something other than the bootstrap wrote to it.`,
    );
  }

  return "partial";
}

const sameOrganization = (row) =>
  Object.entries(FIXTURE_ORGANIZATION).every(
    ([key, value]) => row?.[key] === value,
  );

export function assertOnlyFixtureOrganization(organizations) {
  if (organizations.length > 1 || !organizations.every(sameOrganization)) {
    stop(
      `The candidate holds ${organizations.length} organization(s) the migrations did not create; nothing was removed.`,
    );
  }
}

export function dataProblems(
  { tables, missing, people, seedFiles },
  { allowRecordedHeads = false } = {},
) {
  return [
    ...missing.map((name) => `${name} does not exist`),
    ...peopleProblems(people),
    ...seedProblems(seedFiles),
    ...tables.flatMap(({ name, rows, tenantRows }) => {
      if (rows === null) {
        return [`${name} cannot be read`];
      }

      if (
        allowRecordedHeads &&
        name === "platform.migration_heads" &&
        rows === 2 &&
        tenantRows === 0
      ) {
        return [];
      }

      if (!REFERENCE_TABLES.includes(name)) {
        return [`${name} holds ${rows} row(s)`];
      }

      return tenantRows === 0
        ? []
        : [`${name} holds ${tenantRows} row(s) of an organization`];
    }),
  ];
}

const { id, name, slug } = FIXTURE_ORGANIZATION;

const fixtureCounts = Object.freeze({
  "private.donor_account_names": 1,
  "public.crm_relationship_types": 7,
  "public.crm_table_named_views": 15,
  "public.donor_account_brands": 1,
  "public.donor_portal_hosts": 1,
  "public.funds": 2,
  "public.legal_entities": 1,
  "public.sites": 1,
  "public.tenants": 1,
});

const fixtureDigests = Object.freeze({
  "private.donor_account_names":
    "c8dbca96dfb3f55cbdff251e4c95837f7f0ea13c98f5e9b358ba102e485ccbfc",
  "public.crm_relationship_types":
    "232231c46980786f2bfd6a56d6e24c8a9382cd0e27c969d0b4e7178d2fc545a5",
  "public.crm_table_named_views":
    "69ecbe0a43a20f23733066fd6977e8c36a75d14854b571b9ca7071bac3b71850",
  "public.donor_account_brands":
    "8cb320ba4bc15b7d50a2ae54f6d0d1ffa41ca7d8860245d593b8cbb532ff6250",
  "public.donor_portal_hosts":
    "867984d1518677aaad9c8ebb34269bcb6c72a43bec96188457521a3c0a491b04",
  "public.funds":
    "17bd6e94a018600e6a6cc1f56eeae06be9f563cb040aba3b35aebf5ce1286991",
  "public.legal_entities":
    "9ff1976af0c5a84cf3581be2459608515bb3eda4480a17de7449b23145c50f39",
  "public.sites":
    "482aef59bcbba407015bfa3f3786a0fd206f55d78fe1591cf18712d47c09892c",
  "public.tenants":
    "fe3c5e55526e96cda5bc7f93866641501592f61c9092ff857ebb4c20e61efb46",
});

const fixtureDigest = (table) => {
  const omitted = ["created_at", "updated_at"];

  if (table !== "public.tenants") {
    omitted.push("id");
  }

  if (table === "public.funds") {
    omitted.push("fund_code", "legal_entity_id");
  }

  return `(SELECT encode(sha256(convert_to(jsonb_agg(item ORDER BY item::text COLLATE "C")::text, 'UTF8')), 'hex')
           FROM (SELECT to_jsonb(f) - ARRAY[${literals(omitted)}] AS item FROM ${table} f) AS rows)`;
};

const fixtureChanged = Object.entries(fixtureDigests)
  .map(
    ([table, digest]) => `${fixtureDigest(table)} IS DISTINCT FROM '${digest}'`,
  )
  .join("\n      OR ");

const REMOVE_FIXTURE_SQL = `SET LOCAL lock_timeout = '5s';
LOCK TABLE ${Object.keys(fixtureCounts).join(", ")}, platform.environment, platform.migration_heads
  IN EXCLUSIVE MODE;
DO $guard$
DECLARE
  inventory jsonb;
  actual jsonb;
  expected jsonb := '{}'::jsonb;
BEGIN
  IF platform.environment_kind() IS DISTINCT FROM 'disposable'
    OR EXISTS (SELECT 1 FROM platform.migration_heads) THEN
    RAISE EXCEPTION 'the candidate is not disposable or has a recorded head';
  END IF;
  IF platform.holds_people_or_gifts()
    OR EXISTS (SELECT 1 FROM auth.users)
    OR EXISTS (SELECT 1 FROM public.parties)
    OR EXISTS (SELECT 1 FROM authz.memberships) THEN
    RAISE EXCEPTION 'the candidate holds people or gifts';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenants
    WHERE (id::text, name, slug) IS DISTINCT FROM ('${id}', '${name}', '${slug}')) THEN
    RAISE EXCEPTION 'the candidate holds another organization';
  END IF;
  IF EXISTS (SELECT 1 FROM public.tenants) THEN
    expected := '${JSON.stringify(fixtureCounts)}'::jsonb;
  END IF;

  inventory := (${SCAN_SQL.slice(0, -1)})::jsonb;
  SELECT coalesce(jsonb_object_agg(t->>'name', t->'rows'), '{}'::jsonb)
    INTO actual FROM jsonb_array_elements(inventory->'tables') t
   WHERE t->>'name' NOT IN (${literals(REFERENCE_TABLES)})
      OR t->>'rows' IS NULL OR t->>'tenantRows' IS DISTINCT FROM '0';
  IF actual <> expected
    OR inventory->'missing' <> '[]'::jsonb
    OR coalesce((inventory->>'seedFiles')::bigint, 0) <> 0
    OR EXISTS (SELECT 1 FROM jsonb_each_text(inventory->'people') WHERE value IS DISTINCT FROM '0')
    OR EXISTS (SELECT 1 FROM public.funds
      WHERE fund_code IS DISTINCT FROM 'fund-' || replace(id::text, '-', '')
         OR legal_entity_id IS DISTINCT FROM (SELECT id FROM public.legal_entities))
    OR (expected <> '{}'::jsonb AND (${fixtureChanged})) THEN
    RAISE EXCEPTION 'unexpected candidate data; keep this project offline and inspect it before continuing';
  END IF;
END $guard$;
${[
  "donor_account_brands",
  "donor_portal_hosts",
  "funds",
  "sites",
  "legal_entities",
]
  .map((table) => `DELETE FROM public.${table} WHERE tenant_id = '${id}';`)
  .join("\n")}
DELETE FROM public.tenants WHERE id = '${id}';`;

export function removeFixtureOrganization({ databaseUrl, run = runPsql }) {
  run({
    databaseUrl,
    sql: `BEGIN;\n${REMOVE_FIXTURE_SQL}\nCOMMIT;`,
    label: "remove the organization the migrations create",
  });
}

export function rehearseFixtureRemoval({ databaseUrl, change = "none" }) {
  const changes = new Map([
    ["none", ""],
    ["edited_description", "UPDATE public.funds SET description = 'Edited';"],
    [
      "renamed_view",
      "UPDATE public.crm_table_named_views SET name = 'Edited' WHERE name = 'Active churches';",
    ],
    [
      "edited_relationship",
      "UPDATE public.crm_relationship_types SET forward_label = 'Edited' WHERE key = 'church_membership';",
    ],
    [
      "renamed_fund",
      "UPDATE public.funds SET name = 'Another fund' WHERE name = 'General Fund';",
    ],
    [
      "extra_data",
      "CREATE TABLE public.bootstrap_extra_data (id integer); INSERT INTO public.bootstrap_extra_data VALUES (1);",
    ],
  ]);

  if (!changes.has(change)) {
    stop("Unknown fixture rehearsal.");
  }

  return queryJson({
    databaseUrl,
    sql: `BEGIN;
${changes.get(change)}
${REMOVE_FIXTURE_SQL}
${SCAN_SQL}
ROLLBACK;`,
    label: "rehearse removing the migration fixture",
  });
}
