import { readRows } from "../../../fixtures/pg-results";
import { pgError } from "./harness";
import { isString } from "../../../../apps/admin/lib/value-guards";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { Client } from "pg";

type Filter =
  | { kind: "in"; col: string; val: readonly string[] }
  | { kind: "eq"; col: string; val: unknown }
  | { kind: "is"; col: string; val: null };

const TABLE_RETURNING_RPCS = new Set([
  "admit_public_request_v2",
  "current_user_assignments",
  "web_studio_publish_hosts",
  "web_studio_live_site_pages",
  "web_studio_missionary_subject",
  "web_studio_fund_subject",
  "web_studio_site_live_host",
  "web_studio_organization_giving_fund",
  "web_studio_release_standing",
]);

const IDENT_RE = /^[a-z_][a-z0-9_]*$/i;

function assertIdent(name: string): string {
  if (!IDENT_RE.test(name)) {
    throw new Error(`Unsupported SQL identifier in test adapter: ${name}`);
  }

  return name;
}

const EDITOR_HEAD_COLUMNS =
  "id, status, path, release_id, head_revision, withdrawal_cause, updated_at";

const EDITOR_RELEASE =
  "release:site_releases!site_release_heads_release_fkey(id, reach, doc_version_id, doc_updated_at, published_at)";

function parseSelectColumns(table: string, selectExpr: string): string[] {
  if (
    table === "site_release_heads" &&
    selectExpr === `${EDITOR_HEAD_COLUMNS}, ${EDITOR_RELEASE}`
  ) {
    return [
      EDITOR_HEAD_COLUMNS,
      `(select json_build_object(
          'id', r.id, 'reach', r.reach, 'doc_version_id', r.doc_version_id,
          'doc_updated_at', r.doc_updated_at, 'published_at', r.published_at)
        from public.site_releases as r
        where r.tenant_id = site_release_heads.tenant_id
          and r.id = site_release_heads.release_id) as release`,
    ];
  }

  return selectExpr
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((col) => assertIdent(col));
}

function toRpcError(error: unknown) {
  const err = pgError(error);
  const fields = isRecord(error) ? error : undefined;
  const detail = fields?.detail ?? fields?.details;
  const details = isString(detail) ? detail : undefined;

  return {
    code: err.code,
    message: err.message ?? String(error),
    details,
    detail: details,
    hint: err.hint,
  };
}

export type RealPgSessionSpec = {
  sessionId: string;
  userId: string;
  tenantId: string;
  assignmentId: string;
};

async function withPgRole<T>(
  connectionString: string,
  role: "authenticated" | "service_role",
  session: RealPgSessionSpec | null,
  fn: (client: Client) => Promise<T>,
  headers: Record<string, string> = {},
): Promise<T> {
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query("begin");

    if (role === "authenticated" && session) {
      await client.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', $2, true),
                set_config('request.headers', $3, true)`,
        [
          JSON.stringify({
            sub: session.userId,
            role: "authenticated",
            session_id: session.sessionId,
          }),
          session.userId,
          JSON.stringify({
            ...headers,
            "x-asym-tenant": session.tenantId,
            "x-asym-assignment": session.assignmentId,
          }),
        ],
      );
      await client.query("set local role authenticated");
    } else {
      await client.query("set local role service_role");
    }

    const result = await fn(client);
    await client.query("commit");

    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

export function createRealPgSupabaseClient(
  connectionString: string,
  mode:
    | { role: "authenticated"; session: RealPgSessionSpec }
    | { role: "service_role" },
) {
  const run = <T>(
    fn: (client: Client) => Promise<T>,
    headers?: Record<string, string>,
  ) =>
    withPgRole(
      connectionString,
      mode.role,
      mode.role === "authenticated" ? mode.session : null,
      fn,
      headers,
    );

  return {
    auth: {
      getSession: async () => ({
        data: {
          session:
            mode.role === "authenticated"
              ? { user: { id: mode.session.userId } }
              : null,
        },
      }),
    },
    from: (table: string, directoryTenant?: string) => {
      const safeTable = assertIdent(table);

      const source = directoryTenant
        ? "tenant_member_directory($1::uuid)"
        : safeTable;

      let selectCols = ["*"];
      const filters: Filter[] = [];
      let limitCount: number | null = null;
      let orderBy = "";
      let offset = 0;

      const execute = async (singleMode: "many" | "maybeSingle") => {
        try {
          const rows = await run(async (pgClient) => {
            const values: unknown[] = directoryTenant ? [directoryTenant] : [];
            const whereClauses: string[] = [];

            for (const filter of filters) {
              const col = assertIdent(filter.col);

              if (filter.kind === "is") {
                whereClauses.push(`${col} is null`);
              } else {
                values.push(filter.val);
                whereClauses.push(
                  filter.kind === "in"
                    ? `${col} = any($${values.length})`
                    : `${col} = $${values.length}`,
                );
              }
            }

            const whereSql =
              whereClauses.length > 0
                ? ` where ${whereClauses.join(" and ")}`
                : "";

            const implicitLimit =
              singleMode === "maybeSingle" ? " limit 2" : "";

            const limitSql =
              limitCount === null ? implicitLimit : ` limit ${limitCount}`;

            const sql = `select ${selectCols.join(", ")} from public.${source}${whereSql}${orderBy}${limitSql} offset ${offset}`;
            const res = await pgClient.query(sql, values);

            return readRows(res.rows).map((row) =>
              Object.fromEntries(
                Object.entries(row).map(([key, value]) => [
                  key,
                  value instanceof Date ? value.toISOString() : value,
                ]),
              ),
            );
          });

          if (singleMode === "maybeSingle") {
            if (rows.length > 1) {
              return {
                data: null,
                error: {
                  code: "PGRST116",
                  message:
                    "JSON object requested, multiple (or no) rows returned",
                },
              };
            }

            return { data: rows[0] ?? null, error: null };
          }

          return { data: rows, error: null };
        } catch (error) {
          return { data: null, error: toRpcError(error) };
        }
      };

      const chain = {
        select: (expr: string) => {
          selectCols =
            expr.trim() === "*" ? ["*"] : parseSelectColumns(safeTable, expr);

          return chain;
        },
        eq: (col: string, val: unknown) => {
          filters.push({ kind: "eq", col, val });

          return chain;
        },
        is: (col: string, val: null) => {
          filters.push({ kind: "is", col, val });

          return chain;
        },
        in: (col: string, val: readonly string[]) => {
          filters.push({ kind: "in", col, val });

          return execute("many");
        },
        order: (column: string) => {
          orderBy = ` order by ${assertIdent(column)}`;

          return chain;
        },
        range: (from: number, to: number) => {
          offset = from;
          limitCount = to - from + 1;

          return execute("many");
        },
        limit: (n: number) => {
          limitCount = n;

          return execute("many");
        },
        maybeSingle: () => execute("maybeSingle"),
      };

      return chain;
    },
    rpc: async (
      name: string,
      params: unknown = {},
      headers?: Record<string, string>,
    ) => {
      const safeName = assertIdent(name);

      if (!isRecord(params)) {
        throw new TypeError("Expected named PostgreSQL RPC arguments");
      }

      const entries = Object.entries(params);

      const argsSql = entries
        .map(([key], index) => `${assertIdent(key)} := $${index + 1}`)
        .join(", ");

      const values = entries.map(([, val]) => val);

      try {
        const res = await run(async (pgClient) => {
          if (TABLE_RETURNING_RPCS.has(safeName)) {
            const queryRes = await pgClient.query(
              `select * from public.${safeName}(${argsSql})`,
              values,
            );

            return readRows(queryRes.rows);
          }

          const queryRes = await pgClient.query<{ res: unknown }>(
            `select public.${safeName}(${argsSql}) as res`,
            values,
          );

          return queryRes.rows[0]?.res ?? null;
        }, headers);

        return { data: res, error: null };
      } catch (error) {
        return { data: null, error: toRpcError(error) };
      }
    },
  };
}
