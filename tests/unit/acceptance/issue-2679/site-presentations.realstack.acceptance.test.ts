import { isJsonValue } from "../../../../apps/admin/lib/value-guards";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { z } from "zod";
import { createProviderSession } from "../shared/provider-session";
import { randomBytes, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  test,
  vi,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB, bootCmsStack } from "./cms-harness";
import type { CmsStack } from "./cms-harness";
import {
  requireDisposableAdmin,
  setDisposableRolePassword,
} from "./disposable-cluster";
import { queryJson } from "../../../../scripts/release/lib/postgres.mjs";
import {
  readColumn,
  readInteger,
  readOptionalColumn,
  readRequiredRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

const REF = "wp6rest1sweeptestref";

type Org = { tenant: string; site: string };

type QueryOptions = {
  databaseUrl: string;
  sql: string;
  label?: string;
};

const stepModule = () =>
  import("../../../../apps/admin/src/cms/site-presentation-step");

const recordsModule = () =>
  import("../../../../scripts/cms/lib/site-presentation-records.mjs");

const sweepModule = () =>
  import("../../../../scripts/cms/sweep-site-presentations.mjs");

const releaseModule = () =>
  import("../../../../scripts/release/release-database.mjs");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2679 WP6 rest: every Site has exactly one presentation (real stack; it sets a cluster-wide role password, so it runs only on a local cluster of its own)",
  { timeout: 240_000 },
  () => {
    let s: CmsStack;
    const runtimePassword = randomBytes(24).toString("hex");

    const made: Record<"tenants" | "sites" | "users", string[]> = {
      tenants: [],
      sites: [],
      users: [],
    };

    const caller = {
      user: "",
      tenant: "",
      assignment: "",
      session: "",
    };

    beforeAll(async () => {
      requireDisposableAdmin(ADMIN_URL);
      s = await bootCmsStack();
      await setDisposableRolePassword({
        adminUrl: ADMIN_URL,
        client: s.admin,
        role: "cms_runtime",
        password: runtimePassword,
      });
    }, 180_000);

    afterAll(async () => {
      const cleanup = [
        [
          "delete from cms._pages_v where version_tenant = any($1)",
          [made.tenants],
        ],
        ["delete from cms.pages where tenant = any($1)", [made.tenants]],
        [
          "delete from cms.site_presentations where tenant = any($1) or id = any($2::uuid[])",
          [made.tenants, made.sites],
        ],
        [
          "delete from platform.tenant_provisioning where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.donor_account_brands where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.donor_portal_hosts where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.sites where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.contribution_approval_policies where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.funds where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.legal_entities where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from public.audit_logs where tenant_id = any($1::uuid[])",
          [made.tenants],
        ],
        [
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [made.users],
        ],
        [
          "delete from authz.platform_operators where user_id = any($1::uuid[])",
          [made.users],
        ],
      ] as const;

      for (const [text, values] of cleanup) {
        await s?.admin.query(text, [...values]).catch(() => undefined);
      }

      for (const user of made.users) {
        await s?.admin
          .query("delete from auth.users where id = $1", [user])
          .catch(() => undefined);
      }

      for (const tenant of made.tenants) {
        await s?.admin
          .query("delete from public.tenants where id = $1", [tenant])
          .catch(() => undefined);
      }

      if (s !== undefined) {
        await setDisposableRolePassword({
          adminUrl: ADMIN_URL,
          client: s.admin,
          role: "cms_runtime",
          password: null,
        }).catch(() => undefined);
      }

      await s?.cleanup();
    });

    async function organization(index: number): Promise<Org> {
      const tenant = randomUUID();
      const site = randomUUID();
      await s.admin.query(
        "insert into public.tenants (id, name, slug) values ($1, $2, $3)",
        [tenant, `wp6r1 ${index}`, `wp6r1-${tenant}`],
      );
      await s.admin.query(
        "insert into public.sites (id, tenant_id, name, is_default) values ($1, $2, 'Default', true)",
        [site, tenant],
      );
      made.tenants.push(tenant);
      made.sites.push(site);

      return { tenant, site };
    }

    async function threeOrganizations(): Promise<[Org, Org, Org]> {
      return [
        await organization(0),
        await organization(1),
        await organization(2),
      ];
    }

    async function administrator(tenant: string) {
      const user = randomUUID();
      const assignment = randomUUID();
      await s.admin.query("insert into auth.users (id) values ($1)", [user]);
      await s.admin.query("delete from authz.memberships where user_id = $1", [
        user,
      ]);
      await s.admin.query(
        "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, $3, 'staff', 'development', true, true)",
        [assignment, user, tenant],
      );
      made.users.push(user);
      const session = await createProviderSession(s.admin, user, tenant);
      Object.assign(caller, { user, tenant, assignment, session });
    }

    function sessionClient() {
      return {
        async rpc(
          fn: string,
          args: { p_tenant_id: string; p_touch?: boolean; p_name?: string },
        ) {
          if (!/^[a-z_][a-z0-9_]*$/.test(fn)) {
            throw new Error(`refused rpc ${fn}`);
          }

          const client = new Client({ connectionString: ADMIN_URL });
          await client.connect();

          try {
            await client.query("begin");
            await client.query("set local role authenticated");
            await client.query(
              "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', $2, true)",
              [
                JSON.stringify({
                  sub: caller.user,
                  role: "authenticated",
                  session_id: caller.session,
                }),
                JSON.stringify({
                  "x-asym-tenant": caller.tenant,
                  "x-asym-assignment": caller.assignment,
                }),
              ],
            );
            const names = Object.keys(args);

            const result = await client.query(
              `select public.${fn}(${names.map((name, index) => `${name} => $${index + 1}`).join(", ")}) as result`,
              Object.values(args),
            );

            await client.query("commit");

            return {
              data: readOptionalColumn(result.rows[0], "result") ?? null,
              error: null,
            };
          } catch (error) {
            await client.query("rollback").catch(() => undefined);
            const failure = isRecord(error) ? error : undefined;

            return {
              data: null,
              error: { code: failure?.code, message: failure?.message },
            };
          } finally {
            await client.end();
          }
        },
      };
    }

    function authFor() {
      return {
        userId: caller.user,
        email: `${caller.user}@example.org`,
        profileId: caller.user,
        tenantId: caller.tenant,
        isAuthenticated: true,
        role: "admin",
        memberships: [
          {
            tenantId: caller.tenant,
            role: "staff",
            staffRole: "development",
            isActive: true,
            isTenantAdmin: true,
          },
        ],
        assignment: {
          assignmentId: caller.assignment,
          userId: caller.user,
          tenantId: caller.tenant,
          revision: "1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: true,
        },
        assignmentDenial: null,
      };
    }

    async function signedIn() {
      const auth = authFor();
      const unexpected: unknown[] = [];

      onTestFinished(() => {
        vi.unstubAllGlobals();

        if (unexpected.length > 0) {
          throw new AggregateError(unexpected, "Unexpected site request");
        }
      });

      const transport: typeof fetch = async (input, init) => {
        try {
          const request = new Request(input, init);
          const { origin, pathname, searchParams } = new URL(request.url);

          if (
            origin !== process.env.NEXT_PUBLIC_SUPABASE_URL ||
            request.headers.get("authorization") !== "Bearer realstack"
          ) {
            throw new Error("Unexpected Site caller or origin");
          }

          if (request.method === "GET" && pathname === "/auth/v1/user") {
            return Response.json({ id: auth.userId, email: auth.email });
          }

          if (
            request.method === "GET" &&
            pathname === "/rest/v1/profiles" &&
            searchParams.get("user_id") === `eq.${auth.userId}`
          ) {
            return Response.json({ id: auth.profileId });
          }

          if (
            request.method === "POST" &&
            pathname === "/rest/v1/rpc/current_user_assignments"
          ) {
            const { assignment } = auth;

            return Response.json([
              {
                id: assignment.assignmentId,
                user_id: assignment.userId,
                tenant_id: assignment.tenantId,
                role: assignment.membershipRole,
                staff_role: assignment.staffRole,
                is_tenant_admin: assignment.isTenantAdmin,
                updated_at: assignment.revision,
              },
            ]);
          }

          const fn = pathname.slice("/rest/v1/rpc/".length);

          if (
            request.method !== "POST" ||
            !pathname.startsWith("/rest/v1/rpc/") ||
            ![
              "create_site",
              "check_staff_session",
              "tenant_site_settings_v2",
            ].includes(fn) ||
            request.headers.get("x-asym-tenant") !== caller.tenant ||
            request.headers.get("x-asym-assignment") !== caller.assignment
          ) {
            throw new Error(
              `Unexpected Site request: ${request.method} ${pathname}`,
            );
          }

          const args: unknown = await request.json();
          const tenant = z.literal(caller.tenant);

          const argumentsFor = () => {
            if (fn === "create_site") {
              return z.strictObject({
                p_tenant_id: tenant,
                p_name: z.string(),
              });
            }

            if (fn === "check_staff_session") {
              return z.strictObject({
                p_tenant_id: tenant,
                p_touch: z.boolean().optional(),
              });
            }

            return z.strictObject({ p_tenant_id: tenant });
          };

          const result = await sessionClient().rpc(
            fn,
            argumentsFor().parse(args),
          );

          return result.error
            ? Response.json(result.error, { status: 400 })
            : Response.json(result.data);
        } catch (error) {
          unexpected.push(error);
          throw error;
        }
      };

      vi.stubGlobal("fetch", transport);

      const { NextRequest } = await import("next/server");

      return (name: string) =>
        new NextRequest("http://localhost/api/admin/sites", {
          method: "POST",
          headers: {
            authorization: "Bearer realstack",
            "x-asym-role-class": "staff",
            "x-asym-tenant": caller.tenant,
            "x-asym-assignment": caller.assignment,
            "content-type": "application/json",
          },
          body: JSON.stringify({ name }),
        });
    }

    function coreReader() {
      return async (siteId: string) => {
        const { rows } = await s.admin.query<{ id: string; tenantId: string }>(
          'select id::text as id, tenant_id::text as "tenantId" from public.sites where id = $1',
          [siteId],
        );

        return rows[0] ?? null;
      };
    }

    function scoped(
      orgs: { tenants: string[]; sites: string[] },
      between?: () => void,
    ) {
      let arrays = 0;

      return (options: QueryOptions) => {
        const value: unknown = queryJson(options);

        if (!Array.isArray(value)) {
          if (!isJsonValue(value)) {
            throw new TypeError(
              "Expected JSON from the site presentation query",
            );
          }

          return value;
        }

        arrays += 1;

        const kept = readRows(value).filter(
          (row) =>
            orgs.tenants.includes(readText(row.tenant ?? row.tenantId ?? "")) ||
            orgs.sites.includes(readRowId(row)),
        );

        if (arrays === 1) {
          between?.();
        }

        return kept;
      };
    }

    const scopeOf = (orgs: Org[]) => ({
      tenants: orgs.map((org) => org.tenant),
      sites: orgs.map((org) => org.site),
    });

    async function presentationsOf(ids: string[]) {
      const { rows } = await s.admin.query<{
        id: string;
        tenant: string;
        created: string;
      }>(
        "select id::text as id, tenant, created_at::text as created from cms.site_presentations where id = any($1::uuid[]) order by id",
        [ids],
      );

      return rows;
    }

    async function presentationCount() {
      const { rows } = await s.admin.query(
        "select count(*)::int as n from cms.site_presentations",
      );

      return readInteger(readColumn(rows[0], "n"));
    }

    async function sweepInProcess(query: ReturnType<typeof scoped>) {
      const { readSitePresentationState, judgeSitePresentations } =
        await recordsModule();

      const { presentSites } = await sweepModule();

      const judged = judgeSitePresentations(
        readSitePresentationState({ databaseUrl: ADMIN_URL, query }),
      );

      const handled = await presentSites(s.payload, judged.missing, {
        log: () => undefined,
      });

      return { judged, handled };
    }

    async function releaseSettings() {
      const { readReleaseSettings } = await releaseModule();

      return readReleaseSettings({
        NODE_ENV: "test",
        RELEASE_ENVIRONMENT: "preview",
        RELEASE_SUPABASE_PROJECT_REF: REF,
        RELEASE_DATABASE_URL: ADMIN_URL,
        RELEASE_ALLOW_LOOPBACK_DATABASE: "1",
        RELEASE_CMS_RUNTIME_PASSWORD: runtimePassword,
      });
    }

    it("A's administrator creates a Site through Mission Control's Sites route: exactly one presentation, under the Site's ID and A; New page in A lists it and creates a draft", async () => {
      const a = await organization(0);
      await administrator(a.tenant);
      const post = await signedIn();

      const route =
        await import("../../../../apps/admin/app/api/admin/sites/route");

      const response = await route.POST(post("Spanish site"));
      expect(response.status).toBe(201);

      const site = {
        id: readText(readColumn(await response.json(), "site", "id")),
      };

      made.sites.push(site.id);
      expect(
        (await presentationsOf([site.id])).map(({ id, tenant }) => ({
          id,
          tenant,
        })),
      ).toEqual([{ id: site.id, tenant: a.tenant }]);

      const editor = {
        ...(await s.person(a.tenant)),
        selectedWebsite: site.id,
      };

      const listed = await s.restAs(
        editor,
        "GET",
        "/web-studio/api/site-presentations?limit=100&pagination=false&depth=0",
      );

      expect(listed.status).toBe(200);
      expect(
        z
          .array(z.looseObject({ id: z.union([z.string(), z.number()]) }))
          .parse(listed.json?.docs ?? [])
          .map((doc) => String(doc.id)),
      ).toEqual([site.id]);

      const draft = await s.restAs(
        editor,
        "POST",
        "/web-studio/api/web-studio/create-from-template",
        {
          starterKey: "standard",
          site: site.id,
          title: "Welcome",
          slug: `welcome-${randomUUID().slice(0, 8)}`,
        },
      );

      expect(draft.status, JSON.stringify(draft.json)).toBe(200);
      expect(draft.json).toMatchObject({ collectionSlug: "pages" });

      const { rows } = await s.admin.query(
        "select site_id::text as site, tenant from cms.pages where id = $1",
        [draft.json?.id],
      );

      expect(rows).toEqual([{ site: site.id, tenant: a.tenant }]);
    });

    it("with the step made to fail after create_site commits, the Site stands and is answered as created, and the next sweep gives it exactly one presentation", async () => {
      const a = await organization(0);
      await administrator(a.tenant);
      const post = await signedIn();

      const { createSitePost } =
        await import("../../../../packages/api/src/admin/sites/settings");

      const failing = createSitePost(async () => {
        throw new Error("the CMS cannot be reached");
      });

      const response = await failing(post("Second site"));
      expect(response.status).toBe(201);

      const site = {
        id: readText(readColumn(await response.json(), "site", "id")),
      };

      made.sites.push(site.id);

      const { rows } = await s.admin.query(
        "select tenant_id::text as tenant from public.sites where id = $1",
        [site.id],
      );

      expect(rows).toEqual([{ tenant: a.tenant }]);
      await expect(presentationsOf([site.id])).resolves.toEqual([]);
      const scope = { tenants: [a.tenant], sites: [a.site, site.id] };
      await sweepInProcess(scoped(scope));
      expect(
        (await presentationsOf([site.id, a.site])).map(({ id, tenant }) => ({
          id,
          tenant,
        })),
      ).toEqual(
        [site.id, a.site].sort().map((id) => ({ id, tenant: a.tenant })),
      );
    });

    it("refuses a random UUID, and a Site of B while acting for A, and writes nothing", async () => {
      const { ensureSitePresentation } = await stepModule();
      const a = await organization(0);
      const b = await organization(1);
      const readSite = coreReader();
      const before = await presentationCount();
      await expect(
        ensureSitePresentation(s.payload, {
          siteId: randomUUID(),
          readSite,
        }),
      ).rejects.toMatchObject({ reason: "not-a-site" });
      await expect(
        ensureSitePresentation(s.payload, {
          siteId: b.site,
          readSite,
          actingTenantId: a.tenant,
        }),
      ).rejects.toMatchObject({ reason: "other-organization" });
      await expect(presentationCount()).resolves.toBe(before);
      await expect(presentationsOf([a.site, b.site])).resolves.toEqual([]);
    });

    it("provisioning commits and the step does not run; the same request re-run answers created false with no Site; the sweep finds the default Site and writes one presentation; a second sweep writes nothing", async () => {
      const operator = randomUUID();
      await s.admin.query("insert into auth.users (id) values ($1)", [
        operator,
      ]);
      await s.admin.query("delete from authz.memberships where user_id = $1", [
        operator,
      ]);
      await s.admin.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'wp6r1 acceptance', 'WP6 rest acceptance operator')",
        [operator],
      );
      made.users.push(operator);
      const tag = randomUUID().slice(0, 8);

      const request = [
        `wp6r1-${tag}`,
        `Provisioned Mission ${tag}`,
        `wp6r1-${tag}`,
        `first-admin-${tag}@example.org`,
        null,
        "WP6 rest: the kill between the Core step and the CMS step",
      ];

      const provision = async () => {
        const client = new Client({ connectionString: ADMIN_URL });
        await client.connect();

        try {
          await client.query("begin");
          const session = await createProviderSession(client, operator);
          await client.query("set local role authenticated");
          await client.query(
            "select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true)",
            [
              JSON.stringify({
                session_id: session,
                sub: operator,
                role: "authenticated",
                aal: "aal2",
              }),
            ],
          );

          const { rows } = await client.query<{
            r: { tenant_id: string; created: boolean };
          }>(
            "select public.provision_tenant($1, $2, $3, $4, $5, $6) as r",
            request,
          );

          await client.query("commit");

          return readRequiredRow(rows[0]).r;
        } finally {
          await client.end();
        }
      };

      const first = await provision();
      expect(first.created).toBe(true);
      made.tenants.push(first.tenant_id);

      const { rows: defaults } = await s.admin.query(
        "select id::text as id from public.sites where tenant_id = $1 and is_default",
        [first.tenant_id],
      );

      expect(defaults).toHaveLength(1);
      const site = readRowId(defaults[0]);
      made.sites.push(site);
      await expect(presentationsOf([site])).resolves.toEqual([]);
      const again = await provision();
      expect(again).toEqual({ tenant_id: first.tenant_id, created: false });
      const scope = { tenants: [first.tenant_id], sites: [site] };
      const swept = await sweepInProcess(scoped(scope));
      expect(swept.judged.missing).toEqual([
        { id: site, tenantId: first.tenant_id },
      ]);
      const once = await presentationsOf([site]);
      expect(once.map(({ id, tenant }) => ({ id, tenant }))).toEqual([
        { id: site, tenant: first.tenant_id },
      ]);
      const second = await sweepInProcess(scoped(scope));
      expect(second.judged.missing).toEqual([]);
      expect(second.handled).toBe(0);
      await expect(presentationsOf([site])).resolves.toEqual(once);
    });

    it("two sessions run the step for one Site at once: one row, and both answer it", async () => {
      const { ensureSitePresentation } = await stepModule();
      const a = await organization(0);
      const readSite = coreReader();

      const [one, two] = await Promise.all([
        ensureSitePresentation(s.payload, {
          siteId: a.site,
          readSite,
        }),
        ensureSitePresentation(s.payload, {
          siteId: a.site,
          readSite,
        }),
      ]);

      expect(one.id).toBe(a.site);
      expect(two.id).toBe(a.site);
      await expect(presentationsOf([a.site])).resolves.toHaveLength(1);
    });

    it("a planted presentation under another tenant for a Site, and one with no Site: the release's check refuses naming each; the step refuses the first and changes nothing", async () => {
      const { ensureSitePresentation } = await stepModule();
      const { checkSitePresentations } = await releaseModule();
      const a = await organization(0);
      const b = await organization(1);
      const loose = randomUUID();
      made.sites.push(loose);
      await s.service.createSitePresentation(s.payload, {
        siteId: a.site,
        tenantId: b.tenant,
      });
      await s.service.createSitePresentation(s.payload, {
        siteId: loose,
        tenantId: a.tenant,
      });

      const query = scoped({
        tenants: [a.tenant, b.tenant],
        sites: [a.site, b.site, loose],
      });

      let refusal = "";

      try {
        checkSitePresentations({ databaseUrl: ADMIN_URL, query });
      } catch (error) {
        refusal = readText(isRecord(error) ? error.message : undefined);
      }

      expect(refusal).toContain(loose);
      expect(refusal).toMatch(
        new RegExp(`${a.site}[^;]*${b.tenant}[^;]*${a.tenant}`),
      );
      const before = await presentationsOf([a.site, b.site, loose]);
      await expect(
        ensureSitePresentation(s.payload, {
          siteId: a.site,
          readSite: coreReader(),
        }),
      ).rejects.toMatchObject({ reason: "presentation-elsewhere" });
      await expect(presentationsOf([a.site, b.site, loose])).resolves.toEqual(
        before,
      );
    });

    it("the release's sweep, in its own process as cms_runtime, gives three organizations' Sites one presentation each, and a second sweep writes nothing", async () => {
      const { sweepSitePresentations } = await releaseModule();
      const orgs = await threeOrganizations();
      const settings = await releaseSettings();
      const query = scoped(scopeOf(orgs));
      expect(
        sweepSitePresentations({ settings, query, log: () => undefined }),
      ).toEqual({ handed: 3 });
      const sites = orgs.map((org) => org.site);
      const once = await presentationsOf(sites);
      expect(once.map(({ id, tenant }) => ({ id, tenant }))).toEqual(
        [...orgs]
          .sort((left, right) => (left.site < right.site ? -1 : 1))
          .map((org) => ({ id: org.site, tenant: org.tenant })),
      );
      expect(
        sweepSitePresentations({
          settings,
          query: scoped(scopeOf(orgs)),
          log: () => undefined,
        }),
      ).toEqual({ handed: 0 });
      await expect(presentationsOf(sites)).resolves.toEqual(once);
    });

    it("where one Site has its presentation, the sweep makes only the others and leaves that one as it was", async () => {
      const { ensureSitePresentation } = await stepModule();
      const orgs = await threeOrganizations();
      await ensureSitePresentation(s.payload, {
        siteId: orgs[0].site,
        readSite: coreReader(),
      });
      const kept = await presentationsOf([orgs[0].site]);
      const swept = await sweepInProcess(scoped(scopeOf(orgs)));
      expect(swept.handled).toBe(2);
      expect(swept.judged.missing.map((site) => site.id).sort()).toEqual(
        [orgs[1].site, orgs[2].site].sort(),
      );
      await expect(presentationsOf([orgs[0].site])).resolves.toEqual(kept);
      await expect(
        presentationsOf(orgs.map((org) => org.site)),
      ).resolves.toHaveLength(3);
    });

    it("a sweep stopped after one write and run again writes the rest, with no duplicate", async () => {
      const { readSitePresentationState, judgeSitePresentations } =
        await recordsModule();

      const { presentSites } = await sweepModule();
      const orgs = await threeOrganizations();

      const judged = judgeSitePresentations(
        readSitePresentationState({
          databaseUrl: ADMIN_URL,
          query: scoped(scopeOf(orgs)),
        }),
      );

      let creates = 0;

      const stopping: Parameters<
        typeof import("../../../../apps/admin/src/cms/site-presentation-step").ensureSitePresentation
      >[0] = {
        find: s.payload.find.bind(s.payload),
        findByID: s.payload.findByID.bind(s.payload),
        delete: s.payload.delete.bind(s.payload),
        update: s.payload.update.bind(s.payload),
        create: async (args) => {
          creates += 1;

          if (creates > 1) {
            throw new Error("the runner was stopped");
          }

          return await s.payload.create(args);
        },
      };

      await expect(
        presentSites(stopping, judged.missing, {
          log: () => undefined,
        }),
      ).rejects.toThrow(/stopped/);
      await expect(
        presentationsOf(orgs.map((org) => org.site)),
      ).resolves.toHaveLength(1);
      const rerun = await sweepInProcess(scoped(scopeOf(orgs)));
      expect(rerun.handled).toBe(2);
      const all = await presentationsOf(orgs.map((org) => org.site));
      expect(all.map(({ id, tenant }) => ({ id, tenant }))).toEqual(
        [...orgs]
          .sort((left, right) => (left.site < right.site ? -1 : 1))
          .map((org) => ({ id: org.site, tenant: org.tenant })),
      );
    });

    it("a Site created between the sweep's two reads is not called an orphan, and keeps the one presentation its own step made", async () => {
      const { sweepSitePresentations } = await releaseModule();
      const a = await organization(0);
      const late = randomUUID();
      made.sites.push(late);
      const scope = { tenants: [a.tenant], sites: [a.site, late] };

      const lateRow = () =>
        z.looseObject({ row: z.string().nullable(), rows: z.number() }).parse(
          queryJson({
            databaseUrl: ADMIN_URL,
            label: "the late Site's presentation row",
            sql: `SELECT json_build_object('row', (SELECT xmin::text || '/' || created_at::text FROM cms.site_presentations WHERE id = '${late}'), 'rows', (SELECT count(*) FROM cms.site_presentations WHERE id = '${late}'))::text;`,
          }),
        );

      let before: { row: string | null; rows: number } | undefined;

      const between = () => {
        queryJson({
          databaseUrl: ADMIN_URL,
          label: "a Site and its presentation made between the reads",
          sql: `INSERT INTO public.sites (id, tenant_id, name) VALUES ('${late}', '${a.tenant}', 'Late');
INSERT INTO cms.site_presentations (id, tenant) VALUES ('${late}', '${a.tenant}');
SELECT json_build_object('made', true)::text;`,
        });
        before = lateRow();
      };

      const settings = await releaseSettings();
      expect(
        sweepSitePresentations({
          settings,
          query: scoped(scope, between),
          log: () => undefined,
        }),
      ).toEqual({ handed: 2 });
      expect(
        (await presentationsOf([a.site, late])).map(({ id, tenant }) => ({
          id,
          tenant,
        })),
      ).toEqual([a.site, late].sort().map((id) => ({ id, tenant: a.tenant })));
      expect(before?.rows).toBe(1);
      expect(lateRow()).toEqual(before);
    });

    it("refuses, with the repository's own marker check, a loopback database that does not carry the disposable mark, and sends no ALTER ROLE", async () => {
      const name = `wp6r1_unmarked_${randomUUID().slice(0, 8)}`;
      await s.admin.query(`CREATE DATABASE ${name}`);

      try {
        const unmarked = new URL(ADMIN_URL);
        unmarked.pathname = `/${name}`;
        const sent: string[] = [];

        const recording = {
          query: async (text: string) => {
            sent.push(text);

            return { rows: [] };
          },
          escapeLiteral: (value: string) => `'${value}'`,
        };

        await expect(
          setDisposableRolePassword({
            adminUrl: unmarked.toString(),
            client: recording,
            role: "cms_runtime",
            password: runtimePassword,
          }),
        ).rejects.toThrow(/refusing/i);
        expect(sent).toEqual([]);
      } finally {
        await s.admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }
    });
  },
);
