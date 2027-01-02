import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { createAuditLogger } from "@asym/lib/audit/logger";
import type { Database, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  aroundEach,
  assert,
  beforeAll,
  beforeEach,
  expect,
  vi,
} from "vitest";

import { PUT_PERSON as putPerson } from "../../../../packages/api/src/admin/member-care/sealed-case";
import { POST as postCase } from "../../../../packages/api/src/admin/member-care/sealed-cases";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { readRow, readRowId, readRows } from "../../../fixtures/pg-results";
import { removeSensitiveReads } from "../../../fixtures/sensitive-reads";

vi.hoisted(() => {
  const key = process.env.MEMBER_CARE_IT_ANON_KEY;

  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.MEMBER_CARE_IT_SUPABASE_URL,
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv(
    "SUPABASE_SERVICE_ROLE_KEY",
    process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY,
  );
});

afterAll(() => {
  vi.unstubAllEnvs();
});

export const url = process.env.MEMBER_CARE_IT_SUPABASE_URL;
const PURPOSE = "Lantern-purpose";
export const EXPORT_ACTIONS = ["crm_export_created", "support_report_exported"];

const PEOPLE = {
  lead: ["member_care", false],
  counselor: ["member_care", false],
  outsider: ["member_care", false],
  administrator: ["development", true],
  finance: ["finance", false],
} as const;

export type Name = keyof typeof PEOPLE;

type Actor = { userId: string; token: string; assignment: string };

export type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string; assignmentId: string }> },
) => Promise<Response>;

export type Ask = {
  id?: string;
  method?: string;
  search?: string;
  body?: JsonObject;
};

export const items = (value: unknown) =>
  readRows(Array.isArray(value) ? value : []);

export function signedInCare(allowServiceKey: (pathname: string) => boolean) {
  const privileged = vi.fn(() => {
    throw new Error("Sealed care used the service key");
  });

  aroundEach(async (run) => {
    await withRequestStore(
      new NextRequest("http://localhost/api/admin/member-care"),
      () =>
        runWithOperationResources(
          { createAuditLogger, getAdminClient: privileged },
          run,
        ),
    );
  });

  beforeEach(() => {
    const key = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY;
    const send = globalThis.fetch;

    const guarded: typeof fetch = async (input, init) => {
      const sent = new Request(input, init);

      const carriesServiceKey =
        sent.headers.get("apikey") === key ||
        sent.headers.get("authorization") === `Bearer ${key}`;

      const { pathname } = new URL(sent.url);

      if (carriesServiceKey && !allowServiceKey(pathname)) {
        return privileged();
      }

      return await send(sent);
    };

    vi.stubGlobal("fetch", guarded);

    return () => {
      vi.unstubAllGlobals();
    };
  });

  const tenant = randomUUID();
  const worker = randomUUID();
  const plain = randomUUID();
  const actors = new Map<Name, Actor>();
  const key = process.env.MEMBER_CARE_IT_ANON_KEY ?? "";
  const serviceKey = process.env.MEMBER_CARE_IT_SERVICE_ROLE_KEY ?? "";

  const db = new Client({
    connectionString: process.env.MEMBER_CARE_IT_ADMIN_DATABASE_URL,
  });

  const service = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    "Content-Type": "application/json",
  };

  function actor(name: Name) {
    const found = actors.get(name);
    assert.isDefined(found);

    return found;
  }

  async function createActor(name: Name) {
    assert.isDefined(url);
    const email = `al2899-${name}-${randomUUID().slice(0, 8)}@example.test`;
    const password = `Al2899-${randomUUID()}`;

    const created = await fetch(`${url}/auth/v1/admin/users`, {
      method: "POST",
      headers: service,
      body: JSON.stringify({
        email,
        password,
        email_confirm: true,
        user_metadata: { first_name: name, last_name: "Fixture" },
      }),
    });

    const userId = readRowId(await created.json());
    const assignment = randomUUID();
    const [role, admin] = PEOPLE[name];
    await db.query("delete from authz.memberships where user_id = $1", [
      userId,
    ]);
    await db.query(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, $3, 'staff', $4, $5)`,
      [assignment, userId, tenant, role, admin],
    );

    const client = createClient<Database>(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data } = await client.auth.signInWithPassword({
      email,
      password,
    });

    assert.isNotNull(data.session);
    actors.set(name, {
      userId,
      assignment,
      token: data.session.access_token,
    });
  }

  async function respond(name: Name, handler: Handler, options: Ask = {}) {
    const caller = actor(name);
    const { id = worker, method = "GET", search = "", body } = options;

    return await handler(
      new NextRequest(new URL(`/api/admin/x${search}`, url), {
        method,
        headers: {
          authorization: `Bearer ${caller.token}`,
          "x-asym-role-class": "staff",
          "sec-fetch-site": "same-origin",
          "x-asym-tenant": tenant,
          "x-asym-assignment": caller.assignment,
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body: JSON.stringify(body) }),
      }),
      { params: Promise.resolve({ id, assignmentId: id }) },
    );
  }

  async function ask(name: Name, handler: Handler, options: Ask = {}) {
    const response = await respond(name, handler, options);

    const received: unknown = response.headers
      .get("content-type")
      ?.startsWith("text/csv")
      ? { file: await response.text() }
      : await response.json();

    const answer = Array.isArray(received)
      ? { rows: received }
      : readRow(received);

    return {
      status: response.status,
      headers: Object.fromEntries(
        [...response.headers].flatMap(([header, value]) =>
          header === "x-request-id"
            ? []
            : [[header, value.replace(/-\d{4}-\d{2}-\d{2}\./, "-today.")]],
        ),
      ),
      answer: Object.fromEntries(
        Object.entries(answer).filter(
          ([field]) => field !== "requestId" && field !== "generatedAt",
        ),
      ),
    };
  }

  async function ok(name: Name, handler: Handler, options: Ask = {}) {
    const result = await ask(name, handler, options);
    expect(result.status, JSON.stringify(result.answer)).toBeLessThan(300);

    return result.answer;
  }

  async function sharedRows(exporters: readonly Name[] = []) {
    const { rows } = await db.query(
      `select (select count(*) from public.audit_logs
                where tenant_id = $1 and not (user_id = any($2) and action = any($3)))::int as audit,
              (select count(*) from public.crm_command_logs where tenant_id = $1)::int as commands,
              (select count(*) from public.notification_queue where tenant_id = $1)::int as queue`,
      [tenant, exporters.map((name) => actor(name).userId), EXPORT_ACTIONS],
    );

    return readRows(rows);
  }

  beforeAll(async () => {
    await db.connect();
    await db.query(
      "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2899', 'acc2899-' || $1::uuid::text)",
      [tenant],
    );
    await db.query(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       values ($1, $1, 'Entity', 'US', 'usd', 'Entity')`,
      [tenant],
    );

    for (const [id, name] of [
      [worker, "Wyn Worker"],
      [plain, "Pat Plain"],
    ]) {
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [id, tenant, name],
      );
      await db.query(
        `insert into public.missionaries (id, tenant_id, legal_entity_id, party_id, health_status)
         values ($1, $2, $2, $1, 'healthy')`,
        [id, tenant],
      );
    }

    for (const name of [
      "lead",
      "counselor",
      "outsider",
      "administrator",
      "finance",
    ] as const) {
      await createActor(name);
    }
  }, 60_000);

  async function openCaseWithCounselor() {
    const caseId = readRowId(
      await ok("lead", postCase, {
        method: "POST",
        body: { purpose: PURPOSE, requestId: randomUUID() },
      }),
    );

    await ok("lead", putPerson, {
      id: caseId,
      method: "PUT",
      body: { userId: actor("counselor").userId, careRole: "counselor" },
    });

    return caseId;
  }

  const clear = (table: string) =>
    db.query(`delete from ${table} where tenant_id = $1`, [tenant]);

  async function clearCases(...relatedTables: string[]) {
    for (const table of [
      "private.sealed_care_log",
      ...relatedTables,
      "private.sealed_care_emergency_reviews",
      "private.sealed_care_emergencies",
      "private.sealed_care_entries",
      "private.sealed_care_participants",
      "private.sealed_care_cases",
      "private.staff_session_proofs",
    ]) {
      await clear(table);
    }
  }

  afterAll(async () => {
    try {
      await removeSensitiveReads(
        db,
        [...actors.values()].map(({ userId }) => userId),
      );

      for (const table of [
        "public.giving_target_entity_locks",
        "public.ministry_profile_revisions",
        "public.missionaries",
        "public.parties",
        "authz.memberships",
      ]) {
        await clear(table);
      }

      for (const { userId } of actors.values()) {
        const removed = await fetch(`${url}/auth/v1/admin/users/${userId}`, {
          method: "DELETE",
          headers: service,
        });

        if (!removed.ok) {
          throw new Error(`Couldn’t remove a fixture login: ${removed.status}`);
        }
      }

      await db.query(
        "update public.tenants set status = 'closed' where id = $1",
        [tenant],
      );
    } finally {
      await db.end();
    }
  }, 60_000);

  return {
    actor,
    ask,
    clear,
    clearCases,
    db,
    ok,
    openCaseWithCounselor,
    plain,
    privileged,
    respond,
    serviceKey,
    sharedRows,
    tenant,
    worker,
  };
}
