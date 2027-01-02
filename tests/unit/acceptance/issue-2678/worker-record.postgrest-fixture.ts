import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { workAsyncStorage } from "next/dist/server/app-render/work-async-storage.external";
import { AfterContext } from "next/dist/server/after/after-context";
import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { z } from "zod";
import { vi, expect } from "vitest";
import { offlineFetch } from "../../../../packages/api/tests/unit/offline-supabase";
import type { JsonObject } from "@asym/database/types";
import { proveOnlyProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { fixtureSetting, readResponse, readResponseText } from "./harness";

export const url = process.env.WP5_IDENTITY_IT_URL;
export const database = process.env.WP5_IDENTITY_IT_DATABASE_URL;
export const anon = process.env.WP5_IDENTITY_IT_ANON_KEY;
export const service = process.env.WP5_IDENTITY_IT_SERVICE_KEY;
export const required = process.env.GITHUB_JOB === "local-supabase";

export function callerTransport(
  caller: { userId: string; tenantId: string; assignmentId: string },
  role: "staff" | "donor" | "missionary",
  respond: (address: URL, request: Request) => Promise<Response>,
  bearer = "fixture",
  staffRole = "development",
) {
  offlineFetch((address, request) => {
    const { headers } = request;
    expect(headers.get("authorization")).toBe(`Bearer ${bearer}`);
    expect(headers.get("apikey")).toBe("test-anon-key");

    switch (address.pathname) {
      case "/auth/v1/user": {
        expect(request.method).toBe("GET");

        return Response.json({ id: caller.userId });
      }

      case "/rest/v1/profiles": {
        expect(request.method).toBe("GET");
        expect(address.searchParams.get("user_id")).toBe(`eq.${caller.userId}`);

        return Response.json({ id: caller.userId });
      }

      case "/rest/v1/rpc/current_user_assignments": {
        expect(request.method).toBe("POST");

        return Response.json([
          {
            id: caller.assignmentId,
            user_id: caller.userId,
            tenant_id: caller.tenantId,
            role,
            staff_role: role === "staff" ? staffRole : null,
            is_tenant_admin: role === "staff",
            updated_at: "1",
          },
        ]);
      }

      default: {
        expect(headers.get("x-asym-tenant")).toBe(caller.tenantId);
        expect(headers.get("x-asym-assignment")).toBe(caller.assignmentId);

        return respond(address, request);
      }
    }
  });
}

export function postgrestResult(result: { data: unknown; error: unknown }) {
  if (result.error !== null) {
    return Response.json(result.error, { status: 400 });
  }

  return Response.json(result.data);
}

export const PEOPLE = ["A", "P", "D", "M", "B", "DS", "R", "C"] as const;

export type Person = (typeof PEOPLE)[number];

export const TA = randomUUID();
export const TB = randomUUID();

export const id = {
  mA: randomUUID(),
  mP: randomUUID(),
  mD: randomUUID(),
  mM: randomUUID(),
  mB: randomUUID(),
  mDSA: randomUUID(),
  mDSB: randomUUID(),
  mR: randomUUID(),
  mC: randomUUID(),
  pU: randomUUID(),
  pK: randomUUID(),
  pV: randomUUID(),
  pZ: randomUUID(),
  pR: randomUUID(),
  pC: randomUUID(),
  pD: randomUUID(),
  pS: randomUUID(),
  pN: randomUUID(),
  pE: randomUUID(),
  pX: randomUUID(),
  pY: randomUUID(),
  wU: randomUUID(),
  wK: randomUUID(),
  wV: randomUUID(),
  wZ: randomUUID(),
  wR: randomUUID(),
  wC: randomUUID(),
  dD: randomUUID(),
  dR: randomUUID(),
  gD: randomUUID(),
  gR: randomUUID(),
  postR: randomUUID(),
  snap: randomUUID(),
};

export const user: Partial<Record<Person, string>> = {};
export const token: Partial<Record<Person, string>> = {};
const extra: string[] = [];

export const IDENTITY = [
  "Legal Kestrel",
  "Country Kestrel",
  "Place Kestrel",
  "Legal Vale",
  "Country Vale",
  "Place Vale",
  "Legal Zed",
  "Country Zed",
  "Place Zed",
  "Legal Rowan",
  "Country Rowan",
  "Place Rowan",
];

export const IDENTITY_KEYS = [
  "legal_name",
  "legalname",
  "real_country",
  "realcountry",
  "precise_location",
  "preciselocation",
];

export const NOT_PERMITTED =
  "Only staff with the Restrict publication permission can change these settings.";

export const REFUSAL_TEXT = {
  NOT_FOUND: "Worker not found.",
  NO_IDENTITY: "No legal name is recorded for this worker.",
  REASON_REQUIRED: "Give a reason.",
  NOTHING_TO_CHANGE: "Choose what to change.",
  LEVEL_CHANGED: "This worker's level has changed. Reload to see it.",
  ALIAS_REQUIRED: "A restricted or high-risk worker needs a public alias.",
  ALIAS_IS_LEGAL_NAME:
    "The public alias must differ from the worker's legal name.",
  INVALID_INPUT: "Check the form and try again.",
};

export function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) {
    if (!Reflect.deleteProperty(process.env, name)) {
      throw new TypeError(`Cannot remove ${name}`);
    }
  } else {
    process.env[name] = value;
  }
}

export function absent(value: unknown, additional: string[] = []) {
  const text = JSON.stringify(value).toLowerCase();

  for (const word of [...IDENTITY, ...additional]) {
    expect(text, `the body holds ${word}`).not.toContain(word.toLowerCase());
  }

  for (const key of IDENTITY_KEYS) {
    expect(text, `the body holds the key ${key}`).not.toContain(`"${key}"`);
  }
}

export async function api(
  path: string,
  init: { key?: string; bearer?: string; body?: unknown; method?: string } = {},
) {
  return await fetch(`${url}/${path}`, {
    method: init.method ?? (init.body === undefined ? "GET" : "POST"),
    headers: {
      apikey: init.key ?? fixtureSetting(anon),
      Authorization: `Bearer ${init.bearer ?? anon}`,
      "Content-Type": "application/json",
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
}

export async function rpc(name: string, body: JsonObject) {
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: {
      apikey: fixtureSetting(anon),
      Authorization: `Bearer ${fixtureSetting(token.A)}`,
      "Content-Type": "application/json",
      "x-asym-tenant": TA,
      "x-asym-assignment": id.mA,
    },
    body: JSON.stringify(body),
  });

  const text = await response.text();

  return {
    status: response.status,
    body: text ? readResponse(JSON.parse(text)) : null,
  };
}

export type Role = "staff" | "missionary" | "donor";

export const contexts = {
  A: {
    who: "A",
    tenant: TA,
    assignment: id.mA,
    role: "staff",
    staffRole: "development",
    admin: true,
  },
  P: {
    who: "P",
    tenant: TA,
    assignment: id.mP,
    role: "staff",
    staffRole: "member_care",
    admin: false,
  },
  D: {
    who: "D",
    tenant: TA,
    assignment: id.mD,
    role: "donor",
    staffRole: null,
    admin: false,
  },
  M: {
    who: "M",
    tenant: TA,
    assignment: id.mM,
    role: "missionary",
    staffRole: null,
    admin: false,
  },
  B: {
    who: "B",
    tenant: TB,
    assignment: id.mB,
    role: "staff",
    staffRole: "development",
    admin: true,
  },
  DSA: {
    who: "DS",
    tenant: TA,
    assignment: id.mDSA,
    role: "staff",
    staffRole: "finance",
    admin: false,
  },
  DSB: {
    who: "DS",
    tenant: TB,
    assignment: id.mDSB,
    role: "staff",
    staffRole: "finance",
    admin: false,
  },
  C: {
    who: "C",
    tenant: TA,
    assignment: id.mC,
    role: "missionary",
    staffRole: null,
    admin: false,
  },
} satisfies Record<
  string,
  {
    who: Person;
    tenant: string;
    assignment: string;
    role: Role;
    staffRole: string | null;
    admin: boolean;
  }
>;

let selected: keyof typeof contexts | undefined;

export function selectedCaller(who: Person) {
  if (!selected || contexts[selected].who !== who) {
    throw new Error("Wrong worker record caller");
  }

  return contexts[selected];
}

export function as(key: keyof typeof contexts) {
  const c = contexts[key];

  if (!Object.hasOwn(contexts, key)) {
    throw new Error("Unknown worker record caller");
  }

  selected = key;

  return c.who;
}

let db: Client | undefined;

const publicEnv = {
  url: process.env.NEXT_PUBLIC_SUPABASE_URL,
  anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  publishable: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
};

export async function provisionWorkerRecordStack(): Promise<Client> {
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

  process.env.NEXT_PUBLIC_SUPABASE_URL = url;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = anon;
  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

  for (const who of PEOPLE) {
    const credentials = {
      email: `r2b1-${who.toLowerCase()}-${TA}@example.test`,
      password: randomUUID(),
    };

    const created = await api("auth/v1/admin/users", {
      key: service,
      bearer: service,
      body: { ...credentials, email_confirm: true },
    });

    expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
    user[who] = readResponseText(await created.json(), "id");

    const login = await api("auth/v1/token?grant_type=password", {
      body: credentials,
    });

    expect(login.ok, `Sign-in ${who}: ${login.status}`).toBe(true);
    token[who] = readResponseText(await login.json(), "access_token");
  }

  const connection = new Client({ connectionString: database });
  db = connection;
  await db.connect();
  await db.query("begin");

  try {
    const v = { ...id, TA, TB, ...user };

    const sql = (text: string, values: unknown[] = []) =>
      connection.query(
        text.replaceAll(/:(\w+)/g, (_m, key: string) => {
          if (!(key in v)) {
            throw new Error(`no fixture value ${key}`);
          }

          return `'${readResponseText(v, key)}'`;
        }),
        values,
      );

    await sql(
      `insert into public.tenants (id, name, slug) values (:TA, 'r2b1 A', 'r2b1-a-' || :TA), (:TB, 'r2b1 B', 'r2b1-b-' || :TB)`,
    );
    await sql(
      `insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values (:TA, :TA, 'A', 'US', 'usd', 'A'), (:TB, :TB, 'B', 'US', 'usd', 'B')`,
    );
    await sql(
      `delete from authz.memberships where user_id in (:A, :P, :D, :M, :B, :DS, :R, :C)`,
    );
    await sql(
      `insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_tenant_admin) values
         (:mA, :A, :TA, 'staff', 'development', true), (:mP, :P, :TA, 'staff', 'member_care', false),
         (:mD, :D, :TA, 'donor', null, false), (:mM, :M, :TA, 'missionary', null, false),
         (:mB, :B, :TB, 'staff', 'development', true),
         (:mDSA, :DS, :TA, 'staff', 'finance', false), (:mDSB, :DS, :TB, 'staff', 'finance', false),
         (:mR, :R, :TA, 'missionary', null, false), (:mC, :C, :TA, 'missionary', null, false)`,
    );
    await sql(
      `update public.profiles set display_name = 'Profile Rowan', full_name = 'Profile Rowan', first_name = 'Profile Rowan', last_name = 'Profile Rowan' where id = :R;
       update public.profiles set display_name = 'Profile Cole', full_name = 'Profile Cole', first_name = 'Cole', last_name = 'Worker' where id = :C;
       update public.profiles set display_name = 'Donor Dee', full_name = 'Donor Dee', first_name = 'Donor', last_name = 'Dee' where id = :D`,
    );
    await sql(
      `insert into public.parties (id, tenant_id, display_name, security_level, security_level_source, public_alias) values
         (:pU, :TA, 'Worker Umber', 'standard', 'unreviewed_default', null),
         (:pK, :TA, 'Worker Kestrel', 'standard', 'manual', null),
         (:pV, :TA, 'Worker Vale', 'restricted', 'manual', 'Birch'),
         (:pR, :TA, 'Party Rowan', 'standard', 'manual', null),
         (:pC, :TA, 'Party Cole', 'standard', 'manual', null),
         (:pD, :TA, 'Donor Dee', 'standard', 'manual', null),
         (:pZ, :TB, 'Worker Zed', 'standard', 'manual', null),
         (:pS, :TA, 'Worker Sorrel', 'standard', 'manual', 'Ash'),
         (:pN, :TA, 'Worker Nettle', 'standard', 'manual', 'Ash'),
         (:pE, :TA, 'Worker Esker', 'standard', 'manual', 'Ash'),
         (:pX, :TA, 'Worker Xylem', 'restricted', 'manual', 'Elm'),
         (:pY, :TA, 'Worker Yew', 'standard', 'manual', null)`,
    );
    await sql(
      `insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values
         (:wU, :TA, :pU, null, :TA), (:wK, :TA, :pK, null, :TA), (:wV, :TA, :pV, null, :TA),
         (:wR, :TA, :pR, :R, :TA), (:wC, :TA, :pC, :C, :TA), (:wZ, :TB, :pZ, null, :TB)`,
    );
    await sql(
      `insert into private.party_restricted (party_id, tenant_id, legal_name, real_country, precise_location) values
         (:pK, :TA, 'Legal Kestrel', 'Country Kestrel', 'Place Kestrel'),
         (:pV, :TA, 'Legal Vale', 'Country Vale', 'Place Vale'),
         (:pR, :TA, 'Legal Rowan', 'Country Rowan', 'Place Rowan'),
         (:pZ, :TB, 'Legal Zed', 'Country Zed', 'Place Zed')`,
    );
    await sql(
      `insert into public.account_links (tenant_id, user_id, party_id, linked_via) values
         (:TA, :R, :pR, 'profile_backfill'), (:TA, :C, :pC, 'profile_backfill'), (:TA, :D, :pD, 'profile_backfill')`,
    );
    await sql(
      `insert into public.donors (id, tenant_id, party_id, profile_id, ministry_assignment_id, giving_preferences, name, email) values
         (:dD, :TA, :pD, :D, :wR, '{"defaultAnonymousToRecipient": false}', 'Donor Dee', 'r2b1-dee-' || :dD || '@example.test'),
         (:dR, :TA, :pR, :R, :wC, '{"defaultAnonymousToRecipient": false}', 'Donor Rowan', 'r2b1-rowan-' || :dR || '@example.test')`,
    );
    await sql(
      `insert into public.donations (id, tenant_id, donor_id, missionary_id, amount, status, gift_date) values
         (:gD, :TA, :dD, :wR, 1000, 'completed', '2026-11-01'), (:gR, :TA, :dR, :wC, 2000, 'completed', '2026-11-02')`,
    );
    await sql(
      `insert into public.posts (id, tenant_id, ministry_assignment_id, content, visibility, status) values (:postR, :TA, :wR, 'From R', 'public', 'published')`,
    );
    await sql(
      `update public.posts set review_state = 'approved' where id = :postR`,
    );
    await sql(
      `insert into public.post_comments (post_id, user_id, content) values (:postR, :R, 'r2b1 R'), (:postR, :D, 'r2b1 D')`,
    );
    await sql(
      `insert into public.contribution_receipt_snapshots (id, tenant_id, donation_id, kind, content) values (:snap, :TA, :gD, 'pdf', $1)`,
      [
        JSON.stringify({
          version: 1,
          donationId: id.gD,
          donorName: "Donor Dee",
          giftDate: "2026-11-01",
          currencyCode: "USD",
          effective: {
            amountCents: 1000,
            fundId: null,
            missionaryId: id.wR,
            paymentStatus: "completed",
          },
          designationLines: [
            {
              id: "line-R",
              amountCents: 1000,
              fundId: null,
              fundName: "Fund R",
              missionaryId: id.wR,
              missionaryName: "Profile Rowan",
              memo: "Memo R",
            },
          ],
          affectedFields: ["amount"],
          adjustmentId: null,
          generatedAt: "2026-11-02T00:00:00.000Z",
        }),
      ],
    );
    await proveOnlyProviderSession(db, fixtureSetting(user.A), TA);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }

  return db;
}

export async function freshLogin(tag: string) {
  const credentials = {
    email: `r2b1-${tag}-${randomUUID()}@example.test`,
    password: randomUUID(),
  };

  const created = await api("auth/v1/admin/users", {
    key: service,
    bearer: service,
    body: { ...credentials, email_confirm: true },
  });

  expect(created.ok, `Auth fixture ${tag}: ${created.status}`).toBe(true);
  const userId = readResponseText(await created.json(), "id");
  extra.push(userId);

  const login = await api("auth/v1/token?grant_type=password", {
    body: credentials,
  });

  expect(login.ok, `Sign-in ${tag}: ${login.status}`).toBe(true);

  return {
    userId,
    email: credentials.email,
    bearer: readResponseText(await login.json(), "access_token"),
  };
}

export async function cleanupWorkerRecordStack() {
  restoreEnv("NEXT_PUBLIC_SUPABASE_URL", publicEnv.url);
  restoreEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", publicEnv.anonKey);
  restoreEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", publicEnv.publishable);

  try {
    if (db) {
      try {
        await db.query("rollback").catch(() => undefined);
        await db.query("begin");

        try {
          await db.query(
            "alter table private.sensitive_read_audit disable trigger sensitive_read_audit_no_mutate",
          );
          await db.query(
            "delete from private.sensitive_read_audit where tenant_id = any($1::uuid[])",
            [[TA, TB]],
          );
          await db.query(
            "alter table private.sensitive_read_audit enable always trigger sensitive_read_audit_no_mutate",
          );

          for (const statement of [
            "delete from authz.identity_access_grants where tenant_id = any($1::uuid[])",
            "delete from authz.security_clearance_roles where tenant_id = any($1::uuid[])",
            "delete from public.audit_logs where tenant_id = any($1::uuid[])",
            "delete from public.membership_invitations where tenant_id = any($1::uuid[])",
            "delete from public.contribution_receipt_snapshots where tenant_id = any($1::uuid[])",
            "delete from public.post_comments where post_id in (select id from public.posts where tenant_id = any($1::uuid[]))",
            "delete from public.posts where tenant_id = any($1::uuid[])",
            "delete from public.account_links where tenant_id = any($1::uuid[])",
            "delete from private.party_restricted where tenant_id = any($1::uuid[])",
            "delete from private.worker_lowering_consents where tenant_id = any($1::uuid[])",
            "delete from public.donations where tenant_id = any($1::uuid[])",
            "delete from public.giving_target_entity_locks where tenant_id = any($1::uuid[])",
            "delete from public.donors where tenant_id = any($1::uuid[])",
            "delete from public.missionaries where tenant_id = any($1::uuid[])",
            "delete from public.parties where tenant_id = any($1::uuid[])",
            "delete from public.legal_entities where tenant_id = any($1::uuid[])",
            "delete from authz.memberships where tenant_id = any($1::uuid[])",
            "delete from private.staff_session_proofs where tenant_id = any($1::uuid[])",
            "delete from public.tenants where id = any($1::uuid[])",
          ]) {
            await db.query(statement, [[TA, TB]]);
          }

          await db.query("commit");
        } catch (error) {
          await db.query("rollback");
          throw error;
        }
      } finally {
        await db.end();
      }
    }
  } finally {
    const failures: string[] = [];

    const logins: [string, string][] = [
      ...PEOPLE.flatMap((who): [string, string][] => {
        const userId = user[who];

        return userId ? [[who, userId]] : [];
      }),
      ...extra.map((userId): [string, string] => [userId, userId]),
    ];

    for (const [who, userId] of logins) {
      try {
        const deleted = await api(`auth/v1/admin/users/${userId}`, {
          key: service,
          bearer: service,
          method: "DELETE",
        });

        if (!deleted.ok) {
          failures.push(`${who}: ${deleted.status}`);
        }
      } catch (error) {
        failures.push(`${who}: ${String(error)}`);
      }
    }

    expect(failures, "auth users the fixture could not delete").toEqual([]);
  }
}

export async function authRequest<T>(
  browser: { jar: Map<string, string>; tasks: (() => Promise<void> | void)[] },
  operation: () => Promise<T>,
) {
  const incoming = new NextRequest("http://localhost:3000/auth", {
    headers: { host: "localhost:3000" },
  });

  const jar = browser.jar;

  for (const [key, value] of jar) {
    incoming.cookies.set(key, value);
  }

  return await withRequestStore(incoming, async () => {
    const work = workAsyncStorage.getStore();

    if (!work) {
      throw new Error("Missing auth request store");
    }

    const listeners: (() => void)[] = [];
    const pending: Promise<unknown>[] = [];
    const errors: unknown[] = [];

    const afterContext = new AfterContext({
      waitUntil: (task) => {
        pending.push(task);
      },
      onClose: (listener) => {
        listeners.push(listener);
      },
      onTaskError: (error) => {
        errors.push(error);
      },
    });

    return await workAsyncStorage.run({ ...work, afterContext }, async () => {
      const result = await operation();
      const store = await cookies();
      jar.clear();

      for (const { name, value } of store.getAll()) {
        if (value) {
          jar.set(name, value);
        }
      }

      if (pending.length) {
        browser.tasks.push(async () => {
          for (const close of listeners) {
            close();
          }

          await Promise.all(pending);

          if (errors.length) {
            throw new AggregateError(errors, "Deferred auth work failed");
          }
        });
      }

      return result;
    });
  });
}

interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

export async function captureAuthMail(
  endpoint: string,
  serviceKey: string,
  sender: { key: string; email: string; name: string },
  receive: (mail: OutgoingMail) => void,
  invitationTenant?: string,
) {
  const base = new URL(endpoint);

  if (!["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)) {
    throw new Error("Mail fixture requires local Supabase");
  }

  const { encryptResendApiKey } =
    await import("../../../../packages/api/src/email/crypto");

  vi.stubEnv("RESEND_ENCRYPTION_KEY", randomUUID());
  const encrypted = encryptResendApiKey(sender.key);
  const send = globalThis.fetch;
  const failures: unknown[] = [];
  const delivered = new Set<string>();

  const records = new Map<
    string,
    { tenant: string; source: string; claimed: boolean }
  >();

  const credentials = new Map<string, string>();

  const transport: typeof fetch = async (input, init) => {
    try {
      const req = new Request(input, init);
      const address = new URL(req.url);

      if (address.origin === "https://api.resend.com") {
        if (
          address.pathname !== "/emails" ||
          req.method !== "POST" ||
          req.headers.get("authorization") !== `Bearer ${sender.key}`
        ) {
          throw new Error("Unexpected mail provider operation");
        }

        const message = z
          .object({
            to: z.tuple([z.string()]),
            text: z.string(),
            subject: z.string(),
          })
          .parse(await req.json());

        receive({
          to: message.to[0],
          subject: message.subject,
          text: message.text,
        });
        const messageId = randomUUID();
        delivered.add(messageId);

        return Response.json({ id: messageId });
      }

      if (address.origin !== base.origin) {
        throw new Error("Unexpected auth fixture origin");
      }

      const path = address.pathname;

      if (invitationTenant && path === "/auth/v1/admin/generate_link") {
        if (
          req.method !== "POST" ||
          req.headers.get("apikey") !== serviceKey ||
          req.headers.get("authorization") !== `Bearer ${serviceKey}`
        ) {
          throw new Error("Wrong invitation provider client");
        }

        z.object({
          type: z.literal("signup"),
          email: z.string(),
          password: z.string(),
        }).parse(await req.json());

        return Response.json({ message: "Existing login" }, { status: 422 });
      }

      if (!path.startsWith("/rest/v1/rpc/")) {
        return await send(req);
      }

      const name = path.slice("/rest/v1/rpc/".length);

      const isMail = [
        "mail_read_tenant_sender",
        "mail_link_source_id",
        "mail_delivery_open_anchored",
        "mail_delivery_claim_anchored",
        "mail_delivery_settle_anchored",
      ].includes(name);

      if (!isMail && !(invitationTenant && name === "issue_invitation_link")) {
        return await send(req);
      }

      if (
        req.method !== "POST" ||
        req.headers.get("apikey") !== serviceKey ||
        req.headers.get("authorization") !== `Bearer ${serviceKey}`
      ) {
        throw new Error("Wrong mail client");
      }

      const args = readResponse(await req.json());

      if (name === "issue_invitation_link") {
        z.literal("missionary").parse(args.p_surface);
        credentials.set(
          readResponseText(args, "p_selector"),
          readResponseText(args, "p_sealed_credential"),
        );

        return Response.json({
          issued: true,
          host: "missionary.localhost",
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }

      if (name === "mail_read_tenant_sender") {
        const tenant = readResponseText(args, "p_tenant_id");

        if (invitationTenant && tenant !== invitationTenant) {
          throw new Error("Wrong invitation tenant");
        }

        return Response.json({
          id: randomUUID(),
          tenant_id: tenant,
          is_connected: true,
          domain_authenticated: true,
          default_from_email: sender.email,
          default_from_name: sender.name,
          reply_to_email: null,
          resend_api_key_encrypted: encrypted,
        });
      }

      if (name === "mail_link_source_id") {
        z.string().min(1).parse(args.p_selector);

        return Response.json(randomUUID());
      }

      const tenant = readResponseText(args, "p_expected_tenant_id");
      const source = readResponseText(args, "p_source_id");

      if (name === "mail_delivery_open_anchored") {
        const row = z
          .object({
            purpose: z.string().startsWith("auth_"),
            source_id: z.literal(source),
            sender_ready: z.literal(true),
            consent: z.object({ allowed: z.literal(true) }),
          })
          .parse(args.p_request);

        if (invitationTenant && row.purpose !== "auth_invitation") {
          throw new Error("Unexpected worker mail");
        }

        const record = randomUUID();
        records.set(record, { tenant, source, claimed: false });

        return Response.json({ id: record, status: "pending", created: true });
      }

      const record = readResponseText(args, "p_id");
      const held = records.get(record);

      if (!held || held.source !== source || held.tenant !== tenant) {
        throw new Error("Mail record without matching source");
      }

      if (name === "mail_delivery_claim_anchored" && !held.claimed) {
        held.claimed = true;

        return Response.json({
          id: record,
          claimed: true,
          repeat: false,
          claimed_at: new Date().toISOString(),
        });
      }

      if (
        name !== "mail_delivery_settle_anchored" ||
        !held.claimed ||
        args.p_outcome !== "sent" ||
        !delivered.delete(readResponseText(args, "p_message_id"))
      ) {
        throw new Error("Mail was not delivered");
      }

      records.delete(record);

      return Response.json({
        id: record,
        status: args.p_outcome,
        message_id: args.p_message_id,
      });
    } catch (error) {
      failures.push(error);
      throw error;
    }
  };

  vi.stubGlobal("fetch", transport);

  return {
    credentials,
    verify() {
      if (failures.length) {
        throw new AggregateError(
          failures.splice(0),
          "Unexpected mail fixture request",
        );
      }

      if (delivered.size || records.size) {
        throw new Error("Incomplete mail delivery");
      }
    },
  };
}
