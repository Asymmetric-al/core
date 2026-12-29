import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { assert, expect, onTestFinished, vi } from "vitest";

import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { toJsonObject } from "@asym/database/types";
import type { Database, FileRow, JsonObject } from "@asym/database/types";
import type { SendEmailOptions } from "@asym/email";

import {
  humanImports,
  workerImports,
} from "../../../../packages/api/src/admin/crm/imports/rpc";
import { runImports } from "../../../../packages/api/src/admin/crm/imports/run";
import { changeImport } from "../../../../packages/api/src/admin/crm/imports/service";
import { GET as exportGiving } from "../../../../packages/api/src/admin/crm/reports/export";
import { buildMailDependencies } from "../../../../packages/api/src/email/gateway-core";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { runReceiptFileJob } from "../../../../packages/api/src/receipt-files/render-job";
import { createBearerSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import {
  importStore,
  signImportUpload,
} from "../../../../packages/api/src/storage/import-store";
import { postgrestRequestUrl } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import {
  isLoopbackDatabaseUrl,
  LOOPBACK_DATABASE_HOSTS,
} from "../../../../packages/env/src/database-url.mjs";
import { readBoolean, readRow, readRowId } from "../issue-2681/postgres-result";
import { givingKit } from "../issue-2681/staff-report-kit";
import { endClean, seeded } from "../issue-2681/wp8a-p2r1a-harness";
import { existingDonor, uniqueEmail } from "../issue-2681/wp8a-rest2a-harness";
import type { Side } from "../issue-2681/wp8a-rest2a-harness";
import { accepted, SENDER } from "../issue-2681/wp8b-3-p3-harness";
import { proveOnlyProviderSession } from "../shared/provider-session";
import { workLog } from "./at-the-same-time";
import { sampleOrganization } from "./sample-organization";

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

const {
  MEMBER_CARE_IT_ADMIN_DATABASE_URL: connectionString,
  MEMBER_CARE_IT_ANON_KEY: anonKey = "",
  MEMBER_CARE_IT_REQUIRED: required,
  MEMBER_CARE_IT_SUPABASE_URL: url = "",
} = process.env;

export const WITHOUT_A_STACK = url === "" && required !== "1";

export async function localConnection() {
  assert.isTrue(
    isLoopbackDatabaseUrl(connectionString),
    "the database is on this machine",
  );

  const client = new Client({ connectionString });
  await client.connect();
  onTestFinished(() => client.end());

  return client;
}

async function holdsUpARequest(db: Client, holder: Client) {
  const { rows: holders } = await holder.query(
    "select pg_backend_pid() as pid",
  );

  const { rows } = await db.query(
    `select exists (
       select from pg_stat_activity
        where usename = 'authenticator' and $1 = any(pg_blocking_pids(pid))
     ) as held_up`,
    [readRow(holders[0]).pid],
  );

  return readBoolean(readRow(rows[0]).held_up);
}

export async function askBehind<T>(
  db: Client,
  holder: Client,
  ask: () => Promise<T>,
  holdOnMs = 0,
) {
  const answer = ask();
  let answered = false;
  let waited = false;

  const settle = async () => {
    await Promise.allSettled([answer]);
    answered = true;
  };

  const settled = settle();

  try {
    await vi.waitUntil(
      async () => {
        waited = !answered && (await holdsUpARequest(db, holder));

        return answered || waited;
      },
      { interval: 5, timeout: 30_000 },
    );
    await pause(waited ? holdOnMs : 0);
  } finally {
    await Promise.all([holder.query("rollback"), settled]);
  }

  return { waited, answer: await answer };
}

export const OLD_SYSTEM = "old_system";

export type Clerk = {
  user: string;
  token: string;
  tenant: string;
  assignment: string;
};

type Scope = Pick<Clerk, "tenant" | "assignment">;

type Handler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

type Gifts = Record<string, number[]>;

export function oldGifts(side: Side, giver: string, count: number) {
  return Array.from({ length: count }, (): FileRow => {
    const id = randomUUID();

    return {
      kind: "gift",
      source: OLD_SYSTEM,
      external_id: id,
      donor_ref: `core:${giver}`,
      gift_date: "2024-03-15",
      currency: "usd",
      amount: "2500",
      is_anonymous: false,
      lines: [
        { kind: "fund", target_ref: `core:${side.fund}`, amount: "2500" },
      ],
    };
  });
}

export function fakeMail(client: AdminSupabaseClient, tenant: string) {
  const sent: SendEmailOptions[] = [];

  const deps = {
    ...buildMailDependencies(
      client,
      async (sender) =>
        await Promise.resolve(
          sender === tenant ? { ...SENDER, fromName: "Lakeside Relief" } : null,
        ),
    ),
    sendEmail: async (_key: string, mail: SendEmailOptions) => {
      sent.push(mail);

      return await Promise.resolve(accepted());
    },
  };

  return {
    sent,
    work: async (atMost = Number.POSITIVE_INFINITY) => {
      const { failures, error } = await runMailPart({
        supabaseAdmin: client,
        deps,
        now: () => sent.length,
        budgetMs: atMost,
      });

      expect({ failures, error }).toEqual({ failures: 0 });
    },
  };
}

function watchNetwork(home: string) {
  const send = globalThis.fetch;
  const listening = new AsyncLocalStorage<(string | null)[]>();

  const watched: typeof fetch = async (input, init) => {
    const { origin } = postgrestRequestUrl(input);

    if (origin !== home) {
      throw new Error(`The story may call only its own stack, not ${origin}`);
    }

    const upstreamMs = listening.getStore() ?? [];
    const place = upstreamMs.push(null) - 1;
    const answer = await send(input, { ...init, redirect: "error" });
    upstreamMs[place] = answer.headers.get("x-kong-upstream-latency");

    return answer;
  };

  vi.stubGlobal("fetch", watched);

  return async <T>(ask: () => Promise<T>) => {
    const upstreamMs: (string | null)[] = [];
    const answer = await listening.run(upstreamMs, ask);

    return { answer, upstreamMs };
  };
}

export async function busyExportWorld(plan: {
  ours: Gifts;
  theirs: Gifts;
  many: number;
  receipts: number;
}) {
  assert.include(
    LOOPBACK_DATABASE_HOSTS,
    URL.parse(url)?.hostname,
    "the API is on this machine",
  );

  const { client } = getAdminClient();
  assert.isNotNull(client);
  const service = client;
  const db = await localConnection();

  onTestFinished(async () => {
    vi.unstubAllGlobals();

    if (seeded.tenants.length > 0) {
      await endClean(db);
    }
  });

  await db.query("begin");
  const sample = await sampleOrganization(db);
  const { kit, ours, neighbour, neighbourFinance } = sample;
  const giving = givingKit(db);

  for (const { side, gifts } of [
    { side: ours, gifts: plan.ours },
    { side: neighbour, gifts: plan.theirs },
  ]) {
    for (const [name, amounts] of Object.entries(gifts)) {
      const giver = await giving.donor(side, { name });

      for (const cents of amounts) {
        await giving.gift(side, giver, "2026-03-04", [{ cents }]);
      }
    }
  }

  await giving.postGifts(
    neighbour,
    await giving.donor(neighbour, { name: "Grace Giver" }),
    plan.many,
    1000,
    "date '2026-03-04'",
  );

  const oldGiver = await existingDonor(db, neighbour, { name: "Old Giver" });
  const email = uniqueEmail("mae");

  const mae = {
    id: await existingDonor(db, neighbour, { name: "Mae Giver", email }),
    email,
    first: "Mae",
    last: "Giver",
  };

  for (let receipt = 0; receipt < plan.receipts; receipt += 1) {
    await kit.approve(
      await kit.stage(neighbour, neighbourFinance, { giver: mae }),
    );
  }

  await db.query("commit");

  const measured = watchNetwork(new URL(url).origin);

  const { data: made } = await service
    .from("tenants")
    .select("id")
    .in("id", [ours.tenant, neighbour.tenant]);

  assert.lengthOf(
    made ?? [],
    2,
    "the API reads the database that is marked disposable",
  );

  const mail = fakeMail(service, neighbour.tenant);
  const worker = workerImports(service);

  async function signIn(side: Side): Promise<Clerk> {
    const login = { email: uniqueEmail("clerk"), password: randomUUID() };

    const created = await service.auth.admin.createUser({
      ...login,
      email_confirm: true,
    });

    assert.isNotNull(created.data.user);
    const user = created.data.user.id;
    seeded.users.push(user);
    await db.query("delete from authz.memberships where user_id = $1", [user]);

    const membership = await db.query(
      `insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
       values ($1, $2, 'staff', 'finance', true) returning id`,
      [user, side.tenant],
    );

    const { data } = await createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    }).auth.signInWithPassword(login);

    assert.isNotNull(data.session);
    await proveOnlyProviderSession(db, user, side.tenant);

    return {
      user,
      token: data.session.access_token,
      tenant: side.tenant,
      assignment: readRowId(membership.rows[0]),
    };
  }

  const requestOf = (who: Clerk, search: string, scope: Scope) =>
    new NextRequest(new URL(`/api/admin/crm${search}`, url), {
      headers: {
        authorization: `Bearer ${who.token}`,
        "x-asym-role-class": "staff",
        "sec-fetch-site": "same-origin",
        "x-asym-tenant": scope.tenant,
        "x-asym-assignment": scope.assignment,
      },
    });

  async function ask(
    who: Clerk,
    handler: Handler,
    search = "",
    scope: Scope = who,
  ) {
    const request = requestOf(who, search, scope);

    const response = await withRequestStore(request, () =>
      handler(request, { params: Promise.resolve({}) }),
    );

    return {
      status: response.status,
      refused: response.headers.get("x-asym-scope-refused"),
      text: await response.text(),
    };
  }

  async function exportFile(who: Clerk, search = "") {
    const { status, text } = await ask(
      who,
      exportGiving,
      `?slice=donors${search}`,
    );

    expect(status, text).toBe(200);

    return text;
  }

  function sessionOf(who: Clerk) {
    const session = createBearerSessionClient(requestOf(who, "", who), {
      tenantId: who.tenant,
      assignmentId: who.assignment,
    });

    assert.isNotNull(session);

    return session;
  }

  async function importGifts(who: Clerk, count: number) {
    const session = humanImports(sessionOf(who));

    const change = async (command: JsonObject) =>
      await changeImport(session, signImportUpload, command);

    const place = await change({
      method: "issue_import_upload",
      args: { p_request_id: randomUUID(), p_source: OLD_SYSTEM },
    });

    assert("signedUrl" in place);

    const upload = await fetch(place.signedUrl, {
      method: "PUT",
      body: oldGifts(neighbour, oldGiver, count)
        .map((row) => `${JSON.stringify(row)}\n`)
        .join(""),
    });

    assert.isTrue(upload.ok, "the file reaches the import's own place");
    await change({
      method: "start_import_dry_run",
      args: { p_batch_id: place.batch_id },
    });
    await runImports(worker, importStore);

    const checked = await session.read_import_batch({
      p_batch_id: place.batch_id,
      p_after: 0,
    });

    await change({
      method: "commit_import",
      args: {
        p_batch_id: place.batch_id,
        p_digest: checked.digest,
        p_expected: checked.expected && toJsonObject(checked.expected),
        p_reason: "The gifts of the old system",
      },
    });
    await runImports(worker, importStore);

    const { state, actual } = await session.read_import_batch({
      p_batch_id: place.batch_id,
      p_after: 0,
    });

    expect({ state, added: actual?.created }).toEqual({
      state: "committed",
      added: count,
    });

    return place.batch_id;
  }

  const printReceipts = async () =>
    await runReceiptFileJob({
      client: service,
      resolveRenderer: async () =>
        await Promise.resolve({
          render: async ({ html }: { html: string }) =>
            await Promise.resolve(
              new TextEncoder().encode(`%PDF-1.7\n${html}\n%%EOF`),
            ),
        }),
    });

  return {
    ...workLog(),
    db,
    measured,
    sample,
    oldGiver,
    clerk: await signIn(ours),
    theirClerk: await signIn(neighbour),
    theirSecondClerk: await signIn(neighbour),
    mail,
    ask,
    exportFile,
    sessionOf,
    importGifts,
    printReceipts,
  };
}

export type BusyExportWorld = Awaited<ReturnType<typeof busyExportWorld>>;
