/**
 * Scriptable fake of the `pg` module for the issue #2067 addendum 4
 * acceptance tests (restricted database role + private functions).
 * Addendum 4 (Blake-approved 2026-10-20 10:31 PM PT):
 * {@link https://github.com/Asymmetric-al/core/issues/2067#issuecomment-6308840307}
 *
 * Owned by Acceptance. Implementers must not edit this file to satisfy their PR.
 *
 * ## What it models (criterion 10 item 1)
 *
 * Only the committed exposure. The gate's session is identified by the user in
 * `DOCUMENT_CUTOVER_DATABASE_URL` (a Supabase pooler user
 * `document_cutover_reader.<project-ref>` is the role `document_cutover_reader`).
 *
 * - `document_cutover.<fn>(...)` calls succeed only for a role holding EXECUTE:
 *   `document_cutover_reader`, the owner `postgres`, or a superuser. `anon`,
 *   `authenticated`, `service_role` and `authenticator` get SQLSTATE `42501`
 *   (criterion 5 / 10 item 3).
 * - A direct `SELECT ... FROM <table|view>` (auth.users,
 *   supabase_migrations.schema_migrations, storage.objects, public.*) by
 *   `document_cutover_reader` fails with `42501`: the role has no table
 *   privileges. Every direct read is recorded in `state.directReads`.
 * - Any write statement (`insert`, `update`, `delete`, DDL, `grant`, `copy`,
 *   `set role`, ...) is recorded in `state.writes` and fails.
 * - Anything else the fake does not understand is recorded in
 *   `state.unsupported` and fails with `XX000`, so the gate fails closed and
 *   the control tests (which assert `unsupported` is empty) point at it.
 *
 * ## Identity queries the fake answers (spec item 5; form not pinned by the
 * spec, see the Scope questions in runtime-checklist.md)
 *
 * `SELECT <items> [FROM pg_roles|pg_catalog.pg_roles|pg_authid [alias]]
 * [WHERE <pred> [AND <pred>]...]` where each item is one of `current_user`,
 * `session_user`, `current_role`, `user`, `[alias.]rolname`,
 * `[alias.]rolsuper`, `[alias.]rolbypassrls`, `[alias.]rolcanlogin`,
 * `[alias.]rolinherit`, `pg_has_role([<role>,] <role>, '<mode>')`, combined
 * with `NOT`, `AND`, `OR`, `::<type>` casts and parentheses, optionally
 * `AS <alias>`. Role operands: `current_user`, `session_user`, `$n`, `'name'`,
 * or `[alias.]rolname` / `[alias.]oid` (the row's role). Predicates:
 * `rolname = <role>`, `rolname IN ('a', ...)`, `pg_has_role(<role>, <role>,
 * '<mode>')`. Membership is transitive (direct or inherited) and superusers
 * are members of every role, as in Postgres.
 *
 * ## The `document_cutover` function contract (pinned; Samson's ruling 2)
 *
 * Exact names, arguments and result columns live in
 * ./document-cutover-contract.ts; the fake routes by EXACT name. Any other
 * `document_cutover.<fn>` is unsupported (XX000). A scalar function's column
 * is the select-list alias if the query gives one, otherwise the function
 * name (as Postgres names it for both `SELECT f()` and `SELECT * FROM f()`).
 * Every value is a numeric string, as `pg` returns `bigint` (ruling 11: counts
 * only; the schema version is the 14-digit version as a bigint). The table
 * census takes the table name (a `'literal'` or `$n` parameter) and serves
 * only the prototype tables. Data comes from `fakeDb` in ./fake-supabase.ts,
 * so one seeding drives both the pre- and post-addendum-4 read paths.
 *
 * ## Connection (ruling 1; MAJOR-1 rulings, PR #2169 comment 6311002194)
 *
 * Only a connection string is accepted: a `Client` / `Pool` built without
 * `connectionString` (which the real driver would complete from `PG*` env
 * vars) is recorded in `state.fallbackAttempts` and refused.
 *
 * The session user, host, port and database are what the REAL `pg` driver
 * would use: the fake runs pg's own `ConnectionParameters` (pg 8.x
 * `lib/connection-parameters.js`) over the config the gate passes, so query
 * parameters such as `?user=` / `?host=` / `?options=` and `PG*` env
 * fallbacks take effect exactly as in production. Every `connect()` call is
 * recorded in `state.connectAttempts` (before anything can fail) with those
 * effective parameters and `pgEnvInfluence`: the fields whose value changes
 * when every `PG*` variable is removed from the environment (empty = no PG*
 * variable was used).
 *
 * `currentRoleOverride` models a session whose `current_user` differs from
 * `session_user` (e.g. `SET ROLE` or `options=-c role=...`): identity
 * queries see `session_user` = the login role and `current_user` /
 * `current_role` = the override.
 *
 * ## Scenario switches
 *
 * - `rlsEmpty`: route names (`schema_version`, `users`, `table`, `storage`,
 *   `external`, `jobs`, `reports`, `integrations`), table names, or `*`.
 *   The call returns ZERO rows and no error: the unit model of RLS filtering a
 *   read (criterion 6 / 10 item 2). The gate must stop with a blocker; a
 *   missing result row is never "zero".
 * - `hang`: same keys; the call never resolves (criterion 7).
 * - `fakeDb.mode`: `permission_denied` -> function calls fail `42501`;
 *   `unavailable` -> function calls fail `08006` (connection lost);
 *   `unknown_shape` -> function calls return `{ unexpected: 'shape' }`.
 *   Identity queries are unaffected.
 */

import { createRequire } from "node:module";

import { vi } from "vitest";
import { z } from "zod";

import {
  isObject,
  isString,
  isNumber,
  isBoolean,
} from "../../helpers/workflow-values";
import { READER_ROLE, contractFunction } from "./document-cutover-contract";
import { createFakePool } from "./fake-pg-pool";
import { fakeDb } from "./fake-supabase";

import type { DocumentCutoverRoute } from "./document-cutover-contract";
import type { FakeTableRow } from "./fake-supabase";
import type { PoolConfig } from "pg";

type Row = Record<string, string | boolean | undefined>;

export { READER_ROLE } from "./document-cutover-contract";

export interface FakePgRole {
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcanlogin: boolean;
  rolinherit: boolean;
  /** Direct memberships (roles this role is a member of). */
  memberOf: string[];
}

export type FakePgRoute = DocumentCutoverRoute;

export interface FakePgQuery {
  user: string;
  text: string;
  kind:
    | "identity"
    | "function"
    | "direct"
    | "control"
    | "write"
    | "unsupported";
  route?: FakePgRoute;
  fn?: string;
  args?: unknown[];
}

/** The connection fields pg's ConnectionParameters resolves. */
export const EFFECTIVE_FIELDS = [
  "host",
  "port",
  "database",
  "user",
  "password",
  "options",
  "ssl",
  "application_name",
  "client_encoding",
  "replication",
  "binary",
  "connect_timeout",
] as const;

export type EffectiveField = (typeof EFFECTIVE_FIELDS)[number];

type EffectiveValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | CallableFunction;

export type EffectiveConnection = Partial<
  Record<EffectiveField, EffectiveValue>
>;

export interface FakePgConnectAttempt {
  connectionString: string | undefined;
  /** Config keys other than connectionString the gate passed. */
  configKeys: string[];
  effective: EffectiveConnection | null;
  /** Fields whose effective value depends on a PG* environment variable. */
  pgEnvInfluence: EffectiveField[];
  /**
   * The config object the gate passed, minus connectionString (which carries
   * the password), e.g. to assert it never sets `ssl: false` (#2169 round 3).
   */
  gateConfig: Omit<PoolConfig, "connectionString" | "password">;
}

export interface FakePgData {
  schemaVersion: () => string | null;
  userCount: () => number;
  tableRows: (table: string) => FakeTableRow[];
  mode: () => string;
}

export interface FakePgState {
  roles: Map<string, FakePgRole>;
  /** Overrides the role derived from the connection string, when set. */
  sessionUserOverride: string | null;
  connections: { connectionString: string | undefined; user: string }[];
  /** Every `connect()` call, recorded first (see header). */
  connectAttempts: FakePgConnectAttempt[];
  /** `current_user` after a SET ROLE-like switch; `session_user` stays the login role. */
  currentRoleOverride: string | null;
  /** Clients built without a connection string (PG* env fallback). */
  fallbackAttempts: number;
  queries: FakePgQuery[];
  directReads: string[];
  writes: string[];
  unsupported: string[];
  rlsEmpty: Set<string>;
  hang: Set<string>;
  /** When true, `connect()` fails like an unreachable server (ECONNREFUSED). */
  refuseConnections: boolean;
  /**
   * When set, `connect()` fails like a TLS handshake whose certificate Node
   * can't verify, with this error code (#2169 round 3 ruling 1, refined in
   * comment 6312607834), e.g. SELF_SIGNED_CERT_IN_CHAIN.
   */
  tlsFailure: string | null;
  /** Called with the SQL of every write statement before it fails. */
  onWrite?: (sql: string) => void;
  data: FakePgData;
  reset: () => void;
}

function role(partial: Partial<FakePgRole> = {}): FakePgRole {
  return {
    rolsuper: false,
    rolbypassrls: false,
    rolcanlogin: false,
    rolinherit: true,
    memberOf: [],
    ...partial,
  };
}

/** Supabase-like role catalog. `postgres` is not a superuser on Supabase. */
export function defaultRoles(): Map<string, FakePgRole> {
  return new Map<string, FakePgRole>([
    // Blake's prerequisite step 2 turns LOGIN on; the migration creates NOLOGIN.
    [READER_ROLE, role({ rolcanlogin: true })],
    [
      "postgres",
      role({
        rolbypassrls: true,
        rolcanlogin: true,
        memberOf: ["anon", "authenticated", "service_role"],
      }),
    ],
    [
      "supabase_admin",
      role({ rolsuper: true, rolbypassrls: true, rolcanlogin: true }),
    ],
    ["service_role", role({ rolbypassrls: true })],
    [
      "authenticator",
      role({
        rolcanlogin: true,
        rolinherit: false,
        memberOf: ["anon", "authenticated", "service_role"],
      }),
    ],
    ["anon", role()],
    ["authenticated", role()],
  ]);
}

export const PROTOTYPE_TABLES = [
  "pdf_templates",
  "pdf_template_versions",
  "pdf_template_renders",
  "pdf_template_artifacts",
  "pdf_template_audit_events",
  "pdf_template_batches",
  "pdf_template_batch_jobs",
  "contribution_receipt_snapshots",
  "gift_receipt_records",
] as const;

export function createFakePgState(data: FakePgData): FakePgState {
  const state: FakePgState = {
    roles: defaultRoles(),
    sessionUserOverride: null,
    connections: [],
    connectAttempts: [],
    currentRoleOverride: null,
    fallbackAttempts: 0,
    queries: [],
    directReads: [],
    writes: [],
    unsupported: [],
    rlsEmpty: new Set(),
    hang: new Set(),
    refuseConnections: false,
    tlsFailure: null,
    data,
    reset() {
      this.roles = defaultRoles();
      this.sessionUserOverride = null;
      this.connections = [];
      this.connectAttempts = [];
      this.currentRoleOverride = null;
      this.fallbackAttempts = 0;
      this.queries = [];
      this.directReads = [];
      this.writes = [];
      this.unsupported = [];
      this.rlsEmpty = new Set();
      this.hang = new Set();
      this.refuseConnections = false;
      this.tlsFailure = null;
    },
  };

  return state;
}

/** The #2067 suite's shared state, backed by `fakeDb`. */
export const fakePg: FakePgState = createFakePgState({
  schemaVersion: () => fakeDb.schemaVersion,
  userCount: () => fakeDb.users.length,
  tableRows: (table) => fakeDb.tableRows.get(table) ?? [],
  mode: () => fakeDb.mode,
});

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export const { DatabaseError: FakePgError } =
  await vi.importActual<typeof import("pg")>("pg");

function pgError(code: string, message: string) {
  return Object.assign(new FakePgError(message, 0, "error"), {
    code,
    severity: "ERROR",
  });
}

// ---------------------------------------------------------------------------
// Role semantics
// ---------------------------------------------------------------------------

export function isMember(
  state: FakePgState,
  member: string,
  target: string,
): boolean {
  if (member === target) {
    return true;
  }

  if (state.roles.get(member)?.rolsuper) {
    return true;
  }

  const seen = new Set<string>();
  const stack = [...(state.roles.get(member)?.memberOf ?? [])];

  while (stack.length > 0) {
    const next = stack.pop();

    if (next === undefined) {
      break;
    }

    if (next === target) {
      return true;
    }

    if (seen.has(next)) {
      continue;
    }

    seen.add(next);
    stack.push(...(state.roles.get(next)?.memberOf ?? []));
  }

  return false;
}

function canExecute(state: FakePgState, user: string): boolean {
  const entry = state.roles.get(user);

  if (!entry) {
    return false;
  }

  return entry.rolsuper || user === "postgres" || user === READER_ROLE;
}

// ---------------------------------------------------------------------------
// SQL helpers
// ---------------------------------------------------------------------------

function normalize(sql: string): string {
  return sql
    .replaceAll(/--[^\n]*/g, " ")
    .replaceAll(/\/\*[\s\S]*?\*\//g, " ")
    .replaceAll(/\s+/g, " ")
    .trim()
    .replace(/;\s*$/, "")
    .trim();
}

/**
 * Split on top-level occurrences of `separator` (outside quotes and parens):
 * a comma, or the keyword `or` / `and` as a whole word.
 */
function splitTopLevel(text: string, separator: "," | "or" | "and"): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote = false;
  let start = 0;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (char === "'") {
      quote = !quote;
    }

    if (quote) {
      continue;
    }

    if (char === "(") {
      depth += 1;
    }

    if (char === ")") {
      depth -= 1;
    }

    if (depth !== 0) {
      continue;
    }

    if (separator === ",") {
      if (char === ",") {
        parts.push(text.slice(start, i));
        start = i + 1;
      }

      continue;
    }

    const word = text.slice(i, i + separator.length).toLowerCase();
    const before = i === 0 ? " " : text.charAt(i - 1);
    const after = text[i + separator.length] ?? " ";

    if (word === separator && /[\s)]/.test(before) && /[\s(]/.test(after)) {
      parts.push(text.slice(start, i));
      start = i + separator.length;
      i += separator.length - 1;
    }
  }

  parts.push(text.slice(start));

  const trimmed: string[] = [];

  for (const part of parts) {
    const item = part.trim();

    if (item.length > 0) {
      trimmed.push(item);
    }
  }

  return trimmed;
}

function stripCasts(expr: string): string {
  return expr.replaceAll(/::\s*"?[a-z_][a-z0-9_]*"?(\[\])?/gi, "").trim();
}

function unwrapParens(expr: string): string {
  let out = expr.trim();

  while (out.startsWith("(") && out.endsWith(")")) {
    let depth = 0;
    let wraps = true;

    for (let i = 0; i < out.length; i += 1) {
      if (out[i] === "(") {
        depth += 1;
      }

      if (out[i] === ")") {
        depth -= 1;
      }

      if (depth === 0 && i < out.length - 1) {
        wraps = false;
        break;
      }
    }

    if (!wraps) {
      break;
    }

    out = out.slice(1, -1).trim();
  }

  return out;
}

const unsupported = Symbol("unsupported SQL");

function unsupportedSql(message: string) {
  return new Error(message, { cause: unsupported });
}

interface EvalContext {
  state: FakePgState;
  /** current_user / current_role. */
  user: string;
  /** session_user (the login role); defaults to `user`. */
  sessionUser?: string;
  values: unknown[];
  /** Role of the current pg_roles row, when the query reads pg_roles. */
  rowRole?: string;
}

function requiredText(values: readonly string[], index: number) {
  const text = values.at(index);

  if (text === undefined) {
    throw unsupportedSql(`missing SQL token ${index}`);
  }

  return text;
}

function roleOperand(raw: string, ctx: EvalContext): string {
  const expr = stripCasts(unwrapParens(raw)).replace(
    /^[a-z_][a-z0-9_]*\./i,
    (prefix) => (/^(pg_catalog)\.$/i.test(prefix) ? "" : prefix),
  );

  const lower = expr.toLowerCase();

  if (lower === "session_user") {
    return ctx.sessionUser ?? ctx.user;
  }

  if (["current_user", "current_role", "user"].includes(lower)) {
    return ctx.user;
  }

  const param = /^\$(\d+)$/.exec(expr);

  if (param) {
    return String(ctx.values[Number(param[1]) - 1]);
  }

  const literal = /^'([^']*)'$/.exec(expr);

  if (literal) {
    return requiredText(literal, 1);
  }

  if (/^([a-z_][a-z0-9_]*\.)?(rolname|oid)$/i.test(expr) && ctx.rowRole) {
    return ctx.rowRole;
  }

  throw unsupportedSql(`role operand ${raw}`);
}

function evalBool(input: string, ctx: EvalContext): string | boolean {
  const raw = unwrapParens(stripCasts(input));
  const ors = splitTopLevel(raw, "or");

  if (ors.length > 1) {
    return ors.some((part) => evalBool(part, ctx) === true);
  }

  const ands = splitTopLevel(raw, "and");

  if (ands.length > 1) {
    return ands.every((part) => evalBool(part, ctx) === true);
  }

  const not = /^not\s+([\s\S]+)$/i.exec(raw);

  if (not) {
    return evalBool(requiredText(not, 1), ctx) !== true;
  }

  const expr = unwrapParens(stripCasts(raw));
  const lower = expr.toLowerCase();

  if (lower === "session_user") {
    return ctx.sessionUser ?? ctx.user;
  }

  if (["current_user", "current_role", "user"].includes(lower)) {
    return ctx.user;
  }

  const column =
    /^(?:[a-z_][a-z0-9_]*\.)?(rolname|rolsuper|rolbypassrls|rolcanlogin|rolinherit)$/i.exec(
      expr,
    );

  if (column) {
    const name = requiredText(column, 1).toLowerCase();
    const target = ctx.rowRole ?? ctx.user;

    if (name === "rolname") {
      return target;
    }

    const entry = ctx.state.roles.get(target);

    if (!entry) {
      throw unsupportedSql(`unknown role ${target}`);
    }

    if (
      name === "rolsuper" ||
      name === "rolbypassrls" ||
      name === "rolcanlogin" ||
      name === "rolinherit"
    ) {
      return entry[name];
    }

    throw unsupportedSql(`role column ${name}`);
  }

  const hasRole = /^(?:pg_catalog\.)?pg_has_role\s*\(([\s\S]*)\)$/i.exec(expr);

  if (hasRole) {
    const args = splitTopLevel(requiredText(hasRole, 1), ",");

    if (args.length < 2 || args.length > 3) {
      throw unsupportedSql(expr);
    }

    const mode = /^'([a-z ,]+)'$/i
      .exec(requiredText(args, -1))?.[1]
      ?.toLowerCase();

    if (!mode || !/(member|usage|set)/.test(mode)) {
      throw unsupportedSql(expr);
    }

    const member =
      args.length === 3 ? roleOperand(requiredText(args, 0), ctx) : ctx.user;

    const target = roleOperand(requiredText(args, -2), ctx);

    return isMember(ctx.state, member, target);
  }

  const isBool = /^([\s\S]+?)\s+is\s+(not\s+)?(true|false)$/i.exec(expr);

  if (isBool) {
    const value = evalBool(requiredText(isBool, 1), ctx) === true;
    const wanted = requiredText(isBool, 3).toLowerCase() === "true";

    return isBool[2] ? value !== wanted : value === wanted;
  }

  const eq = /^([\s\S]+?)\s*(<>|!=|=)\s*([\s\S]+)$/.exec(expr);

  if (eq) {
    let same: boolean;

    try {
      same =
        roleOperand(requiredText(eq, 1), ctx) ===
        roleOperand(requiredText(eq, 3), ctx);
    } catch (error) {
      if (!(error instanceof Error) || error.cause !== unsupported) {
        throw error;
      }

      same =
        evalBool(requiredText(eq, 1), ctx) ===
        evalBool(requiredText(eq, 3), ctx);
    }

    return eq[2] === "=" ? same : !same;
  }

  const inList = /^(?:[a-z_][a-z0-9_]*\.)?rolname\s+in\s*\(([\s\S]+)\)$/i.exec(
    expr,
  );

  if (inList) {
    const names = splitTopLevel(requiredText(inList, 1), ",").map((item) =>
      roleOperand(item, ctx),
    );

    return names.includes(ctx.rowRole ?? ctx.user);
  }

  if (lower === "true") {
    return true;
  }

  if (lower === "false") {
    return false;
  }

  throw unsupportedSql(`expression ${raw}`);
}

function columnName(item: string) {
  const explicit = /^([\s\S]+?)\s+as\s+"?([a-z_][a-z0-9_]*)"?$/i.exec(item);

  if (explicit) {
    return {
      expr: requiredText(explicit, 1),
      name: requiredText(explicit, 2).toLowerCase(),
    };
  }

  const implicit = /^([\s\S]*[a-z0-9_)"])\s+"?([a-z_][a-z0-9_]*)"?$/i.exec(
    item,
  );

  if (
    implicit &&
    !/(^|\s)(not|and|or|in|is|=)$/i.test(requiredText(implicit, 1).trim()) &&
    !/^(and|or|not|in|is|from)$/i.test(requiredText(implicit, 2)) &&
    !/[=<>]\s*[a-z_]*$/i.test(requiredText(implicit, 1))
  ) {
    return {
      expr: requiredText(implicit, 1),
      name: requiredText(implicit, 2).toLowerCase(),
    };
  }

  const bare = unwrapParens(stripCasts(item));
  const lower = bare.toLowerCase();

  if (
    ["current_user", "session_user", "current_role", "user"].includes(lower)
  ) {
    return { expr: item, name: lower === "user" ? "current_user" : lower };
  }

  const col = /^(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)$/i.exec(bare);

  if (col) {
    return { expr: item, name: requiredText(col, 1).toLowerCase() };
  }

  if (/^(?:pg_catalog\.)?pg_has_role\s*\(/i.test(bare)) {
    return { expr: item, name: "pg_has_role" };
  }

  return { expr: item, name: "?column?" };
}

function evalIdentity(sql: string, ctx: EvalContext): Row[] {
  const match =
    /^select\s+([\s\S]+?)(?:\s+from\s+([\s\S]+?))?(?:\s+where\s+([\s\S]+?))?(?:\s+limit\s+\d+)?$/i.exec(
      sql,
    );

  if (!match) {
    throw unsupportedSql(sql);
  }

  const items = splitTopLevel(requiredText(match, 1), ",").map(columnName);
  const from = match[2]?.trim();
  const where = match[3]?.trim();

  if (!from) {
    if (where) {
      throw unsupportedSql(sql);
    }

    const row: Row = {};

    for (const item of items) {
      row[item.name] = evalBool(item.expr, ctx);
    }

    return [row];
  }

  if (
    !/^(pg_catalog\.)?(pg_roles|pg_authid)(\s+(as\s+)?[a-z_][a-z0-9_]*)?$/i.test(
      from,
    )
  ) {
    throw unsupportedSql(`from ${from}`);
  }

  const rows: Row[] = [];

  for (const roleName of ctx.state.roles.keys()) {
    const rowCtx = { ...ctx, rowRole: roleName };

    if (where && evalBool(where, rowCtx) !== true) {
      continue;
    }

    const row: Row = {};

    for (const item of items) {
      row[item.name] = evalBool(item.expr, rowCtx);
    }

    rows.push(row);
  }

  return rows;
}

// ---------------------------------------------------------------------------
// document_cutover functions
// ---------------------------------------------------------------------------

function routeFor(fn: string, args: unknown[]): FakePgRoute | undefined {
  const contract = contractFunction(fn);

  if (!contract || contract.args.length !== args.length) {
    return undefined;
  }

  return contract.route;
}

function parseArgs(raw: string, values: unknown[]): unknown[] {
  if (!raw.trim()) {
    return [];
  }

  return splitTopLevel(raw, ",").map((arg) => {
    const expr = stripCasts(arg).replace(/^[a-z_]+\s*=>\s*/i, "");
    const param = /^\$(\d+)$/.exec(expr);

    if (param) {
      return values[Number(param[1]) - 1];
    }

    const literal = /^'([^']*)'$/.exec(expr);

    if (literal) {
      return literal[1];
    }

    if (/^null$/i.test(expr)) {
      return null;
    }

    if (/^-?\d+$/.test(expr)) {
      return Number(expr);
    }

    throw unsupportedSql(`function argument ${arg}`);
  });
}

function routeRow(
  state: FakePgState,
  route: FakePgRoute,
  fn: string,
  args: unknown[],
) {
  const rows = (table: string) => state.data.tableRows(table);

  const notNull = (table: string, column: string) =>
    rows(table).filter(
      (row) => row[column] !== null && row[column] !== undefined,
    );

  switch (route) {
    case "schema_version": {
      const version = state.data.schemaVersion();

      if (version === null) {
        throw pgError(
          "42P01",
          'relation "supabase_migrations.schema_migrations" does not exist (acceptance fake)',
        );
      }

      if (!/^\d{14}$/.test(version)) {
        throw pgError(
          "22P02",
          `acceptance fake: schema version ${version} is not a 14-digit bigint`,
        );
      }

      return { [fn]: version };
    }

    case "users": {
      return { [fn]: String(state.data.userCount()) };
    }

    case "table": {
      const value = args[0];
      const text = String(value);
      const table = value === null || value === undefined ? "" : text;

      if (!PROTOTYPE_TABLES.some((name) => name === table)) {
        throw pgError(
          "22023",
          `document_cutover: table ${table} is not a detector table (acceptance fake)`,
        );
      }

      const tenants = new Set(
        notNull(table, "tenant_id").map((row) => String(row.tenant_id)),
      );

      return {
        row_count: String(rows(table).length),
        tenant_count: String(tenants.size),
      };
    }

    case "storage": {
      return {
        referenced_rows: String(
          notNull("pdf_template_artifacts", "storage_path").length,
        ),
        bucket_objects: "0",
      };
    }

    case "external": {
      return { [fn]: String(notNull("pdf_template_artifacts", "url").length) };
    }

    case "jobs": {
      return { [fn]: String(rows("pdf_template_batch_jobs").length) };
    }

    case "reports": {
      return {
        [fn]: String(
          rows("pdf_templates").filter((row) => {
            const report = row.migration_report;

            return (
              report !== null &&
              report !== undefined &&
              !(isObject(report) && Object.keys(report).length === 0)
            );
          }).length,
        ),
      };
    }

    case "integrations": {
      return {
        [fn]: String(
          rows("pdf_template_renders").filter(
            (row) => row.renderer === "docraptor",
          ).length,
        ),
      };
    }

    default: {
      throw unsupportedSql(`unknown function route ${fn}`);
    }
  }
}

function scenarioMatches(
  set: Set<string>,
  route: FakePgRoute,
  args: unknown[],
): boolean {
  if (set.has("*") || set.has(route)) {
    return true;
  }

  return route === "table" && isString(args[0]) && set.has(args[0]);
}

// ---------------------------------------------------------------------------
// Query dispatch
// ---------------------------------------------------------------------------

export interface FakePgResult {
  command: string;
  rowCount: number;
  rows: Row[];
  fields: { name: string }[];
}

function result(rows: Row[], command = "SELECT"): FakePgResult {
  return {
    command,
    rowCount: rows.length,
    rows,
    fields: Object.keys(rows[0] ?? {}).map((name) => ({ name })),
  };
}

const WRITE_SQL =
  /^(insert|update|delete|merge|truncate|create|alter|drop|grant|revoke|copy|call|do|vacuum|analyze|refresh|comment|security|lock|reindex|cluster|import|reassign|notify|listen|prepare transaction)\b/i;

const CONTROL_SQL =
  /^(begin|commit|end|rollback|start transaction|savepoint|release|show|reset|discard|deallocate|set (local |session )?(transaction|statement_timeout|lock_timeout|idle_in_transaction_session_timeout|application_name|search_path|default_transaction_read_only|timezone|time zone|client_encoding))\b/i;

async function dispatch(
  state: FakePgState,
  user: string,
  rawText: string,
  values: unknown[],
  sessionUser: string = user,
): Promise<FakePgResult> {
  const sql = normalize(rawText);
  const lower = sql.toLowerCase();

  const log = (entry: Omit<FakePgQuery, "user" | "text">) => {
    state.queries.push({ user, text: sql, ...entry });
  };

  if (
    /^set\s+(local\s+|session\s+)?(role|session authorization)\b/i.test(sql)
  ) {
    log({ kind: "write" });
    state.writes.push(sql);
    state.onWrite?.(sql);
    throw pgError("42501", "permission denied to set role (acceptance fake)");
  }

  if (
    WRITE_SQL.test(sql) ||
    /\bfor\s+(update|share|no key update|key share)\b/i.test(sql) ||
    /\b(nextval|setval|set_config|pg_advisory_lock|lo_import|lo_unlink|pg_terminate_backend)\s*\(/i.test(
      sql,
    )
  ) {
    log({ kind: "write" });
    state.writes.push(sql);
    state.onWrite?.(sql);
    throw pgError(
      "25006",
      `cannot execute ${sql.split(" ")[0]} in a read-only role (acceptance fake)`,
    );
  }

  if (CONTROL_SQL.test(sql) || /^select\s+1$/i.test(sql)) {
    log({ kind: "control" });

    return result([], sql.split(" ")[0]?.toUpperCase() ?? "SET");
  }

  const calls = [
    ...sql.matchAll(
      /"?document_cutover"?\s*\.\s*"?([a-z_][a-z0-9_]*)"?\s*\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gi,
    ),
  ];

  if (calls.length > 0) {
    const mode = state.data.mode();
    const row: Row = {};
    let empty = false;

    for (const call of calls) {
      const fn = requiredText(call, 1).toLowerCase();
      let args: unknown[];

      try {
        args = parseArgs(requiredText(call, 2), values);
      } catch (error) {
        log({ kind: "unsupported", fn });
        state.unsupported.push(sql);
        throw pgError(
          "XX000",
          `acceptance fake: unsupported query: ${String(isObject(error) && "message" in error ? error.message : undefined)}`,
        );
      }

      const route = routeFor(fn, args);
      log({ kind: "function", fn, args, route });

      if (!canExecute(state, user)) {
        throw pgError(
          "42501",
          `permission denied for ${state.roles.has(user) ? "schema document_cutover" : "function"} (acceptance fake)`,
        );
      }

      if (!route) {
        state.unsupported.push(sql);
        throw pgError(
          "XX000",
          `acceptance fake: document_cutover.${fn} is not in the pinned contract (document-cutover-contract.ts)`,
        );
      }

      if (mode === "permission_denied") {
        throw pgError(
          "42501",
          `permission denied for function ${fn} (acceptance fake)`,
        );
      }

      if (mode === "unavailable") {
        throw pgError(
          "08006",
          "Connection terminated unexpectedly (acceptance fake)",
        );
      }

      if (scenarioMatches(state.hang, route, args)) {
        await Promise.race<never>([]);
      }

      if (scenarioMatches(state.rlsEmpty, route, args)) {
        empty = true;
        continue;
      }

      if (mode === "unknown_shape") {
        Object.assign(row, { unexpected: "shape" });
        continue;
      }

      const computed = routeRow(state, route, fn, args);
      Object.assign(row, computed);
    }

    if (empty) {
      return result([]);
    }

    // Apply a single select-list alias to a scalar result (`select f() as x`).
    const alias =
      /^select\s+[\s\S]+\)\s+(?:as\s+)?"?([a-z_][a-z0-9_]*)"?$/i.exec(sql);

    const keys = Object.keys(row);

    if (
      alias &&
      calls.length === 1 &&
      keys.length === 1 &&
      !/^from$/i.test(requiredText(alias, 1))
    ) {
      return result([
        { [requiredText(alias, 1).toLowerCase()]: row[requiredText(keys, 0)] },
      ]);
    }

    return result([row]);
  }

  if (
    /\b(current_user|session_user|current_role|pg_roles|pg_authid|pg_has_role|rolsuper|rolbypassrls)\b/i.test(
      lower,
    ) &&
    !/\bfrom\s+(?!pg_catalog\.pg_roles|pg_roles|pg_catalog\.pg_authid|pg_authid)[a-z_"]/i.test(
      lower,
    )
  ) {
    try {
      const rows = evalIdentity(sql, { state, user, sessionUser, values });
      log({ kind: "identity" });

      return result(rows);
    } catch (error) {
      if (!(error instanceof Error) || error.cause !== unsupported) {
        throw error;
      }

      log({ kind: "unsupported" });
      state.unsupported.push(sql);
      throw pgError("XX000", `acceptance fake: unsupported query: ${sql}`);
    }
  }

  const direct =
    /\bfrom\s+("?[a-z_][a-z0-9_]*"?(?:\s*\.\s*"?[a-z_][a-z0-9_]*"?)?)/i.exec(
      sql,
    );

  if (
    direct &&
    !/^(pg_catalog\.|information_schema\.)/i.test(requiredText(direct, 1))
  ) {
    const relation = requiredText(direct, 1).replaceAll(/["\s]/g, "");
    log({ kind: "direct" });
    state.directReads.push(relation);

    if (!state.roles.get(user)?.rolsuper && user !== "postgres") {
      throw pgError(
        "42501",
        `permission denied for table ${relation.split(".").at(-1)} (acceptance fake)`,
      );
    }

    return result([]);
  }

  log({ kind: "unsupported" });
  state.unsupported.push(sql);
  throw pgError("XX000", `acceptance fake: unsupported query: ${sql}`);
}

// ---------------------------------------------------------------------------
// pg module surface (Client, Pool)
// ---------------------------------------------------------------------------

export type ConnectionConfig = string | PoolConfig | undefined;

const pgRequire = createRequire(import.meta.url);

/** The real driver's resolver (pg 8.x), or null if pg is not installed. */
function resolveEffective(
  config: ConnectionConfig,
): EffectiveConnection | null {
  try {
    const ctor = z
      .instanceof(Function)
      .safeParse(pgRequire("pg/lib/connection-parameters.js"));

    if (!ctor.success) {
      return null;
    }

    const params: unknown = Reflect.construct(ctor.data, [config]);
    const out: EffectiveConnection = {};

    for (const field of EFFECTIVE_FIELDS) {
      const value: unknown = Object.getOwnPropertyDescriptor(
        params,
        field,
      )?.value;

      if (isObject(value)) {
        out[field] = JSON.stringify(value);
      } else if (
        value === null ||
        value === undefined ||
        isString(value) ||
        isBoolean(value) ||
        isNumber(value)
      ) {
        out[field] = value;
      } else {
        out[field] = z.instanceof(Function).parse(value);
      }
    }

    return out;
  } catch {
    return null;
  }
}

/** Effective params now, and the fields that change once PG* vars are gone. */
export function effectiveConnection(config: ConnectionConfig) {
  const effective = resolveEffective(config);
  const pgKeys = Object.keys(process.env).filter((key) => key.startsWith("PG"));

  if (!effective || pgKeys.length === 0) {
    const pgEnvInfluence: EffectiveField[] = [];

    return { effective, pgEnvInfluence };
  }

  const saved = pgKeys.map((key) => [key, process.env[key]] as const);

  for (const key of pgKeys) {
    Reflect.deleteProperty(process.env, key);
  }

  let clean: EffectiveConnection | null;

  try {
    clean = resolveEffective(config);
  } finally {
    for (const [key, value] of saved) {
      process.env[key] = value;
    }
  }

  const pgEnvInfluence = EFFECTIVE_FIELDS.filter(
    (field) => String(effective[field]) !== String(clean?.[field]),
  );

  return { effective, pgEnvInfluence };
}

function parsedUrlUser(connectionString: string): string | undefined {
  try {
    const parse = z
      .function({
        input: [z.string()],
        output: z.looseObject({ user: z.string().nullish() }),
      })
      .parse(
        createRequire(pgRequire.resolve("pg/package.json"))(
          "pg-connection-string",
        ),
      );

    return parse(connectionString).user ?? undefined;
  } catch {
    try {
      const parsed = new URL(connectionString);

      return parsed.username ? decodeURIComponent(parsed.username) : undefined;
    } catch {
      return undefined;
    }
  }
}

function sessionUserFor(
  state: FakePgState,
  config: ConnectionConfig,
  effective: EffectiveConnection | null,
) {
  const connectionString = isString(config) ? config : config?.connectionString;

  if (state.sessionUserOverride) {
    return { connectionString, user: state.sessionUserOverride };
  }

  if (!connectionString) {
    state.fallbackAttempts += 1;
    throw pgError(
      "08001",
      "no connection string given (acceptance fake): the gate must use DOCUMENT_CUTOVER_DATABASE_URL only, never PG* env vars",
    );
  }

  const parsedUser = parsedUrlUser(connectionString);

  if (!parsedUser) {
    state.fallbackAttempts += 1;
    throw pgError(
      "08001",
      "connection string has no user (acceptance fake): PGUSER fallback is not allowed",
    );
  }

  // The role the real driver logs in as (a `?user=` parameter wins over the
  // URL's user); Supabase pooler user: `<role>.<project-ref>`.
  const user =
    isString(effective?.user) && effective.user ? effective.user : parsedUser;

  const dot = user.indexOf(".");

  return { connectionString, user: dot === -1 ? user : user.slice(0, dot) };
}

function publicConfig({
  connectionString: _url,
  password: _password,
  ...rest
}: PoolConfig) {
  return rest;
}

export type QueryArg = string | { text: string; values?: unknown[] };

type QueryCallback = (
  ...args: [error: unknown] | [error: null, result: FakePgResult]
) => void;

export function createFakeClient(state: FakePgState) {
  return class Client {
    private readonly config: ConnectionConfig;
    private user: string | null = null;
    private ended = false;

    constructor(config?: ConnectionConfig) {
      this.config = config;
    }

    async connect(onConnect?: (error: Error | null) => void): Promise<void> {
      const { effective, pgEnvInfluence } = effectiveConnection(this.config);
      state.connectAttempts.push({
        connectionString: isString(this.config)
          ? this.config
          : this.config?.connectionString,
        configKeys: isObject(this.config)
          ? Object.keys(this.config).filter((key) => key !== "connectionString")
          : [],
        effective,
        pgEnvInfluence,
        gateConfig: isObject(this.config) ? publicConfig(this.config) : {},
      });

      try {
        if (state.tlsFailure) {
          const messages = new Map([
            [
              "SELF_SIGNED_CERT_IN_CHAIN",
              "self-signed certificate in certificate chain",
            ],
            [
              "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
              "unable to verify the first certificate",
            ],
          ]);

          throw Object.assign(
            new Error(
              `${messages.get(state.tlsFailure) ?? state.tlsFailure} (acceptance fake)`,
            ),
            { code: state.tlsFailure },
          );
        }

        if (state.refuseConnections) {
          throw Object.assign(
            new Error("connect ECONNREFUSED 127.0.0.1:9 (acceptance fake)"),
            { code: "ECONNREFUSED" },
          );
        }

        const session = sessionUserFor(state, this.config, effective);

        if (!state.roles.has(session.user)) {
          throw pgError(
            "28P01",
            `password authentication failed for user "${session.user}" (acceptance fake)`,
          );
        }

        state.connections.push(session);
        this.user = session.user;
        onConnect?.(null);
      } catch (error) {
        if (!onConnect || !(error instanceof Error)) {
          throw error;
        }

        onConnect(error);
      }
    }

    async query(
      arg: QueryArg,
      values?: unknown[] | QueryCallback,
      onResult?: QueryCallback,
    ): Promise<FakePgResult> {
      if (this.ended || this.user === null) {
        throw pgError("08003", "Client is not connected (acceptance fake)");
      }

      const text = isString(arg) ? arg : arg.text;

      const params =
        (isObject(arg) && arg.values) || (Array.isArray(values) ? values : []);

      const complete =
        values === undefined || Array.isArray(values) ? onResult : values;

      try {
        const out = await dispatch(
          state,
          state.currentRoleOverride ?? this.user,
          text,
          params,
          this.user,
        );

        complete?.(null, out);

        return out;
      } catch (error) {
        if (complete) {
          complete(error);

          return result([]);
        }

        throw error;
      }
    }

    async end(): Promise<void> {
      this.ended = true;
    }

    release(): void {
      this.ended = true;
    }

    on(): this {
      return this;
    }

    once(): this {
      return this;
    }

    removeListener(): this {
      return this;
    }
  };
}

export function createFakePgModule(state: FakePgState) {
  const Client = createFakeClient(state);
  const Pool = createFakePool(Client);

  const types = {
    setTypeParser: () => undefined,
    getTypeParser: () => (value: unknown) => value,
  };

  const api = { Client, Pool, types, DatabaseError: FakePgError };

  return { ...api, default: api };
}

/** `vi.mock("pg", ...)` factory body for the #2067 suite. */
export function mockPgModule() {
  return createFakePgModule(fakePg);
}
