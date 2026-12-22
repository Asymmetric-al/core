import { proveOnlyProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { ALL_SURFACES, HOME_SURFACES, claimSql } from "./site-fixture";
import {
  readColumn,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";

const COMMANDS = [
  "create_site(uuid,text)",
  "set_site_status(uuid,uuid,text)",
  "set_account_brand(uuid,text)",
  "designate_home(uuid,text)",
];

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "Sites, claimed names and the home record through PostgREST",
  () => {
    const tenant = randomUUID();
    const membership = randomUUID();
    const site = randomUUID();
    const home = randomUUID();

    const host = `ready.${tenant}.example.org`;
    let db: Client | undefined;
    let user: string | undefined;
    let token: string;
    let created: string | undefined;

    async function api(
      path: string,
      key: string,
      bearer: string,
      body?: Record<string, string | boolean>,
      method?: string,
    ) {
      return await fetch(`${url}/${path}`, {
        method: method ?? (body ? "POST" : "GET"),
        headers: {
          apikey: key,
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          "x-asym-tenant": tenant,
          "x-asym-assignment": membership,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    }

    const rpc = (
      name: string,
      key: string,
      bearer: string,
      args: Record<string, string>,
    ) => api(`rest/v1/rpc/${name}`, key, bearer, args);

    const args = () => ({
      create_site: { p_tenant_id: tenant, p_name: "Second Site" },
      set_site_status: {
        p_tenant_id: tenant,
        p_site_id: created ?? site,
        p_status: "inactive",
      },
      set_account_brand: { p_tenant_id: tenant, p_display_name: "Renamed" },
      designate_home: { p_tenant_id: tenant, p_host: host },
    });

    async function prepareSiteFixture() {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      const credentials = {
        email: `wp3-sites-${tenant}@example.test`,
        password: randomUUID(),
      };

      const signup = await api("auth/v1/admin/users", service, service, {
        ...credentials,
        email_confirm: true,
      });

      expect(signup.ok, `Auth fixture status: ${signup.status}`).toBe(true);
      user = readText(readColumn(await signup.json(), "id"));

      const login = await api(
        "auth/v1/token?grant_type=password",
        anon,
        anon,
        credentials,
      );

      expect(login.ok, `Sign-in status: ${login.status}`).toBe(true);
      token = readText(readColumn(await login.json(), "access_token"));
      db = new Client({ connectionString: database });
      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants(id,name,slug) values ($1,'Sites fixture',$1::uuid::text)",
          [tenant],
        );
        await db.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin) values ($1,$2,$3,'staff','development',true)",
          [membership, user, tenant],
        );
        await db.query(
          "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,'Default',true)",
          [site, tenant],
        );
        await db.query(
          "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2)",
          [home, tenant],
        );
        await db.query(
          "insert into public.donor_account_brands(tenant_id,display_name) values ($1,'Sites fixture')",
          [tenant],
        );
        await db.query(
          "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'Sites fixture')",
          [tenant],
        );
        await db.query(claimSql({ host, tenant, site, proofs: 5 }));
        await proveOnlyProviderSession(db, user, tenant);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }

    beforeAll(prepareSiteFixture);

    async function cleanUpSiteFixture() {
      try {
        if (db) {
          await db.query("begin");

          try {
            for (const table of [
              "private.domain_onboarding_enabled_tenants",
              "public.audit_logs",
              "private.staff_session_proofs",
              "public.donor_account_brands",
              "public.donor_portal_hosts",
              "public.site_domains",
              "public.sites",
              "authz.memberships",
            ]) {
              await db.query(`delete from ${table} where tenant_id=$1`, [
                tenant,
              ]);
            }

            await db.query("delete from public.tenants where id=$1", [tenant]);
            await db.query("commit");
          } catch (error) {
            await db.query("rollback");
            throw error;
          } finally {
            await db.end();
          }
        }
      } finally {
        if (user && service) {
          expect(
            (
              await api(
                `auth/v1/admin/users/${user}`,
                service,
                service,
                undefined,
                "DELETE",
              )
            ).ok,
          ).toBe(true);
        }
      }
    }

    afterAll(cleanUpSiteFixture);

    it("lets anon resolve a ready name and call none of the commands", async () => {
      assert(anon !== undefined);

      const lookup = await rpc("resolve_verified_host", anon, anon, {
        p_host: host.toUpperCase(),
      });

      expect(lookup.status).toBe(200);
      await expect(lookup.json()).resolves.toMatchObject([
        {
          tenant_id: tenant,
          site_id: site,
          surfaces: ALL_SURFACES,
          state: "ready",
          is_home: false,
        },
      ]);

      for (const [name, body] of Object.entries(args())) {
        const response = await rpc(name, anon, anon, body);
        expect(response.status, name).not.toBe(200);
        expect(readColumn(await response.json(), "code"), name).toBe("42501");
      }
    });

    it("gives service_role no command and PUBLIC no lookup (D-18: AL-2676: the grantee list is sorted by name)", async () => {
      assert(service !== undefined);
      assert(db !== undefined);

      for (const [name, body] of Object.entries(args())) {
        const response = await rpc(name, service, service, body);
        expect(response.status, name).not.toBe(200);
        expect(readColumn(await response.json(), "code"), name).toBe("42501");
      }

      const grants = await db.query(
        `select f.name, r.role_name, has_function_privilege(r.role_name, f.name::regprocedure, 'EXECUTE') as granted
           from unnest($1::text[]) f(name) cross join unnest(array['anon','service_role','authenticated']) r(role_name)
          order by 1, 2`,
        [COMMANDS.flatMap((fn) => [`public.${fn}`, `tenant_guard.${fn}`])],
      );

      expect(
        grants.rows.filter(
          (row) =>
            readColumn(row, "granted") !==
            (readColumn(row, "role_name") === "authenticated"),
        ),
      ).toEqual([]);

      const lookupAcl = await db.query(
        `select coalesce(array_agg(case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end order by case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end), '{}') as grantees
           from pg_proc p, aclexplode(p.proacl) a
          where p.oid = 'public.resolve_verified_host(text)'::regprocedure and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner`,
      );

      expect(readColumn(lookupAcl.rows[0], "grantees")).toEqual([
        "anon",
        "authenticated",
        "service_role",
      ]);
    });

    it("gives no role any privilege on the generation sequence on the Supabase image", async () => {
      assert(db !== undefined);

      const granted = await db.query(
        `select role_name, privilege from unnest(array['public','anon','authenticated','service_role','tenant_guard']) role_name
           cross join unnest(array['USAGE','SELECT','UPDATE']) privilege
          where has_sequence_privilege(role_name,'public.site_domains_generation_seq',privilege)`,
      );

      expect(granted.rows).toEqual([]);
    });

    it("refuses direct reads of the four tables to anon, a signed-in administrator and service_role", async () => {
      assert(anon !== undefined);
      assert(service !== undefined);

      for (const table of [
        "sites",
        "site_domains",
        "donor_portal_hosts",
        "donor_account_brands",
      ]) {
        for (const [label, key, bearer] of [
          ["anon", anon, anon],
          ["administrator", anon, token],
          ["service_role", service, service],
        ] satisfies [string, string, string][]) {
          if (
            label === "service_role" &&
            (table === "site_domains" || table === "sites")
          ) {
            continue;
          }

          const response = await api(
            `rest/v1/${table}?select=tenant_id&tenant_id=eq.${tenant}`,
            key,
            bearer,
          );

          const body = readRow(await response.json());
          expect(response.status, `${label} ${table}`).not.toBe(200);
          expect(body.code, `${label} ${table}`).toBe("42501");
        }
      }
    });

    it("lets service_role read only the generation and organization of a verified name, nothing else of it (AL-2671 N4 2a; base: every column refused, 42501)", async () => {
      assert(service !== undefined);

      const granted = await api(
        `rest/v1/site_domains?select=generation,tenant_id&tenant_id=eq.${tenant}`,
        service,
        service,
      );

      expect(granted.status).toBe(200);

      for (const columns of ["host", "*", "tenant_id,host"]) {
        const response = await api(
          `rest/v1/site_domains?select=${columns}&tenant_id=eq.${tenant}`,
          service,
          service,
        );

        expect(response.status, columns).not.toBe(200);
        expect(readColumn(await response.json(), "code"), columns).toBe(
          "42501",
        );
      }
    });

    it("lets service_role read only the id and organization of a Site, nothing else of it (AL-2671 N5 part 2: the anchor of a mailed link asked for from an entry Site; base: every column refused, 42501)", async () => {
      assert(service !== undefined);

      const granted = await api(
        `rest/v1/sites?select=id,tenant_id&tenant_id=eq.${tenant}`,
        service,
        service,
      );

      expect(granted.status).toBe(200);

      for (const columns of ["name", "*", "tenant_id,status"]) {
        const response = await api(
          `rest/v1/sites?select=${columns}&tenant_id=eq.${tenant}`,
          service,
          service,
        );

        expect(response.status, columns).not.toBe(200);
        expect(readColumn(await response.json(), "code"), columns).toBe(
          "42501",
        );
      }
    });

    it("runs each command for the administrator through PostgREST with both request headers, and refuses home designation, which is closed to organization names", async () => {
      assert(anon !== undefined);

      const call = async (name: keyof ReturnType<typeof args>) => {
        const response = await rpc(name, anon, token, args()[name]);
        const body = readRow(await response.json());
        expect(
          response.status,
          `${name}: ${body.message === undefined ? "" : readText(body.message)}`,
        ).toBe(200);

        return body;
      };

      const second = await call("create_site");
      expect(second).toMatchObject({
        tenant_id: tenant,
        is_default: false,
        status: "active",
        primary_domain: null,
      });
      created = readText(second.id);
      await expect(call("set_site_status")).resolves.toMatchObject({
        id: created,
        status: "inactive",
      });
      await expect(call("set_account_brand")).resolves.toEqual({
        tenant_id: tenant,
        display_name: "Renamed",
      });

      const designated = await rpc(
        "designate_home",
        anon,
        token,
        args().designate_home,
      );

      expect(designated.status).toBe(403);
      expect(readColumn(await designated.json(), "code")).toBe("42501");

      const lookup = await rpc("resolve_verified_host", anon, anon, {
        p_host: host,
      });

      expect(lookup.status).toBe(200);
      await expect(lookup.json()).resolves.toMatchObject([
        { tenant_id: tenant, site_id: site, is_home: false },
      ]);
    });
  },
);

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "The home read through PostgREST (WP3b part 2)",
  () => {
    const tenant = randomUUID();
    const site = randomUUID();
    const homeRecord = randomUUID();

    const homeHost = `home.${tenant}.example.org`;
    const siteHost = `site.${tenant}.example.org`;
    let db: Client | undefined;

    const homeRead = (host: string) => {
      assert(anon !== undefined);

      return fetch(`${url}/rest/v1/rpc/resolve_home_host`, {
        method: "POST",
        headers: {
          apikey: anon,
          Authorization: `Bearer ${anon}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ p_host: host }),
      });
    };

    beforeAll(async () => {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      db = new Client({ connectionString: database });
      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants(id,name,slug) values ($1,'Home read fixture',$1::uuid::text)",
          [tenant],
        );
        await db.query(
          "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,'Default',true)",
          [site, tenant],
        );
        await db.query(
          claimSql({ host: homeHost, tenant, surfaces: HOME_SURFACES }),
        );
        await db.query(
          claimSql({ host: siteHost, tenant, site, surfaces: ["website"] }),
        );
        await db.query(
          "insert into public.donor_portal_hosts(id,tenant_id,primary_domain) values ($1,$2,$3)",
          [homeRecord, tenant, homeHost],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    });

    afterAll(async () => {
      if (!db) {
        return;
      }

      await db.query("begin");

      try {
        for (const table of [
          "public.donor_portal_hosts",
          "public.site_domains",
          "public.sites",
        ]) {
          await db.query(`delete from ${table} where tenant_id=$1`, [tenant]);
        }

        await db.query("delete from public.tenants where id=$1", [tenant]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      } finally {
        await db.end();
      }
    });

    it("lets anon read the home of an active Site name, 200 with the one row, and [] for the home itself", async () => {
      const response = await homeRead(siteHost.toUpperCase());
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual([
        { primary_domain: homeHost },
      ]);
      const itself = await homeRead(homeHost);
      expect(itself.status).toBe(200);
      await expect(itself.json()).resolves.toEqual([]);
    });

    it("gives PUBLIC no EXECUTE on the home read", async () => {
      assert(db !== undefined);

      const acl = await db.query(
        `select coalesce(array_agg(g.grantee order by g.grantee), '{}') as grantees
           from (select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end as grantee
                   from pg_proc p, aclexplode(p.proacl) a
                  where p.oid = 'public.resolve_home_host(text)'::regprocedure
                    and a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner) g`,
      );

      expect(readColumn(acl.rows[0], "grantees")).not.toContain("PUBLIC");
      expect(readColumn(acl.rows[0], "grantees")).toEqual([
        "anon",
        "authenticated",
        "service_role",
      ]);
    });
  },
);

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "Mission Control's Sites read and routes on the person's own token (WP3b part 3, T2)",
  () => {
    const tenant = randomUUID();
    const membership = randomUUID();
    const site = randomUUID();
    const home = randomUUID();
    const other = randomUUID();
    const otherSite = randomUUID();
    const otherHome = randomUUID();
    const forgedAssignment = randomUUID();

    const ENV_KEYS = [
      "NEXT_PUBLIC_SUPABASE_URL",
      "NEXT_PUBLIC_SUPABASE_ANON_KEY",
      "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
    ] as const;

    const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};
    let db: Client | undefined;
    let user: string | undefined;
    let token = "";
    let forged = false;

    type Handler = (
      request: import("next/server").NextRequest,
    ) => Promise<Response>;

    let routes:
      | { read: Handler; create: Handler; status: Handler; brand: Handler }
      | undefined;

    const failures: unknown[] = [];
    const send = globalThis.fetch;

    async function loadRoutes() {
      if (routes) {
        return routes;
      }

      const transport: typeof fetch = async (input, init) => {
        try {
          const req = new Request(input, init);
          const address = new URL(req.url);

          if (!url || address.origin !== new URL(url).origin) {
            throw new Error("Unexpected site request origin");
          }

          if (
            forged &&
            address.pathname === "/rest/v1/rpc/current_user_assignments"
          ) {
            if (
              req.headers.get("authorization") !== `Bearer ${token}` ||
              req.headers.get("apikey") !== anon ||
              req.method !== "POST"
            ) {
              throw new Error("Wrong site assignment reader");
            }

            return Response.json([
              {
                id: forgedAssignment,
                user_id: user,
                tenant_id: other,
                role: "staff",
                staff_role: "development",
                is_tenant_admin: true,
                updated_at: "1",
              },
            ]);
          }

          return await send(req);
        } catch (error) {
          failures.push(error);
          throw error;
        }
      };

      vi.stubGlobal("fetch", transport);

      const settings =
        await import("../../../../packages/api/src/admin/sites/settings");

      const status =
        await import("../../../../packages/api/src/admin/sites/status");

      const brand =
        await import("../../../../packages/api/src/admin/sites/brand");

      routes = {
        read: settings.GET,
        create: settings.POST,
        status: status.POST,
        brand: brand.POST,
      };

      return routes;
    }

    const routeRequest = async (
      path: string,
      body?: Record<string, string | boolean>,
    ) => {
      const { NextRequest } = await import("next/server");

      return new NextRequest(`http://localhost${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          "x-asym-role-class": "staff",
          "x-asym-tenant": forged ? other : tenant,
          "x-asym-assignment": forged ? forgedAssignment : membership,
          authorization: `Bearer ${token}`,
          ...(body && { "content-type": "application/json" }),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    };

    const rpcAs = (key: string, bearer: string) =>
      fetch(`${url}/rest/v1/rpc/tenant_site_settings`, {
        method: "POST",
        headers: {
          apikey: key,
          Authorization: `Bearer ${bearer}`,
          "Content-Type": "application/json",
          "x-asym-tenant": tenant,
          "x-asym-assignment": membership,
        },
        body: JSON.stringify({ p_tenant_id: tenant }),
      });

    const sitesOf = async (tenantId: string) => {
      assert(db !== undefined);

      return readRows(
        (
          await db.query(
            "select id::text, name, is_default, status, primary_domain from public.sites where tenant_id=$1 order by is_default desc, name, id",
            [tenantId],
          )
        ).rows,
      );
    };

    const siteSettingsOf = async (tenantId: string) => {
      assert(db !== undefined);

      return readRows(
        (
          await db.query(
            "select id::text, name, is_default, status, primary_domain, footer_credit from public.sites where tenant_id=$1 order by is_default desc, name, id",
            [tenantId],
          )
        ).rows,
      );
    };

    async function prepareSiteFixture() {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      const authApi = (
        path: string,
        key: string,
        body: Record<string, string | boolean>,
      ) =>
        fetch(`${url}/auth/v1/${path}`, {
          method: "POST",
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
        });

      const credentials = {
        email: `wp3-site-settings-${tenant}@example.test`,
        password: randomUUID(),
      };

      const signup = await authApi("admin/users", service, {
        ...credentials,
        email_confirm: true,
      });

      expect(signup.ok, `Auth fixture status: ${signup.status}`).toBe(true);
      user = readText(readColumn(await signup.json(), "id"));

      const login = await authApi(
        "token?grant_type=password",
        anon,
        credentials,
      );

      expect(login.ok, `Sign-in status: ${login.status}`).toBe(true);
      token = readText(readColumn(await login.json(), "access_token"));
      db = new Client({ connectionString: database });
      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants(id,name,slug) values ($1,'Site settings fixture',$1::uuid::text),($2,'Site settings other',$2::uuid::text)",
          [tenant, other],
        );
        await db.query(
          "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin) values ($1,$2,$3,'staff','development',true)",
          [membership, user, tenant],
        );
        await db.query(
          "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,'Default',true),($3,$4,'Other default',true)",
          [site, tenant, otherSite, other],
        );
        await db.query(
          "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2),($3,$4)",
          [home, tenant, otherHome, other],
        );
        await db.query(
          "insert into public.donor_account_brands(tenant_id,display_name) values ($1,'Settings brand'),($2,'Other brand')",
          [tenant, other],
        );
        await proveOnlyProviderSession(db, user, tenant);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }

      for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
      }

      process.env.NEXT_PUBLIC_SUPABASE_URL = url;
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
      delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    }

    beforeAll(prepareSiteFixture);

    afterEach(() => {
      if (failures.length) {
        throw new AggregateError(failures.splice(0), "Site requests failed");
      }
    });

    async function cleanUpSiteFixture() {
      for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) {
          if (!Reflect.deleteProperty(process.env, key)) {
            throw new TypeError(`Cannot remove ${key}`);
          }
        } else {
          process.env[key] = savedEnv[key];
        }
      }

      vi.unstubAllGlobals();

      try {
        if (db) {
          await db.query("begin");

          try {
            for (const table of [
              "public.audit_logs",
              "private.staff_session_proofs",
              "public.donor_account_brands",
              "public.donor_portal_hosts",
              "public.sites",
              "authz.memberships",
            ]) {
              await db.query(
                `delete from ${table} where tenant_id = any($1::uuid[])`,
                [[tenant, other]],
              );
            }

            await db.query(
              "delete from public.tenants where id = any($1::uuid[])",
              [[tenant, other]],
            );
            await db.query("commit");
          } catch (error) {
            await db.query("rollback");
            throw error;
          } finally {
            await db.end();
          }
        }
      } finally {
        if (user && service) {
          expect(
            (
              await fetch(`${url}/auth/v1/admin/users/${user}`, {
                method: "DELETE",
                headers: {
                  apikey: service,
                  Authorization: `Bearer ${service}`,
                },
              })
            ).ok,
          ).toBe(true);
        }
      }
    }

    afterAll(cleanUpSiteFixture);

    it("reads the Sites and brand through the RPC for the signed-in administrator, and refuses anon and service_role", async () => {
      assert(anon !== undefined);
      assert(service !== undefined);
      const response = await rpcAs(anon, token);
      const body = readRow(await response.json());
      expect(
        response.status,
        body.message === undefined ? "" : readText(body.message),
      ).toBe(200);
      expect(body).toEqual({
        sites: [
          {
            id: site,
            name: "Default",
            is_default: true,
            status: "active",
            primary_domain: null,
          },
        ],
        brand: { display_name: "Settings brand" },
      });

      for (const [label, key] of [
        ["anon", anon],
        ["service_role", service],
      ] as const) {
        const refused = await rpcAs(key, key);
        expect(refused.status, label).not.toBe(200);
        expect(readColumn(await refused.json(), "code"), label).toBe("42501");
      }
    });

    it("runs the read, create, status and brand routes on the person's token, answering what the database holds", async () => {
      assert(db !== undefined);
      const { read, create, status, brand } = await loadRoutes();
      const loaded = await read(await routeRequest("/api/admin/sites"));
      expect(loaded.status).toBe(200);
      expect(loaded.headers.get("cache-control")).toBe("no-store");
      const loadedBody: unknown = await loaded.json();
      const expectedSites = await siteSettingsOf(tenant);
      expect(loadedBody).toEqual({
        sites: expectedSites,
        brand: { display_name: "Settings brand" },
      });

      const name = `Route Site ${randomUUID().slice(0, 8)}`;

      const created = await create(
        await routeRequest("/api/admin/sites", { name }),
      );

      const createdBody = readRow(await created.json());
      expect(created.status, JSON.stringify(createdBody)).toBe(201);
      const stored = (await sitesOf(tenant)).filter((row) => row.name === name);
      expect(stored).toHaveLength(1);
      expect(createdBody).toEqual({ site: stored[0] });
      expect(Object.keys(readRow(createdBody.site))).not.toContain("tenant_id");

      const before = await sitesOf(other);

      const foreign = await status(
        await routeRequest("/api/admin/sites/status", {
          siteId: otherSite,
          status: "inactive",
        }),
      );

      expect(foreign.status).toBe(404);
      expect(readColumn(await foreign.json(), "code")).toBe("SITE_NOT_FOUND");
      await expect(sitesOf(other)).resolves.toEqual(before);

      const renamed = await brand(
        await routeRequest("/api/admin/sites/brand", {
          displayName: "Renamed by route",
        }),
      );

      expect(renamed.status).toBe(200);
      await expect(renamed.json()).resolves.toEqual({
        brand: { display_name: "Renamed by route" },
      });
      expect(
        (
          await db.query(
            "select display_name from public.donor_account_brands where tenant_id=$1",
            [tenant],
          )
        ).rows,
      ).toEqual([{ display_name: "Renamed by route" }]);
    });

    it("refuses a context forged to hold sites.manage in an organization where the person has no row, from the database, writing nothing", async () => {
      assert(anon !== undefined);
      assert(db !== undefined);
      const databaseClient = db;
      const { read, create } = await loadRoutes();

      const snapshotOther = async () => ({
        sites: await sitesOf(other),
        audits: readInteger(
          readColumn(
            (
              await databaseClient.query(
                "select count(*)::int as n from public.audit_logs where tenant_id=$1",
                [other],
              )
            ).rows[0],
            "n",
          ),
        ),
      });

      const before = await snapshotOther();
      forged = true;

      try {
        const loaded = await read(await routeRequest("/api/admin/sites"));
        expect(loaded.status).toBe(403);
        expect(readColumn(await loaded.json(), "code")).toBe("NOT_PERMITTED");

        const created = await create(
          await routeRequest("/api/admin/sites", { name: "Forged Site" }),
        );

        expect(created.status).toBe(403);
        expect(readColumn(await created.json(), "code")).toBe("FORBIDDEN");
        await expect(snapshotOther()).resolves.toEqual(before);

        const direct = await fetch(`${url}/rest/v1/rpc/create_site`, {
          method: "POST",
          headers: {
            apikey: anon,
            authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "x-asym-tenant": other,
            "x-asym-assignment": forgedAssignment,
          },
          body: JSON.stringify({
            p_tenant_id: other,
            p_name: "Refused fixture",
          }),
        });

        expect(direct.status).toBe(403);
        await expect(direct.json()).resolves.toMatchObject({ code: "42501" });
      } finally {
        forged = false;
      }

      await expect(snapshotOther()).resolves.toEqual(before);
    });
  },
);
