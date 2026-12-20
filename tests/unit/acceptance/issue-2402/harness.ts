/** #2402 r1 + addendum: supports c2/2a-12/15 (private DB, identities, ACLs).
 * Copied isolation design from #2258 e6f7f77f; never write to the admin DB.
 *
 * Amended by AL-2675 (WP2a; NR-55): the helper behind these functions tests
 * the caller's selected live staff membership and the view-defaults
 * capability on it, not the profile's tenant and role or `super_admin`. The
 * fixture gives "admin" a flagged staff row (the tenant administrator), adds
 * "multi" with two staff rows, and calls can carry the assignment header.
 */
import {
  readBoolean,
  readRows,
  readStrings,
  readText,
} from "../../../fixtures/pg-results";
import {
  isBoolean,
  isNumber,
  isObject,
  isString,
} from "../../helpers/workflow-values";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";

import * as pg from "pg";
import { expect } from "vitest";

import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import { fixtureSessionId } from "../shared/provider-session";

export const MIG = "supabase/migrations";
export const NAME = "20261025125700_crm_table_preference_session_identity.sql";
export const FORWARD = `${MIG}/${NAME}`;
export const ROLLBACK = `${MIG}/rollback_${NAME}`;
export const BASE = "a1375d4651d06f98affe9f5a4cc278edfd29ac30";

export const FNS = [
  "create_crm_table_named_view",
  "update_crm_table_named_view",
  "delete_crm_table_named_view",
  "save_crm_user_table_preference",
  "save_crm_tenant_table_default",
];

export const TABLES = [
  "crm_table_named_views",
  "crm_table_user_preferences",
  "crm_table_tenant_defaults",
  "crm_table_preference_audit_events",
];

export const read = (p: string) =>
  existsSync(p) ? readFileSync(p, "utf-8") : "";

export const code = (s: string) =>
  s.replaceAll(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ");

export const batch = (p: string) =>
  read(p).replaceAll(/^\s*(BEGIN|COMMIT)\s*;\s*$/gim, "");

export function literal(v: unknown): string {
  const text = isObject(v) ? JSON.stringify(v) : String(v);

  if (v === null) {
    return "NULL";
  }

  if (isBoolean(v) || isNumber(v)) {
    return text;
  }

  return `'${text.replaceAll("'", "''")}'`;
}

export type RpcIndex = 0 | 1 | 2 | 3 | 4;

// Positional RPC matrix: create, update, delete, user preference, tenant default.
// prettier-ignore
export const args = (i: RpcIndex, tenant: string, view: string = randomUUID(), patch: unknown = {}) => ([
  [tenant, "crm.giftHistory", "View", false, 1, null, patch],
  [tenant, "crm.giftHistory", view, "Renamed", true, true, true, 1, "resend_receipt", true, patch, true],
  [tenant, "crm.giftHistory", view, null],
  [tenant, "crm.giftHistory", "resend_receipt", true, 1, patch],
  [tenant, "crm.giftHistory", "resend_receipt", true, 1, patch],
] satisfies [unknown[], unknown[], unknown[], unknown[], unknown[]])[i];

export function call(i: number, values: unknown[], profile?: string) {
  const a = [...values];

  if (profile) {
    if (i === 4) {
      a.push(profile, true);
    } else {
      a.splice(1, 0, profile);
    }
  }

  return `select to_jsonb(public.${FNS[i]}(${a.map(literal).join(",")})) as value`;
}

export class Stack {
  readonly database = `acc2402_${randomUUID().replaceAll("-", "")}`;
  readonly ids: Record<string, string> & {
    A: string;
    B: string;
    missing: string;
  } = {
    A: randomUUID(),
    B: randomUUID(),
    staff: randomUUID(),
    admin: randomUUID(),
    super: randomUUID(),
    donor: randomUUID(),
    member: randomUUID(),
    inactive: randomUUID(),
    other: randomUUID(),
    missing: randomUUID(),
    multi: randomUUID(),
  };
  readonly profiles = Object.fromEntries(
    Object.keys(this.ids).map((k) => [k, randomUUID()]),
  );
  /** Membership row ids the tests name in the assignment header. */
  readonly assignments = {
    admin: randomUUID(),
    multiFinance: randomUUID(),
    multiHr: randomUUID(),
  };
  readonly admin: pg.Client;
  readonly db: pg.Client;
  readonly url: URL;
  original: Awaited<ReturnType<Stack["catalog"]>> = [];
  created = false;
  closed = false;
  constructor(url: string) {
    this.admin = new pg.Client({ connectionString: url });
    this.url = new URL(url);
    this.url.pathname = `/${this.database}`;
    this.db = new pg.Client({ connectionString: this.url.toString() });
  }
  async rows(sql: string, params: unknown[] = []) {
    return readRows((await this.db.query(sql, params)).rows);
  }
  async catalog(schema = "public", names = FNS) {
    const rows = await this.rows(
      `select p.proname, pg_get_function_identity_arguments(p.oid) as args,
      pg_get_functiondef(p.oid) as definition, p.prosecdef, p.proowner::regrole::text as owner, p.proconfig,
      array(select distinct case when a.grantee=0 then 'PUBLIC' else a.grantee::regrole::text end
        from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        where a.privilege_type='EXECUTE' order by 1) as grantees
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      where n.nspname=$1 and p.proname=any($2) order by p.proname`,
      [schema, names],
    );

    return rows.map((row) => ({
      ...row,
      proname: readText(row.proname),
      owner: readText(row.owner),
      grantees: readStrings(row.grantees),
      prosecdef: readBoolean(row.prosecdef),
      proconfig: row.proconfig === null ? null : readStrings(row.proconfig),
      args: readText(row.args),
      definition: readText(row.definition),
    }));
  }
  async open() {
    await this.admin.connect();

    try {
      await this.admin.query(
        `CREATE DATABASE ${this.database} TEMPLATE template0`,
      );
      this.created = true;

      const files = [
        "scripts/sql/supabase-compat-bootstrap.sql",
        ...readdirSync(MIG)
          .filter((f) => /^\d{14}_.+\.sql$/.test(f))
          .sort()
          .map((f) => `${MIG}/${f}`),
        "supabase/seed.sql",
      ];

      const { connection, env } = psqlConnection(this.url.toString());

      for (const file of files) {
        if (file === FORWARD) {
          await this.db.connect();
          this.original = await this.catalog();
        }

        const r = spawnSync(
          process.env.PSQL_BIN?.trim() || "psql",
          [
            connection,
            "-X",
            "-q",
            "-v",
            "ON_ERROR_STOP=1",
            ...(file.endsWith("/20260214090000_foundation_1_schema.sql")
              ? ["--single-transaction"]
              : []),
            "-f",
            file,
          ],
          {
            encoding: "utf-8",
            env,
            timeout: 30_000,
          },
        );

        // Do not echo stderr: connection failures may contain credentials.
        expect(
          r.status,
          `migration/bootstrap failed: ${file} (${r.error?.name ?? "psql"})`,
        ).toBe(0);
      }

      if (!this.original.length) {
        await this.db.connect();
        this.original = await this.catalog();
      }
    } catch (error) {
      await this.close();
      throw error;
    }
  }
  async close() {
    if (this.closed) {
      return;
    }

    this.closed = true;
    const closing = this.db.end();

    try {
      await closing;
    } finally {
      try {
        if (this.created) {
          await this.admin.query(`DROP DATABASE ${this.database} WITH (FORCE)`);
        }
      } finally {
        await this.admin.end();
      }
    }
  }
  async fixture() {
    const q = literal;
    const id = this.ids;
    const p = this.profiles;

    await this.db
      .query(`insert into public.tenants(id,name,slug) values (${q(id.A)},'acc2402 A',${q(id.A)}),(${q(id.B)},'acc2402 B',${q(id.B)});
      insert into auth.users(id) select unnest(array[${[...Object.values(id), ...Object.values(p)].map(q).join(",")}]::uuid[]);
      delete from public.profiles where id=any(array[${[...Object.values(id), ...Object.values(p)].map(q).join(",")}]::uuid[]);
      alter table public.profiles drop constraint if exists profiles_user_id_matches_id;
      delete from authz.memberships where user_id=any(array[${Object.values(id).map(q).join(",")}]::uuid[]);`);

    const roles = {
      staff: "staff",
      admin: "admin",
      super: "super_admin",
      donor: "donor",
      member: "donor",
      inactive: "donor",
      other: "staff",
      multi: "staff",
    };

    for (const [actor, role] of Object.entries(roles)) {
      await this.db.query(
        "insert into public.profiles(id,user_id,tenant_id,role) values($1,$2,$3,$4)",
        [p[actor], id[actor], actor === "other" ? id.B : id.A, role],
      );
    }

    await this.db.query(
      `insert into authz.memberships(user_id,tenant_id,role,staff_role,is_active) values
      ($1,$4,'staff','finance',true),($2,$4,'staff','finance',true),($3,$4,'staff','finance',false)`,
      [id.staff, id.member, id.inactive, id.A],
    );
    await this.db.query(
      `insert into authz.memberships(id,user_id,tenant_id,role,staff_role,is_tenant_admin,is_active) values
      ($1,$2,$5,'staff','development',true,true),($3,$4,$5,'staff','finance',false,true),($6,$4,$5,'staff','hr',false,true)`,
      [
        this.assignments.admin,
        id.admin,
        this.assignments.multiFinance,
        id.multi,
        id.A,
        this.assignments.multiHr,
      ],
    );
  }
  async tx(fn: () => Promise<void>) {
    await this.db.query("begin");

    try {
      await this.fixture();
      await fn();
    } finally {
      await this.db.query("rollback");
    }
  }
  async as(
    role: "anon" | "authenticated" | "service_role" | "postgres",
    actor: string | null,
    sql: string,
    assignment?: string,
    tenant?: string,
  ) {
    await this.db.query("savepoint actor");

    try {
      const sub = actor ? this.ids[actor] : "";
      const headerMap: Record<string, string> = {};

      if (tenant !== undefined) {
        headerMap["x-asym-tenant"] = tenant;
      }

      if (assignment !== undefined) {
        headerMap["x-asym-assignment"] = assignment;
      }

      const headers = Object.keys(headerMap).length > 0 ? headerMap : "";
      const sessionId = await fixtureSessionId(this.db, role, sub);
      await this.db.query(`set local role ${role};
        select set_config('request.jwt.claim.sub',${literal(sub)},true),
        set_config('request.jwt.claims',${literal({ session_id: sessionId, sub: sub || null, role })},true),
        set_config('request.headers',${literal(headers)},true)`);
      const result = await this.db.query(sql);
      const value = readRows(result.rows)[0]?.value;
      await this.db.query("reset role; release savepoint actor");

      return {
        code: null,
        message: "",
        value,
      };
    } catch (error) {
      await this.db.query(
        "rollback to savepoint actor; release savepoint actor",
      );

      const sqlState =
        isObject(error) && "code" in error ? error.code : undefined;

      const message =
        isObject(error) && "message" in error ? error.message : undefined;

      if (
        (sqlState !== undefined && !isString(sqlState)) ||
        (message !== null && message !== undefined && !isString(message))
      ) {
        throw error;
      }

      return {
        code: sqlState,
        message: message ?? "",
        value: null,
      };
    }
  }
  async snapshot() {
    return await Promise.all(
      TABLES.map((t) =>
        this.rows(
          `select to_jsonb(t) as row from public.${t} t order by (to_jsonb(t)-'id'-'created_at'-'updated_at')::text`,
        ),
      ),
    );
  }
}
