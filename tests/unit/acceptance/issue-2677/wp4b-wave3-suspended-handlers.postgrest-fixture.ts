import type { Database, Json } from "@asym/database/types";
import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { assert, afterAll, beforeAll, expect, vi } from "vitest";
import { z } from "zod";

import {
  emailTemplateRowSchema,
  emailTemplateVersionRowSchema,
} from "../../../../packages/api/src/email/template-answers";
import { readColumn, readRowId, readText } from "../../../fixtures/pg-results";

export const url = process.env.WP3_TENANT_IT_URL;
export const database = process.env.WP3_TENANT_IT_DATABASE_URL;
export const anon = process.env.WP3_TENANT_IT_ANON_KEY;
export const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
export const required = process.env.GITHUB_JOB === "local-supabase";

const PEOPLE = ["admin", "staff"] as const;

type Person = (typeof PEOPLE)[number];

type Seat = { user: string; token: string; tenant: string; assignment: string };

export type Org = Record<Person, Seat> & { tenant: string };

type Answer = { status: number; text: string; body: unknown };

const Refusal = z
  .object({
    error: z.string(),
    code: z.string().optional(),
    requestId: z.string().optional(),
  })
  .strict();

const Identified = z.looseObject({ id: z.string() });

export const CommentAnswer = z.looseObject({
  comment: z.looseObject({ id: z.string(), content: z.string() }),
});

export const CommentsAnswer = z.looseObject({
  nextCursor: z.string().nullable(),
  total: z.number().nullable(),
  comments: z.array(
    z.looseObject({ id: z.string(), author: Identified.nullable() }),
  ),
});

export const LocationAnswer = z.looseObject({ location: Identified });

export const LocationsAnswer = z.looseObject({
  locations: z.array(z.looseObject({ id: z.string(), title: z.string() })),
  linkedEntities: z.looseObject({ missionaries: z.array(Identified) }),
});

export const AutomationRuleAnswer = z.looseObject({
  automationRule: Identified,
});

export const AutomationsAnswer = z.looseObject({
  automationRules: z.array(z.looseObject({ id: z.string(), name: z.string() })),
});

export const SummariesAnswer = z.looseObject({
  summaries: z.array(z.looseObject({ subjectId: z.string() })),
});

export const AssetAnswer = z.looseObject({
  asset: z.looseObject({ path: z.string() }),
});

export const EmailTemplateAnswer = z.object({
  success: z.literal(true),
  template: emailTemplateRowSchema,
});

export const EmailTemplateVersionsAnswer = z.object({
  success: z.literal(true),
  versions: z.array(emailTemplateVersionRowSchema),
});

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

export async function cleanupWave3Fixtures({
  removeRows,
  close,
  authUsers,
  removeUser,
}: {
  removeRows: (failures: string[]) => Promise<void>;
  close: () => Promise<void>;
  authUsers: readonly string[];
  removeUser: (user: string) => Promise<Response>;
}) {
  const failures: string[] = [];

  try {
    await removeRows(failures);
  } catch {
    failures.push("tenant fixture removal failed");
  }

  try {
    await close();
  } catch {
    failures.push("database close failed");
  }

  for (const [index, user] of authUsers.entries()) {
    const label = `Auth user ${index + 1}`;

    try {
      const deleted = await removeUser(user);

      if (!deleted.ok) {
        failures.push(`${label}: ${deleted.status}`);
      }
    } catch {
      failures.push(`${label}: deletion failed`);
    }
  }

  return failures;
}

export function suspendedHandlersFixture() {
  const realFetch = globalThis.fetch;
  const resendCalls: { method: string; path: string }[] = [];

  const sent = () =>
    resendCalls.filter(
      (entry) => entry.method === "POST" && entry.path === "/emails",
    ).length;

  const people: Partial<
    Record<Person, { user: string; token: string; email: string }>
  > = {};

  const authUsers: string[] = [];
  const tenants: string[] = [];
  const db = new Client({ connectionString: database });
  let dbConnected = false;
  let tenantTables: string[] = [];

  const api = (
    path: string,
    init: Pick<RequestInit, "method" | "body"> & { key: string },
  ) =>
    realFetch(`${url}/${path}`, {
      ...init,
      headers: {
        apikey: init.key,
        Authorization: `Bearer ${init.key}`,
        "Content-Type": "application/json",
      },
    });

  function resend(input: string, init?: RequestInit) {
    const { pathname, searchParams } = new URL(input);
    const method = (init?.method ?? "GET").toUpperCase();
    resendCalls.push({ method, path: pathname });

    const json = (body: unknown, status = 200) =>
      Response.json(body, {
        status,
        headers: { "content-type": "application/json" },
      });

    if (method === "GET" && pathname === "/domains") {
      return json({ object: "list", has_more: false, data: [DOMAIN] });
    }

    if (method === "GET" && pathname === `/domains/${DOMAIN.id}`) {
      return json({ object: "domain", ...DOMAIN, records: DOMAIN_RECORDS });
    }

    if (method === "GET" && pathname === "/api-keys") {
      return json({ object: "list", data: [] });
    }

    if (method === "POST" && pathname === "/emails") {
      return json({ id: `re_${randomUUID()}` });
    }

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
    ) {
      throw new Error("A disposable local Supabase stack is required");
    }

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", anon);
    vi.stubEnv("RESEND_ENCRYPTION_KEY", randomBytes(32).toString("hex"));

    const resendBaseUrl = process.env.RESEND_BASE_URL;

    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input);

      return target.startsWith("https://api.resend.com/") ||
        (resendBaseUrl && target.startsWith(`${resendBaseUrl}/`))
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

      const user = randomUUID();
      authUsers.push(user);

      const created = await api("auth/v1/admin/users", {
        key: service,
        method: "POST",
        body: JSON.stringify({ ...credentials, id: user, email_confirm: true }),
      });

      expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
      expect(readRowId(await created.json())).toBe(user);

      const login = await api("auth/v1/token?grant_type=password", {
        key: anon,
        method: "POST",
        body: JSON.stringify(credentials),
      });

      expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
      people[who] = {
        user,
        token: readText(readColumn(await login.json(), "access_token")),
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
    ).rows.map((row) => readText(readColumn(row, "table_name")));
  });

  async function removeTenantFixtures(failures: string[]) {
    const objects = (
      await db.query(
        "SELECT name FROM storage.objects WHERE bucket_id = 'email-assets' AND split_part(name, '/', 2) = ANY($1::text[])",
        [tenants],
      )
    ).rows.map((row) => readText(readColumn(row, "name")));

    if (objects.length > 0) {
      assert.isDefined(url);
      assert.isDefined(service);

      const removed = await createClient<Database>(url, service, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
        .storage.from("email-assets")
        .remove(objects);

      if (removed.error) {
        failures.push(`storage: ${removed.error.message}`);
      }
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

      if (left.length === 0) {
        break;
      }

      if (pass === 7) {
        failures.push(`rows left in ${left.join(", ")}`);
      }
    }

    for (const sql of [
      "DELETE FROM private.staff_session_proofs WHERE tenant_id = ANY($1::uuid[])",
      "DELETE FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
      "DELETE FROM public.tenants WHERE id = ANY($1::uuid[])",
    ]) {
      await db.query(sql, [tenants]);
    }
  }

  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    const failures = await cleanupWave3Fixtures({
      removeRows: async (errors) => {
        if (dbConnected) {
          await removeTenantFixtures(errors);
        }
      },
      close: () => db.end(),
      authUsers,
      removeUser: (user) => {
        assert.isDefined(service);

        return api(`auth/v1/admin/users/${user}`, {
          key: service,
          method: "DELETE",
        });
      },
    });

    expect(failures, "fixture rows the suite could not remove").toEqual([]);
  });

  async function org(label: string): Promise<Org> {
    const tenant = randomUUID();
    tenants.push(tenant);
    await db.query(
      "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, 'wave3-handlers-' || $1::text)",
      [tenant, `Wave3 handlers ${label}`],
    );
    const seats: Partial<Record<Person, Seat>> = {};

    for (const who of PEOPLE) {
      const person = people[who];
      assert.isDefined(person);
      await db.query(
        "UPDATE public.profiles SET tenant_id = $2 WHERE id = $1",
        [person.user, tenant],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', $3, true, $4) RETURNING id`,
            [
              person.user,
              tenant,
              who === "admin" ? "finance" : "development",
              who === "admin",
            ],
          )
        ).rows[0],
      );

      seats[who] = {
        user: person.user,
        token: person.token,
        tenant,
        assignment,
      };
    }

    const { admin, staff } = seats;
    assert.isDefined(admin);
    assert.isDefined(staff);

    return { tenant, admin, staff };
  }

  async function suspend(tenant: string) {
    await db.query(
      "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
      [tenant],
    );
  }

  function call(who: Seat, method: string, path: string, body?: unknown) {
    const headers = new Headers({
      authorization: `Bearer ${who.token}`,
      "x-asym-tenant": who.tenant,
      "x-asym-assignment": who.assignment,
      "x-asym-role-class": "staff",
      "sec-fetch-site": "same-origin",
    });

    let payload: BodyInit | undefined;

    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers.set("content-type", "application/json");
      payload = JSON.stringify(body);
    }

    return new NextRequest(new URL(path, "http://localhost"), {
      method,
      headers,
      body: payload,
    });
  }

  const route = <T extends Record<string, string>>(params: T) => ({
    params: Promise.resolve(params),
  });

  async function read(response: Response | Promise<Response>): Promise<Answer> {
    const res = await response;
    const text = await res.text();

    try {
      const body: unknown = text ? JSON.parse(text) : {};

      return { status: res.status, text, body };
    } catch {
      return { status: res.status, text, body: {} };
    }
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

    for (const marker of hidden) {
      expect(answer.text).not.toContain(marker);
    }
  }

  async function tenantState(tenant: string) {
    const parts = tenantTables.map(
      (table) =>
        `SELECT '${table}' AS t, count(*)::int AS n, md5(coalesce(string_agg(x::text, '|' ORDER BY x::text), '')) AS h FROM public."${table}" x WHERE tenant_id = $1`,
    );

    const rows = (
      await db.query<{ t: string; n: number; h: string }>(
        parts.join(" UNION ALL "),
        [tenant],
      )
    ).rows;

    return Object.fromEntries(
      rows
        .filter((row) => row.n > 0)
        .map((row) => [row.t, `${row.n}:${row.h}`]),
    );
  }

  async function storedAssets(tenant: string) {
    return (
      await db.query<{
        id: string;
        name: string;
        version: string | null;
        metadata: Json | null;
        created_at: string | null;
        updated_at: string | null;
      }>(
        `SELECT id::text, name, version, metadata, created_at::text, updated_at::text
           FROM storage.objects
          WHERE bucket_id = 'email-assets' AND split_part(name, '/', 2) = $1
          ORDER BY name`,
        [tenant],
      )
    ).rows;
  }

  return {
    db,
    resendCalls,
    sent,
    org,
    suspend,
    call,
    route,
    ok,
    refused,
    tenantState,
    storedAssets,
  };
}
