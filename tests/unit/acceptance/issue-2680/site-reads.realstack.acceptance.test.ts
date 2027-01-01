import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PERMANENT_PUBLIC_PAGE_SEGMENTS } from "@asym/lib/cms/public-page";
import { readCoreLinkTargets } from "@asym/lib/payments/checkout-designations";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  asRole,
  who,
  lit,
  pgError,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  migration,
} from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { claimSql, setProofsSql } from "../issue-2676/site-fixture";
import { readRequiredRow, readText } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const SITE_READ = "public.read_public_site(text)";

const MENU_A = {
  label: "Main",
  items: [
    { label: "About us", href: "/about-us" },
    { label: "Give", href: "/give" },
  ],
};

const MENU_A2 = { label: "Second", items: [{ label: "Home", href: "/" }] };

const MENU_B = {
  label: "B menu",
  items: [{ label: "B only", href: "/b-only" }],
};

const BENEATH = [
  "site_release_heads",
  "site_releases",
  "site_domains",
  "sites",
  "tenants",
  "missionaries",
  "parties",
  "funds",
] as const;

const FREED_NOTICE =
  /^(\d+) live page heads at \/give or under \/donate are admitted from now on when servable; (\d+) under \/give\/ stay refused\.$/;

const WITHDRAWN_NOTICE =
  /^(\d+) live pages and menus linking to a home that admission refuses, or that a listed page or menu may not lead to, are withdrawn\.$/;

type Answer<T> = { rows: T[] } | { code: string };

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4e part 2: the Site's own name and menu and the freed page names (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const id = fixtureIds();
    const db = new Client({ connectionString: ADMIN_URL });
    const notices: string[] = [];

    const hosts = {
      a: `a.${id.TA}.example.org`,
      a2: `a2.${id.TA}.example.org`,
      a3: `a3.${id.TA}.example.org`,
      a4: `a4.${id.TA}.example.org`,
      b: `b.${id.TB}.example.org`,
      unknown: `unknown.${id.TA}.example.org`,
    };

    const publisherId = z.custom<UUID>(
      (value) => z.uuid().safeParse(value).success,
    );

    const publisher = {
      user: publisherId.parse(id.UST),
      assignment: publisherId.parse(id.mST),
    };

    const sites = { a: "", a2: randomUUID(), b: "" };

    const hidden = {
      restrictedParty: randomUUID(),
      restricted: randomUUID(),
      dnpParty: randomUUID(),
      dnp: randomUUID(),
    };

    const releases: Record<string, string> = {};
    let text = "";

    const attempt = async <T>(run: () => Promise<T[]>): Promise<Answer<T>> => {
      await db.query("savepoint attempt");

      try {
        return { rows: await run() };
      } catch (error) {
        return { code: pgError(error).code ?? String(error) };
      } finally {
        await db.query("rollback to savepoint attempt");
      }
    };

    const asAnon = <T extends object>(sql: string, params: unknown[] = []) =>
      attempt<T>(async () => {
        await db.query("set local role anon");

        return (await db.query<T>(sql, params)).rows;
      });

    const after = async <T>(
      change: string[],
      read: () => Promise<T>,
      replica = false,
    ): Promise<T> => {
      await db.query("savepoint change");

      try {
        if (replica) {
          await db.query("set local session_replication_role = replica");
        }

        for (const statement of change) {
          await db.query(statement);
        }

        if (replica) {
          await db.query("set local session_replication_role = origin");
        }

        return await read();
      } finally {
        await db.query("rollback to savepoint change");
      }
    };

    const aside = async <T>(run: () => Promise<T>): Promise<T> => {
      await db.query("savepoint aside");

      try {
        return await run();
      } finally {
        await db.query("rollback to savepoint aside");
      }
    };

    const site = (host: string) =>
      asAnon<{ name: string; navigation: unknown }>(
        "select name, navigation from public.read_public_site($1)",
        [host],
      );

    const pagePath = async (slug: string) =>
      readRequiredRow(
        (
          await db.query<{ path: string | null }>(
            "select private.normalize_site_page_path($1) as path",
            [slug],
          )
        ).rows[0],
      ).path;

    const functionMetadata = async (signature: string) =>
      (
        await db.query<{
          owner: string;
          volatility: string;
          definer: boolean;
          config: string[] | null;
          names: string[] | null;
          modes: string[] | null;
          arguments: string;
          anon: boolean;
          authenticated: boolean;
          service_role: boolean;
          public: boolean;
        }>(
          `select pg_catalog.pg_get_userbyid(p.proowner) as owner,
                  p.provolatile as volatility,
                  p.prosecdef as definer,
                  p.proconfig as config,
                  p.proargnames as names,
                  p.proargmodes::text[] as modes,
                  pg_catalog.pg_get_function_identity_arguments(p.oid) as arguments,
                  pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                  pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
                  pg_catalog.has_function_privilege('service_role', p.oid, 'EXECUTE') as service_role,
                  exists (select 1 from pg_catalog.aclexplode(p.proacl) as a where a.grantee = 0) as public
             from pg_catalog.pg_proc as p
            where p.oid = pg_catalog.to_regprocedure($1)`,
          [signature],
        )
      ).rows;

    const placeSite = async (
      tenant: string,
      name: string,
      host: string,
      known?: string,
    ) => {
      const found = known
        ? []
        : (
            await db.query<{ id: string }>(
              "select id from public.sites where tenant_id = $1 and is_default",
              [tenant],
            )
          ).rows;

      const siteId = known ?? found[0]?.id ?? randomUUID();

      await (known || found.length === 0
        ? db.query(
            "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, $3, $4, 'active')",
            [siteId, tenant, name, !known],
          )
        : db.query("update public.sites set name = $2 where id = $1", [
            siteId,
            name,
          ]));

      await db.query(claimSql({ host, tenant, site: siteId }));
      await db.query(
        "update public.sites set primary_domain = $2 where id = $1",
        [siteId, host],
      );

      return siteId;
    };

    beforeAll(async () => {
      text = await Promise.resolve()
        .then(() => readFileSync(migration("_wp7_4e_2_site_reads"), "utf-8"))
        .catch(() => "");
      await db.connect();
      db.on("notice", (notice) => {
        notices.push(notice.message ?? "");
      });
      await db.query("begin");
      await db.query(fixtureSql(id));
      sites.a = await placeSite(id.TA, "Hope A", hosts.a);
      await placeSite(id.TA, "A second", hosts.a2, sites.a2);
      sites.b = await placeSite(id.TB, "Mission B", hosts.b);

      await db.query(
        `insert into public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish) values
           ($1, $3, 'Restricted person', 'Alias restricted', 'restricted', 'manual', false),
           ($2, $3, 'Hidden person', null, 'standard', 'manual', true)`,
        [hidden.restrictedParty, hidden.dnpParty, id.TA],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
           ($1, $3, $4, null, $3),
           ($2, $3, $5, null, $3)`,
        [
          hidden.restricted,
          hidden.dnp,
          id.TA,
          hidden.restrictedParty,
          hidden.dnpParty,
        ],
      );

      const place = async (
        key: string,
        tenant: string,
        siteId: string,
        path: string | null,
        body: unknown = {},
      ) => {
        releases[key] = await insertRelease(db, publisher, {
          tenant,
          site: siteId,
          path,
          kind: path === null ? "navigation" : "page",
          body,
        });
      };

      await place("a /", id.TA, sites.a, "/");
      await place("a menu", id.TA, sites.a, null, MENU_A);
      await place("a /about-us", id.TA, sites.a, "/about-us");
      await place("a /give", id.TA, sites.a, "/give");
      await place("a /give/monthly", id.TA, sites.a, "/give/monthly");
      await place("a /donate/monthly", id.TA, sites.a, "/donate/monthly");
      await place("a /missionaries", id.TA, sites.a, "/missionaries");
      await place("a /missionaries/x", id.TA, sites.a, "/missionaries/x");
      await place("a2 /", id.TA, sites.a2, "/");
      await place("a2 menu", id.TA, sites.a2, null, MENU_A2);
      await place("b /", id.TB, sites.b, "/");
      await place("b menu", id.TB, sites.b, null, MENU_B);
    }, 120_000);

    afterAll(async () => {
      await db.query("rollback").catch(() => undefined);
      await db.end();
    });

    describe("the Site's own name and menu, to anyone", () => {
      it("is a postgres-owned STABLE definer with an empty search path, one host argument and two columns, executable by anon, authenticated and service_role and not by PUBLIC", async () => {
        await expect(functionMetadata(SITE_READ)).resolves.toEqual([
          {
            owner: "postgres",
            volatility: "s",
            definer: true,
            config: ['search_path=""'],
            names: [
              "p_host",
              "name",
              "navigation",
              "footer_credit",
              "site_id",
              "generation",
            ],
            modes: ["i", "t", "t", "t", "t", "t"],
            arguments: "p_host text",
            anon: true,
            authenticated: true,
            service_role: true,
            public: false,
          },
        ]);
      });

      it("answers the Site's name and its live menu for the name admission answers", async () => {
        await expect(site(hosts.a)).resolves.toEqual({
          rows: [{ name: "Hope A", navigation: MENU_A }],
        });
      });

      it("leaves the main menu in place when the footer names a protected worker", async () => {
        const answer = await aside(async () => {
          await insertRelease(db, publisher, {
            tenant: id.TA,
            site: sites.a,
            path: null,
            kind: "navigation",
            menuPurpose: "footer",
            workers: [hidden.restricted],
            body: { ...MENU_A2, purpose: "footer", schemaVersion: 2 },
          });

          return await site(hosts.a);
        });

        expect(answer).toEqual({
          rows: [{ name: "Hope A", navigation: MENU_A }],
        });
      });

      it("reads the name as admission does, whatever its case or port", async () => {
        await expect(site(`${hosts.a.toUpperCase()}:443`)).resolves.toEqual({
          rows: [{ name: "Hope A", navigation: MENU_A }],
        });
      });

      it("answers each name for its own Site: a second Site of the same organization has its own name and menu", async () => {
        await expect(site(hosts.a2)).resolves.toEqual({
          rows: [{ name: "A second", navigation: MENU_A2 }],
        });
      });

      it("never answers one organization's Site for another's name, and nothing for an unknown name", async () => {
        await expect(site(hosts.b)).resolves.toEqual({
          rows: [{ name: "Mission B", navigation: MENU_B }],
        });
        await expect(site(hosts.unknown)).resolves.toEqual({ rows: [] });
      });

      it("drops the menu, not the name, on the next call after the menu is withdrawn", async () => {
        const answer = await after(
          [
            `update public.site_release_heads
                set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
              where release_id = '${releases["a menu"]}'`,
          ],
          () => site(hosts.a),
          true,
        );

        expect(answer).toEqual({
          rows: [{ name: "Hope A", navigation: null }],
        });
      });

      it.each(["restricted", "dnp"] as const)(
        "drops the menu, not the name, when the menu names a worker who may not be shown on a listed page (%s)",
        async (key) => {
          const answer = await after(
            [
              `update public.site_releases
                  set referenced_worker_ids = array['${hidden[key]}']::uuid[]
                where id = '${releases["a menu"]}'`,
            ],
            () => site(hosts.a),
            true,
          );

          expect(answer).toEqual({
            rows: [{ name: "Hope A", navigation: null }],
          });
        },
      );

      it.each([
        [
          "the home page is withdrawn",
          () =>
            `update public.site_release_heads
                set status = 'withdrawn', release_id = null, withdrawal_cause = 'manual'
              where release_id = '${releases["a /"]}'`,
          () => hosts.a,
        ],
        [
          "the Site is inactive",
          () =>
            `update public.sites set status = 'inactive' where id = '${sites.a2}'`,
          () => hosts.a2,
        ],
        [
          "the name is no longer active",
          () =>
            `update public.site_domains set activation_proved_at = null, activation_proved_by = null where host = '${hosts.a}'`,
          () => hosts.a,
        ],
        [
          "the organization is suspended",
          () =>
            `update public.tenants set status = 'suspended' where id = '${id.TA}'`,
          () => hosts.a,
        ],
      ])(
        "answers nothing, name and menu included, on the next call once %s",
        async (_, change, host) => {
          await expect(
            after([change()], () => site(host()), true),
          ).resolves.toEqual({
            rows: [],
          });
        },
      );

      it("answers nothing, name and menu included, for a Site whose live home page admission may not serve, and the name of a Site beside it whose home it may", async () => {
        const answers = await aside(async () => {
          const hiddenHome = await placeSite(
            id.TA,
            "Hidden home",
            hosts.a3,
            randomUUID(),
          );

          const openHome = await placeSite(
            id.TA,
            "Open home",
            hosts.a4,
            randomUUID(),
          );

          await insertRelease(db, publisher, {
            tenant: id.TA,
            site: hiddenHome,
            path: "/",
            kind: "page",
            workers: [hidden.dnp],
          });
          await insertRelease(db, publisher, {
            tenant: id.TA,
            site: openHome,
            path: "/",
            kind: "page",
          });

          return { hidden: await site(hosts.a3), open: await site(hosts.a4) };
        });

        expect(answers).toEqual({
          hidden: { rows: [] },
          open: { rows: [{ name: "Open home", navigation: null }] },
        });
      });

      it("keeps the menu and removes only the closed fund link", async () => {
        const answer = await aside(async () => {
          const closed = randomUUID();
          await db.query(
            `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id)
             values ($1, $2, $2, 'Closed fund', false, 'organization', 'listed', null)`,
            [closed, id.TA],
          );

          const siteId = await placeSite(
            id.TA,
            "Closed fund Site",
            hosts.a3,
            randomUUID(),
          );

          const group = {
            label: "Support",
            items: [{ label: "The fund", href: `/checkout?fund_id=${closed}` }],
          };

          const found = await db.query(
            "select fund_ids from private.extract_core_links_from_body($1,$2::jsonb)",
            [id.TA, JSON.stringify({ items: [group] })],
          );

          expect(found.rows).toEqual([{ fund_ids: [closed] }]);

          await insertRelease(db, publisher, {
            tenant: id.TA,
            site: siteId,
            path: "/",
            kind: "page",
          });
          await insertRelease(db, publisher, {
            tenant: id.TA,
            site: siteId,
            path: null,
            kind: "navigation",
            body: {
              ...MENU_A,
              items: [
                group,
                ...MENU_A.items,
                {
                  label: "Give to this fund",
                  href: `/checkout?fund_id=${closed}`,
                },
              ],
            },
            funds: [closed],
          });

          return await site(hosts.a3);
        });

        expect(answer).toEqual({
          rows: [
            {
              name: "Closed fund Site",
              navigation: {
                ...MENU_A,
                items: [
                  ...MENU_A.items,
                  { label: "Give to this fund", href: "" },
                ],
              },
            },
          ],
        });
      });
    });

    it("rechecks absolute Give links in the page, menu and editor as a second domain becomes ready", async () => {
      await aside(async () => {
        const fund = randomUUID();
        await db.query(
          `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility)
           values ($1, $2, $2, 'School', 'organization', 'listed')`,
          [fund, id.TA],
        );
        const siteId = await placeSite(id.TA, "School", hosts.a3, randomUUID());
        await db.query(
          claimSql({ host: hosts.a4, tenant: id.TA, site: siteId, proofs: 4 }),
        );
        const link = `https://${hosts.a4}/checkout?%66und_id=${fund.replaceAll("-", "%2D")}`;
        const external = `https://${hosts.b}/checkout?fund_id=${fund}`;

        const page = (href: string) => ({
          blocks: [{ buttonHref: href }, { primaryCtaHref: external }],
        });

        const menu = (href: string) => ({
          items: [
            { label: "School", href },
            { label: "Partner", href: external },
          ],
        });

        const release = await insertRelease(db, publisher, {
          tenant: id.TA,
          site: siteId,
          path: "/",
          kind: "page",
          body: page(link),
        });

        const nav = await insertRelease(db, publisher, {
          tenant: id.TA,
          site: siteId,
          path: null,
          kind: "navigation",
          body: menu(link),
        });

        const editor = asRole(db, id);

        const check = async (visible: boolean) => {
          const href = visible ? link : "";
          await expect
            .soft(
              asAnon(
                "select body from public.read_public_release($1, '/', $2)",
                [hosts.a3, release],
              ),
            )
            .resolves.toEqual({
              rows: [{ body: { ...page(href), hasFundReferences: true } }],
            });
          await expect.soft(site(hosts.a3)).resolves.toEqual({
            rows: [{ name: "School", navigation: menu(href) }],
          });

          for (const live of [release, nav]) {
            await expect
              .soft(
                editor(
                  "authenticated",
                  who(id, "UST", "mST", "TA"),
                  `select public.web_studio_release_fund_unavailable(${lit(id.TA)}, ${lit(live)}) as unavailable`,
                ),
              )
              .resolves.toMatchObject({
                code: null,
                rows: [{ unavailable: !visible }],
              });
          }
        };

        const ownership = () =>
          db.query(
            "select state, private.is_core_publish_host(tenant_id, host) as own from public.site_domains where host = $1",
            [hosts.a4],
          );

        await expect(ownership()).resolves.toMatchObject({
          rows: [{ own: false }],
        });
        await check(true);
        await db.query(
          "update public.funds set public_visibility = 'hidden' where id = $1",
          [fund],
        );
        await check(true);
        await db.query(setProofsSql(hosts.a4, 5));
        await expect(ownership()).resolves.toMatchObject({
          rows: [{ state: "ready", own: true }],
        });
        await check(false);
        await db.query(setProofsSql(hosts.a4, 6));
        await expect(ownership()).resolves.toMatchObject({
          rows: [{ state: "active", own: true }],
        });
        await check(false);
        await db.query(
          "update public.funds set public_visibility = 'listed' where id = $1",
          [fund],
        );
        await check(true);
      });
    });

    it.each(["missionary", "project", "campaign", "other"])(
      "AL-696: takes the Give link of a closed %s fund off a live page and reports it to Web Studio",
      async (kind) => {
        await aside(async () => {
          const fund = randomUUID();
          const missionary = kind === "missionary" ? randomUUID() : null;

          if (missionary) {
            const party = randomUUID();
            await db.query(
              `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source)
             values ($1, $2, 'Open worker', 'standard', 'manual')`,
              [party, id.TA],
            );
            await db.query(
              `insert into public.missionaries (id, tenant_id, party_id, legal_entity_id)
             values ($1, $2, $3, $2)`,
              [missionary, id.TA, party],
            );
          }

          await db.query(
            `insert into public.funds (id, tenant_id, legal_entity_id, name, fund_kind, public_visibility, missionary_id)
           values ($1, $2, $2, 'School', $3, 'hidden', $4)`,
            [fund, id.TA, kind, missionary],
          );

          const link = `/checkout?fund_id=${fund}`;

          const release = await insertRelease(db, publisher, {
            tenant: id.TA,
            site: sites.a,
            path: "/school",
            kind: "page",
            body: { blocks: [{ buttonHref: link }] },
            funds: [fund],
          });

          const check = async (href: string) => {
            await expect(
              asAnon(
                "select body from public.read_public_release($1, '/school', $2)",
                [hosts.a, release],
              ),
            ).resolves.toEqual({
              rows: [
                {
                  body: {
                    blocks: [{ buttonHref: href }],
                    hasFundReferences: true,
                  },
                },
              ],
            });
            await expect(
              asRole(db, id)(
                "authenticated",
                who(id, "UST", "mST", "TA"),
                `select public.web_studio_release_fund_unavailable(${lit(id.TA)}, ${lit(release)}) as unavailable`,
              ),
            ).resolves.toMatchObject({
              code: null,
              rows: [{ unavailable: href === "" }],
            });
          };

          await check(link);
          await db.query(
            "update public.funds set is_active = false where id = $1",
            [fund],
          );
          await check("");
        });
      },
    );

    it("reports only a live release’s unavailable fund to Web Studio editors of its organization", async () => {
      await aside(async () => {
        const fund = randomUUID();
        await db.query(
          `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility)
           values ($1, $2, $2, 'School', true, 'organization', 'direct_link_only')`,
          [fund, id.TA],
        );

        const release = await insertRelease(db, publisher, {
          tenant: id.TA,
          site: sites.a,
          path: "/school",
          kind: "page",
          subject: { kind: "project", fund },
        });

        const read = asRole(db, id);

        const sql = (tenant: string) =>
          `select public.web_studio_release_fund_unavailable(${lit(tenant)}, ${lit(release)}) as unavailable`;

        const editor = who(id, "UST", "mST", "TA");
        const check = () => read("authenticated", editor, sql(id.TA));
        await expect(check()).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: false }],
        });
        await db.query(
          "update public.funds set public_visibility = 'hidden' where id = $1",
          [fund],
        );
        await expect(check()).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: true }],
        });
        await expect(
          read("authenticated", editor, sql(id.TB)),
        ).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: false }],
        });
        await expect(
          read("authenticated", who(id, "UBS", "mBS", "TB"), sql(id.TA)),
        ).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: false }],
        });
        await expect(
          read("authenticated", who(id, "UMN", "mMN", "TA"), sql(id.TA)),
        ).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: false }],
        });
        await expect(read("anon", {}, sql(id.TA))).resolves.toMatchObject({
          code: "42501",
        });
        await db.query(
          "update public.site_release_heads set status = 'withdrawn', release_id = null, withdrawal_cause='manual' where release_id = $1",
          [release],
        );
        await expect(check()).resolves.toMatchObject({
          code: null,
          rows: [{ unavailable: false }],
        });
      });
    });

    describe("the field policies", () => {
      it("makes sites.name visible on the public surface, its five rows otherwise as they were, and keeps sites.primary_domain internal and on Mission Control alone", async () => {
        const { rows } = await db.query<{
          field_key: string;
          surface: string;
          category: string;
          visible: boolean;
          editable: boolean;
          exportable: boolean;
        }>(
          `select field_key, surface, sensitivity_category::text as category, visible, editable, exportable
             from public.field_policies
            where tenant_id is null and record_type = 'sites' and field_key in ('name', 'primary_domain')`,
        );

        const flags = Object.fromEntries(
          rows.map((r) => [
            `${r.field_key} ${r.surface}`,
            `${r.category} ${r.visible ? "v" : "-"}${r.editable ? "e" : "-"}${r.exportable ? "x" : "-"}`,
          ]),
        );

        expect(flags).toEqual({
          "name mission_control": "public ve-",
          "name donor": "public ---",
          "name missionary": "public ---",
          "name public": "public v--",
          "name export": "public ---",
          "primary_domain mission_control": "internal v--",
          "primary_domain donor": "internal ---",
          "primary_domain missionary": "internal ---",
          "primary_domain public": "internal ---",
          "primary_domain export": "internal ---",
        });
      });

      it("shows nothing else of a Site off Mission Control but its name on the public surface and, since WP7 4e-2 Cut 3, the derived website host on the donor surface: sites.primary_domain and site_domains.host stay on Mission Control alone", async () => {
        const { rows } = await db.query<{
          record_type: string;
          field_key: string;
          surface: string;
        }>(
          `select record_type, field_key, surface
             from public.field_policies
            where tenant_id is null
              and (record_type in ('sites', 'organization_website_hosts') or (record_type = 'site_domains' and field_key = 'host'))
              and surface <> 'mission_control'
              and (visible or editable or exportable)`,
        );

        expect(
          rows
            .map((r) => `${r.record_type}.${r.field_key} ${r.surface}`)
            .sort(),
        ).toEqual([
          "organization_website_hosts.host donor",
          "sites.footer_credit public",
          "sites.name public",
        ]);
      });

      it("anon holds no privilege on the tables the read reads", async () => {
        const { rows } = await db.query(
          `select c.relname, p.privilege
             from pg_catalog.pg_roles as r
            cross join pg_catalog.pg_class as c
            cross join pg_catalog.unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) as p(privilege)
            where pg_catalog.pg_has_role('anon', r.oid, 'MEMBER')
              and c.relnamespace = 'public'::regnamespace
              and c.relname = any($1::text[])
              and (pg_catalog.has_table_privilege(r.oid, c.oid, p.privilege)
                   or (p.privilege in ('SELECT','INSERT','UPDATE','REFERENCES')
                       and exists (select 1 from pg_catalog.pg_attribute as col
                                    where col.attrelid = c.oid and col.attnum > 0 and not col.attisdropped
                                      and pg_catalog.has_column_privilege(r.oid, c.oid, col.attnum, p.privilege))))`,
          [[...BENEATH]],
        );

        expect(rows).toEqual([]);
      });
    });

    describe("the page names: give and missionaries as one segment, and donate, are free; workers, funds, projects and care stay reserved", () => {
      it.each([
        ["give", "/give"],
        ["donate", "/donate"],
        ["donate/monthly", "/donate/monthly"],
        ["give/monthly", null],
        ["missionaries", "/missionaries"],
        ["missionaries/x", null],
        ["workers", null],
        ["funds", null],
        ["projects", null],
        ["care", null],
        ["about-us", "/about-us"],
        ["home", "/"],
      ])("the page path of %s is %s", async (slug, want) => {
        await expect(pagePath(slug)).resolves.toBe(want);
      });

      it("reserves exactly the first segments TypeScript reserves", async () => {
        const { rows } = await db.query<{ definition: string }>(
          "select pg_catalog.pg_get_functiondef('private.normalize_site_page_path(text)'::regprocedure) as definition",
        );

        const list = /v_first = ANY \(ARRAY\[([\s\S]*?)\]\)/.exec(
          readRequiredRow(rows[0]).definition,
        )?.[1];

        expect(list).toBeTruthy();
        expect(
          Array.from(readText(list).matchAll(/'([^']+)'/g), (m) =>
            readText(m[1]),
          ).sort(),
        ).toEqual([...PERMANENT_PUBLIC_PAGE_SEGMENTS].sort());
      });

      it("keeps the page-path function's marks once replaced: postgres-owned, IMMUTABLE, PARALLEL SAFE, an invoker with an empty search path, executable by tenant_guard alone", async () => {
        const { rows } = await db.query(
          `select pg_catalog.pg_get_userbyid(p.proowner) as owner,
                  p.provolatile as volatility,
                  p.proparallel as parallel,
                  p.prosecdef as definer,
                  p.proconfig as config,
                  array(select case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee)::text end
                          from pg_catalog.aclexplode(coalesce(p.proacl, pg_catalog.acldefault('f', p.proowner))) as a
                         where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
                         order by 1)::text[] as executors
             from pg_catalog.pg_proc as p
            where p.oid = 'private.normalize_site_page_path(text)'::regprocedure`,
        );

        expect(rows).toEqual([
          {
            owner: "postgres",
            volatility: "i",
            parallel: "s",
            definer: false,
            config: ['search_path=""'],
            executors: ["tenant_guard"],
          },
        ]);
      });

      it.each([
        ["/give", ["/give"]],
        ["/give/monthly", []],
        ["/donate", ["/donate"]],
        ["/donate/monthly", ["/donate/monthly"]],
        ["/missionaries", ["/missionaries"]],
        ["/missionaries/x", []],
        ["/workers", []],
      ])(
        "both link parsers read %s as the page paths %j",
        async (href, want) => {
          const { rows } = await db.query<{ page_paths: string[] }>(
            "select page_paths from private.extract_core_links_from_body($1::uuid, pg_catalog.jsonb_build_object('href', $2::text))",
            [id.TA, href],
          );

          expect(readRequiredRow(rows[0]).page_paths).toEqual(want);
          expect(readCoreLinkTargets(href, new Set()).pagePaths).toEqual(want);
        },
      );

      it.each([
        ["/give", "a /give"],
        ["/donate/monthly", "a /donate/monthly"],
        ["/give/monthly", null],
        ["/missionaries", "a /missionaries"],
        ["/missionaries/x", null],
      ])("admission answers a live page at %s: %s", async (path, key) => {
        await expect(
          asAnon("select release_id from public.admit_public_request($1, $2)", [
            hosts.a,
            path,
          ]),
        ).resolves.toEqual({
          rows: key === null ? [] : [{ release_id: releases[key] }],
        });
      });
    });

    describe("the migration", () => {
      it("is one transaction under a five-second lock timeout, and replaces no function an earlier migration defines but the page-path one", () => {
        expect(text.match(/^BEGIN;$/gm)).toHaveLength(1);
        expect(text.match(/^COMMIT;$/gm)).toHaveLength(1);
        expect(text).toMatch(/^SET LOCAL lock_timeout = '5s';$/m);
        expect(
          Array.from(
            text.matchAll(/^CREATE OR REPLACE FUNCTION ([\w.]+)\(/gm),
            (m) => m[1],
          ),
        ).toEqual(["private.normalize_site_page_path"]);
      });

      it("its way back undoes it, leaving no field of a Site shown off Mission Control, and applying it again raises nothing and counts the live pages it frees and those it still refuses", async () => {
        await db.query("savepoint again");

        try {
          const drops = Array.from(
            text.matchAll(/^-- {3}(DROP FUNCTION .+;)$/gm),
            (m) => readText(m[1]),
          );

          expect(drops).toHaveLength(1);

          const restore = /^-- {3}(UPDATE public\.field_policies[\s\S]*?;)$/m
            .exec(text)?.[1]
            ?.replaceAll(/\n--\s+/g, " ");

          expect(restore).toBeTruthy();

          const before = readText(
            /CREATE OR REPLACE FUNCTION private\.normalize_site_page_path\(p_slug TEXT\)[\s\S]*?\n\$\$;/.exec(
              readFileSync(
                migration("_wp7_restriction_rescreen_linear"),
                "utf-8",
              ),
            )?.[0],
          );

          for (const statement of [
            ...drops,
            readText(restore),
            "update public.field_policies set sensitivity_category = 'contact', editable = false where tenant_id is null and record_type = 'sites' and field_key = 'name'",
            before,
          ]) {
            await db.query(statement);
          }

          await expect(functionMetadata(SITE_READ)).resolves.toEqual([]);
          await expect(pagePath("give")).resolves.toBeNull();
          await expect(pagePath("donate")).resolves.toBeNull();

          const shown = await db.query<{
            field_key: string;
            surface: string;
            visible: boolean;
            editable: boolean;
            exportable: boolean;
          }>(
            `select field_key, surface, visible, editable, exportable
               from public.field_policies
              where tenant_id is null
                and record_type = 'sites'
                and surface <> 'mission_control'
                and (visible or editable or exportable)
              order by field_key, surface`,
          );

          expect(shown.rows).toEqual([
            {
              field_key: "footer_credit",
              surface: "public",
              visible: true,
              editable: false,
              exportable: false,
            },
          ]);

          const counted = readRequiredRow(
            (
              await db.query<{ freed: number; refused: number }>(
                `select (count(*) filter (where path = '/give' or pg_catalog.split_part(path, '/', 2) = 'donate'))::int as freed,
                      (count(*) filter (where pg_catalog.split_part(path, '/', 2) = 'give' and path <> '/give'))::int as refused
                 from public.site_release_heads
                where status = 'live' and doc_kind = 'page'`,
              )
            ).rows[0],
          );

          expect(counted.freed).toBeGreaterThanOrEqual(2);
          expect(counted.refused).toBeGreaterThanOrEqual(1);

          notices.length = 0;
          await db.query(
            text.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""),
          );

          const found = notices.flatMap((message) => {
            const match = FREED_NOTICE.exec(message);

            return match === null ? [] : [match];
          });

          expect(found, notices.join("\n")).toHaveLength(1);
          expect([
            Number(readText(found[0]?.[1])),
            Number(readText(found[0]?.[2])),
          ]).toEqual([counted.freed, counted.refused]);
          await expect(pagePath("give")).resolves.toBe("/give");
          await expect(site(hosts.a)).resolves.toEqual({
            rows: [{ name: "Hope A", navigation: MENU_A }],
          });
        } finally {
          await db.query("rollback to savepoint again");
        }
      });
    });

    describe("links to a home: each is screened by the home of the Site it names, and only a refused home withdraws its linker", () => {
      const homeFund = randomUUID();

      const inCase = async <T>(run: () => Promise<T>): Promise<T> => {
        await db.query("savepoint home_links");

        try {
          return await run();
        } finally {
          await db.query("rollback to savepoint home_links");
        }
      };

      const asStored = async (sql: string, params: unknown[]) => {
        await db.query("set local session_replication_role = replica");
        await db.query(sql, params);
        await db.query("set local session_replication_role = origin");
      };

      const linker = (
        siteId: string,
        path: string,
        href: string,
        reach: "listed" | "link_only" = "listed",
      ) =>
        insertRelease(db, publisher, {
          tenant: id.TA,
          site: siteId,
          path,
          kind: "page",
          reach,
          body: { blocks: [{ label: "Home", href }] },
        });

      const menuTo = (siteId: string, href: string) =>
        insertRelease(db, publisher, {
          tenant: id.TA,
          site: siteId,
          path: null,
          kind: "navigation",
          body: { label: "Main", items: [{ label: "Home", href }] },
        });

      const linkOnlyHome = async () => {
        const siteId = await placeSite(
          id.TA,
          "Link-only home",
          hosts.a3,
          randomUUID(),
        );

        const home = await insertRelease(db, publisher, {
          tenant: id.TA,
          site: siteId,
          path: "/",
          kind: "page",
          reach: "link_only",
          workers: [hidden.restricted],
        });

        return { siteId, home };
      };

      const status = async (release: string) =>
        (
          await db.query<{ status: string }>(
            `select h.status
               from public.site_release_heads as h
               join public.site_releases as r
                 on r.tenant_id = h.tenant_id and r.doc_id = h.doc_id
                and r.doc_kind = h.doc_kind and r.locale = h.locale
              where r.id = $1`,
            [release],
          )
        ).rows[0]?.status;

      const live = async () =>
        readRequiredRow(
          (
            await db.query<{ n: number }>(
              "select count(*)::int as n from public.site_release_heads where status = 'live'",
            )
          ).rows[0],
        ).n;

      const applyAgain = async () => {
        const drops = Array.from(
          text.matchAll(/^-- {3}(DROP FUNCTION .+;)$/gm),
          (m) => readText(m[1]),
        );

        const restore = readText(
          /^-- {3}(UPDATE public\.field_policies[\s\S]*?;)$/m.exec(text)?.[1],
        ).replaceAll(/\n--\s+/g, " ");

        const before = readText(
          /CREATE OR REPLACE FUNCTION private\.normalize_site_page_path\(p_slug TEXT\)[\s\S]*?\n\$\$;/.exec(
            readFileSync(
              migration("_wp7_restriction_rescreen_linear"),
              "utf-8",
            ),
          )?.[0],
        );

        for (const statement of [
          ...drops,
          restore,
          "update public.field_policies set sensitivity_category = 'contact', editable = false where tenant_id is null and record_type = 'sites' and field_key = 'name'",
          before,
        ]) {
          await db.query(statement);
        }

        notices.length = 0;
        await db.query(text.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""));

        return notices.flatMap((message) => {
          const count = WITHDRAWN_NOTICE.exec(message)?.[1];

          return count === undefined ? [] : [Number(count)];
        });
      };

      it("withdraws a page of one Site whose absolute link names the refused home of the organization's other Site, and that Site's own menu linking home, though the first Site's home is open, and counts them", async () => {
        const result = await inCase(async () => {
          await asStored(
            "update public.site_releases set referenced_worker_ids = array[$2::uuid] where id = $1",
            [releases["a2 /"], hidden.restricted],
          );

          const away = await linker(
            sites.a,
            "/to-second",
            `https://${hosts.a2}/`,
          );

          const own = await linker(sites.a, "/to-own-home", "/");
          const before = await live();
          const counted = await applyAgain();

          return {
            away: await status(away),
            own: await status(own),
            secondMenu: await status(readText(releases["a2 menu"])),
            counted,
            gone: before - (await live()),
          };
        });

        expect({
          away: result.away,
          own: result.own,
          secondMenu: result.secondMenu,
        }).toEqual({ away: "withdrawn", own: "live", secondMenu: "withdrawn" });
        expect(result.counted).toEqual([result.gone]);
        expect(result.gone).toBeGreaterThanOrEqual(2);
      });

      it("keeps a page whose absolute link names the other Site's open home, though its own Site's home is refused, and withdraws its own Site's page that links home", async () => {
        const result = await inCase(async () => {
          await asStored(
            "update public.site_releases set referenced_worker_ids = array[$2::uuid] where id = $1",
            [releases["a /"], hidden.restricted],
          );

          const away = await linker(
            sites.a,
            "/to-second",
            `https://${hosts.a2}/index`,
          );

          const own = await linker(sites.a, "/to-own-home", "/");
          await applyAgain();

          return { away: await status(away), own: await status(own) };
        });

        expect(result).toEqual({ away: "live", own: "withdrawn" });
      });

      it("withdraws a listed page and a menu that link to a home only a link may reach, on that home's own Site and from the organization's other Site, keeps the link-only pages that link there and the home, and counts them", async () => {
        const result = await inCase(async () => {
          const { siteId, home } = await linkOnlyHome();

          const other = await placeSite(
            id.TA,
            "Linking Site",
            hosts.a4,
            randomUUID(),
          );

          const linked = {
            ownListed: await linker(siteId, "/listed-home", "/index"),
            ownMenu: await menuTo(siteId, "/"),
            ownLinkOnly: await linker(siteId, "/hidden-home", "/", "link_only"),
            awayListed: await linker(
              other,
              "/listed-away",
              `https://${hosts.a3}/`,
            ),
            awayMenu: await menuTo(other, `https://${hosts.a3}/index`),
            awayLinkOnly: await linker(
              other,
              "/hidden-away",
              `https://${hosts.a3}/`,
              "link_only",
            ),
          };

          const admitted = await asAnon<{ release_id: string }>(
            "select release_id from public.admit_public_request($1, '/')",
            [hosts.a3],
          );

          const before = await live();
          const counted = await applyAgain();
          const statuses: Record<string, string | undefined> = {};

          for (const [key, release] of Object.entries(linked)) {
            statuses[key] = await status(release);
          }

          return {
            admitted,
            home,
            statuses,
            homeStatus: await status(home),
            counted,
            gone: before - (await live()),
          };
        });

        expect(result.admitted).toEqual({
          rows: [{ release_id: result.home }],
        });
        expect(result.statuses).toEqual({
          ownListed: "withdrawn",
          ownMenu: "withdrawn",
          ownLinkOnly: "live",
          awayListed: "withdrawn",
          awayMenu: "withdrawn",
          awayLinkOnly: "live",
        });
        expect(result.homeStatus).toBe("live");
        expect(result.counted).toEqual([result.gone]);
        expect(result.gone).toBeGreaterThanOrEqual(4);
      });

      it("leaves alone a link that names an outside site, a Core name or another organization's name, though the home it would name only a link may reach", async () => {
        const result = await inCase(async () => {
          const { siteId } = await linkOnlyHome();

          const kept = {
            outside: await linker(
              siteId,
              "/outside",
              "https://partner.example/",
            ),
            core: await linker(siteId, "/core", "https://asymmetric.al/"),
            otherOrganization: await insertRelease(db, publisher, {
              tenant: id.TB,
              site: sites.b,
              path: "/to-another",
              kind: "page",
              body: {
                blocks: [{ label: "Home", href: `https://${hosts.a3}/` }],
              },
            }),
          };

          await applyAgain();
          const statuses: Record<string, string | undefined> = {};

          for (const [key, release] of Object.entries(kept)) {
            statuses[key] = await status(release);
          }

          return statuses;
        });

        expect(result).toEqual({
          outside: "live",
          core: "live",
          otherOrganization: "live",
        });
      });

      it("keeps links from either Site to a home whose organization fund has closed", async () => {
        const result = await inCase(async () => {
          await db.query(
            `insert into public.funds (id, tenant_id, legal_entity_id, name, is_active, fund_kind, public_visibility, missionary_id)
             values ($1, $2, $2, 'Home fund', true, 'organization', 'listed', null)`,
            [homeFund, id.TA],
          );
          await asStored(
            "update public.site_releases set referenced_fund_ids = array[$2::uuid] where id = $1",
            [releases["a /"], homeFund],
          );
          await db.query(
            "update public.funds set is_active = false where id = $1",
            [homeFund],
          );
          const own = await linker(sites.a, "/to-own-home", "/");

          const away = await linker(
            sites.a2,
            "/to-first",
            `https://${hosts.a}`,
          );

          await applyAgain();

          return { own: await status(own), away: await status(away) };
        });

        expect(result).toEqual({ own: "live", away: "live" });
      });

      it("holds a fund close, a party or worker change and a publication until it commits", async () => {
        const other = new Client({ connectionString: ADMIN_URL });
        await other.connect();

        try {
          const tried = await inCase(async () => {
            await applyAgain();
            const answers: Record<string, string> = {};

            for (const [table, column] of [
              ["funds", "is_active"],
              ["parties", "do_not_publish"],
              ["missionaries", "party_id"],
              ["site_release_heads", "status"],
            ] as const) {
              await other.query("begin");
              await other.query("set local lock_timeout = '200ms'");
              answers[table] = await other
                .query(
                  `update public.${table} set ${column} = ${column} where false`,
                )
                .then(() => "ran")
                .catch(
                  (error: unknown) => pgError(error).code ?? String(error),
                );
              await other.query("rollback");
            }

            return answers;
          });

          expect(tried).toEqual({
            funds: "55P03",
            parties: "55P03",
            missionaries: "55P03",
            site_release_heads: "55P03",
          });
        } finally {
          await other.end();
        }
      });
    });
  },
);
