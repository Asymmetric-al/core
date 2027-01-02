import { randomUUID } from "node:crypto";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { Client } from "pg";

import { fixtureSessionId } from "../shared/provider-session";

import type { DomainWorkerRpcClient } from "../../../../packages/api/src/identity/domains";
import {
  readColumn,
  readInteger,
  readRequiredRow,
  readRow,
  readRows,
  readText,
} from "../../../fixtures/pg-results";

export type Org = {
  tenantId: string;
  userId: string;
  membershipId: string;
  siteId: string;
  operatorId: string;
  host: string;
  generation: number;
};

export type Observation = {
  proof_step: string;
  passed: boolean;
  evidence?: Record<string, boolean | number | string>;
};

export const PASS_REFUSALS: Observation = {
  proof_step: "refusals",
  passed: true,
  evidence: { requests: 4 },
};

export const FAIL_REFUSALS: Observation = {
  proof_step: "refusals",
  passed: false,
  evidence: { requests: 4, status: 200 },
};

export const THROUGH_HTTPS: Observation[] = [
  { proof_step: "control", passed: true, evidence: { matched: true } },
  { proof_step: "routing", passed: true, evidence: { aCount: 1 } },
  { proof_step: "https", passed: true, evidence: { tlsValid: true } },
];

export async function codeOf(work: Promise<unknown>): Promise<string | null> {
  try {
    await work;

    return null;
  } catch (error) {
    return isRecord(error) ? readText(error.code ?? "unknown") : "unknown";
  }
}

export function createDomainWorld(url: string) {
  const s1 = new Client({ connectionString: url });
  const s2 = new Client({ connectionString: url });
  const observer = new Client({ connectionString: url });
  const orgs: Org[] = [];
  const pids = { s1: 0, s2: 0 };

  async function connect() {
    await s1.connect();
    await s2.connect();
    await observer.connect();
    pids.s1 = Number(
      readColumn(
        (await s1.query("select pg_backend_pid() as pid")).rows[0],
        "pid",
      ),
    );
    pids.s2 = Number(
      readColumn(
        (await s2.query("select pg_backend_pid() as pid")).rows[0],
        "pid",
      ),
    );
  }

  async function reset() {
    await Promise.allSettled([s1.query("rollback"), s2.query("rollback")]);
  }

  async function close() {
    await Promise.allSettled([
      s1.query("rollback"),
      s2.query("rollback"),
      observer.query("rollback"),
    ]);
    const tenants = orgs.map((o) => o.tenantId);
    const users = orgs.flatMap((o) => [o.userId, o.operatorId]);

    if (tenants.length > 0) {
      await observer.query("begin");
      await observer.query(
        "update public.sites set primary_domain = null where tenant_id = any($1::uuid[])",
        [tenants],
      );
      await observer.query(
        "update public.donor_portal_hosts set primary_domain = null where tenant_id = any($1::uuid[])",
        [tenants],
      );

      for (const table of [
        "private.domain_onboarding_enabled_tenants",
        "public.site_domain_proof_evidence",
        "public.site_domains",
        "public.site_domain_verification_attempts",
        "public.tenant_email_settings",
        "public.audit_logs",
        "public.donor_account_brands",
        "public.donor_portal_hosts",
        "public.sites",
        "private.staff_session_proofs",
      ]) {
        await observer.query(
          `delete from ${table} where tenant_id = any($1::uuid[])`,
          [tenants],
        );
      }

      await observer.query(
        "delete from authz.platform_operators where user_id = any($1::uuid[])",
        [users],
      );
      await observer.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [users],
      );
      await observer.query(
        "delete from public.profiles where user_id = any($1::uuid[])",
        [users],
      );
      await observer.query(
        "delete from public.tenants where id = any($1::uuid[])",
        [tenants],
      );
      await observer.query(
        "delete from auth.users where id = any($1::uuid[])",
        [users],
      );
      await observer.query("commit");
    }

    await s1.end();
    await s2.end();
    await observer.end();
  }

  async function asCaller(
    client: Client,
    role: string,
    opts: { sub?: string; aal?: string; headers?: Record<string, string> },
  ) {
    const sessionId = await fixtureSessionId(
      client,
      role,
      opts.sub,
      opts.headers?.["x-asym-tenant"],
    );

    await client.query(`set local role ${role}`);

    const claims = opts.sub
      ? JSON.stringify({
          session_id: sessionId,
          sub: opts.sub,
          role,
          aal: opts.aal || undefined,
        })
      : "";

    await client.query(
      `select set_config('request.jwt.claims',$1,true),
              set_config('request.jwt.claim.sub','',true),
              set_config('request.headers',$2,true)`,
      [claims, opts.headers ? JSON.stringify(opts.headers) : ""],
    );
  }

  function asStaff(client: Client, org: Org) {
    return asCaller(client, "authenticated", {
      sub: org.userId,
      headers: {
        "x-asym-tenant": org.tenantId,
        "x-asym-assignment": org.membershipId,
      },
    });
  }

  function asOperator(client: Client, org: Org, aal = "aal2") {
    return asCaller(client, "authenticated", { sub: org.operatorId, aal });
  }

  async function inTx(
    client: Client,
    enter: (client: Client) => Promise<void>,
    sql: string,
    params: unknown[] = [],
  ) {
    await client.query("begin");

    let rows: unknown[];

    try {
      await enter(client);
      rows = (await client.query(sql, params)).rows;
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }

    return readRows(rows)[0];
  }

  async function seedOrganization(label: string): Promise<Org> {
    const tenantId = randomUUID();

    const org: Org = {
      tenantId,
      userId: randomUUID(),
      membershipId: randomUUID(),
      siteId: randomUUID(),
      operatorId: randomUUID(),
      host: `${label}-${tenantId.slice(0, 8)}.hope-missions.org`,
      generation: 0,
    };

    orgs.push(org);
    await observer.query("begin");
    await observer.query(
      "insert into public.tenants(id,name,slug,status) values ($1,$2,$3,'active')",
      [tenantId, `Domain ${label}`, `domain-${label}-${tenantId.slice(0, 8)}`],
    );
    await observer.query("insert into auth.users(id) values ($1),($2)", [
      org.userId,
      org.operatorId,
    ]);
    await observer.query(
      "delete from authz.memberships where user_id = any($1::uuid[])",
      [[org.userId, org.operatorId]],
    );
    await observer.query(
      "insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values ($1,$2,$3,'staff','development',true,true)",
      [org.membershipId, org.userId, tenantId],
    );
    await observer.query(
      "insert into authz.platform_operators(user_id,added_by,reason) values ($1,'domain fixture','domain fixture')",
      [org.operatorId],
    );
    await observer.query(
      "insert into public.sites(id,tenant_id,name,is_default) values ($1,$2,$3,true)",
      [org.siteId, tenantId, `Website ${label}`],
    );
    await observer.query(
      "insert into public.donor_portal_hosts(id,tenant_id) values ($1,$2)",
      [randomUUID(), tenantId],
    );
    await observer.query(
      "insert into public.donor_account_brands(tenant_id,display_name) values ($1,$2)",
      [tenantId, `Brand ${label}`],
    );
    await observer.query(
      "insert into private.domain_onboarding_enabled_tenants(tenant_id,reason) values ($1,'domain fixture')",
      [tenantId],
    );
    await observer.query(
      `insert into public.tenant_email_settings(tenant_id,is_connected,domain_authenticated,resend_api_key_encrypted,default_from_email)
       values ($1,true,true,'enc','noreply@hope-missions.org')`,
      [tenantId],
    );
    await observer.query("commit");

    return org;
  }

  async function claimAndAttach(org: Org): Promise<Org> {
    const started = await inTx(
      s1,
      (c) => asStaff(c, org),
      "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production') as result",
      [org.tenantId, org.host, org.siteId],
    );

    const claimed = await inTx(
      s1,
      (c) => asCaller(c, "service_role", {}),
      "select public.claim_verified_domain($1, null, '{\"fixture\":true}'::jsonb) as result",
      [readText(readColumn(started, "result", "attempt", "id"))],
    );

    org.generation = readInteger(
      readColumn(claimed, "result", "domain", "generation"),
    );
    await inTx(
      s1,
      (c) => asOperator(c, org),
      "select public.record_domain_attachment($1,$2,$3)",
      [org.tenantId, org.host, "domain fixture"],
    );

    return org;
  }

  async function seedClaimedAndAttached(label: string): Promise<Org> {
    return await claimAndAttach(await seedOrganization(label));
  }

  async function record(
    client: Client,
    org: Org,
    observations: Observation[],
    observedAt: string | null = null,
    keepOpen = false,
  ) {
    await client.query("begin");

    try {
      await asCaller(client, "service_role", {});
      await client.query(
        "select public.record_domain_check($1,$2::timestamptz,'human',$3,$4,$5::jsonb)",
        [
          org.generation,
          observedAt,
          org.userId,
          org.membershipId,
          JSON.stringify(observations),
        ],
      );

      if (!keepOpen) {
        await client.query("commit");
      }
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  }

  async function recordShifted(
    client: Client,
    org: Org,
    observations: Observation[],
    seconds: number,
  ) {
    await client.query("begin");

    try {
      await asCaller(client, "service_role", {});
      await client.query(
        `select public.record_domain_check(
           $1,
           pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => $5::double precision),
           'human', $2, $3, $4::jsonb)`,
        [
          org.generation,
          org.userId,
          org.membershipId,
          JSON.stringify(observations),
          seconds,
        ],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    }
  }

  async function makeReady(org: Org): Promise<Org> {
    await record(s1, org, THROUGH_HTTPS);
    await record(s1, org, [PASS_REFUSALS]);

    return org;
  }

  async function seedReady(label: string): Promise<Org> {
    return await makeReady(await seedClaimedAndAttached(label));
  }

  async function seedSecondName(org: Org, label: string): Promise<Org> {
    return await makeReady(
      await claimAndAttach({
        ...org,
        host: `${label}-${org.tenantId.slice(0, 8)}.hope-missions.org`,
        generation: 0,
      }),
    );
  }

  function activate(org: Org, client: Client = s1) {
    return inTx(
      client,
      (c) => asStaff(c, org),
      "select public.activate_domain($1,$2)",
      [org.tenantId, org.host],
    );
  }

  async function domainRow(org: Org) {
    const res = await observer.query<{
      sign_in_ready_at: Date | null;
      activation_proved_at: Date | null;
      state: string;
    }>(
      "select sign_in_ready_at, activation_proved_at, state from public.site_domains where tenant_id=$1 and host=$2",
      [org.tenantId, org.host],
    );

    return readRequiredRow(res.rows[0]);
  }

  function rpcAs(
    client: Client,
    enter: (client: Client) => Promise<void>,
  ): DomainWorkerRpcClient {
    return {
      rpc: async (fn, args = {}) => {
        const names = Object.keys(args);

        if (
          !/^[a-z_]+$/.test(fn) ||
          !names.every((name) => /^p_[a-z_]+$/.test(name))
        ) {
          throw new Error(`unexpected worker rpc: ${fn}`);
        }

        const values = names.map((name) => {
          const value = args[name];

          return Array.isArray(value) || isRecord(value)
            ? JSON.stringify(value)
            : value;
        });

        try {
          const row = await inTx(
            client,
            enter,
            `select to_jsonb(public.${fn}(${names
              .map((name, index) => `${name} => $${index + 1}`)
              .join(", ")})) as result`,
            values,
          );

          return { data: readColumn(row, "result"), error: null };
        } catch (error) {
          const err = isRecord(error) ? error : undefined;
          const code = err?.code === undefined ? undefined : readText(err.code);

          const message =
            err?.message === undefined ? undefined : readText(err.message);

          return { data: null, error: { code, message } };
        }
      },
    };
  }

  function worker(client: Client): DomainWorkerRpcClient {
    return rpcAs(client, (c) => asCaller(c, "service_role", {}));
  }

  async function domainRecord(org: Org) {
    const res = await observer.query<{ row: unknown }>(
      "select to_jsonb(d) as row from public.site_domains d where d.tenant_id=$1 and d.host=$2",
      [org.tenantId, org.host],
    );

    return { ...readRow(readRequiredRow(res.rows[0]).row), is_home: false };
  }

  async function clock(): Promise<string> {
    const res = await observer.query<{ at: string }>(
      "select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') as at",
    );

    return readRequiredRow(res.rows[0]).at;
  }

  async function waitForBlocker(waitingPid: number, blockerPid: number) {
    const deadline = Date.now() + 10_000;

    while (Date.now() < deadline) {
      const res = await observer.query<{ blockers: number[] | null }>(
        "select pg_blocking_pids($1) as blockers",
        [waitingPid],
      );

      if ((res.rows[0]?.blockers ?? []).includes(blockerPid)) {
        return;
      }

      await new Promise((resolve) => {
        setTimeout(resolve, 25);
      });
    }

    throw new Error(`expected pid ${waitingPid} to wait on pid ${blockerPid}`);
  }

  return {
    s1,
    s2,
    observer,
    pids,
    connect,
    reset,
    close,
    asCaller,
    asStaff,
    asOperator,
    inTx,
    seedOrganization,
    seedClaimedAndAttached,
    seedReady,
    seedSecondName,
    claimAndAttach,
    record,
    recordShifted,
    activate,
    domainRow,
    domainRecord,
    worker,
    rpcAs,
    clock,
    waitForBlocker,
  };
}
