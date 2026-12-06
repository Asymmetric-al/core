import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { PERMANENT_PUBLIC_PAGE_SEGMENTS } from "@asym/lib/cms/public-page";
import { readCoreLinkTargets } from "@asym/lib/payments/checkout-designations";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  fixtureIds,
  fixtureSql,
  migration,
} from "./harness";
import { insertRelease } from "./public-admission-fixture";
import { claimSql } from "../issue-2676/site-fixture";
import { fixtureSessionId } from "../shared/provider-session";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const SITE_READ = "public.read_public_site(text)";
const WEBSITE_HOST = "public.organization_website_host()";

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

type Answer<T> = { rows: T[] } | { code: string };

describe.skipIf(!ADMIN_URL)(
  "AL-2680 WP7 4e part 2: the Site's own name and menu, the organization's website address and the freed page names (real database, rolled back)",
  { timeout: 120_000 },
  () => {
    const id = fixtureIds();
    const db = new pg.Client({ connectionString: ADMIN_URL });
    const notices: string[] = [];
    const hosts = {
      a: `a.${id.TA}.example.org`,
      a2: `a2.${id.TA}.example.org`,
      b: `b.${id.TB}.example.org`,
      unknown: `unknown.${id.TA}.example.org`,
    };
    const sites = { a: "", a2: randomUUID(), b: "" };
    const both = { user: randomUUID(), a: randomUUID(), b: randomUUID() };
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
        return { code: (error as { code?: string }).code ?? String(error) };
      } finally {
        await db.query("rollback to savepoint attempt");
      }
    };

    const asAnon = <T>(sql: string, params: unknown[] = []) =>
      attempt<T>(async () => {
        await db.query("set local role anon");
        return (await db.query(sql, params)).rows as T[];
      });

    const asPerson = <T>(
      user: string,
      headers: Record<string, string>,
      sql: string,
    ) =>
      attempt<T>(async () => {
        const session = await fixtureSessionId(db, "authenticated", user);
        await db.query("set local role authenticated");
        await db.query(
          `select set_config('request.jwt.claims', $1, true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', $2, true)`,
          [
            JSON.stringify({
              session_id: session,
              sub: user,
              role: "authenticated",
            }),
            JSON.stringify(headers),
          ],
        );
        return (await db.query(sql)).rows as T[];
      });

    const after = async <T>(
      change: string[],
      read: () => Promise<T>,
      replica = false,
    ): Promise<T> => {
      await db.query("savepoint change");
      try {
        if (replica)
          await db.query("set local session_replication_role = replica");
        for (const statement of change) await db.query(statement);
        if (replica)
          await db.query("set local session_replication_role = origin");
        return await read();
      } finally {
        await db.query("rollback to savepoint change");
      }
    };

    const site = (host: string) =>
      asAnon<{ name: string; navigation: unknown }>(
        "select * from public.read_public_site($1)",
        [host],
      );
    const website = (user: string, headers: Record<string, string>) =>
      asPerson<{ host: string }>(
        user,
        headers,
        "select * from public.organization_website_host()",
      );
    const pagePath = async (slug: string) =>
      (
        await db.query<{ path: string | null }>(
          "select private.normalize_site_page_path($1) as path",
          [slug],
        )
      ).rows[0]!.path;
    const shape = async (signature: string) =>
      (
        await db.query(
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
      if (known || found.length === 0)
        await db.query(
          "insert into public.sites (id, tenant_id, name, is_default, status) values ($1, $2, $3, $4, 'active')",
          [siteId, tenant, name, !known],
        );
      else
        await db.query("update public.sites set name = $2 where id = $1", [
          siteId,
          name,
        ]);
      await db.query(claimSql({ host, tenant, site: siteId }));
      await db.query(
        "update public.sites set primary_domain = $2 where id = $1",
        [siteId, host],
      );
      return siteId;
    };

    beforeAll(async () => {
      text = await Promise.resolve()
        .then(() => readFileSync(migration("_wp7_4e_2_site_reads"), "utf8"))
        .catch(() => "");
      await db.connect();
      db.on("notice", (notice) => notices.push(notice.message ?? ""));
      await db.query("begin");
      await db.query(fixtureSql(id));
      sites.a = await placeSite(id.TA, "Hope A", hosts.a);
      sites.a2 = await placeSite(id.TA, "A second", hosts.a2, sites.a2);
      sites.b = await placeSite(id.TB, "Mission B", hosts.b);

      await db.query(
        "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'acc2680-site-' || $1::text || '@example.test', now())",
        [both.user],
      );
      await db.query(
        `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, revoked_at) values
           ($1, $3, $4, 'donor', null, true, null),
           ($2, $3, $5, 'donor', null, true, null)`,
        [both.a, both.b, both.user, id.TA, id.TB],
      );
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

      const publisher = { user: id.UST, assignment: id.mST };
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
        expect(await shape(SITE_READ)).toEqual([
          {
            owner: "postgres",
            volatility: "s",
            definer: true,
            config: ['search_path=""'],
            names: ["p_host", "name", "navigation"],
            modes: ["i", "t", "t"],
            arguments: "p_host text",
            anon: true,
            authenticated: true,
            service_role: true,
            public: false,
          },
        ]);
      });

      it("answers the Site's name and its live menu for the name admission answers", async () => {
        expect(await site(hosts.a)).toEqual({
          rows: [{ name: "Hope A", navigation: MENU_A }],
        });
      });

      it("reads the name as admission does, whatever its case or port", async () => {
        expect(await site(`${hosts.a.toUpperCase()}:443`)).toEqual({
          rows: [{ name: "Hope A", navigation: MENU_A }],
        });
      });

      it("answers each name for its own Site: a second Site of the same organization has its own name and menu", async () => {
        expect(await site(hosts.a2)).toEqual({
          rows: [{ name: "A second", navigation: MENU_A2 }],
        });
      });

      it("never answers one organization's Site for another's name, and nothing for an unknown name", async () => {
        expect(await site(hosts.b)).toEqual({
          rows: [{ name: "Mission B", navigation: MENU_B }],
        });
        expect(await site(hosts.unknown)).toEqual({ rows: [] });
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
          expect(await after([change()], () => site(host()), true)).toEqual({
            rows: [],
          });
        },
      );
    });

    describe("the organization's website address, to a signed-in person of that organization", () => {
      it("is a postgres-owned STABLE definer with an empty search path, no argument and one column, executable by authenticated alone", async () => {
        expect(await shape(WEBSITE_HOST)).toEqual([
          {
            owner: "postgres",
            volatility: "s",
            definer: true,
            config: ['search_path=""'],
            names: ["host"],
            modes: ["t"],
            arguments: "",
            anon: false,
            authenticated: true,
            service_role: false,
            public: false,
          },
        ]);
      });

      it("refuses anon", async () => {
        expect(
          await asAnon("select * from public.organization_website_host()"),
        ).toEqual({ code: "42501" });
      });

      it("answers a donor the default Site's address of the organization the request names, on that person's one live membership there", async () => {
        expect(await website(id.UMR, { "x-asym-tenant": id.TA })).toEqual({
          rows: [{ host: hosts.a }],
        });
      });

      it("answers staff the same address", async () => {
        expect(
          await website(id.UST, {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mST,
          }),
        ).toEqual({ rows: [{ host: hosts.a }] });
      });

      it("answers a person of two organizations the address of the one the request names, and nothing when it names no organization", async () => {
        expect(await website(both.user, { "x-asym-tenant": id.TA })).toEqual({
          rows: [{ host: hosts.a }],
        });
        expect(await website(both.user, { "x-asym-tenant": id.TB })).toEqual({
          rows: [{ host: hosts.b }],
        });
        expect(
          await website(both.user, {
            "x-asym-tenant": id.TB,
            "x-asym-assignment": both.b,
          }),
        ).toEqual({ rows: [{ host: hosts.b }] });
        expect(
          await website(both.user, { "x-asym-assignment": both.b }),
        ).toEqual({ rows: [] });
        expect(await website(both.user, {})).toEqual({ rows: [] });
      });

      it("never answers organization A's address to a person of B alone, whether the request names A or one of A's membership rows", async () => {
        expect(await website(id.UMBO, { "x-asym-tenant": id.TA })).toEqual({
          rows: [],
        });
        expect(
          await website(id.UMBO, {
            "x-asym-tenant": id.TA,
            "x-asym-assignment": id.mMRD,
          }),
        ).toEqual({ rows: [] });
        expect(await website(id.UMBO, { "x-asym-tenant": id.TB })).toEqual({
          rows: [{ host: hosts.b }],
        });
      });

      it.each([
        [
          "the default Site's name is no longer active",
          () =>
            `update public.site_domains set activation_proved_at = null, activation_proved_by = null where host = '${hosts.a}'`,
        ],
        [
          "the organization is suspended",
          () =>
            `update public.tenants set status = 'suspended' where id = '${id.TA}'`,
        ],
        [
          "the default Site has no address",
          () =>
            `update public.sites set primary_domain = null where id = '${sites.a}'`,
        ],
      ])(
        "answers nothing once %s, and never another Site's address instead",
        async (_, change) => {
          expect(
            await after(
              [change()],
              () => website(id.UMR, { "x-asym-tenant": id.TA }),
              true,
            ),
          ).toEqual({ rows: [] });
        },
      );
    });

    describe("the field policies", () => {
      it("makes sites.name visible on the public surface and sites.primary_domain on the donor surface, five rows each, categories unchanged", async () => {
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
          "name mission_control": "contact v--",
          "name donor": "contact ---",
          "name missionary": "contact ---",
          "name public": "contact v--",
          "name export": "contact ---",
          "primary_domain mission_control": "internal v--",
          "primary_domain donor": "internal v--",
          "primary_domain missionary": "internal ---",
          "primary_domain public": "internal ---",
          "primary_domain export": "internal ---",
        });
      });

      it("shows nothing else of a Site off Mission Control, and no name of it: site_domains.host stays on Mission Control alone", async () => {
        const { rows } = await db.query(
          `select record_type, field_key, surface
             from public.field_policies
            where tenant_id is null
              and (record_type = 'sites' or (record_type = 'site_domains' and field_key = 'host'))
              and surface <> 'mission_control'
              and (visible or editable or exportable)`,
        );
        expect(
          rows
            .map((r) => `${r.record_type}.${r.field_key} ${r.surface}`)
            .sort(),
        ).toEqual(["sites.name public", "sites.primary_domain donor"]);
      });

      it("anon holds no privilege on the tables the two reads read", async () => {
        const { rows } = await db.query(
          `select c.relname, p.privilege
             from pg_catalog.pg_roles as r
            cross join pg_catalog.pg_class as c
            cross join pg_catalog.unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) as p(privilege)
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

    describe("the page names: give as one segment and donate are free; missionaries, workers, funds, projects and care stay reserved", () => {
      it.each([
        ["give", "/give"],
        ["donate", "/donate"],
        ["donate/monthly", "/donate/monthly"],
        ["give/monthly", null],
        ["missionaries", null],
        ["missionaries/x", null],
        ["workers", null],
        ["funds", null],
        ["projects", null],
        ["care", null],
        ["about-us", "/about-us"],
        ["home", "/"],
      ])("the page path of %s is %s", async (slug, want) => {
        expect(await pagePath(slug)).toBe(want);
      });

      it("reserves exactly the first segments TypeScript reserves", async () => {
        const { rows } = await db.query<{ definition: string }>(
          "select pg_catalog.pg_get_functiondef('private.normalize_site_page_path(text)'::regprocedure) as definition",
        );
        const list = /v_first = ANY \(ARRAY\[([\s\S]*?)\]\)/.exec(
          rows[0]!.definition,
        )?.[1];
        expect(list).toBeTruthy();
        expect(
          Array.from(list!.matchAll(/'([^']+)'/g), (m) => m[1]!).sort(),
        ).toEqual([...PERMANENT_PUBLIC_PAGE_SEGMENTS].sort());
      });

      it.each([
        ["/give", ["/give"]],
        ["/give/monthly", []],
        ["/donate", ["/donate"]],
        ["/donate/monthly", ["/donate/monthly"]],
        ["/missionaries", []],
        ["/workers", []],
      ])(
        "both link parsers read %s as the page paths %j",
        async (href, want) => {
          const { rows } = await db.query<{ page_paths: string[] }>(
            "select page_paths from private.extract_core_links_from_body($1::uuid, pg_catalog.jsonb_build_object('href', $2::text))",
            [id.TA, href],
          );
          expect(rows[0]!.page_paths).toEqual(want);
          expect(readCoreLinkTargets(href, new Set()).pagePaths).toEqual(want);
        },
      );

      it.each([
        ["/give", "a /give"],
        ["/donate/monthly", "a /donate/monthly"],
        ["/give/monthly", null],
      ])("admission answers a live page at %s: %s", async (path, key) => {
        expect(
          await asAnon(
            "select release_id from public.admit_public_request($1, $2)",
            [hosts.a, path],
          ),
        ).toEqual({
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

      it("its way back undoes it, and applying it again raises nothing and counts the live pages it frees and those it still refuses", async () => {
        await db.query("savepoint again");
        try {
          const drops = Array.from(
            text.matchAll(/^-- {3}(DROP FUNCTION .+;)$/gm),
            (m) => m[1]!,
          );
          expect(drops).toHaveLength(2);
          const restore = /^-- {3}(UPDATE public\.field_policies[\s\S]*?;)$/m
            .exec(text)?.[1]
            ?.replace(/\n--\s+/g, " ");
          expect(restore).toBeTruthy();
          const before =
            /CREATE OR REPLACE FUNCTION private\.normalize_site_page_path\(p_slug TEXT\)[\s\S]*?\n\$\$;/.exec(
              readFileSync(
                migration("_wp7_restriction_rescreen_linear"),
                "utf8",
              ),
            )![0];
          for (const statement of [...drops, restore!, before])
            await db.query(statement);

          expect(await shape(SITE_READ)).toEqual([]);
          expect(await shape(WEBSITE_HOST)).toEqual([]);
          expect(await pagePath("give")).toBeNull();
          expect(await pagePath("donate")).toBeNull();
          const shown = await db.query(
            `select count(*)::int as n from public.field_policies
              where tenant_id is null and record_type = 'sites' and surface <> 'mission_control' and visible`,
          );
          expect(shown.rows[0]!.n).toBe(0);

          const counted = (
            await db.query<{ freed: number; refused: number }>(
              `select (count(*) filter (where path = '/give' or pg_catalog.split_part(path, '/', 2) = 'donate'))::int as freed,
                      (count(*) filter (where pg_catalog.split_part(path, '/', 2) = 'give' and path <> '/give'))::int as refused
                 from public.site_release_heads
                where status = 'live' and doc_kind = 'page'`,
            )
          ).rows[0]!;
          expect(counted.freed).toBeGreaterThanOrEqual(2);
          expect(counted.refused).toBeGreaterThanOrEqual(1);

          notices.length = 0;
          await db.query(
            text.replace(/^BEGIN;$/m, "").replace(/^COMMIT;$/m, ""),
          );
          const found = notices
            .map((message) => FREED_NOTICE.exec(message))
            .filter((match) => match !== null);
          expect(found, notices.join("\n")).toHaveLength(1);
          expect([Number(found[0]![1]), Number(found[0]![2])]).toEqual([
            counted.freed,
            counted.refused,
          ]);
          expect(await pagePath("give")).toBe("/give");
          expect(await site(hosts.a)).toEqual({
            rows: [{ name: "Hope A", navigation: MENU_A }],
          });
        } finally {
          await db.query("rollback to savepoint again");
        }
      });
    });
  },
);
