import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import type pg from "pg";
import { z } from "zod";

import type { JsonObject } from "@asym/database/types";

import { createOffboardingDownloadRoute } from "../../../../packages/api/src/operator/offboarding-export/download";
import {
  createOffboardingStepRoute,
  listOffboardingExports,
  resumeOffboardingExport,
  startOffboardingExport,
} from "../../../../packages/api/src/operator/offboarding-export/routes";
import { readColumn, readRows, readText } from "../../../fixtures/pg-results";
import { fixtureIds, fixtureSql } from "../issue-2675/harness";
import { createProviderSession } from "../shared/provider-session";
import { MemoryExportStorage } from "./memory-export-storage";

const OPERATIONS = "ops.asymmetric.al";
const CORE_ADMIN = "admin.asymmetric.al";
const SAVEPOINT = "offboarding_export_request";

export const offboardingEnv = { OPERATIONS_NAMES: OPERATIONS };

const PEOPLE = ["UOP", "UOP2", "UADM2", "UBADM"] as const;

const stepAnswer = z.object({
  status: z.string(),
  step: z.object({ name: z.string(), recorded: z.boolean() }).nullable(),
});

const exportAnswer = z.looseObject({
  exportId: z.guid(),
  status: z.string(),
  operatorUserId: z.guid(),
  pausedReason: z.string().nullable(),
  rowCount: z.number(),
  fileCount: z.number(),
  missingFileCount: z.number(),
  completedSteps: z.number(),
  plannedSteps: z.number(),
});

export type ExportAnswer = z.infer<typeof exportAnswer>;

interface Login {
  user: string;
  aal?: string;
  passwordAgeSeconds?: number | null;
}

const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;

export class OffboardingWorld {
  readonly id: Record<string, string>;
  private readonly db: pg.Client;
  readonly storage = new MemoryExportStorage();
  private partSize: number | null = null;
  readonly calls: string[] = [];
  private readonly sessions = new Map<string, Login>();

  constructor(db: pg.Client) {
    this.db = db;
    this.id = fixtureIds();

    for (const key of [...PEOPLE, "docA", "docB"]) {
      this.id[key] = randomUUID();
    }
  }

  uuid(key: string) {
    const value = this.id[key];

    if (!value) {
      throw new Error(`No fixture is named ${key}`);
    }

    return value;
  }

  private q(key: string) {
    return `'${this.uuid(key)}'`;
  }

  async seed() {
    const q = (key: string) => this.q(key);

    await this.db.query(`${fixtureSql(this.id)}
      insert into auth.users (id) select unnest(array[${PEOPLE.map(q).join(", ")}]::uuid[]);
      delete from authz.memberships where user_id = any(array[${PEOPLE.map(q).join(", ")}]::uuid[]);
      insert into authz.platform_operators (user_id, added_by, reason) values
        (${q("UOP")}, 'acc2683', 'offboarding acceptance'), (${q("UOP2")}, 'acc2683', 'offboarding acceptance');
      insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values
        (${q("UADM2")}, ${q("TA")}, 'staff', 'development', true, true),
        (${q("UBADM")}, ${q("TB")}, 'staff', 'development', true, true);
      insert into public.parties (tenant_id, display_name)
        select ${q("TA")}, 'Alpha person ' || n from generate_series(1, 1201) as n;
      insert into public.parties (tenant_id, display_name)
        select ${q("TB")}, 'Bravo person ' || n from generate_series(1, 7) as n;
      create table cms.acc2683_docs (id uuid primary key, tenant varchar not null, title text, amount numeric);
      create table cms.acc2683_docs_items (
        id varchar primary key, _parent_id uuid not null references cms.acc2683_docs (id), label text);
      create table cms.acc2683_globals (id uuid primary key, label text);
      insert into cms.acc2683_docs values
        (${q("docA")}, ${q("TA")}, 'Alpha page', 12345678901234567890.1234567890), (${q("docB")}, ${q("TB")}, 'Bravo page', 1);
      insert into cms.acc2683_docs_items values
        ('a1', ${q("docA")}, 'Alpha item'), ('b1', ${q("docB")}, 'Bravo item');
      insert into cms.acc2683_globals values (gen_random_uuid(), 'Every organization');`);

    for (const [tenant, name, count] of [
      ["TA", "Alpha", 27],
      ["TB", "Bravo", 3],
    ] as const) {
      for (let n = 1; n <= count; n += 1) {
        await this.store(
          "email-assets",
          `email-assets/${this.uuid(tenant)}/${name}-${n}.png`,
          `${name} picture ${n}`,
        );
      }

      await this.store(
        "email-assets",
        `email-assets/${this.uuid(tenant)}/${"deep/".repeat(40)}sp\u00E9cial.webp`,
        `${name} deep picture`,
      );
    }

    await this.db.query(
      "insert into storage.objects (bucket_id, name) values ('gift-files', $1)",
      [`${this.uuid("TA")}/lost.pdf`],
    );
  }

  async store(bucket: string, key: string, text: string) {
    await this.db.query(
      "insert into storage.objects (bucket_id, name) values ($1, $2)",
      [bucket, key],
    );
    this.storage.put({ bucket, key, bytes: Buffer.from(text) });
  }

  async close(tenant: string) {
    await this.db.query(
      "update public.tenants set status = 'closed' where id = $1",
      [this.uuid(tenant)],
    );
  }

  async signIn(
    user: string,
    options: Omit<Login, "user"> = {},
  ): Promise<string> {
    const session = await createProviderSession(this.db, this.uuid(user));
    this.sessions.set(session, { user, ...options });

    return session;
  }

  operator(user = "UOP") {
    return this.signIn(user, { aal: "aal2", passwordAgeSeconds: 30 });
  }

  private claims(session: string) {
    const login = this.sessions.get(session);

    if (!login) {
      return null;
    }

    const age = login.passwordAgeSeconds;

    return {
      session_id: session,
      sub: this.uuid(login.user),
      role: "authenticated",
      aal: login.aal ?? "aal1",
      amr:
        age !== null && age !== undefined
          ? [
              {
                method: "password",
                timestamp: Math.floor(Date.now() / 1000) - age,
              },
            ]
          : [{ method: "otp", timestamp: Math.floor(Date.now() / 1000) }],
    };
  }

  private async rpc(
    name: string,
    args: JsonObject,
    claims: NonNullable<ReturnType<OffboardingWorld["claims"]>>,
  ) {
    const names = Object.keys(args);

    const values = Object.values(args).map((value) =>
      Array.isArray(value) ? JSON.stringify(value) : value,
    );

    await this.db.query(`savepoint ${SAVEPOINT}`);

    try {
      await this.db.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', '', true)`,
        [JSON.stringify(claims)],
      );
      await this.db.query("set local role authenticated");

      const { rows } = await this.db.query(
        `select public.${quoted(name)}(${names
          .map((arg, n) => `${quoted(arg)} => $${n + 1}`)
          .join(", ")}) as answer`,
        values,
      );

      await this.db.query("reset role");
      await this.db.query(`release savepoint ${SAVEPOINT}`);

      return Response.json(readColumn(readRows(rows)[0], "answer"));
    } catch (error) {
      await this.db.query(`rollback to savepoint ${SAVEPOINT}`);

      const { code, message, hint } = z
        .object({
          code: z.string(),
          message: z.string(),
          hint: z.string().optional(),
        })
        .parse(error);

      return Response.json(
        { code, message, hint: hint ?? null, details: null },
        { status: code === "42501" ? 403 : 400 },
      );
    }
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const { pathname } = new URL(request.url);
    const bearer = request.headers.get("authorization") ?? "";
    const claims = this.claims(bearer.replace(/^Bearer /, ""));

    if (!claims) {
      return Response.json({ message: "invalid token" }, { status: 401 });
    }

    if (pathname === "/auth/v1/user") {
      return Response.json({ id: claims.sub });
    }

    const name = /^\/rest\/v1\/rpc\/(\w+)$/.exec(pathname)?.[1];

    if (!name) {
      throw new Error(`The export asked for ${pathname}`);
    }

    this.calls.push(name);
    const text = await request.text();

    return await this.rpc(
      name,
      z.record(z.string(), z.json()).parse(text ? JSON.parse(text) : {}),
      claims,
    );
  };

  private request(
    host: string,
    path: string,
    session: string | null,
    body?: JsonObject,
  ) {
    const headers = new Headers({ host });

    if (session) {
      headers.set("authorization", `Bearer ${session}`);
    }

    const url = `https://${host}${path}`;

    return body
      ? new NextRequest(url, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        })
      : new NextRequest(url, { headers });
  }

  async start(
    session: string | null,
    body: JsonObject = {},
  ): Promise<Response> {
    return await startOffboardingExport(
      this.request(OPERATIONS, "/api/operator/offboarding-exports", session, {
        tenantId: this.uuid("TA"),
        recipientUserId: this.uuid("UADM"),
        reason: "The organization leaves Asym",
        idempotencyKey: "offboard-1",
        ...body,
      }),
    );
  }

  async started(session: string, body: JsonObject = {}): Promise<ExportAnswer> {
    const response = await this.start(session, body);

    if (response.status !== 201) {
      throw new Error(`The export did not start: ${await response.text()}`);
    }

    const started = exportAnswer.parse(await response.json());

    if (this.partSize !== null) {
      await this.db.query(
        `update private.tenant_offboarding_export_steps set archive_part_size_bytes = $2
          where export_id = $1 and kind = 'archive'`,
        [started.exportId, this.partSize],
      );
    }

    return started;
  }

  async step(session: string, exportId: string): Promise<Response> {
    const route = createOffboardingStepRoute(async () => this.storage);

    return await route(
      this.request(
        OPERATIONS,
        `/api/operator/offboarding-exports/${exportId}/step`,
        session,
        {},
      ),
      { params: Promise.resolve({ exportId }) },
    );
  }

  async stepped(session: string, exportId: string) {
    const response = await this.step(session, exportId);

    if (response.status !== 200) {
      throw new Error(`The step failed: ${await response.text()}`);
    }

    return stepAnswer.parse(await response.json());
  }

  async runUntilDone(session: string, exportId: string): Promise<string[]> {
    const names: string[] = [];

    for (let turn = 0; turn < 200; turn += 1) {
      const { status, step } = await this.stepped(session, exportId);

      if (step) {
        names.push(step.name);
      }

      if (status !== "running") {
        return names;
      }
    }

    throw new Error("The export did not finish in 200 calls");
  }

  async resume(
    session: string,
    exportId: string,
    reason: string,
  ): Promise<Response> {
    return await resumeOffboardingExport(
      this.request(
        OPERATIONS,
        `/api/operator/offboarding-exports/${exportId}/resume`,
        session,
        { reason },
      ),
      { params: Promise.resolve({ exportId }) },
    );
  }

  async list(session: string, tenant = "TA"): Promise<ExportAnswer[]> {
    const response = await listOffboardingExports(
      this.request(
        OPERATIONS,
        `/api/operator/offboarding-exports?tenantId=${this.uuid(tenant)}`,
        session,
      ),
    );

    return z
      .object({ exports: z.array(exportAnswer) })
      .parse(await response.json()).exports;
  }

  async download(session: string | null, exportId: string): Promise<Response> {
    const route = createOffboardingDownloadRoute(async () => this.storage);

    return await route(
      this.request(
        CORE_ADMIN,
        `/api/offboarding-exports/${exportId}/download`,
        session,
      ),
      { params: Promise.resolve({ exportId }) },
    );
  }

  limitObjects(bytes: number) {
    this.partSize = bytes;
    this.storage.objectLimit = bytes;
  }

  archiveParts(tenant: string, exportId: string): Buffer[] {
    const start = `tenant-exports/${this.uuid(tenant)}/${exportId}/archive.part-`;

    return [...this.storage.objects]
      .filter(([name]) => name.startsWith(start))
      .toSorted(([one], [other]) => (one < other ? -1 : 1))
      .map(([, bytes]) => bytes);
  }

  archive(tenant: string, exportId: string): Buffer {
    const parts = this.archiveParts(tenant, exportId);

    if (parts.length === 0) {
      throw new Error("The export has no archive");
    }

    return Buffer.concat(parts);
  }

  async removeOperator(user: string) {
    await this.db.query(
      "delete from authz.platform_operators where user_id = $1",
      [this.uuid(user)],
    );
  }

  async audit(exportId: string) {
    const { rows } = await this.db.query(
      `select action, user_id, details from public.audit_logs
        where resource_type = 'tenant_offboarding_export' and resource_id = $1
        order by pg_catalog.array_position(array['started','paused','resumed','completed','downloaded'],
          replace(action, 'tenant_offboarding_export_', ''))`,
      [exportId],
    );

    return readRows(rows);
  }

  async ledger(exportId: string) {
    const { rows } = await this.db.query(
      `select step_name, kind, source_name, attempts, row_count::int as rows, completed_at is not null as done
         from private.tenant_offboarding_export_steps where export_id = $1
        order by step_name collate "C"`,
      [exportId],
    );

    return readRows(rows);
  }

  async rowCounts(): Promise<Map<string, number>> {
    const { rows } = await this.db.query(
      `select n.nspname || '.' || c.relname as name,
              (xpath('/row/n/text()', query_to_xml(
                format('select count(*) as n from %I.%I', n.nspname, c.relname), false, true, '')))[1]::text::int as count
         from pg_catalog.pg_class as c join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
        where c.relkind in ('r', 'p') and not c.relispartition
          and n.nspname in ('public', 'cms', 'private', 'authz', 'storage')`,
    );

    return new Map(
      z
        .array(z.object({ name: z.string(), count: z.number() }))
        .parse(rows)
        .map(({ name, count }) => [name, count]),
    );
  }

  async tenantStatus(tenant: string) {
    const { rows } = await this.db.query(
      "select status from public.tenants where id = $1",
      [this.uuid(tenant)],
    );

    return readText(readColumn(rows[0], "status"));
  }
}
