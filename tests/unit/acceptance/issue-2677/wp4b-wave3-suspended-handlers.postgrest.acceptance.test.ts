import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import pg from "pg";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as listComments } from "../../../../packages/api/src/admin/comments";
import {
  DELETE as deleteComment,
  PATCH as editComment,
} from "../../../../packages/api/src/admin/comments/comment";
import {
  DELETE as deleteLocation,
  GET as listLocations,
  POST as saveLocation,
} from "../../../../packages/api/src/admin/locations";
import {
  GET as readAutomations,
  POST as saveAutomation,
} from "../../../../packages/api/src/admin/mission-control-automations/route";
import { compileSimpleAutomation } from "../../../../packages/api/src/admin/mission-control-automations/schemas";
import {
  GET as readPolicy,
  PUT as savePolicy,
} from "../../../../packages/api/src/admin/workflows/notification-policy";
import { GET as readSummaries } from "../../../../packages/api/src/admin/workflows/summaries";
import { POST as uploadAsset } from "../../../../packages/api/src/email/assets";
import {
  DELETE as disconnect,
  GET as readConnection,
  POST as connect,
} from "../../../../packages/api/src/email/connect";
import {
  POST as draftTestSend,
  POST_STORED_TEMPLATE as storedTestSend,
} from "../../../../packages/api/src/email/template-test-send";
import {
  DELETE_TEMPLATE as deleteTemplate,
  GET as listTemplates,
  GET_TEMPLATE as readTemplate,
  GET_VERSIONS as listVersions,
  PATCH_TEMPLATE as updateTemplate,
  POST as createTemplate,
  POST_DUPLICATE as duplicateTemplate,
  POST_RESTORE as restoreTemplate,
} from "../../../../packages/api/src/email/templates";
import { POST as testSend } from "../../../../packages/api/src/email/test-send";
import {
  DELETE_TEMPLATE as archivePdf,
  GET as listPdf,
  GET_TEMPLATE as readPdf,
  POST as createPdf,
  PUT_TEMPLATE as updatePdf,
} from "../../../../packages/api/src/pdf-templates";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const anon = process.env.WP3_TENANT_IT_ANON_KEY;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";

vi.mock("@asym/database/supabase/admin", () => {
  let client: ReturnType<typeof createClient> | undefined;
  const serviceClient = () =>
    (client ??= createClient(
      process.env.WP3_TENANT_IT_URL ?? "http://127.0.0.1:1",
      process.env.WP3_TENANT_IT_SERVICE_KEY ?? "no-key",
      {
        auth: { persistSession: false, autoRefreshToken: false },
        global: { fetch: (...args) => globalThis.fetch(...args) },
      },
    ));
  return {
    getAdminClient: () => ({ client: serviceClient(), error: null }),
    createAdminClient: () => serviceClient(),
  };
});

const PEOPLE = ["admin", "staff"] as const;
type Person = (typeof PEOPLE)[number];
type Seat = { user: string; token: string; tenant: string; assignment: string };
type Org = Record<Person, Seat> & { tenant: string };
type Answer = { status: number; text: string; body: Record<string, unknown> };
const Refusal = z
  .object({
    error: z.string(),
    code: z.string().optional(),
    requestId: z.string().optional(),
  })
  .strict();

const FROM = "team@example.test";
const RESEND_KEY = "re_wave3_suspended_fixture";
const DOMAIN = {
  id: "d_wave3",
  name: "example.test",
  status: "verified",
  created_at: "2026-01-01T00:00:00.000Z",
  region: "us-east-1",
};
const DOMAIN_RECORDS = [
  {
    record: "SPF",
    type: "TXT",
    name: "send",
    value: '"v=spf1 include:amazonses.com ~all"',
    status: "verified",
  },
  {
    record: "DKIM",
    type: "TXT",
    name: "resend._domainkey",
    value: "p=abc123",
    status: "verified",
  },
];

describe.skipIf(!required && ![url, database, anon, service].some(Boolean))(
  "plan :970, AL-2677 WP4b PR 9: each moved Wave 3 handler, on its real database, answers its own organization's active staff and refuses the same person once the organization is suspended, writing and sending nothing",
  () => {
    const realFetch = globalThis.fetch;
    const resendCalls: { method: string; path: string }[] = [];
    const sent = () =>
      resendCalls.filter(
        (entry) => entry.method === "POST" && entry.path === "/emails",
      ).length;
    const people = {} as Record<
      Person,
      { user: string; token: string; email: string }
    >;
    const authUsers: string[] = [];
    const tenants: string[] = [];
    const db = new pg.Client({ connectionString: database });
    let dbConnected = false;
    let tenantTables: string[] = [];

    const api = (path: string, init: RequestInit & { key: string }) =>
      realFetch(`${url}/${path}`, {
        ...init,
        headers: {
          apikey: init.key,
          Authorization: `Bearer ${init.key}`,
          "Content-Type": "application/json",
          ...init.headers,
        },
      });

    function resend(input: string, init?: RequestInit) {
      const { pathname, searchParams } = new URL(input);
      const method = (init?.method ?? "GET").toUpperCase();
      resendCalls.push({ method, path: pathname });
      const json = (body: unknown, status = 200) =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json" },
        });
      if (method === "GET" && pathname === "/domains")
        return json({ object: "list", has_more: false, data: [DOMAIN] });
      if (method === "GET" && pathname === `/domains/${DOMAIN.id}`)
        return json({ object: "domain", ...DOMAIN, records: DOMAIN_RECORDS });
      if (method === "GET" && pathname === "/api-keys")
        return json({ object: "list", data: [] });
      if (method === "POST" && pathname === "/emails")
        return json({ id: `re_${randomUUID()}` });
      return json(
        {
          name: "not_found",
          message: `${method} ${pathname}?${searchParams}`,
        },
        404,
      );
    }

    beforeAll(async () => {
      if (
        !url ||
        !database ||
        !anon ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      )
        throw Error("A disposable local Supabase stack is required");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
      vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
      vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
        const target =
          input instanceof Request ? input.url : String(input as URL | string);
        return target.startsWith("https://api.resend.com/")
          ? Promise.resolve(
              resend(target, input instanceof Request ? input : init),
            )
          : realFetch(input, init);
      });
      for (const who of PEOPLE) {
        const credentials = {
          email: `wave3-suspended-${who}-${randomUUID()}@example.test`,
          password: randomUUID(),
        };
        const created = await api("auth/v1/admin/users", {
          key: service,
          method: "POST",
          body: JSON.stringify({ ...credentials, email_confirm: true }),
        });
        expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
        const user = (await created.json()).id as string;
        authUsers.push(user);
        const login = await api("auth/v1/token?grant_type=password", {
          key: anon,
          method: "POST",
          body: JSON.stringify(credentials),
        });
        expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
        people[who] = {
          user,
          token: (await login.json()).access_token,
          email: credentials.email,
        };
      }
      await db.connect();
      dbConnected = true;
      tenantTables = (
        await db.query(
          `SELECT c.table_name FROM information_schema.columns c
             JOIN information_schema.tables t
               ON t.table_schema = c.table_schema AND t.table_name = c.table_name
            WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'
              AND t.table_type = 'BASE TABLE' AND c.table_name <> 'tenants'
            ORDER BY 1`,
        )
      ).rows.map((row) => row.table_name as string);
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      const failures: string[] = [];
      try {
        if (dbConnected) await removeTenantFixtures(failures);
      } finally {
        await db.end();
        for (const user of authUsers) {
          const deleted = await api(`auth/v1/admin/users/${user}`, {
            key: service!,
            method: "DELETE",
          });
          if (!deleted.ok) failures.push(`Auth user: ${deleted.status}`);
        }
      }
      expect(failures, "fixture rows the suite could not remove").toEqual([]);
    });

    async function removeTenantFixtures(failures: string[]) {
      const objects = (
        await db.query(
          "SELECT name FROM storage.objects WHERE bucket_id = 'email-assets' AND split_part(name, '/', 2) = ANY($1::text[])",
          [tenants],
        )
      ).rows.map((row) => row.name as string);
      if (objects.length > 0) {
        const removed = await createClient(url!, service!, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
          .storage.from("email-assets")
          .remove(objects);
        if (removed.error) failures.push(`storage: ${removed.error.message}`);
      }
      for (let pass = 0; pass < 8; pass += 1) {
        const left: string[] = [];
        for (const table of tenantTables) {
          try {
            await db.query(
              `DELETE FROM public."${table}" WHERE tenant_id = ANY($1::uuid[])`,
              [tenants],
            );
          } catch {
            left.push(table);
          }
        }
        if (left.length === 0) break;
        if (pass === 7) failures.push(`rows left in ${left.join(", ")}`);
      }
      for (const sql of [
        "DELETE FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
        "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
      ])
        await db.query(sql, [tenants]);
    }

    async function org(label: string): Promise<Org> {
      const tenant = randomUUID();
      tenants.push(tenant);
      await db.query(
        "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, 'wave3-handlers-' || $1::text)",
        [tenant, `Wave3 handlers ${label}`],
      );
      const seats = {} as Record<Person, Seat>;
      for (const who of PEOPLE) {
        await db.query(
          "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
          [people[who].user, tenant],
        );
        const assignment = (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
             VALUES ($1, $2, 'staff', $3, true, $4) RETURNING id`,
            [
              people[who].user,
              tenant,
              who === "admin" ? "finance" : "development",
              who === "admin",
            ],
          )
        ).rows[0].id as string;
        seats[who] = {
          user: people[who].user,
          token: people[who].token,
          tenant,
          assignment,
        };
      }
      return { tenant, ...seats };
    }

    async function suspend(tenant: string) {
      await db.query(
        "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
        [tenant],
      );
    }

    function call(who: Seat, method: string, path: string, body?: unknown) {
      const form = body instanceof FormData;
      return new NextRequest(new URL(path, "http://localhost"), {
        method,
        headers: {
          authorization: `Bearer ${who.token}`,
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
          "x-asym-role-class": "staff",
          "sec-fetch-site": "same-origin",
          ...(body === undefined || form
            ? {}
            : { "content-type": "application/json" }),
        },
        body:
          body === undefined
            ? undefined
            : form
              ? (body as FormData)
              : JSON.stringify(body),
      });
    }

    const route = <T extends Record<string, string>>(params: T) => ({
      params: Promise.resolve(params),
    });

    async function read(response: Response | Promise<Response>) {
      const res = await response;
      const text = await res.text();
      let body: Record<string, unknown> = {};
      try {
        body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      return { status: res.status, text, body } satisfies Answer;
    }

    async function ok(
      label: string,
      response: Response | Promise<Response>,
      status = 200,
    ) {
      const answer = await read(response);
      expect([label, answer.status], answer.text).toEqual([label, status]);
      return answer.body;
    }

    async function refused(
      label: string,
      response: Response | Promise<Response>,
      ...hidden: string[]
    ) {
      const answer = await read(response);
      expect([label, answer.status], answer.text).toEqual([label, 401]);
      expect(
        Refusal.safeParse(answer.body).error?.issues ?? [],
        `${label} refusal envelope: ${answer.text}`,
      ).toEqual([]);
      for (const marker of hidden) expect(answer.text).not.toContain(marker);
    }

    async function tenantState(tenant: string) {
      const parts = tenantTables.map(
        (table) =>
          `SELECT '${table}' AS t, count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public."${table}" x WHERE tenant_id = $1`,
      );
      const rows = (await db.query(parts.join(" UNION ALL "), [tenant])).rows;
      return Object.fromEntries(
        rows
          .filter((row) => row.n > 0)
          .map((row) => [row.t as string, `${row.n}:${row.h}`]),
      );
    }

    async function storedAssets(tenant: string) {
      return (
        await db.query(
          `SELECT id::text, name, version, metadata, created_at::text, updated_at::text
             FROM storage.objects
            WHERE bucket_id = 'email-assets' AND split_part(name, '/', 2) = $1
            ORDER BY name`,
          [tenant],
        )
      ).rows;
    }

    async function connected(o: Org) {
      return ok(
        "connect POST",
        connect(
          call(o.admin, "POST", "/api/email/connect", {
            apiKey: RESEND_KEY,
            defaultFromEmail: FROM,
            defaultFromName: "Team",
          }),
        ),
      );
    }

    it("admin/comments/comment.ts: the comment edit and thread delete answer active staff, and refuse the same staff once suspended, leaving the comment and its audit trail as they were", async () => {
      const o = await org("comment");
      const post = randomUUID();
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
        [post, o.tenant],
      );
      const [kept, removed] = (
        await db.query(
          `INSERT INTO public.post_comments (post_id, user_id, content)
           VALUES ($1, $2, 'kept before'), ($1, $2, 'removed before') RETURNING id`,
          [post, o.staff.user],
        )
      ).rows.map((row) => row.id as string);
      const edited = await ok(
        "PATCH",
        editComment(
          call(o.staff, "PATCH", `/api/admin/comments/${kept}`, {
            content: "edited",
          }),
          route({ commentId: kept! }),
        ),
      );
      expect(edited.comment).toMatchObject({ id: kept, content: "edited" });
      expect(
        await ok(
          "DELETE",
          deleteComment(
            call(o.staff, "DELETE", `/api/admin/comments/${removed}`),
            route({ commentId: removed! }),
          ),
        ),
      ).toEqual({ success: true });
      expect(
        (
          await db.query(
            "SELECT id, content FROM public.post_comments WHERE post_id = $1",
            [post],
          )
        ).rows,
      ).toEqual([{ id: kept, content: "edited" }]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "PATCH",
        editComment(
          call(o.staff, "PATCH", `/api/admin/comments/${kept}`, {
            content: "after",
          }),
          route({ commentId: kept! }),
        ),
        "edited",
      );
      await refused(
        "DELETE",
        deleteComment(
          call(o.staff, "DELETE", `/api/admin/comments/${kept}`),
          route({ commentId: kept! }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("admin/comments/index.ts: the comment list answers active staff with the comment and its author, and refuses the same staff once suspended", async () => {
      const o = await org("comment list");
      const post = randomUUID();
      await db.query(
        `INSERT INTO public.posts (id, tenant_id, content, status, visibility)
         VALUES ($1, $2, 'Wave3 post', 'published', 'public')`,
        [post, o.tenant],
      );
      const comment = (
        await db.query(
          `INSERT INTO public.post_comments (post_id, user_id, content)
           VALUES ($1, $2, 'listed comment') RETURNING id`,
          [post, o.staff.user],
        )
      ).rows[0].id as string;
      const path = `/api/admin/comments?postId=${post}`;
      const listed = await ok("GET", listComments(call(o.staff, "GET", path)));
      expect(listed.comments).toEqual([
        expect.objectContaining({
          id: comment,
          author: expect.objectContaining({ id: o.staff.user }),
        }),
      ]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listComments(call(o.staff, "GET", path)),
        comment,
        "listed comment",
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("admin/locations/index.ts: the list, upsert and delete answer active staff, and refuse the same staff once suspended, leaving the locations as they were", async () => {
      const o = await org("locations");
      await db.query(
        "INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) VALUES ($1, $1, 'Wave3 LE', 'US', 'usd', 'Wave3 LE')",
        [o.tenant],
      );
      const party = (
        await db.query(
          "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Wave3 picker worker') RETURNING id",
          [o.tenant],
        )
      ).rows[0].id as string;
      const worker = (
        await db.query(
          "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $1) RETURNING id",
          [o.tenant, party],
        )
      ).rows[0].id as string;
      const location = (title: string, id?: string) => ({
        ...(id ? { id } : {}),
        title,
        lat: 1,
        lng: 2,
        type: "custom",
        status: "draft",
      });
      const base = (
        (await ok(
          "POST",
          saveLocation(
            call(o.staff, "POST", "/api/admin/locations", location("Base")),
          ),
        )) as { location: { id: string } }
      ).location.id;
      const spare = (
        (await ok(
          "POST",
          saveLocation(
            call(o.staff, "POST", "/api/admin/locations", location("Spare")),
          ),
        )) as { location: { id: string } }
      ).location.id;
      expect(
        await ok(
          "DELETE",
          deleteLocation(
            call(o.staff, "DELETE", "/api/admin/locations", { id: spare }),
          ),
        ),
      ).toEqual({ success: true });
      await ok(
        "POST rename",
        saveLocation(
          call(
            o.staff,
            "POST",
            "/api/admin/locations",
            location("Renamed", base),
          ),
        ),
      );
      const listed = await ok(
        "GET",
        listLocations(call(o.staff, "GET", "/api/admin/locations")),
      );
      expect(
        (listed.locations as { id: string; title: string }[]).map(
          ({ id, title }) => ({ id, title }),
        ),
      ).toEqual([{ id: base, title: "Renamed" }]);
      expect(
        (listed.linkedEntities as { missionaries: { id: string }[] })
          .missionaries,
      ).toEqual([expect.objectContaining({ id: worker })]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listLocations(call(o.staff, "GET", "/api/admin/locations")),
        base,
        "Renamed",
      );
      await refused(
        "POST new",
        saveLocation(
          call(o.staff, "POST", "/api/admin/locations", location("New")),
        ),
      );
      await refused(
        "POST rename",
        saveLocation(
          call(o.staff, "POST", "/api/admin/locations", location("Late", base)),
        ),
      );
      await refused(
        "DELETE",
        deleteLocation(
          call(o.staff, "DELETE", "/api/admin/locations", { id: base }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("admin/mission-control-automations/route.ts: the dashboard and the rule save answer the active administrator, and refuse the same administrator once suspended, leaving the rules as they were", async () => {
      const o = await org("automations");
      const rule = (name: string) =>
        compileSimpleAutomation({
          name,
          when: "receipt_failed",
          then: "create_task",
        });
      const saved = await ok(
        "POST",
        saveAutomation(
          call(o.admin, "POST", "/api/admin/mission-control-automations", {
            rule: rule("Wave3 rule"),
          }),
        ),
        201,
      );
      const id = (saved.automationRule as { id: string }).id;
      const dashboard = await ok(
        "GET",
        readAutomations(
          call(o.admin, "GET", "/api/admin/mission-control-automations"),
        ),
      );
      expect(dashboard.automationRules).toEqual([
        expect.objectContaining({ id, name: "Wave3 rule" }),
      ]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        readAutomations(
          call(o.admin, "GET", "/api/admin/mission-control-automations"),
        ),
        id,
        "Wave3 rule",
      );
      await refused(
        "POST",
        saveAutomation(
          call(o.admin, "POST", "/api/admin/mission-control-automations", {
            rule: rule("Second"),
          }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("admin/workflows/notification-policy.ts: the policy read and save answer the active administrator, and refuse the same administrator once suspended, leaving the policy as it was", async () => {
      const o = await org("policy");
      expect(
        await ok(
          "PUT",
          savePolicy(
            call(o.admin, "PUT", "/api/admin/workflows/notification-policy", {
              urgentOnRetry: ["giving"],
            }),
          ),
        ),
      ).toEqual({ saved: true, overrides: { urgentOnRetry: ["giving"] } });
      expect(
        await ok(
          "GET",
          readPolicy(
            call(o.admin, "GET", "/api/admin/workflows/notification-policy"),
          ),
        ),
      ).toEqual({ overrides: { urgentOnRetry: ["giving"] } });
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        readPolicy(
          call(o.admin, "GET", "/api/admin/workflows/notification-policy"),
        ),
        "giving",
      );
      await refused(
        "PUT",
        savePolicy(
          call(o.admin, "PUT", "/api/admin/workflows/notification-policy", {
            urgentOnRetry: [],
          }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("admin/workflows/summaries.ts: the run summaries answer active staff and administrator, and refuse both once suspended", async () => {
      const o = await org("summaries");
      await db.query(
        `INSERT INTO public.workflow_dispatch_requests
           (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key)
         VALUES ($1, 'giving', 'giving/test', 'fixture', 'wave3-suspended', $2)`,
        [o.tenant, `wave3-${randomUUID()}`],
      );
      for (const who of [o.staff, o.admin]) {
        const listed = await ok(
          "GET",
          readSummaries(call(who, "GET", "/api/admin/workflows/summaries")),
        );
        expect(listed.summaries).toEqual([
          expect.objectContaining({ subjectId: "wave3-suspended" }),
        ]);
      }
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      for (const who of [o.staff, o.admin])
        await refused(
          "GET",
          readSummaries(call(who, "GET", "/api/admin/workflows/summaries")),
          "wave3-suspended",
        );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("email/assets.ts: the upload stores the active administrator's image, and once suspended the same upload is refused and stores nothing", async () => {
      const o = await org("assets");
      const png = await sharp({
        create: {
          width: 8,
          height: 8,
          channels: 3,
          background: "#336699",
        },
      })
        .png()
        .toBuffer();
      const form = () => {
        const data = new FormData();
        data.set(
          "file",
          new File([new Uint8Array(png)], "logo.png", { type: "image/png" }),
        );
        data.set("templateId", "welcome");
        return data;
      };
      const uploaded = await ok(
        "POST",
        uploadAsset(call(o.admin, "POST", "/api/email/assets", form())),
        201,
      );
      const path = String((uploaded.asset as { path: string }).path);
      expect(path.startsWith(`email-assets/${o.tenant}/welcome/`)).toBe(true);
      const stored = await storedAssets(o.tenant);
      expect(stored.map((row) => row.name)).toEqual([path]);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "POST",
        uploadAsset(call(o.admin, "POST", "/api/email/assets", form())),
      );
      expect(await storedAssets(o.tenant)).toEqual(stored);
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("email/connect.ts (settings-store): the settings read, connect and disconnect answer the active administrator, and refuse the same administrator once suspended, leaving the settings as they were and asking Resend nothing", async () => {
      const o = await org("settings");
      await connected(o);
      expect(
        await ok(
          "GET",
          readConnection(call(o.admin, "GET", "/api/email/connect")),
        ),
      ).toMatchObject({ connected: true, defaultFromEmail: FROM });
      expect(
        await ok(
          "DELETE",
          disconnect(call(o.admin, "DELETE", "/api/email/connect")),
        ),
      ).toMatchObject({ success: true, connected: false, persisted: true });
      expect(
        await ok(
          "GET after disconnect",
          readConnection(call(o.admin, "GET", "/api/email/connect")),
        ),
      ).toMatchObject({ connected: false });
      await connected(o);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "GET",
        readConnection(call(o.admin, "GET", "/api/email/connect")),
        FROM,
      );
      await refused(
        "POST",
        connect(
          call(o.admin, "POST", "/api/email/connect", {
            apiKey: RESEND_KEY,
            defaultFromEmail: "late@example.test",
            defaultFromName: "Late",
          }),
        ),
      );
      await refused(
        "DELETE",
        disconnect(call(o.admin, "DELETE", "/api/email/connect")),
      );
      expect(resendCalls.length).toBe(asked);
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("email/templates.ts (template-store): reads, create, update, delete, duplicate and restore answer the active administrator, and refuse the same administrator once suspended, leaving the templates as they were", async () => {
      const o = await org("templates");
      const created = (await ok(
        "POST",
        createTemplate(
          call(o.admin, "POST", "/api/email/templates", {
            name: "Welcome",
            builder: "react_email",
            designJson: {},
            defaultSubject: "First subject",
          }),
        ),
        201,
      )) as { template: { id: string; version: number } };
      const id = created.template.id;
      const at = (path = "") => `/api/email/templates/${id}${path}`;
      await ok(
        "PATCH",
        updateTemplate(
          call(o.admin, "PATCH", at(), {
            name: "Renamed",
            defaultSubject: "Second subject",
          }),
          route({ templateId: id }),
        ),
      );
      const restored = await ok(
        "POST restore",
        restoreTemplate(
          call(o.admin, "POST", at("/versions/1/restore")),
          route({ templateId: id, version: "1" }),
        ),
      );
      expect(restored.template).toMatchObject({
        id,
        name: "Renamed",
        default_subject: "First subject",
        version: 3,
      });
      const copy = (
        (await ok(
          "POST duplicate",
          duplicateTemplate(
            call(o.admin, "POST", at("/duplicate")),
            route({ templateId: id }),
          ),
          201,
        )) as { template: { id: string } }
      ).template.id;
      await ok(
        "DELETE",
        deleteTemplate(
          call(o.admin, "DELETE", `/api/email/templates/${copy}`),
          route({ templateId: copy }),
        ),
        204,
      );
      expect(
        (
          (await ok(
            "GET",
            listTemplates(call(o.admin, "GET", "/api/email/templates")),
          )) as { templates: { id: string }[] }
        ).templates.map((template) => template.id),
      ).toEqual([id]);
      expect(
        await ok(
          "GET template",
          readTemplate(call(o.admin, "GET", at()), route({ templateId: id })),
        ),
      ).toMatchObject({
        template: { id, name: "Renamed", default_subject: "First subject" },
      });
      expect(
        (
          (await ok(
            "GET versions",
            listVersions(
              call(o.admin, "GET", at("/versions")),
              route({ templateId: id }),
            ),
          )) as { versions: unknown[] }
        ).versions.length,
      ).toBeGreaterThan(1);
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listTemplates(call(o.admin, "GET", "/api/email/templates")),
        id,
      );
      await refused(
        "GET template",
        readTemplate(call(o.admin, "GET", at()), route({ templateId: id })),
        "First subject",
      );
      await refused(
        "GET versions",
        listVersions(
          call(o.admin, "GET", at("/versions")),
          route({ templateId: id }),
        ),
      );
      await refused(
        "POST",
        createTemplate(
          call(o.admin, "POST", "/api/email/templates", {
            name: "Late",
            designJson: {},
          }),
        ),
      );
      await refused(
        "PATCH",
        updateTemplate(
          call(o.admin, "PATCH", at(), { name: "Late" }),
          route({ templateId: id }),
        ),
      );
      await refused(
        "DELETE",
        deleteTemplate(
          call(o.admin, "DELETE", at()),
          route({ templateId: id }),
        ),
      );
      await refused(
        "POST duplicate",
        duplicateTemplate(
          call(o.admin, "POST", at("/duplicate")),
          route({ templateId: id }),
        ),
      );
      await refused(
        "POST restore",
        restoreTemplate(
          call(o.admin, "POST", at("/versions/1/restore")),
          route({ templateId: id, version: "1" }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("email/test-send.ts: the test send reaches Resend for the active administrator, and once suspended the same send is refused and nothing is sent", async () => {
      const o = await org("test send");
      await connected(o);
      const first = sent();
      expect(
        await ok(
          "POST",
          testSend(
            call(o.admin, "POST", "/api/email/test-send", {
              toEmail: "inbox@example.test",
            }),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(sent()).toBe(first + 1);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "POST",
        testSend(
          call(o.admin, "POST", "/api/email/test-send", {
            toEmail: "inbox@example.test",
          }),
        ),
      );
      expect(resendCalls.slice(asked), "Resend calls after suspension").toEqual(
        [],
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("email/template-test-send.ts: the draft and stored-template test sends reach Resend for the active administrator, and once suspended both are refused and nothing is sent", async () => {
      const o = await org("template test send");
      await connected(o);
      const stored = (
        (await ok(
          "POST template",
          createTemplate(
            call(o.admin, "POST", "/api/email/templates", {
              name: "Stored",
              category: "transactional",
              builder: "react_email",
              designJson: {},
              htmlContent: "<p>Stored</p>",
              textContent: "Stored",
              defaultSubject: "Stored subject",
            }),
          ),
          201,
        )) as { template: { id: string } }
      ).template.id;
      const draft = {
        toEmail: "inbox@example.test",
        subject: "Draft subject",
        html: "<p>Draft</p>",
        text: "Draft",
      };
      const first = sent();
      expect(
        await ok(
          "POST draft",
          draftTestSend(
            call(o.admin, "POST", "/api/email/templates/test-send", draft),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(
        await ok(
          "POST stored",
          storedTestSend(
            call(o.admin, "POST", `/api/email/templates/${stored}/test-send`, {
              toEmail: "inbox@example.test",
            }),
            route({ templateId: stored }),
          ),
        ),
      ).toMatchObject({ success: true });
      expect(sent()).toBe(first + 2);
      const before = await tenantState(o.tenant);
      const asked = resendCalls.length;

      await suspend(o.tenant);
      await refused(
        "POST draft",
        draftTestSend(
          call(o.admin, "POST", "/api/email/templates/test-send", draft),
        ),
      );
      await refused(
        "POST stored",
        storedTestSend(
          call(o.admin, "POST", `/api/email/templates/${stored}/test-send`, {
            toEmail: "inbox@example.test",
          }),
          route({ templateId: stored }),
        ),
      );
      expect(resendCalls.slice(asked), "Resend calls after suspension").toEqual(
        [],
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });

    it("pdf-templates/index.ts (store): reads, create, update and archive answer the active administrator, and refuse the same administrator once suspended, leaving the templates as they were", async () => {
      const o = await org("pdf");
      const create = async (name: string) =>
        (
          (await ok(
            `POST ${name}`,
            createPdf(
              call(o.admin, "POST", "/api/pdf-templates", { name, design: {} }),
            ),
            201,
          )) as { template: { id: string } }
        ).template.id;
      const id = await create("Receipt");
      const spare = await create("Spare");
      await ok(
        "DELETE",
        archivePdf(
          call(o.admin, "DELETE", `/api/pdf-templates/${spare}`),
          route({ templateId: spare }),
        ),
        204,
      );
      await ok(
        "PUT",
        updatePdf(
          call(o.admin, "PUT", `/api/pdf-templates/${id}`, {
            name: "Renamed",
          }),
          route({ templateId: id }),
        ),
      );
      expect(
        (
          (await ok(
            "GET",
            listPdf(call(o.admin, "GET", "/api/pdf-templates")),
          )) as { templates: { id: string }[] }
        ).templates.map((template) => template.id),
      ).toEqual([id]);
      expect(
        await ok(
          "GET template",
          readPdf(
            call(o.admin, "GET", `/api/pdf-templates/${id}`),
            route({ templateId: id }),
          ),
        ),
      ).toMatchObject({ template: { id, name: "Renamed" } });
      const before = await tenantState(o.tenant);

      await suspend(o.tenant);
      await refused(
        "GET",
        listPdf(call(o.admin, "GET", "/api/pdf-templates")),
        id,
      );
      await refused(
        "GET template",
        readPdf(
          call(o.admin, "GET", `/api/pdf-templates/${id}`),
          route({ templateId: id }),
        ),
        "Renamed",
      );
      await refused(
        "POST",
        createPdf(
          call(o.admin, "POST", "/api/pdf-templates", {
            name: "Late",
            design: {},
          }),
        ),
      );
      await refused(
        "PUT",
        updatePdf(
          call(o.admin, "PUT", `/api/pdf-templates/${id}`, { name: "Late" }),
          route({ templateId: id }),
        ),
      );
      await refused(
        "DELETE",
        archivePdf(
          call(o.admin, "DELETE", `/api/pdf-templates/${id}`),
          route({ templateId: id }),
        ),
      );
      expect(await tenantState(o.tenant)).toEqual(before);
    });
  },
);
