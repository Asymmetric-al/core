import {
  readInteger,
  readRequiredRow,
  readText,
} from "../../../fixtures/pg-results";
import type { JsonBodyObject } from "../../../../apps/admin/lib/value-guards";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import * as releaseDatabase from "../../../../scripts/release/release-database.mjs";
import { ROOT, Replay } from "../issue-2674/privileges-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const VERSION = "20261204010000";
const MIGRATIONS = path.join(ROOT, "supabase/migrations");

function screeningFiles() {
  const files = readdirSync(MIGRATIONS);

  const forward = files.filter(
    (f) => f.startsWith(`${VERSION}_`) && f.endsWith(".sql"),
  );

  const down = files.filter(
    (f) => f.startsWith(`rollback_${VERSION}_`) && f.endsWith(".sql"),
  );

  expect(forward, `one forward migration ${VERSION}_*.sql`).toHaveLength(1);
  expect(down, `one standalone rollback_${VERSION}_*.sql`).toHaveLength(1);

  return {
    forward: path.join(MIGRATIONS, readText(forward[0])),
    down: path.join(MIGRATIONS, readText(down[0])),
  };
}

function checkBlockOf(text: string) {
  const lines = text.split("\n");
  const start = lines.indexOf("-- Check begins");
  const end = lines.indexOf("-- Check ends");

  if (start === -1 || end < start) {
    throw new Error("missing Check block in migration header");
  }

  return lines
    .slice(start + 1, end)
    .map((line) => line.replace(/^-- ?/, ""))
    .join("\n")
    .trim();
}

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const CMS_SOURCES_SQL = `
  CREATE TABLE IF NOT EXISTS cms.pages (id uuid PRIMARY KEY, tenant varchar, site_id uuid);
  CREATE TABLE IF NOT EXISTS cms.navigation (id uuid PRIMARY KEY, tenant varchar NOT NULL, site_id uuid NOT NULL);
`;

const CATALOG_SQL = `
  SELECT json_build_object(
    'functions', (
      SELECT json_agg(f ORDER BY f->>'sig')
        FROM (
          SELECT json_build_object(
                   'sig', p.oid::regprocedure::text,
                   'def', md5(pg_catalog.pg_get_functiondef(p.oid)),
                   'owner', pg_catalog.pg_get_userbyid(p.proowner),
                   'definer', p.prosecdef,
                   'acl', ARRAY(
                     SELECT CASE WHEN x.grantee = 0 THEN 'PUBLIC' ELSE x.grantee::regrole::text END
                            || ':' || x.privilege_type
                            || ':' || CASE WHEN x.is_grantable THEN 'grantable' ELSE 'plain' END
                       FROM pg_catalog.aclexplode(COALESCE(p.proacl, pg_catalog.acldefault('f', p.proowner))) AS x
                      ORDER BY 1
                   )
                 ) AS f
            FROM pg_catalog.pg_proc AS p
            JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
           WHERE n.nspname IN ('public', 'private', 'tenant_guard')
             AND p.prokind = 'f'
        ) AS fs
    ),
    'triggers', (
      SELECT json_agg(pg_catalog.pg_get_triggerdef(t.oid) ORDER BY pg_catalog.pg_get_triggerdef(t.oid))
        FROM pg_catalog.pg_trigger AS t
        JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
        JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND NOT t.tgisinternal
    )
  ) AS catalog`;

type Seeded = {
  tenantA: string;
  tenantB: string;
  heads: Record<
    | "state2"
    | "state7"
    | "page12"
    | "menu12"
    | "cleanA"
    | "sameTextB"
    | "encodedA"
    | "unreadableB",
    string
  >;
};

async function seed(replay: Replay): Promise<Seeded> {
  const db = await replay.db();
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const siteA = randomUUID();
  const siteB = randomUUID();
  const user = randomUUID();
  const assignment = randomUUID();
  const party = randomUUID();
  const worker = randomUUID();

  await db.query(CMS_SOURCES_SQL);
  await db.query(
    `insert into public.tenants (id, name, slug, status) values
       ($1::uuid, 'Screen A', 'screen-a-' || $1::uuid::text, 'active'),
       ($2::uuid, 'Screen B', 'screen-b-' || $2::uuid::text, 'active')`,
    [tenantA, tenantB],
  );
  await db.query(
    `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values
       ($1, $1, 'A', 'US', 'usd', 'A'), ($2, $2, 'B', 'US', 'usd', 'B')`,
    [tenantA, tenantB],
  );
  await db.query(
    `insert into public.sites (id, tenant_id, name, is_default, status) values
       ($1, $3, 'Site A', true, 'active'), ($2, $4, 'Site B', true, 'active')`,
    [siteA, siteB, tenantA, tenantB],
  );
  await db.query("insert into auth.users (id, email) values ($1, $2)", [
    user,
    `screen-${user.slice(0, 8)}@example.test`,
  ]);
  await db.query(
    `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
     values ($1, $2, 'Mara Quill', 'Harbor Light', 'restricted', 'manual', false)`,
    [party, tenantA],
  );
  await db.query(
    `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id)
     values ($1, $2, $3, null, $2)`,
    [worker, tenantA, party],
  );

  const head = async (opts: {
    tenant: string;
    site: string;
    kind: "page" | "navigation";
    path?: string;
    reach: "listed" | "link_only";
    subject?: string | null;
    body: JsonBodyObject;
    storedPaths?: string[];
    source: boolean;
  }) => {
    const intent = randomUUID();
    const release = randomUUID();
    const doc = randomUUID();
    const subjectKind = opts.subject ? "missionary" : "standard";
    const page = opts.kind === "page";
    await db.query(
      `insert into public.publish_intents
         (id, tenant_id, site_id, requested_by, assignment_id, resolved_reach, locale,
          page_doc_id, page_version_id, page_path, expected_page_head_revision,
          subject_kind, ministry_assignment_id,
          navigation_doc_id, navigation_updated_at, expected_nav_head_revision,
          status, expires_at, fulfilled_at, fulfil_digest)
       values ($1, $2, $3, $4, $5, $6, 'en',
               $7, $8, $9, $10, $11, $12,
               $13, $14, $15,
               'fulfilled', now() + interval '5 minutes', now(), $16)`,
      [
        intent,
        opts.tenant,
        opts.site,
        user,
        assignment,
        opts.reach,
        page ? doc : null,
        page ? randomUUID() : null,
        page ? opts.path : null,
        page ? 0 : null,
        page ? subjectKind : null,
        page ? (opts.subject ?? null) : null,
        page ? null : doc,
        page ? null : new Date().toISOString(),
        page ? null : 0,
        digest(intent),
      ],
    );
    await db.query(
      `insert into public.site_releases
         (id, tenant_id, site_id, intent_id, doc_kind, doc_id, doc_version_id, doc_updated_at,
          locale, path, subject_kind, ministry_assignment_id,
          referenced_worker_ids, referenced_page_paths, reach, content_digest, body, screened_text,
          published_by, published_by_assignment_id)
       select $1, $2, $3, $4, $5, $6, i.page_version_id, i.navigation_updated_at,
              'en', $7, i.subject_kind, i.ministry_assignment_id,
              coalesce($8::uuid[], '{}'), coalesce($9::text[], '{}'), $10, $11, $12::jsonb,
              private.extract_release_screened_text($7, $12::jsonb),
              $13, $14
         from public.publish_intents as i
        where i.id = $4`,
      [
        release,
        opts.tenant,
        opts.site,
        intent,
        opts.kind,
        doc,
        page ? opts.path : null,
        opts.subject ? [opts.subject] : [],
        opts.storedPaths ?? [],
        opts.reach,
        digest(release),
        JSON.stringify(opts.body),
        user,
        assignment,
      ],
    );

    const headId = readRequiredRow(
      (
        await db.query<{ id: string }>(
          `insert into public.site_release_heads (tenant_id, site_id, doc_kind, doc_id, locale, path, release_id, status)
         values ($1, $2, $3, $4, 'en', $5, $6, 'live') returning id`,
          [
            opts.tenant,
            opts.site,
            opts.kind,
            doc,
            page ? opts.path : null,
            release,
          ],
        )
      ).rows[0],
    ).id;

    if (opts.source) {
      await db.query(
        `insert into cms.${page ? "pages" : "navigation"} (id, tenant, site_id) values ($1, $2, $3)`,
        [doc, opts.tenant, opts.site],
      );
    }

    return headId;
  };

  const standardBody = (slug: string, summary: string) => ({
    schemaVersion: 1,
    family: "standard",
    title: "Field notes",
    slug,
    path: `/${slug}`,
    summary,
    seoDescription: null,
    missionaryId: null,
    fundId: null,
    blocks: [],
    content: null,
    legacyContentFallback: false,
  });

  const heads = {
    state2: await head({
      tenant: tenantA,
      site: siteA,
      kind: "page",
      path: "/news",
      reach: "listed",
      body: standardBody("news", "News from Mara Quill"),
      source: true,
    }),
    state7: await head({
      tenant: tenantA,
      site: siteA,
      kind: "page",
      path: "/gone",
      reach: "listed",
      body: standardBody("gone", "Field notes from the north"),
      source: false,
    }),
    page12: await head({
      tenant: tenantA,
      site: siteA,
      kind: "page",
      path: "/jl",
      reach: "link_only",
      subject: worker,
      body: {
        ...standardBody("jl", "Partners in the north"),
        family: "missionary",
        title: "Harbor Light",
        missionaryId: worker,
      },
      source: true,
    }),
    menu12: await head({
      tenant: tenantA,
      site: siteA,
      kind: "navigation",
      reach: "listed",
      body: {
        label: "Main menu",
        items: [{ label: "Visit", href: "/jl", openInNewTab: false }],
      },
      storedPaths: ["/"],
      source: true,
    }),
    cleanA: await head({
      tenant: tenantA,
      site: siteA,
      kind: "page",
      path: "/about",
      reach: "listed",
      body: standardBody("about", "Who we are"),
      source: true,
    }),
    sameTextB: await head({
      tenant: tenantB,
      site: siteB,
      kind: "page",
      path: "/news",
      reach: "listed",
      body: standardBody("news", "News from Mara Quill"),
      source: true,
    }),
    encodedA: await head({
      tenant: tenantA,
      site: siteA,
      kind: "page",
      path: "/find",
      reach: "listed",
      body: {
        ...standardBody("find", "Ways to look"),
        blocks: [
          {
            blockType: "call-to-action",
            headline: "Find",
            copy: null,
            buttonLabel: "Search",
            buttonHref: "/search?q=Mara%20Quill",
            openInNewTab: false,
          },
        ],
      },
      source: true,
    }),
    unreadableB: await head({
      tenant: tenantB,
      site: siteB,
      kind: "page",
      path: "/partners",
      reach: "listed",
      body: {
        ...standardBody("partners", "Our partners"),
        blocks: [
          {
            blockType: "call-to-action",
            headline: "Partners",
            copy: null,
            buttonLabel: "Visit",
            buttonHref: `https://asymmetric.al:/workers/${randomUUID()}`,
            openInNewTab: false,
          },
        ],
      },
      source: true,
    }),
  };

  return { tenantA, tenantB, heads };
}

async function statuses(replay: Replay, seeded: Seeded) {
  const rows = await replay.rows(
    "select id, status, withdrawal_cause, head_revision::int as rev from public.site_release_heads where id = any($1::uuid[])",
    [Object.values(seeded.heads)],
  );

  const byId = new Map(rows.map((r) => [String(r.id), r]));

  return Object.fromEntries(
    Object.entries(seeded.heads).map(([key, headId]) => {
      const r = readRequiredRow(byId.get(headId));

      return [
        key,
        `${readText(r.status)}:${readText(r.withdrawal_cause ?? "-")}:${readInteger(r.rev)}`,
      ];
    }),
  );
}

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 pull request 3b: the screening migration re-screens every live head on apply, the release job prints its count, and the Down restores 2929 (real stack)",
  () => {
    let base: Replay;
    let baseCatalog: unknown;

    beforeAll(async () => {
      base = new Replay(ADMIN_URL, false);
      await base.build((file) => file >= VERSION);
      await base.rows(CMS_SOURCES_SQL);
      baseCatalog = readRequiredRow((await base.rows(CATALOG_SQL))[0]).catalog;
    }, 600_000);

    afterAll(async () => {
      await base?.close();
    });

    it("withdraws the five seeded heads once each (three 2929 matches, a name written with percent escapes in a link address, and a link whose host cannot be read), keeps every clean control live, writes no name, address or content, and the release job prints 5", async () => {
      const seeded = await base.clone();

      try {
        const state = await seed(seeded);
        await expect(statuses(seeded, state)).resolves.toEqual({
          state2: "live:-:1",
          state7: "live:-:1",
          page12: "live:-:1",
          menu12: "live:-:1",
          cleanA: "live:-:1",
          sameTextB: "live:-:1",
          encodedA: "live:-:1",
          unreadableB: "live:-:1",
        });
        const files = screeningFiles();
        const sql = readFileSync(files.forward, "utf-8");
        const check = checkBlockOf(sql);
        expect(readRequiredRow((await seeded.rows(check))[0]).committed).toBe(
          false,
        );

        await (await seeded.db()).query(sql);

        expect(readRequiredRow((await seeded.rows(check))[0]).committed).toBe(
          true,
        );
        await expect(statuses(seeded, state)).resolves.toEqual({
          state2: "withdrawn:worker_restriction:2",
          state7: "withdrawn:manual:2",
          page12: "live:-:1",
          menu12: "withdrawn:worker_restriction:2",
          cleanA: "live:-:1",
          sameTextB: "live:-:1",
          encodedA: "withdrawn:worker_restriction:2",
          unreadableB: "withdrawn:manual:2",
        });

        const audits = await seeded.rows(
          "select resource_type, resource_id, user_id, details::text as details from public.audit_logs where action = 'site_release.withdrawn_on_rescreen' order by resource_id",
        );

        expect(audits.map((a) => readText(a.resource_id)).sort()).toEqual(
          [
            state.heads.state2,
            state.heads.state7,
            state.heads.menu12,
            state.heads.encodedA,
            state.heads.unreadableB,
          ].sort(),
        );

        for (const audit of audits) {
          expect(audit.resource_type).toBe("site_release_head");
          expect(audit.user_id).toBeNull();
          expect(String(audit.details)).not.toMatch(
            /mara|quill|harbor|\/jl|\/news|\/gone|\/find|\/partners|asymmetric|field notes/i,
          );
        }

        const lines: string[] = [];

        const withdrawn: unknown = releaseDatabase.reportRescreenWithdrawals({
          databaseUrl: seeded.url,
          log: (line: string) => {
            lines.push(line);
            console.log(line);
          },
        });

        expect(withdrawn).toBe(5);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/\b5 live release\(s\) withdrawn\b/);
        expect(lines[0]).not.toMatch(/mara|quill|harbor|\/jl|\/news|\/gone/i);

        await (
          await seeded.db()
        ).query(
          `CREATE SCHEMA IF NOT EXISTS supabase_migrations;
           CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY);
           INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('${VERSION}') ON CONFLICT DO NOTHING;`,
        );
        await seeded.disconnect();
        const seededPsql = psqlConnection(seeded.url);

        const down = spawnSync(
          process.env.PSQL_BIN?.trim() || "psql",
          [seededPsql.connection, "-X", "-f", files.down],
          { encoding: "utf-8", env: seededPsql.env, timeout: 60_000 },
        );

        expect(down.error).toBeUndefined();
        expect(down.status, down.stderr).toBe(0);
        expect(readRequiredRow((await seeded.rows(check))[0]).committed).toBe(
          false,
        );
        await expect(statuses(seeded, state)).resolves.toEqual({
          state2: "withdrawn:worker_restriction:2",
          state7: "withdrawn:manual:2",
          page12: "live:-:1",
          menu12: "withdrawn:worker_restriction:2",
          cleanA: "live:-:1",
          sameTextB: "live:-:1",
          encodedA: "withdrawn:worker_restriction:2",
          unreadableB: "withdrawn:manual:2",
        });
        await expect(
          seeded.rows(
            "select version from supabase_migrations.schema_migrations where version = $1",
            [VERSION],
          ),
        ).resolves.toEqual([]);
        expect(
          releaseDatabase.reportRescreenWithdrawals({
            databaseUrl: seeded.url,
            log: () => undefined,
          }),
        ).toBe(5);
      } finally {
        await seeded.close();
      }
    }, 600_000);

    it("a clean application withdraws nothing and prints 0; it refuses live heads whose sources it cannot read; its Down refuses a later version, restores every 2929 definition and grant exactly, and the migration applies again", async () => {
      const files = screeningFiles();
      const sql = readFileSync(files.forward, "utf-8");
      const downSql = readFileSync(files.down, "utf-8");
      expect(downSql.startsWith("\\set ON_ERROR_STOP on")).toBe(true);
      expect(sql).toContain(`supabase/migrations/${path.basename(files.down)}`);
      expect(sql).not.toContain("-- Down begins");

      const clean = await base.clone();

      try {
        await (await clean.db()).query(sql);
        const lines: string[] = [];

        const withdrawn: unknown = releaseDatabase.reportRescreenWithdrawals({
          databaseUrl: clean.url,
          log: (line: string) => {
            lines.push(line);
            console.log(line);
          },
        });

        expect(withdrawn).toBe(0);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/\b0 live release\(s\) withdrawn\b/);

        const db = await clean.db();
        await db.query(
          `CREATE SCHEMA IF NOT EXISTS supabase_migrations;
           CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (version text PRIMARY KEY);
           INSERT INTO supabase_migrations.schema_migrations (version) VALUES ('${VERSION}'), ('20991231000000');`,
        );
        await clean.disconnect();
        const cleanPsql = psqlConnection(clean.url);

        const runDown = () =>
          spawnSync(
            process.env.PSQL_BIN?.trim() || "psql",
            [cleanPsql.connection, "-X", "-f", files.down],
            { encoding: "utf-8", env: cleanPsql.env, timeout: 60_000 },
          );

        const refused = runDown();
        expect(refused.status).not.toBe(0);
        expect(refused.stderr).toMatch(/wp7_3b_screening_down_refused/);
        await clean.rows(
          "DELETE FROM supabase_migrations.schema_migrations WHERE version = '20991231000000'",
        );
        await clean.disconnect();
        const downed = runDown();
        expect(downed.status, downed.stderr).toBe(0);
        expect(
          readRequiredRow((await clean.rows(CATALOG_SQL))[0]).catalog,
        ).toEqual(baseCatalog);
        await expect(
          clean.rows(
            "select version from supabase_migrations.schema_migrations where version = $1",
            [VERSION],
          ),
        ).resolves.toEqual([]);

        await (await clean.db()).query(sql);
        expect(
          readRequiredRow(
            (
              await clean.rows(
                "select to_regprocedure('public.withdraw_site_release(uuid,uuid,text,uuid,text,text,uuid)') is not null as ok",
              )
            )[0],
          ).ok,
        ).toBe(true);
      } finally {
        await clean.close();
      }

      const unreadable = await base.clone();

      try {
        const state = await seed(unreadable);
        const db = await unreadable.db();
        await db.query("DROP TABLE cms.pages");

        const message: unknown = expect.stringMatching(
          /wp7_3b_screening_sources_unreadable/,
        );

        await expect(db.query(sql)).rejects.toMatchObject({ message });
        await db.query("rollback").catch(() => undefined);
        expect((await statuses(unreadable, state)).state7).toBe("live:-:1");
      } finally {
        await unreadable.close();
      }
    }, 600_000);
  },
);
