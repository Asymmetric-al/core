import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, test } from "vitest";
import { z } from "zod";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  admissionIds,
  insertRelease,
  seedAdmission,
} from "./public-admission-fixture";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

test.skipIf(!ADMIN_URL)(
  "the pre-tree inventory reconciles competing drafts, menu links, literal links and disputed history without writing",
  async () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = admissionIds();
    const site = id.sites.a;
    const tenant = id.TA;
    const one = randomUUID();
    const two = randomUUID();
    const third = randomUUID();
    const repaired = randomUUID();
    const menu = randomUUID();

    await db.connect();
    await db.query("begin");

    try {
      const migration = readFileSync(
        "apps/admin/src/migrations/20261229_030000_page_tree.ts",
        "utf-8",
      );

      const down = [...migration.matchAll(/execute\(sql`([\s\S]+?)`\)/g)].at(
        1,
      )?.[1];

      await db.query(z.string().parse(down));
      await seedAdmission(db, id);
      await db.query(
        "insert into cms.site_presentations(id,tenant) values($1,$2)",
        [site, tenant],
      );

      await db.query(
        "drop trigger check_site_page_address on public.site_release_heads; drop trigger record_site_page_address on public.site_release_heads",
      );

      await insertRelease(db, id, {
        tenant,
        site,
        kind: "page",
        path: "/visit",
        status: "withdrawn",
        subject: { kind: "project", fund: id.funds.open },
      });

      for (const status of ["withdrawn", "live"] as const) {
        await insertRelease(db, id, {
          tenant,
          site,
          kind: "navigation",
          menuPurpose: "footer",
          path: null,
          status,
          body: { items: [{ href: `/menu-${status}` }] },
        });
      }

      const releasedPages: [string, string][] = [];

      for (const path of ["/first", "/second"]) {
        const release = await insertRelease(db, id, {
          tenant,
          site,
          kind: "page",
          path: "/old-place",
          body: { buttonHref: "/retired" },
        });

        const page = await db.query<{ doc_id: string }>(
          "select doc_id from public.site_releases where id=$1",
          [release],
        );

        const pageId = z.guid().parse(page.rows[0]?.doc_id);
        releasedPages.push([pageId, path.slice(1)]);

        await insertRelease(db, id, {
          tenant,
          site,
          kind: "page",
          path,
          pageId,
          body: { buttonHref: "/missing" },
        });
      }

      for (const state of ["live", "withdrawn", "cleared", "last"]) {
        const first = await insertRelease(db, id, {
          tenant,
          site,
          kind: "page",
          path: `/old-${state}`,
        });

        const page = await db.query<{ doc_id: string }>(
          "select doc_id from public.site_releases where id=$1",
          [first],
        );

        const pageId = z.guid().parse(page.rows[0]?.doc_id);

        const second = await insertRelease(db, id, {
          tenant,
          site,
          kind: "page",
          path: `/new-${state}`,
          pageId,
        });

        if (state !== "live") {
          await db.query(
            "update public.site_release_heads set status='withdrawn', withdrawal_cause='manual', release_id=null, path=case when $2 then null else path end where doc_id=$1",
            [pageId, state === "cleared" || state === "last"],
          );
        }

        const useSecond =
          (state === "cleared" && first > second) ||
          (state === "last" && second > first);

        releasedPages.push([pageId, `${useSecond ? "new" : "old"}-${state}`]);
      }

      const project = { kind: "project", fund: id.funds.open } as const;
      const pageRelease = { tenant, site, kind: "page" } as const;

      const firstReleases = [
        await insertRelease(db, id, { ...pageRelease, path: "/changed-kind" }),
        await insertRelease(db, id, {
          ...pageRelease,
          path: "/before-project",
        }),
      ];

      const originals = await db.query<{ doc_id: string; path: string }>(
        "select doc_id, path from public.site_releases where id = any($1::uuid[])",
        [firstReleases],
      );

      await db.query(
        "alter table public.site_releases alter column published_at set default (now() + interval '1 minute')",
      );

      for (const { doc_id: pageId, path } of originals.rows) {
        const changed = path === "/changed-kind";

        await insertRelease(db, id, {
          ...pageRelease,
          pageId,
          path: changed ? "/became-project" : "/taken-by-project",
          subject: changed ? project : { kind: "standard" },
        });
        await db.query(
          "update public.site_release_heads set status='withdrawn', withdrawal_cause='manual', release_id=null, path=null where doc_id=$1",
          [pageId],
        );
        releasedPages.push([pageId, path.slice(1)]);
      }

      const occupied = await insertRelease(db, id, {
        ...pageRelease,
        path: "/taken-by-project",
        subject: project,
      });

      const incumbent = await db.query<{ doc_id: string }>(
        "select doc_id from public.site_releases where id=$1",
        [occupied],
      );

      releasedPages.push([
        z.guid().parse(incumbent.rows[0]?.doc_id),
        "taken-by-project",
      ]);

      for (const [page, slug] of [
        [one, "common"],
        [two, "other"],
        [third, "visit"],
        ...releasedPages,
      ] as const) {
        await db.query(
          "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Page',$4,'standard','draft')",
          [page, tenant, site, slug],
        );
        await db.query(
          "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,version_layout,latest) values ($1,$2,$3,$4,$5,true)",
          [
            page,
            tenant,
            site,
            page === two ? "common" : slug,
            page === third
              ? JSON.stringify([
                  {
                    items: [
                      { buttonHref: "/common" },
                      { buttonHref: "/visit" },
                    ],
                  },
                ])
              : null,
          ],
        );
      }

      await db.query(
        "insert into cms.pages(id,tenant,site_id,title,slug,family,layout,_status) values($1,$2,$3,'Repaired','repaired','standard',$4,'draft')",
        [repaired, tenant, site, JSON.stringify([{ buttonHref: "/gone" }])],
      );

      const corrected = await db.query<{ id: string }>(
        "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,version_layout,latest) values ($1,$2,$3,'repaired',$4,true) returning id",
        [repaired, tenant, site, JSON.stringify([{ buttonHref: "/visit" }])],
      );

      const closed = randomUUID();
      const closedSite = randomUUID();
      const hidden = randomUUID();

      await db.query(
        "insert into public.tenants(id, name, slug, status) values ($1, 'Closed', 'closed-' || $1::uuid::text, 'closed')",
        [closed],
      );
      await db.query(
        "insert into public.sites(id,tenant_id,name,is_default,status) values ($1,$2,'Closed',true,'active')",
        [closedSite, closed],
      );
      await db.query(
        "insert into cms.site_presentations(id,tenant) values($1,$2)",
        [closedSite, closed],
      );
      await db.query(
        "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Hidden','hidden','standard','draft')",
        [hidden, closed, closedSite],
      );
      await db.query(
        "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,version_layout,version_content,latest) values ($1,$2,$3,'hidden',$4,$5,true)",
        [
          hidden,
          closed,
          closedSite,
          JSON.stringify([
            { primaryCtaHref: "" },
            { buttonHref: "  " },
            { href: "https://" },
            { buttonHref: "/give" },
          ]),
          JSON.stringify({ url: "/gone" }),
        ],
      );

      await db.query(
        "insert into cms.site_presentations(id,tenant) values($1,$2)",
        [id.sites.a3, tenant],
      );

      const absent = await insertRelease(db, id, {
        ...pageRelease,
        site: id.sites.a3,
        path: "/absent",
      });

      const livePage = await db.query<{ doc_id: string }>(
        "select doc_id from public.site_releases where id=$1",
        [absent],
      );

      const owner = z.guid().parse(livePage.rows[0]?.doc_id);

      for (const [stored, latest] of [
        ["home", "home"],
        ["blank", ""],
        ["old-blank", "blank"],
        ["visit", null],
        ["login", null],
        ["old-login", "login"],
        ["absent", null],
        ["current", "absent"],
      ] as const) {
        const page = stored === "current" ? owner : randomUUID();

        await db.query(
          "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Page',$4,'standard','draft')",
          [page, tenant, id.sites.a3, stored],
        );
        await db.query(
          "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,latest) values ($1,$2,$3,$4,true)",
          [page, tenant, id.sites.a3, latest],
        );
      }

      const competing = randomUUID();

      await db.query(
        "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Page','other','standard','draft')",
        [competing, closed, closedSite],
      );
      await db.query(
        "insert into cms._pages_v(parent_id,version_tenant,version_site_id,version_slug,latest) values ($1,$2,$3,'hidden',true)",
        [competing, closed, closedSite],
      );

      await db.query(
        "insert into cms.navigation(id,tenant,site_id,label) values ($1,$2,$3,'Main')",
        [menu, tenant, site],
      );
      await db.query(
        "insert into cms.navigation_items(_parent_id,_order,id,label,page_id) values ($1,0,$2,'Visit',$3)",
        [menu, randomUUID(), third],
      );

      await db.query(
        "insert into cms.navigation_items(_parent_id,_order,id,label,href) values ($1,1,$2,'Empty','  ')",
        [menu, randomUUID()],
      );

      const rows = () =>
        db.query(
          "select parent_id,version_slug,xmin::text from cms._pages_v where version_site_id=$1 order by parent_id",
          [site],
        );

      await db.query(
        "insert into cms.pages(id,tenant,site_id,title,slug,family,_status) values($1,$2,$3,'Incomplete','incomplete','standard','draft')",
        [randomUUID(), tenant, site],
      );

      const before = await rows();
      const sql = readFileSync("scripts/cms/lib/page-tree-claims.sql", "utf-8");

      const { reconcilePageTree } =
        await import("../../../../scripts/cms/check-page-tree.mjs");

      const checkInstalled = async () => {
        const installed = await db.query<{ inventory: unknown }>(sql);

        expect(() => reconcilePageTree(installed.rows[0]?.inventory)).toThrow(
          "The page tree upgrade has already started.",
        );
      };

      await checkInstalled();
      await db.query("savepoint address_table_only");
      await db.query(
        "alter table public.publish_intents rename column branch_digest to saved_branch_digest",
      );
      await checkInstalled();
      await db.query("rollback to address_table_only");
      await db.query(
        "alter table private.site_page_addresses rename to saved_page_addresses",
      );
      await checkInstalled();
      await db.query(
        "alter table public.publish_intents rename column branch_digest to saved_branch_digest",
      );

      await db.query("savepoint payload_only");
      await db.query("alter table cms.pages add column parent_page_id uuid");
      await checkInstalled();
      await db.query("rollback to payload_only");

      const result = await db.query<{ inventory: unknown }>(sql);
      const report = reconcilePageTree(result.rows[0]?.inventory);

      const allClaims = z
        .array(
          z.object({
            site: z.string().nullable(),
            kind: z.string(),
            path: z.string().nullable(),
            disposition: z.string(),
            reason: z.string(),
            page: z.string().nullable(),
          }),
        )
        .parse(report.claims);

      expect(
        allClaims.filter(
          (row) => row.site === null && row.reason !== "missing page",
        ),
      ).toEqual([]);

      const claims = allClaims.filter((row) => row.site === site);

      const closedLinks = allClaims.filter(
        (row) => row.site === closedSite && row.kind === "literal",
      );

      for (const page of [hidden, competing]) {
        expect(report.unassigned).toContainEqual(
          expect.objectContaining({
            page,
            kind: "draft",
            reason: "competing drafts without a live owner",
          }),
        );
      }

      const incomplete = allClaims.filter((row) => row.site === id.sites.a3);

      const missing = incomplete.filter(
        (row) => row.reason === "missing draft address",
      );

      expect(missing).toHaveLength(4);

      for (const row of missing) {
        expect(row).toMatchObject({ path: null, disposition: "unassigned" });
      }

      expect(incomplete).toContainEqual(
        expect.objectContaining({
          kind: "draft",
          path: "/login",
          disposition: "unassigned",
          reason: "reserved or source-owned route",
        }),
      );
      expect(report.blocking).toContainEqual(
        expect.objectContaining({
          site: id.sites.a3,
          page: owner,
          kind: "draft",
          path: "/absent",
          reason: "stored address of a page with no draft address",
        }),
      );
      expect(incomplete).toContainEqual(
        expect.objectContaining({
          page: owner,
          kind: "release",
          path: "/absent",
          disposition: "mapped",
        }),
      );

      for (const path of ["/", "/blank"]) {
        expect(incomplete).toContainEqual(
          expect.objectContaining({
            kind: "draft",
            path,
            disposition: "mapped",
          }),
        );
      }

      expect(closedLinks).toHaveLength(3);
      expect(closedLinks).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path: null, disposition: "unassigned" }),
          expect.objectContaining({ path: "/give", disposition: "unassigned" }),
          expect.objectContaining({ path: "/gone", disposition: "unassigned" }),
        ]),
      );
      expect(claims.filter((row) => row.kind === "menu")).toHaveLength(2);
      expect(report.unassigned).toContainEqual(
        expect.objectContaining({ site, path: "/menu-live", kind: "menu" }),
      );
      expect(claims.map((row) => row.path)).not.toContain("/menu-withdrawn");

      for (const path of [
        "/changed-kind",
        "/before-project",
        "/taken-by-project",
      ]) {
        const claim = claims.find(
          (row) => row.kind === "draft" && row.path === path,
        );

        expect(claim?.disposition, path).toBe("mapped");
      }

      expect(
        claims.filter(
          (row) =>
            row.kind === "draft" && row.reason === "page has left this address",
        ),
      ).toHaveLength(3);

      const lastDraft = claims.find(
        (row) => row.kind === "draft" && row.path?.endsWith("-last"),
      );

      expect(lastDraft?.disposition).toBe("mapped");
      expect(report.exitCode).toBe(1);
      expect(report.message).toContain("Stop");
      expect(report.blocking).toContainEqual(
        expect.objectContaining({
          site,
          path: "/incomplete",
          reason: "missing latest version",
        }),
      );
      expect(report.unassigned).toContainEqual(
        expect.objectContaining({ site, path: "/missing", kind: "literal" }),
      );
      expect(claims.map((row) => row.path)).not.toContain("/retired");
      expect(report.totals.total).toBe(report.claims.length);
      expect(
        report.totals.mapped +
          report.totals.retired +
          report.totals.quarantined +
          report.totals.unassigned +
          report.totals.external +
          report.totals.mail +
          report.totals.phone +
          report.totals.fragment,
      ).toBe(report.totals.total);

      expect(report.claims).toContainEqual(
        expect.objectContaining({
          site,
          source: `page:${repaired}:1`,
          kind: "literal",
          path: "/gone",
          disposition: "unassigned",
          reason: "not matched to one page on this list",
        }),
      );
      expect(report.blocking).not.toContainEqual(
        expect.objectContaining({ site, path: "/gone" }),
      );

      expect(report.claims).toContainEqual(
        expect.objectContaining({
          site,
          source: `version:${corrected.rows[0]?.id}:1`,
          path: "/visit",
          disposition: "mapped",
          page: third,
        }),
      );

      const drafts = claims.filter(
        (row) => row.kind === "draft" && row.path === "/common",
      );

      expect(drafts).toHaveLength(2);
      expect(drafts).toEqual([
        expect.objectContaining({
          disposition: "quarantined",
          reason: "competing drafts without a live owner",
        }),
        expect.objectContaining({
          disposition: "quarantined",
          reason: "competing drafts without a live owner",
        }),
      ]);
      expect(claims.filter((row) => row.path === "/old-place")).toEqual([
        expect.objectContaining({
          kind: "release",
          disposition: "unassigned",
          reason: "disputed history",
        }),
        expect.objectContaining({
          kind: "release",
          disposition: "unassigned",
          reason: "disputed history",
        }),
      ]);
      expect(claims).toContainEqual(
        expect.objectContaining({
          kind: "literal",
          path: "/common",
          disposition: "unassigned",
          reason: "not matched to one page on this list",
        }),
      );
      expect(claims).toContainEqual(
        expect.objectContaining({
          kind: "literal",
          path: "/visit",
          disposition: "mapped",
          page: third,
        }),
      );
      expect(claims).toContainEqual(
        expect.objectContaining({
          kind: "menu",
          disposition: "mapped",
          page: third,
        }),
      );
      expect((await rows()).rows).toEqual(before.rows);
    } finally {
      await db.query("rollback");
      await db.end();
    }
  },
);
