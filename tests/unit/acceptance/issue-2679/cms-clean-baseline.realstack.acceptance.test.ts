import { readRequiredRow, readText } from "../../../fixtures/pg-results";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  bootCmsStack,
  withRole,
} from "./cms-harness";
import type { CmsStack, Person } from "./cms-harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { runCatalogGates } from "../../../../scripts/release/catalog-gates.mjs";
import {
  captureFingerprint,
  diffFingerprints,
} from "../../../../scripts/release/schema-fingerprint.mjs";

import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "../issue-2680/public-admission-fixture";

const SIXTH = "20261125_120829_clean_baseline";

const TARGET_TABLES = [
  "_pages_v",
  "_pages_v_rels",
  "forms",
  "forms_rels",
  "library_folder_audit",
  "library_folders",
  "library_placements",
  "media",
  "media_rels",
  "menu_checkpoints",
  "navigation",
  "navigation_items",
  "navigation_items_links",
  "navigation_rels",
  "page_checkpoints",
  "page_orders",
  "page_orders_rels",
  "pages",
  "pages_rels",
  "payload_kv",
  "payload_locked_documents",
  "payload_locked_documents_rels",
  "payload_migrations",
  "payload_preferences",
  "payload_preferences_rels",
  "principal_links",
  "publish_capacity_audit",
  "save_receipts",
  "site_presentations",
  "site_presentations_rels",
];

const TARGET_SEQUENCES = [
  "_pages_v_rels_id_seq",
  "forms_rels_id_seq",
  "library_folder_position",
  "media_rels_id_seq",
  "navigation_rels_id_seq",
  "page_orders_rels_id_seq",
  "pages_rels_id_seq",
  "payload_locked_documents_rels_id_seq",
  "payload_preferences_rels_id_seq",
  "site_presentations_rels_id_seq",
];

const TARGET_ENUMS = [
  "enum__pages_v_version_family",
  "enum__pages_v_version_status",
  "enum_navigation_items_kind",
  "enum_navigation_items_links_site_path",
  "enum_navigation_items_site_path",
  "enum_navigation_purpose",
  "enum_pages_family",
  "enum_pages_status",
];

const databases: string[] = [];

function psql(url: string, sql: string, role?: string) {
  const { connection, env } = psqlConnection(url);

  if (role) {
    env.PGOPTIONS = `-c role=${role}`;
  }

  const result = spawnSync(
    "psql",
    [connection, "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: sql, encoding: "utf-8", env, shell: false },
  );

  if (result.status !== 0) {
    throw new Error(`psql failed: ${result.stderr}`);
  }

  return result.stdout.trim();
}

function urlFor(name: string) {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  url.search = "";

  return url.toString();
}

function createDatabase(label: string, template?: string) {
  const name = `al2679_${label}_${randomBytes(4).toString("hex")}`;
  psql(
    ADMIN_URL,
    `CREATE DATABASE ${name}${template ? ` TEMPLATE ${template}` : " TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US' LC_COLLATE 'en_US.UTF-8' LC_CTYPE 'en_US.UTF-8'"};`,
  );
  databases.push(name);

  if (template) {
    psql(
      ADMIN_URL,
      `ALTER DATABASE ${name} SET search_path = public, extensions;`,
    );
  }

  return { name, url: urlFor(name) };
}

function applySupabaseChain(url: string) {
  const result = spawnSync(
    process.execPath,
    ["scripts/verify/supabase-migrations.mjs"],
    {
      encoding: "utf-8",
      shell: false,
      env: { ...process.env, DATABASE_URL: url },
    },
  );

  if (result.status !== 0) {
    throw new Error(`Supabase replay failed: ${result.stderr.slice(-2000)}`);
  }
}

function migratePayload(url: string, count?: number | "down") {
  const result = spawnSync(
    "bun",
    [
      "tests/unit/acceptance/issue-2679/support/run-payload-migrations.ts",
      ...(count === undefined ? [] : [String(count)]),
    ],
    {
      encoding: "utf-8",
      shell: false,
      env: {
        ...process.env,
        PAYLOAD_DATABASE_URI: withRole(url, "cms_owner"),
        PAYLOAD_DISABLE_SCHEMA_PUSH: "1",
        PAYLOAD_SECRET: "al2679-clean-baseline",
        SKIP_ENV_VALIDATION: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "example-anon-key",
        RESEND_API_KEY: "",
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );

  const output = `${result.stdout}${result.stderr}`;
  const failure = /MIGRATION_ERROR (.*)/.exec(output);

  return {
    ok: result.status === 0 && output.includes("MIGRATED"),
    message: failure
      ? readText(JSON.parse(readText(failure[1])))
      : output.slice(-1500),
  };
}

function catalog(url: string) {
  const list = (sql: string) =>
    psql(url, sql).split("\n").filter(Boolean).sort();

  return {
    tables: list(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'cms' AND c.relkind IN ('r','p') ORDER BY 1",
    ),
    views: list(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'cms' AND c.relkind IN ('v','m') ORDER BY 1",
    ),
    sequences: list(
      "SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'cms' AND c.relkind = 'S' ORDER BY 1",
    ),
    enums: list(
      "SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE n.nspname = 'cms' AND t.typtype = 'e' ORDER BY 1",
    ),
  };
}

const ledger = (url: string) =>
  psql(
    url,
    "SELECT name || '|' || batch || '|' || created_at::text || '|' || id::text FROM cms.payload_migrations ORDER BY created_at, name",
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [name, batch, createdAt, id] = line.split("|");

      return { name, batch, createdAt, id };
    });

afterAll(() => {
  for (const name of databases.reverse()) {
    try {
      psql(ADMIN_URL, `DROP DATABASE IF EXISTS ${name} WITH (FORCE);`);
    } catch {
      continue;
    }
  }
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2679 WP6 part 2b: the forward migration to the clean baseline (real stack)",
  { timeout: 600_000 },
  () => {
    let five = "";
    let fiveUrl = "";

    let hand: {
      PROTOTYPE_TABLES: readonly string[];
      PROTOTYPE_VIEWS: readonly string[];
      PROTOTYPE_SEQUENCES: readonly string[];
      PROTOTYPE_ENUMS: readonly string[];
    };

    beforeAll(async () => {
      hand =
        await import("../../../../apps/admin/src/migrations/20261125_120829_clean_baseline");
      const base = createDatabase("five");
      applySupabaseChain(base.url);
      const migrated = migratePayload(base.url, 5);

      if (!migrated.ok) {
        throw new Error(migrated.message);
      }

      five = base.name;
      fiveUrl = base.url;
    }, 900_000);

    const clone = (label: string) => createDatabase(label, five);

    it("keeps existing and imported pages and articles Unfiled through the folder upgrade without changing public bytes", async () => {
      const db = clone("folders");

      const { migrations } =
        await import("../../../../apps/admin/src/migrations");

      const beforeFolders = migrations.findIndex(
        ({ name }) => name === "20261229_031500_al1376_content_library_folders",
      );

      expect(beforeFolders).toBeGreaterThan(5);
      const initial = migratePayload(db.url, beforeFolders);
      expect(initial.ok, initial.message).toBe(true);
      expect(catalog(db.url).tables).not.toContain("library_placements");

      vi.resetModules();
      const cms = await bootCmsStack(db.url, db.name);

      try {
        const ids = admissionIds();
        const site = ids.sites.a;
        const tenant = ids.TA;
        const host = ids.hosts.a;
        await cms.admin.query("begin");
        await seedAdmission(cms.admin, ids);
        await cms.admin.query("commit");
        await cms.site(tenant, site);

        const existing = [randomUUID(), randomUUID()];
        const imported = [randomUUID(), randomUUID()];

        psql(
          db.url,
          `INSERT INTO cms.pages (id, tenant, site_id, family, title, slug, article_date)
          VALUES ('${existing[0]}','${tenant}','${site}','standard','Our work','our-work',null),
                 ('${existing[1]}','${tenant}','${site}','article','Our story','our-story','2026-10-12');
COPY cms.pages (id,tenant,site_id,family,title,slug,article_date) FROM STDIN WITH (FORMAT csv);
${imported[0]},${tenant},${site},standard,New office,new-office,
${imported[1]},${tenant},${site},article,Field report,field-report,2026-10-13
\\.
INSERT INTO cms._pages_v (parent_id,version_tenant,version_site_id,version_family,version_title,version_slug,version_article_date,version__status,latest)
 SELECT id,tenant,site_id,family::text::cms.enum__pages_v_version_family,title,slug,article_date,'draft',true
 FROM cms.pages;`,
        );

        const paths = ["our-work", "our-story", "new-office", "field-report"];
        const pages = [...existing, ...imported];

        const readers = [
          `select to_jsonb(s) from public.read_public_site('${host}') s;`,
        ];

        for (const [index, slug] of paths.entries()) {
          const path = `/${slug}`;

          await cms.admin.query(
            `insert into public.site_release_heads
               (tenant_id, site_id, doc_kind, doc_id, locale, path, status, withdrawal_cause)
             values ($1, $2, 'page', $3, 'en', $4, 'withdrawn', 'manual')`,
            [tenant, site, pages[index], path],
          );

          const release = await insertRelease(cms.admin, ids, {
            tenant,
            site,
            path,
            pageId: readText(pages[index]),
            kind: "page",
            body: { title: slug },
          });

          readers.push(
            `select to_jsonb(r) from public.read_public_release('${host}', '${path}', '${release}') r;`,
          );
        }

        const capture = () =>
          readers.map((query) => psql(db.url, query, "anon"));

        const before = capture();
        expect(before.every(Boolean)).toBe(true);

        for (const [index, slug] of paths.entries()) {
          expect(before[index + 1]).toContain(slug);
        }

        const upgrade = migratePayload(db.url);
        expect(upgrade.ok, upgrade.message).toBe(true);

        const placements = () =>
          psql(db.url, "select count(*) from cms.library_placements;");

        expect(placements()).toBe("0");
        const editor = await cms.person(tenant);
        const req = await cms.reqFor(editor);
        req.query = { folder: "unfiled", site };

        const { pagesBaseFilter } =
          await import("../../../../apps/admin/src/cms/folders/base-filter");

        const filter = await pagesBaseFilter({
          req,
          limit: 10,
          page: 1,
          sort: "-updatedAt",
        });

        expect(filter).toBeTruthy();

        const found = await cms.payload.find({
          collection: "pages",
          overrideAccess: false,
          user: editor,
          draft: true,
          limit: 10,
          where: filter ?? undefined,
        });

        expect(new Set(found.docs.map(({ id }) => id))).toEqual(new Set(pages));
        expect(placements()).toBe("0");
        expect(capture()).toEqual(before);
      } finally {
        await cms.cleanup();
        await cms.payload.db.pool.end().catch(() => undefined);
        vi.resetModules();
      }
    });

    it("note 1: a replay of the five earlier migrations holds exactly the guard's hand list (94 tables, 0 views, 57 sequences, 19 enums)", () => {
      const found = catalog(fiveUrl);
      expect(found.tables).toEqual([...hand.PROTOTYPE_TABLES].sort());
      expect(found.views).toEqual([...hand.PROTOTYPE_VIEWS].sort());
      expect(found.sequences).toEqual([...hand.PROTOTYPE_SEQUENCES].sort());
      expect(found.enums).toEqual([...hand.PROTOTYPE_ENUMS].sort());
      expect(found.tables).toHaveLength(94);
      expect(found.sequences).toHaveLength(57);
      expect(found.enums).toHaveLength(19);
      expect(found.sequences).toContain(
        "_missionary_giving_pages_v_blocks_impact_stats_items_id_seq",
      );
    });

    it("guard 1: a row in cms.pages refuses the migration, and nothing is dropped", () => {
      const db = clone("guard1");
      psql(db.url, "INSERT INTO cms.pages DEFAULT VALUES;");
      const result = migratePayload(db.url);
      expect(result.ok).toBe(false);
      expect(result.message).toContain("cms.pages: 1");
      expect(catalog(db.url).tables).toHaveLength(94);
      expect(ledger(db.url).map((row) => row.name)).not.toContain(SIXTH);
    });

    it("guard 2: a row only in a child table refuses the migration", () => {
      const db = clone("guard2");
      psql(
        db.url,
        `ALTER TABLE cms.pages_blocks_hero DROP CONSTRAINT pages_blocks_hero_parent_id_fk;
         INSERT INTO cms.pages_blocks_hero (_order, _parent_id, _path, id) VALUES (1, 1, 'layout', 'orphan');`,
      );
      const result = migratePayload(db.url);
      expect(result.ok).toBe(false);
      expect(result.message).toContain("cms.pages_blocks_hero: 1");
      expect(catalog(db.url).tables).toHaveLength(94);
    });

    it("guard 3: rows only in the eight bookkeeping tables migrate, and they are gone", () => {
      const db = clone("guard3");
      psql(
        db.url,
        `INSERT INTO cms.tenants (name, slug) VALUES ('Bookkeeping', 'bookkeeping');
         INSERT INTO cms.cms_users (email) VALUES ('bookkeeping@example.org');
         INSERT INTO cms.payload_preferences (key, value) VALUES ('k', '{}');
         INSERT INTO cms.payload_locked_documents (global_slug) VALUES ('g');
         INSERT INTO cms.payload_kv (key, data) VALUES ('k', '{}');`,
      );
      const result = migratePayload(db.url);
      expect(result.ok, result.message).toBe(true);
      const found = catalog(db.url);
      expect(found.tables).not.toContain("tenants");
      expect(found.tables).not.toContain("cms_users");

      for (const table of [
        "payload_preferences",
        "payload_locked_documents",
        "payload_kv",
      ]) {
        expect(psql(db.url, `SELECT count(*) FROM cms.${table};`), table).toBe(
          "0",
        );
      }
    });

    it("guard 4: the refusal names every non-empty table and its count", () => {
      const db = clone("guard4");
      psql(
        db.url,
        `INSERT INTO cms.pages DEFAULT VALUES;
         INSERT INTO cms.pages DEFAULT VALUES;
         INSERT INTO cms.ministry_updates DEFAULT VALUES;`,
      );
      const result = migratePayload(db.url);
      expect(result.ok).toBe(false);
      expect(result.message).toContain("cms.ministry_updates: 1");
      expect(result.message).toContain("cms.pages: 2");
    });

    it("guard 5: an extra empty table in cms refuses the migration, is named, and nothing is dropped", () => {
      const db = clone("guard5");
      psql(db.url, "CREATE TABLE cms.hand_made (id integer);");
      const result = migratePayload(db.url);
      expect(result.ok).toBe(false);
      expect(result.message).toContain("extra table cms.hand_made");
      expect(catalog(db.url).tables).toHaveLength(95);
    });

    it("guard 6: after a successful run, deleting the sixth ledger row and migrating again is refused", () => {
      const db = clone("guard6");
      expect(migratePayload(db.url).ok).toBe(true);
      psql(
        db.url,
        `DELETE FROM cms.payload_migrations WHERE name = '${SIXTH}';`,
        "cms_owner",
      );
      const again = migratePayload(db.url);
      expect(again.ok).toBe(false);
      expect(again.message).toContain("not the prototype");
      expect(catalog(db.url).tables).toEqual(TARGET_TABLES);
    });

    it.each([
      ["forms", "20261229_025838_page_forms"],
      ["menu_checkpoints", "20270101_093732_menu_history"],
      ["page_checkpoints", "20261229_034108_page_history"],
    ] as const)(
      "rolls the empty %s migration back without changing earlier tables and reapplies it",
      async (table, migration) => {
        const { migrations } =
          await import("../../../../apps/admin/src/migrations");

        const index = migrations.findIndex(({ name }) => name === migration);

        expect(index).toBeGreaterThan(0);
        const db = clone(table);
        expect(migratePayload(db.url, index).ok).toBe(true);
        const before = catalog(db.url);
        const priorEntries = ledger(db.url);
        expect(before.tables).not.toContain(table);
        expect(migratePayload(db.url, index + 1).ok).toBe(true);
        expect(catalog(db.url).tables).toContain(table);
        expect(migratePayload(db.url, "down").ok).toBe(true);
        expect(catalog(db.url)).toEqual(before);
        expect(ledger(db.url)).toEqual(priorEntries);
        expect(migratePayload(db.url, index + 1).ok).toBe(true);
        expect(catalog(db.url).tables).toContain(table);
      },
    );

    it.each([
      [
        "library_folder_audit",
        "20270101_000100_folder_generation",
        `with site as (
          insert into cms.site_presentations (tenant) values (gen_random_uuid()::text) returning id, tenant
        )
        insert into cms.library_folder_audit (tenant,site_id,actor,command_key,action)
          select tenant, id, gen_random_uuid(), gen_random_uuid(), 'create' from site`,
      ],
      [
        "publish_capacity_audit",
        "20270101_000200_publish_capacity",
        `insert into cms.publish_capacity_audit (tenant,site_id,actor,attempt,page_id,phase,app_profile)
          values (gen_random_uuid()::text,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'started',1)`,
      ],
      [
        "library_folder_audit",
        "20270102_000100_operation_capacity",
        `with site as (
          insert into cms.site_presentations (tenant) values (gen_random_uuid()::text) returning id, tenant
        )
        insert into cms.library_folder_audit (tenant,site_id,actor,command_key,action,app_profile)
          select tenant, id, gen_random_uuid(), gen_random_uuid(), 'create', 4 from site`,
      ],
      [
        "publish_capacity_audit",
        "20270102_000100_operation_capacity",
        `insert into cms.publish_capacity_audit (tenant,site_id,actor,attempt,page_id,phase,app_profile)
          values (gen_random_uuid()::text,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'history_cleaned',4)`,
      ],
    ] as const)(
      "rolls back an unused migration and preserves evidence in %s after the first write of %s",
      async (table, migration, insert) => {
        const { migrations } =
          await import("../../../../apps/admin/src/migrations");

        const index = migrations.findIndex(({ name }) => name === migration);
        expect(index).toBeGreaterThan(0);
        const db = clone(`${table}_${index}`);
        expect(migratePayload(db.url, index).ok).toBe(true);
        const before = captureFingerprint({ databaseUrl: db.url });
        expect(migratePayload(db.url, index + 1).ok).toBe(true);
        expect(migratePayload(db.url, "down").ok).toBe(true);
        const after = captureFingerprint({ databaseUrl: db.url });
        expect(diffFingerprints(before, after)).toMatchObject({ equal: true });
        expect(migratePayload(db.url, index + 1).ok).toBe(true);
        psql(db.url, insert, "cms_runtime");
        expect(migratePayload(db.url, "down").ok).toBe(false);
        expect(psql(db.url, `select count(*) from cms.${table}`)).toBe("1");
      },
    );

    it("test 12: the upgraded database equals a fresh replay, and holds exactly the target's tables, sequences and enums", async () => {
      const upgraded = clone("upgraded");
      const before = ledger(upgraded.url);
      expect(migratePayload(upgraded.url).ok).toBe(true);
      const replay = createDatabase("replay");
      applySupabaseChain(replay.url);
      expect(migratePayload(replay.url).ok).toBe(true);

      const a = captureFingerprint({ databaseUrl: upgraded.url });
      const b = captureFingerprint({ databaseUrl: replay.url });
      expect(diffFingerprints(a, b)).toMatchObject({ equal: true });

      for (const url of [upgraded.url, replay.url]) {
        const found = catalog(url);
        expect(found.tables).toEqual(TARGET_TABLES);
        expect(found.views).toEqual([]);
        expect(found.sequences).toEqual(TARGET_SEQUENCES);
        expect(found.enums).toEqual(TARGET_ENUMS);
        expect(
          psql(
            url,
            `select conrelid::regclass from pg_constraint
              where connamespace = 'cms'::regnamespace and contype = 'p'
                and cardinality(conkey) > 1`,
          ),
        ).toBe("");
        expect(
          psql(
            url,
            "select pg_get_serial_sequence('cms.library_folder_audit', 'position')",
          ),
        ).toBe("cms.library_folder_position");
      }

      expect(
        psql(
          upgraded.url,
          `SELECT has_table_privilege('cms_runtime', 'cms.payload_migrations', 'SELECT')::text || ',' ||
                  (has_table_privilege('cms_runtime', 'cms.payload_migrations', 'INSERT')
                   OR has_table_privilege('cms_runtime', 'cms.payload_migrations', 'UPDATE')
                   OR has_table_privilege('cms_runtime', 'cms.payload_migrations', 'DELETE'))::text;`,
        ),
      ).toBe("true,false");
      expect(
        psql(
          upgraded.url,
          "SELECT to_regclass('cms.payload_migrations_id_seq') IS NULL;",
        ),
      ).toBe("t");

      expect(
        psql(
          upgraded.url,
          `select has_table_privilege('cms_runtime','cms.publish_capacity_audit','SELECT, UPDATE, DELETE')
            or has_table_privilege('authenticated','cms.publish_capacity_audit','SELECT, INSERT')
            or has_table_privilege('anon','cms.publish_capacity_audit','SELECT, INSERT')`,
        ),
      ).toBe("f");

      const gates = runCatalogGates({ databaseUrl: upgraded.url });
      expect(gates.ok, gates.report).toBe(true);

      const after = ledger(upgraded.url);

      const { migrations } =
        await import("../../../../apps/admin/src/migrations");

      const expectedNames = migrations.map(({ name }) => name);
      expect(after.map(({ name }) => name)).toEqual(expectedNames);
      expect(ledger(replay.url).map(({ name }) => name)).toEqual(expectedNames);
      expect(
        after
          .slice(0, 5)
          .map(({ name, batch, createdAt }) => ({ name, batch, createdAt })),
      ).toEqual(
        before.map(({ name, batch, createdAt }) => ({
          name,
          batch,
          createdAt,
        })),
      );
      expect(readRequiredRow(after[5]).name).toBe(SIXTH);
      const ids = after.map((row) => row.id);
      expect(new Set(ids).size).toBe(after.length);

      for (const id of ids) {
        expect(id).toMatch(
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
        );
      }
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2679 WP6 part 2b: PostgreSQL UUIDs that are not RFC 4122 work end to end (D-16 ruling on the @payloadcms/drizzle patch)",
  { timeout: 120_000 },
  () => {
    let s: CmsStack;
    const SEED_LOGIN = "11111111-1111-1111-1111-111111111111";
    const SEED_SITE = "ffbeafc8-f85f-a2c9-5493-d62f5003e3b8";
    const SEED_TENANT = "00000000-0000-0000-0000-000000000001";
    const FIXTURE_MEDIA = "9ad2e745-8c83-f424-a21f-8dc1cafa97b9";
    const made: [string, string][] = [];

    beforeAll(async () => {
      s = await bootCmsStack();
    }, 180_000);

    afterAll(async () => {
      for (const [collection, id] of made.reverse()) {
        await s.service
          .serviceDelete(s.payload, {
            collection,
            id,
          })
          .catch(() => undefined);
      }

      await s?.cleanup();
    }, 120_000);

    it("a seed login is linked twice through the service port and reads its own row", async () => {
      const first = await s.service.ensurePrincipalLink(s.payload, {
        userId: SEED_LOGIN,
        email: "demo-owner@givehope.test",
      });

      const second = await s.service.ensurePrincipalLink(s.payload, {
        userId: SEED_LOGIN,
        email: "demo-owner@givehope.test",
      });

      expect(first.id).toBe(SEED_LOGIN);
      expect(second.id).toBe(SEED_LOGIN);

      const user: Person = {
        id: SEED_LOGIN,
        collection: "principal-links",
        tenantId: SEED_TENANT,
        assignmentId: randomUUID(),
        staffRole: "development",
        isTenantAdmin: false,
      };

      const own = await s.payload.findByID({
        collection: "principal-links",
        id: SEED_LOGIN,
        overrideAccess: false,
        user,
      });

      expect(own.id).toBe(SEED_LOGIN);
    });

    it("a presentation under a seed Site id carries a page and a navigation item linking it, and not_equals excludes it", async () => {
      const presentation = await s.service.createSitePresentation(s.payload, {
        siteId: SEED_SITE,
        tenantId: SEED_TENANT,
      });

      expect(presentation.id).toBe(SEED_SITE);
      const editor = await s.person(SEED_TENANT);
      const req = await s.reqFor(editor);

      const page = await s.actor.actorCreate(req, {
        collection: "pages",
        data: {
          site: SEED_SITE,
          title: "Seed Site page",
          slug: `seed-${randomUUID().slice(0, 8)}`,
        },
        draft: true,
      });

      made.push(["pages", page.id]);
      const other = await s.site(SEED_TENANT);

      const otherPage = await s.actor.actorCreate(req, {
        collection: "pages",
        data: {
          site: other.id,
          title: "Other page",
          slug: `other-${randomUUID().slice(0, 8)}`,
        },
        draft: true,
      });

      made.push(["pages", otherPage.id]);

      const nav = await s.actor.actorCreate(req, {
        collection: "navigation",
        data: {
          site: SEED_SITE,
          label: "Seed menu",
          purpose: "footer",
          items: [{ label: "Seed page", page: page.id }],
        },
      });

      made.push(["navigation", nav.id]);

      const read = await s.payload.findByID({
        collection: "site-presentations",
        id: SEED_SITE,
        overrideAccess: false,
        user: editor,
      });

      expect(read.id).toBe(SEED_SITE);

      const excluded = await s.payload.find({
        collection: "pages",
        draft: true,
        limit: 0,
        pagination: false,
        overrideAccess: false,
        user: editor,
        where: { site: { not_equals: SEED_SITE } },
      });

      const ids = excluded.docs.map((doc) => doc.id);
      expect(ids).toContain(otherPage.id);
      expect(ids).not.toContain(page.id);
    });

    it("a bulk delete is refused on a locked media record whose id is not RFC 4122", async () => {
      await s.service.registerMediaRecord(s.payload, {
        id: FIXTURE_MEDIA,
        tenantId: SEED_TENANT,
        alt: "Local CMS Demo Image",
      });
      const holder = await s.person(SEED_TENANT);
      const other = await s.person(SEED_TENANT);

      const lock = await s.payload.create({
        collection: "payload-locked-documents",
        overrideAccess: true,
        data: {
          document: { relationTo: "media", value: FIXTURE_MEDIA },
          user: { relationTo: "principal-links", value: holder.id },
        },
      });

      try {
        await s.payload.delete({
          collection: "media",
          overrideAccess: true,
          overrideLock: false,
          user: other,
          where: { id: { in: [FIXTURE_MEDIA] } },
        });
        expect(
          psql(
            ADMIN_URL,
            `SELECT count(*) FROM cms.media WHERE id = '${FIXTURE_MEDIA}';`,
          ),
        ).toBe("1");
      } finally {
        await s.payload
          .delete({
            collection: "payload-locked-documents",
            id: lock.id,
            overrideAccess: true,
          })
          .catch(() => undefined);
      }
    });
  },
);
