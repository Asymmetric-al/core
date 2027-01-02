import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { budgetLimit, CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import type { BudgetName } from "@asym/lib/cms/capacity-profile";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { claimSql } from "../issue-2676/site-fixture";
import {
  ADMIN_URL,
  fixtureIds,
  fixtureSql,
  IN_MIGRATE_JOB,
  keepAs,
  lit,
  migration,
  who,
} from "./harness";
import {
  readColumn,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const OPEN_LIMIT = budgetLimit("publish.openConfirmations");
const MIGRATION = migration("_al1416_capacity_profile");

const RECORDED_ACTIONS = [
  "site_release.withdrawn",
  "site_address.repaired",
  "site_address.replaced",
  "media_asset.contained",
  "site_created",
  "site_identity_updated",
  "organization_fund_created",
  "organization_fund_updated",
] as const;

const rollbackOf = (file: string) =>
  file.replace(/(\d{14}_al1416)/, "rollback_$1");

const migrationText = (file: string) =>
  readFileSync(file, "utf-8").replaceAll(
    /^(?:BEGIN|COMMIT);$|^SELECT pg_notify.*$/gm,
    "",
  );

type SqlNumber = [BudgetName, string, RegExp, (number | "lookahead")?];

const NOTE_CONSTRAINT = "funds_public_note_length_check";

const NUMBERS_IN_SQL: SqlNumber[] = [
  [
    "public.projectNameCharacters",
    "tenant_guard.create_organization_fund",
    /char_length\(v_name\) NOT BETWEEN 1 AND (\d+)/,
  ],
  [
    "public.projectNameCharacters",
    "tenant_guard.update_organization_fund",
    /char_length\(v_name\) NOT BETWEEN 1 AND (\d+)/,
  ],
  [
    "public.projectNoteCharacters",
    "tenant_guard.create_organization_fund",
    /char_length\(v_public_note\) > (\d+)/,
  ],
  [
    "public.projectNoteCharacters",
    "tenant_guard.update_organization_fund",
    /char_length\(v_public_note\) > (\d+)/,
  ],
  [
    "public.projectNoteCharacters",
    NOTE_CONSTRAINT,
    /char_length\(public_note\) <= (\d+)/,
  ],
  [
    "page.addressParts",
    "private.normalize_site_page_path",
    /v_segments\) > (\d+)/,
  ],
  [
    "page.addressPartCharacters",
    "private.normalize_site_page_path",
    /char_length\(v_seg\) > (\d+)/,
  ],
  [
    "page.addressCharacters",
    "private.normalize_site_page_path",
    /octet_length\(p_slug\) > (\d+)/,
  ],
  [
    "menu.olderPrimaryItems",
    "public.web_studio_menu_preview",
    /\{items,(\d+)\}/,
  ],
  [
    "menu.typedLinks",
    "public.web_studio_links_to_page",
    /cardinality\(p_hrefs\) > (\d+)/,
  ],
  [
    "publish.linkPaths",
    "public.web_studio_page_links",
    /cardinality\(p_paths\)>(\d+)/,
  ],
  [
    "address.targetRows",
    "public.web_studio_address_targets",
    /position<=(\d+)[\s\S]*count\(\*\)>\1\b/,
  ],
  [
    "address.historyRows",
    "public.web_studio_old_addresses",
    /position<=(\d+)[\s\S]*count\(\*\)>\1\b/,
  ],
  [
    "address.targetRows",
    "public.web_studio_address_targets",
    /LIMIT (\d+) OFFSET p_offset/,
    "lookahead",
  ],
  [
    "address.historyRows",
    "public.web_studio_old_addresses",
    /LIMIT (\d+) OFFSET p_offset/,
    "lookahead",
  ],
  [
    "address.searchCharacters",
    "public.web_studio_address_targets",
    /char_length\(p_search\)>(\d+)/,
  ],
  [
    "menu.previewBytes",
    "public.web_studio_menu_preview",
    /octet_length\(p_body::text\) > (\d+)/,
  ],
  ["menu.groupLinks", "public.web_studio_menu_preview", /\.items\[(\d+)\]/],
  [
    "picture.uploadBytes",
    "tenant_guard.start_media_upload",
    /p_byte_size > (\d+)/,
  ],
  [
    "picture.uploadBytes",
    "private.picture_manifest",
    /'byteSize'\)::bigint BETWEEN 1 AND (\d+)/,
  ],
  ["picture.pixels", "private.picture_manifest", /height <= (\d+)/],
  [
    "picture.variantBytes",
    "private.picture_manifest",
    /'byte_size'\)::bigint BETWEEN 1 AND (\d+)/,
  ],
  [
    "picture.reasonCharacters",
    "tenant_guard.contain_media_asset",
    /char_length\(v_reason\) > (\d+)/,
  ],
  [
    "picture.openUploads",
    "tenant_guard.start_cms_media_upload",
    /\) >= (\d+) THEN/,
  ],
  [
    "picture.resumeHours",
    "tenant_guard.start_cms_media_upload",
    /interval '(\d+) hours'/,
  ],
  [
    "picture.statusHours",
    "tenant_guard.cms_media_uploads",
    /interval '(\d+) hours'/,
  ],
  ["picture.statusRows", "tenant_guard.cms_media_uploads", /LIMIT (\d+)/],
  [
    "picture.lookupRows",
    "tenant_guard.read_cms_picture_uses",
    /cardinality\(p_asset_ids\)>(\d+)/,
  ],
  [
    "picture.serviceFailures",
    "private.picture_progress",
    /service_failures >= (\d+)/,
  ],
  [
    "picture.attemptTime",
    "public.cms_media_preparation",
    /interval '(\d+) seconds'/,
    1000,
  ],
  ["save.receiptDays", "cms.prune_save_receipts", /interval '(\d)\s+days'/],
  [
    "save.createReceiptDays",
    "cms.prune_save_receipts",
    /interval '(\d{2}) days'/,
  ],
  ["save.prunedReceipts", "cms.prune_save_receipts", /LIMIT (\d+)/],
  [
    "publish.openConfirmations",
    "private.limit_open_publish_intents",
    /\) >= (\d+) THEN/,
  ],
  [
    "publish.confirmationTime",
    "tenant_guard.request_site_publish",
    /INTERVAL '(\d+) minutes'/,
    60_000,
  ],
  [
    "publish.reasonCharacters",
    "tenant_guard.withdraw_site_release",
    /char_length\(v_reason\) > (\d+)/,
  ],
  ["publish.branchPages", "private.move_site_page_branch", /v_count > (\d+)/],
  [
    "publish.branchPages",
    "tenant_guard.review_site_page_branch",
    /'withPreparation',(\d+)\)/,
  ],
  [
    "publish.branchReviewRows",
    "tenant_guard.review_site_page_branch",
    /LIMIT (\d+)/,
  ],
  ["publish.branchBlockers", "private.move_site_page_branch", /ord<=(\d+)/],
  [
    "publish.standingRows",
    "public.web_studio_release_standing",
    /cardinality\(p_release_ids\) <= (\d+)/,
  ],
  [
    "public.siteNameCharacters",
    "tenant_guard.create_site",
    /char_length\(p_name\) > (\d+)/,
  ],
  [
    "public.siteNameCharacters",
    "tenant_guard.set_site_identity",
    /char_length\(p_name\) > (\d+)/,
  ],
  [
    "public.workerUpdates",
    "public.read_public_worker_frame",
    /ORDER BY post\.created_at DESC NULLS LAST, post\.id DESC\s+LIMIT (\d+)/,
  ],
  [
    "purge.batchRows",
    "public.claim_media_generation_purges",
    /COALESCE\(p_limit, (\d+)\)/,
  ],
  [
    "purge.leaseSeconds",
    "public.open_media_purge_run",
    /COALESCE\(p_ttl_seconds, (\d+)\)/,
  ],
  [
    "purge.delayDays",
    "tenant_guard.delete_media_asset",
    /v_purge_after := v_now \+ INTERVAL '(\d+) days'/,
  ],
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-1416 capacity profile in the database", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const id = fixtureIds();
  const run = keepAs(db, id);
  const author = who(id, "UST", "mST", "TA");
  const anotherOrg = who(id, "UBS", "mBS", "TB");
  const site = randomUUID();
  const otherSite = randomUUID();
  const page = randomUUID();
  const version = randomUUID();
  const menu = randomUUID();
  const saved = "2026-12-01T00:00:00.000Z";
  const host = `capacity-${randomUUID()}.example.test`;

  beforeAll(async () => {
    await db.connect();
    await db.query("begin");
    await db.query(fixtureSql(id));
    await db.query(
      "insert into public.sites (id, tenant_id, name, status) values ($1,$2,'First','active'), ($3,$4,'Second','active')",
      [site, id.TA, otherSite, id.TB],
    );
    await db.query(
      "update public.tenants set status = 'active' where id = $1",
      [id.TA],
    );
    await db.query(claimSql({ host, site, tenant: id.TA }));
  });

  beforeEach(async () => {
    await db.query("savepoint scenario");
  });

  afterEach(async () => {
    await db.query("rollback to scenario");
  });

  afterAll(async () => {
    await db.query("rollback");
    await db.end();
  });

  const open = (
    options: {
      actor?: typeof author;
      key?: string;
      parts?: "page" | "menu" | "both";
      pageId?: string;
      menuId?: string;
    } = {},
  ) => {
    const actor = options.actor ?? author;
    const isOther = actor === anotherOrg;
    const parts = options.parts ?? "both";

    const pageValues =
      parts === "menu"
        ? "null, null, null, null"
        : `${lit(page)}, ${lit(version)}, 'home', 'standard'`;

    const menuValues =
      parts === "page" ? "null, null" : `${lit(menu)}, ${lit(saved)}`;

    return run(
      "authenticated",
      actor,
      `select public.request_site_publish(
        ${lit(isOther ? id.TB : id.TA)}, ${lit(isOther ? otherSite : site)}, ${pageValues},
        null, null, '{}', '{}', ${menuValues}, 'listed', 'en',
        p_page_version_updated_at => ${parts === "menu" ? "null" : lit(saved)},
        p_request_key => ${lit(options.key ?? randomUUID())},
        p_request_fingerprint => ${lit("a".repeat(64))},
        p_expected_page_release_id => ${lit(options.pageId ?? null)},
        p_expected_navigation_release_id => ${lit(options.menuId ?? null)}) as receipt`,
    );
  };

  async function receipt(answer: ReturnType<typeof open>) {
    const { code, message, rows } = await answer;

    expect(code, message).toBeNull();

    return readRow(readColumn(rows[0], "receipt"));
  }

  const intentOf = async (answer: ReturnType<typeof open>) =>
    readText((await receipt(answer)).intent_id);

  const fulfil = (intent: string, parts: "page" | "menu" | "both" = "both") =>
    run(
      "service_role",
      {},
      `select public.fulfil_site_publish(
        ${lit(intent)},
        ${parts === "menu" ? "null, null, null, null" : `${lit(page)}, ${lit(version)}, 'home', '{"title":"News","blocks":[]}'`},
        '{}', '{}', '{}',
        ${parts === "page" ? "null, null, null" : `${lit(menu)}, ${lit(saved)}, '{"items":[]}'`},
        repeat('b',64),
        p_page_version_updated_at => ${parts === "menu" ? "null" : lit(saved)}) as receipt`,
    );

  const trace = async () => {
    const { rows } = await db.query(
      `select r.doc_kind, r.capacity_profile, r.intent_id = i.id as same_intent
         from public.audit_logs a
         join public.publish_intents i on i.tenant_id = a.tenant_id
          and i.id::text = a.details->>'intent_id'
         join public.site_releases r on r.tenant_id = a.tenant_id
          and r.id::text in (a.details->>'page_release_id', a.details->>'navigation_release_id')
        where a.tenant_id = $1 and a.action = 'site_release.published'
        order by r.doc_kind`,
      [id.TA],
    );

    return readRows(rows);
  };

  const seedOpen = (count: number, expires = "5 minutes", tenant = id.TA) =>
    db.query(
      `insert into public.publish_intents
        (tenant_id, site_id, requested_by, assignment_id, resolved_reach, page_doc_id, page_version_id,
         page_path, subject_kind, expected_page_head_revision, expires_at)
       select $1, $2, $3, $4, 'listed', gen_random_uuid(), gen_random_uuid(), '/open-' || n, 'standard', 0,
              clock_timestamp() + $5::interval
         from generate_series(1, $6::int) n`,
      [tenant, site, id.UST, id.mST, expires, count],
    );

  it("gives new releases the version of the code", async () => {
    const { rows } = await db.query(
      `select pg_get_expr(d.adbin, d.adrelid)::int as version, a.attnotnull as required
         from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
        where a.attrelid = 'public.site_releases'::regclass and a.attname = 'capacity_profile'`,
    );

    expect(rows).toEqual([
      { version: CAPACITY_PROFILE.version, required: false },
    ]);
  });

  it.each(NUMBERS_IN_SQL)(
    "%s is the same number in %s",
    async (name, owner, pattern, factor = 1) => {
      const { rows } = await db.query(
        owner === NOTE_CONSTRAINT
          ? "select pg_get_constraintdef(oid) as prosrc from pg_constraint where conrelid = 'public.funds'::regclass and conname = $1"
          : "select prosrc from pg_proc where oid = $1::regproc",
        [owner],
      );

      const found = pattern.exec(readText(readColumn(rows[0], "prosrc")));

      const value = Number(found?.[1]);
      expect(factor === "lookahead" ? value - 1 : value * factor).toBe(
        budgetLimit(name),
      );
    },
  );

  it("names only database functions that exist", async () => {
    const owners = Object.values(CAPACITY_PROFILE.budgets).flatMap(
      ({ owner }) =>
        owner.startsWith("database function ")
          ? [owner.replace("database function ", "")]
          : [],
    );

    const { rows } = await db.query(
      "select owner from unnest($1::text[]) as list(owner) where to_regproc(owner) is null",
      [owners],
    );

    expect(owners.length).toBeGreaterThan(10);
    expect(rows).toEqual([]);
  });

  it.each([
    ["page", ["page"]],
    ["menu", ["navigation"]],
    ["both", ["navigation", "page"]],
  ] as const)(
    "traces the version from the audit event of a published %s",
    async (parts, kinds) => {
      await receipt(fulfil(await intentOf(open({ parts })), parts));

      await expect(trace()).resolves.toEqual(
        kinds.map((kind) => ({
          doc_kind: kind,
          capacity_profile: CAPACITY_PROFILE.version,
          same_intent: true,
        })),
      );
    },
  );

  it("keeps the version from visitors and from signed-in reads", async () => {
    await receipt(fulfil(await intentOf(open())));

    const shownSite = await run(
      "anon",
      {},
      `select to_jsonb(s) as answer from public.read_public_site(${lit(host)}) s`,
    );

    const release = await run(
      "anon",
      {},
      `select to_jsonb(r) as answer from public.read_public_release(${lit(host)}, '/',
        (select release_id from public.admit_public_request_v2(${lit(host)}, '/'))) r`,
    );

    expect(shownSite.code, shownSite.message).toBeNull();
    expect(release.code, release.message).toBeNull();
    expect(release.rows).toHaveLength(1);
    expect(shownSite.rows).toHaveLength(1);
    expect(JSON.stringify([shownSite.rows, release.rows])).not.toContain(
      "capacity",
    );

    await expect(
      run(
        "authenticated",
        author,
        "select capacity_profile from public.site_releases",
      ),
    ).resolves.toMatchObject({ code: "42501" });

    const policies = await db.query(
      `select surface, visible, editable, exportable from public.field_policies
        where tenant_id is null and record_type = 'site_releases' and field_key = 'capacity_profile'
        order by surface`,
    );

    expect(policies.rows).toEqual(
      ["donor", "export", "mission_control", "missionary", "public"].map(
        (surface) => ({
          surface,
          visible: surface === "mission_control",
          editable: false,
          exportable: false,
        }),
      ),
    );
  });

  describe("going back", () => {
    const forward = migrationText(MIGRATION);
    const back = migrationText(rollbackOf(MIGRATION));

    const versions = async () => {
      const { rows } = await db.query(
        "select capacity_profile from public.site_releases where tenant_id = $1 order by published_at, capacity_profile nulls first",
        [id.TA],
      );

      return rows.map((row) => readColumn(row, "capacity_profile"));
    };

    const parts = async () => {
      const { rows }: { rows: unknown[] } = await db.query(
        `select
           (select count(*)::int from pg_attribute where attrelid = 'public.site_releases'::regclass
              and attname = 'capacity_profile' and not attisdropped) as columns,
           (select count(*)::int from pg_trigger where tgname = 'publish_intents_open_limit') as triggers,
           (select count(*)::int from pg_proc where proname = 'limit_open_publish_intents') as functions,
           (select count(*)::int from pg_class where relname = 'publish_intents_open_idx') as indexes,
           (select count(*)::int from public.field_policies where record_type = 'site_releases'
              and field_key = 'capacity_profile') as policies`,
      );

      return rows[0];
    };

    const installed = {
      columns: 1,
      triggers: 1,
      functions: 1,
      indexes: 1,
      policies: 5,
    };

    const removed = {
      columns: 0,
      triggers: 0,
      functions: 0,
      indexes: 0,
      policies: 0,
    };

    const refuseBack = async (refusal: RegExp) => {
      const message: unknown = expect.stringMatching(refusal);
      await db.query("savepoint going_back");
      await expect(db.query(back)).rejects.toMatchObject({
        code: "55000",
        message,
      });
      await db.query("rollback to going_back");
    };

    beforeEach(async () => {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.site_releases set capacity_profile = null where capacity_profile is not null",
      );
      await db.query("set local session_replication_role = origin");
    });

    it("removes everything while no release has a version, keeps the releases, and comes forward again", async () => {
      await db.query(back);
      await expect(parts()).resolves.toEqual(removed);
      await receipt(fulfil(await intentOf(open())));
      await db.query(forward);
      await expect(parts()).resolves.toEqual(installed);
      await expect(versions()).resolves.toEqual([null, null]);
      await db.query(back);
      await expect(parts()).resolves.toEqual(removed);
      await db.query(forward);
      await expect(versions()).resolves.toEqual([null, null]);
    });

    it("refuses once one release has a version, and keeps every version, link and limit", async () => {
      await db.query(back);

      const first = await receipt(fulfil(await intentOf(open())));

      await db.query(forward);
      await receipt(
        fulfil(
          await intentOf(
            open({
              pageId: readText(first.page_release_id),
              menuId: readText(first.navigation_release_id),
            }),
          ),
        ),
      );

      const before = await trace();

      await expect(versions()).resolves.toEqual([null, null, 1, 1]);
      await refuseBack(/^A release has recorded its capacity profile version/);
      await expect(versions()).resolves.toEqual([null, null, 1, 1]);
      await expect(trace()).resolves.toEqual(before);
      await expect(parts()).resolves.toEqual(installed);
    });

    it("refuses when another organization has the only version", async () => {
      await receipt(
        fulfil(
          await intentOf(open({ actor: anotherOrg, parts: "page" })),
          "page",
        ),
      );
      await expect(versions()).resolves.toEqual([]);
      await refuseBack(/^A release has recorded its capacity profile version/);
      await expect(parts()).resolves.toEqual(installed);
    });

    it("refuses a role that cannot see every release", async () => {
      await db.query(
        `create role capacity_operator nologin nobypassrls;
         grant usage on schema public to capacity_operator;
         grant all on public.site_releases, public.publish_intents to capacity_operator;
         set local role capacity_operator`,
      );
      await refuseBack(/^This role may not see every release/);
      await db.query("reset role");
      await expect(parts()).resolves.toEqual(installed);
    });
  });

  describe("the version in the record of an operation", () => {
    const record = async (
      action: string,
      details: string | null = '{"reason":"Kept"}',
    ) => {
      const { rows } = await db.query(
        `insert into public.audit_logs (tenant_id, action, resource_type, details)
         values ($1, $2, 'test', $3) returning id, details`,
        [id.TA, action, details],
      );

      return readRow(rows[0]);
    };

    const setVersion = async (change: string) => {
      await db.query(`alter table public.site_releases ${change}`);
    };

    const takeOffline = async (change?: string) => {
      const published = await receipt(
        fulfil(await intentOf(open({ parts: "page" })), "page"),
      );

      if (change) {
        await setVersion(change);
      }

      await receipt(
        run(
          "authenticated",
          author,
          `select public.withdraw_site_release(
            ${lit(id.TA)}, ${lit(site)}, 'page', ${lit(page)}, 'en', 'Wrong picture',
            ${lit(readText(published.page_release_id))}) as receipt`,
        ),
      );

      const { rows } = await db.query<{
        status: string;
        reason: string | null;
        profile: number | null;
      }>(
        `select h.status, a.details->>'reason' as reason, a.details->'database_profile' as profile
           from public.site_release_heads h
           join public.audit_logs a on a.resource_id = h.id::text and a.action = 'site_release.withdrawn'
          where h.tenant_id = $1`,
        [id.TA],
      );

      return rows;
    };

    it.each(RECORDED_ACTIONS)(
      "names the version on %s and keeps its other facts",
      async (action) => {
        await expect(record(action)).resolves.toMatchObject({
          details: {
            reason: "Kept",
            database_profile: CAPACITY_PROFILE.version,
          },
        });
        await expect(record(action, null)).resolves.toMatchObject({
          details: { database_profile: CAPACITY_PROFILE.version },
        });
      },
    );

    it("leaves the record of every other action as it was written", async () => {
      const others = ["site_release.published", "site_status_changed", "test"];

      for (const action of others) {
        const { details } = await record(action);
        expect(details).toEqual({ reason: "Kept" });
        await expect(record(action, null)).resolves.toMatchObject({
          details: null,
        });
      }
    });

    it("gives a new record the raised version while an older record keeps its own", async () => {
      const older = await record("site_created");
      await setVersion(
        `alter column capacity_profile set default ${CAPACITY_PROFILE.version + 1}`,
      );
      await record("site_created");

      const { rows } = await db.query(
        `select id = $2 as older, details->'database_profile' as profile from public.audit_logs
          where tenant_id = $1 and action = 'site_created' order by 2`,
        [id.TA, readText(older.id)],
      );

      expect(rows).toEqual([
        { older: true, profile: CAPACITY_PROFILE.version },
        { older: false, profile: CAPACITY_PROFILE.version + 1 },
      ]);
    });

    it.each([
      ["has no version", "alter column capacity_profile drop default"],
      [
        "has a version that is not a plain number",
        "alter column capacity_profile set default (2 + 2)",
      ],
      [
        "calculates the version from another column",
        "drop column capacity_profile, add column capacity_profile smallint generated always as (octet_length(locale)) stored",
      ],
    ])(
      "takes a page offline and records 0 while the database %s",
      async (_, change) => {
        await expect(takeOffline(change)).resolves.toEqual([
          { status: "withdrawn", reason: "Wrong picture", profile: 0 },
        ]);
      },
    );

    it("records the version while another session keeps the releases closed", async () => {
      const holder = new Client({ connectionString: ADMIN_URL });
      const writer = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([holder.connect(), writer.connect()]);
        await Promise.all([holder.query("begin"), writer.query("begin")]);
        await holder.query(
          "lock table public.site_releases in access exclusive mode",
        );
        await writer.query("set local lock_timeout = '500ms'");
        await expect(
          writer.query("select from public.site_releases limit 0"),
        ).rejects.toMatchObject({ code: "55P03" });
        await writer.query("rollback");
        await writer.query("begin");
        await writer.query("set local lock_timeout = '500ms'");

        const { rows } = await writer.query(
          `insert into public.audit_logs (action, resource_type)
           values ('site_release.withdrawn', 'test') returning details`,
        );

        expect(rows).toEqual([
          { details: { database_profile: CAPACITY_PROFILE.version } },
        ]);
      } finally {
        await Promise.all([holder.end(), writer.end()]);
      }
    });

    it("keeps the function from every role and the purge version from every screen", async () => {
      const allowed = await db.query(
        `select role from unnest(array['anon','authenticated','service_role','tenant_guard','cms_runtime']) role
          where has_function_privilege(role, 'private.fill_database_profile()', 'execute')`,
      );

      const policies = await db.query(
        `select surface, visible, editable, exportable, sensitivity_category as category from public.field_policies
          where tenant_id is null and record_type = 'media_purge_runs' and field_key = 'app_profile' order by surface`,
      );

      expect(allowed.rows).toEqual([]);
      expect(policies.rows).toEqual(
        ["donor", "export", "mission_control", "missionary", "public"].map(
          (surface) => ({
            surface,
            visible: false,
            editable: false,
            exportable: false,
            category: "internal",
          }),
        ),
      );
    });

    it("goes back without a condition, keeps every recorded version, and comes forward twice", async () => {
      const installed = async () => {
        const { rows } = await db.query<{
          triggers: number;
          functions: number;
          columns: number;
        }>(
          `select
             (select count(*)::int from pg_trigger where tgname = 'fill_database_profile') as triggers,
             (select count(*)::int from pg_proc where proname = 'fill_database_profile') as functions,
             (select count(*)::int from pg_attribute where not attisdropped and attname in ('app_profile','database_profile')
                and attrelid in ('private.cms_media_intakes'::regclass, 'private.site_branch_preparations'::regclass,
                  'public.media_purge_runs'::regclass)) as columns`,
        );

        return rows[0];
      };

      const operations = migration("_al1416_operation_capacity");
      const { id: kept } = await record("site_created");
      await db.query(migrationText(rollbackOf(operations)));
      await expect(installed()).resolves.toEqual({
        triggers: 0,
        functions: 0,
        columns: 4,
      });
      await expect(takeOffline()).resolves.toEqual([
        { status: "withdrawn", reason: "Wrong picture", profile: null },
      ]);

      const { rows } = await db.query(
        "select details from public.audit_logs where id = $1",
        [kept],
      );

      expect(rows).toEqual([
        {
          details: {
            reason: "Kept",
            database_profile: CAPACITY_PROFILE.version,
          },
        },
      ]);

      for (let time = 0; time < 2; time += 1) {
        await db.query(migrationText(operations));
        await expect(installed()).resolves.toEqual({
          triggers: 3,
          functions: 1,
          columns: 4,
        });
      }

      await expect(record("site_created")).resolves.toMatchObject({
        details: { database_profile: CAPACITY_PROFILE.version },
      });
    });
  });

  it("opens the last confirmation of an organization and refuses one more, while live pages and earlier answers stay", async () => {
    const key = randomUUID();
    const published = await receipt(fulfil(await intentOf(open({ key }))));

    const heads = async () => {
      const { rows } = await db.query(
        "select doc_id, release_id, status, head_revision from public.site_release_heads where tenant_id = $1 order by doc_kind",
        [id.TA],
      );

      return readRows(rows);
    };

    const before = await heads();

    const again = {
      pageId: readText(published.page_release_id),
      menuId: readText(published.navigation_release_id),
    };

    await seedOpen(OPEN_LIMIT - 1);
    const lastKey = randomUUID();
    const last = await intentOf(open({ ...again, key: lastKey }));

    await expect(open(again)).resolves.toMatchObject({
      code: "55006",
      message:
        "Your organization is publishing a lot of changes right now. Wait a few minutes and publish again.",
    });
    await expect(heads()).resolves.toEqual(before);
    await expect(receipt(open({ key }))).resolves.toMatchObject({
      already_fulfilled: true,
    });
    await expect(
      receipt(open({ ...again, key: lastKey })),
    ).resolves.toMatchObject({ intent_id: last });
    await expect(receipt(open({ actor: anotherOrg }))).resolves.toHaveProperty(
      "intent_id",
    );

    await receipt(fulfil(last));

    const { rows } = await db.query(
      "select doc_kind, release_id from public.site_release_heads where tenant_id = $1",
      [id.TA],
    );

    const releaseOf = (kind: string) =>
      readText(
        readColumn(
          rows.find((row) => readColumn(row, "doc_kind") === kind),
          "release_id",
        ),
      );

    await expect(
      receipt(
        open({ pageId: releaseOf("page"), menuId: releaseOf("navigation") }),
      ),
    ).resolves.toHaveProperty("intent_id");
  });

  it("does not count confirmations that have expired", async () => {
    await seedOpen(OPEN_LIMIT, "-1 second");
    await expect(receipt(open())).resolves.toHaveProperty("intent_id");
  });
});
