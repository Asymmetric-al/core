import {
  createFakeSupabaseClient,
  FAKE_SUPABASE_URL,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import type { NextRequest } from "next/server";
import { SupabaseQuery } from "../../../../packages/api/tests/fixtures/supabase-query";
import type { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { afterAll, afterEach, beforeAll, vi } from "vitest";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import type { JsonObject } from "@asym/database/types";
import { z } from "zod";
import { randomUUID } from "node:crypto";

import { Client, types } from "pg";
import type { CustomTypesConfig } from "pg";

import type {
  MailDependencies,
  MailSender,
} from "../../../../packages/api/src/email/gateway";
import type { SendEmailOptions } from "@asym/email";
import type { EmailSendResult } from "@asym/email/types";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

type Row = ReturnType<typeof readRow>;

type Filter = {
  op: "eq" | "neq" | "lte" | "ilike" | "is" | "in" | "notnull";
  col: string;
  val: unknown;
};

type Write =
  | { kind: "insert"; row: JsonObject }
  | {
      kind: "upsert";
      row: JsonObject;
      onConflict: string;
      ignoreDuplicates?: boolean;
    }
  | { kind: "update"; row: JsonObject };

const IDENT = /^[a-z_][a-z0-9_]*$/;

function ident(name: string) {
  if (!IDENT.test(name)) {
    throw new Error(`Unsupported identifier: ${name}`);
  }

  return name;
}

function param(value: unknown) {
  return isRecord(value) ? JSON.stringify(value) : value;
}

function column(name: string, base?: string) {
  const [owner, col] = name.includes(".") ? name.split(".") : [base, name];

  return owner ? `${ident(owner)}.${ident(col)}` : ident(col);
}

function whereOf(filters: Filter[], values: unknown[], base?: string) {
  const where = filters.map((f) => {
    const col = column(f.col, base);

    if (f.op === "is") {
      return `${col} IS NULL`;
    }

    if (f.op === "notnull") {
      return `${col} IS NOT NULL`;
    }

    values.push(f.val);

    if (f.op === "in") {
      return `${col} = ANY($${values.length})`;
    }

    const op = { eq: "=", neq: "<>", lte: "<=", ilike: "ILIKE" }[f.op];

    return `${col} ${op} $${values.length}`;
  });

  return where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
}

function errorOf(error: unknown) {
  const e = isRecord(error) ? error : undefined;

  return {
    code: e?.code === undefined ? undefined : readText(e.code),
    message:
      e?.message === undefined || e.message === null
        ? String(error)
        : readText(e.message),
    details: e?.detail === undefined ? undefined : readText(e.detail),
  };
}

function isCallable(value: unknown): value is (...args: never[]) => void {
  return typeof value === "function";
}

const restTypes: CustomTypesConfig = {
  getTypeParser(oid, format) {
    if (oid === types.builtins.TIMESTAMPTZ) {
      return (value: string) => {
        const iso = new Date(value).toISOString();
        const microseconds = /\.[0-9]{3}([0-9]{1,3})/.exec(value)?.[1];

        return microseconds ? `${iso.slice(0, -1) + microseconds}Z` : iso;
      };
    }

    if (oid === types.builtins.INT8 || oid === types.builtins.NUMERIC) {
      return Number;
    }

    const parser: unknown = types.getTypeParser(oid, format);

    if (!isCallable(parser)) {
      throw new TypeError("Expected a PostgreSQL type parser");
    }

    return parser;
  },
};

export type SessionContext = { claims: string; headers: string };

export function serviceClient(url: string, session?: SessionContext) {
  const run = async <T>(fn: (c: Client) => Promise<T>) => {
    const c = new Client({ connectionString: url, types: restTypes });
    await c.connect();

    try {
      await c.query("BEGIN");

      if (session) {
        await c.query(
          "SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)",
          [session.claims, session.headers],
        );
        await c.query("SET LOCAL ROLE authenticated");
      } else {
        await c.query("SET LOCAL ROLE service_role");
      }

      const out = await fn(c);
      await c.query("COMMIT");

      return out;
    } catch (error) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      await c.end().catch(() => undefined);
    }
  };

  const from = (table: string) => {
    const filters: Filter[] = [];
    let cols = "*";
    let joins: { name: string; cols: string[] }[] = [];
    let counted = false;
    let limit: number | null = null;
    let offset = 0;
    const orders: { col: string; ascending: boolean }[] = [];
    let write: Write | null = null;

    type ReadMode = "many" | "single" | "maybeSingle";

    const selectResult = (rows: Row[], mode: ReadMode) => {
      if (mode === "many") {
        return { data: rows, error: null };
      }

      if (rows.length === 1) {
        return { data: rows[0], error: null };
      }

      if (rows.length === 0 && mode === "maybeSingle") {
        return { data: null, error: null };
      }

      return {
        data: null,
        error: {
          code: "PGRST116",
          message: "JSON object requested, multiple (or no) rows returned",
        },
      };
    };

    const execWrite = async (w: Write, mode?: ReadMode) => {
      const projection = mode ? ` RETURNING ${cols}` : "";

      try {
        const result = await run(async (c) => {
          const keys = Object.keys(w.row).map(ident);
          const values = keys.map((k) => param(w.row[k]));

          if (w.kind === "update") {
            const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
            const where = whereOf(filters, values);

            return await c.query(
              `UPDATE public.${ident(table)} SET ${sets} ${where}${projection}`,
              values,
            );
          }

          const slots = keys.map((_, i) => `$${i + 1}`).join(", ");

          const conflict =
            w.kind === "upsert"
              ? ` ON CONFLICT (${w.onConflict
                  .split(",")
                  .map((col) => ident(col.trim()))
                  .join(", ")}) ${
                  w.ignoreDuplicates
                    ? "DO NOTHING"
                    : `DO UPDATE SET ${keys
                        .map((k) => `${k} = EXCLUDED.${k}`)
                        .join(", ")}`
                }`
              : "";

          return await c.query(
            `INSERT INTO public.${ident(table)} (${keys.join(", ")}) VALUES (${slots})${conflict}${projection}`,
            values,
          );
        });

        const response = mode
          ? selectResult(readRows(result.rows), mode)
          : { data: null, error: null };

        return counted ? { ...response, count: result.rowCount } : response;
      } catch (error) {
        return { data: null, error: errorOf(error) };
      }
    };

    const exec = async (mode: ReadMode) => {
      try {
        const { rows, count } = await run(async (c) => {
          const values: unknown[] = [];
          const base = joins.length > 0 ? table : undefined;
          const where = whereOf(filters, values, base);

          const source = [
            `public.${ident(table)}`,
            ...joins.map(
              (j) =>
                `JOIN public.${ident(j.name)} ON ${ident(j.name)}.id = ${ident(table)}.${ident(j.name.replace(/s$/, ""))}_id`,
            ),
          ].join(" ");

          const projection =
            joins.length === 0
              ? cols
              : [
                  cols === "*" ? `${ident(table)}.*` : cols,
                  ...joins.map(
                    (j) =>
                      `json_build_object(${j.cols
                        .map(
                          (field) =>
                            `'${ident(field)}', ${column(field, j.name)}`,
                        )
                        .join(", ")}) AS ${ident(j.name)}`,
                  ),
                ].join(", ");

          const sql = [
            `SELECT ${projection} FROM ${source}`,
            where,
            orders.length
              ? `ORDER BY ${orders
                  .map(
                    (o) =>
                      column(o.col, base) + (o.ascending ? " ASC" : " DESC"),
                  )
                  .join(", ")}`
              : "",
            limit === null ? "" : `LIMIT ${limit}`,
            offset > 0 ? `OFFSET ${offset}` : "",
          ].join(" ");

          const found = readRows((await c.query(sql, values)).rows);

          if (!counted) {
            return { rows: found, count: undefined };
          }

          const total = await c.query(
            `SELECT count(*) AS n FROM ${source} ${where}`,
            values,
          );

          return { rows: found, count: Number(readRow(total.rows[0]).n) };
        });

        if (mode === "many" && count !== undefined) {
          return { data: rows, count, error: null };
        }

        return selectResult(rows, mode);
      } catch (error) {
        return { data: null, error: errorOf(error) };
      }
    };

    class MailQuery extends SupabaseQuery<
      Awaited<ReturnType<typeof exec> | ReturnType<typeof execWrite>>
    > {
      protected result() {
        return write ? execWrite(write) : exec("many");
      }

      insert(row: JsonObject) {
        write = { kind: "insert", row };

        return this;
      }
      upsert(
        row: JsonObject,
        options: { onConflict: string; ignoreDuplicates?: boolean },
      ) {
        write = { kind: "upsert", row, ...options };

        return this;
      }
      update(row: JsonObject, options?: { count?: "exact" }) {
        counted = options?.count === "exact";
        write = { kind: "update", row };

        return this;
      }
      select(expr = "*", options?: { count?: "exact" }) {
        if (!write) {
          counted = options?.count === "exact";
        }

        const parts = expr.split(/,(?![^(]*\))/).map((part) => part.trim());
        joins = parts.flatMap((part) => {
          const embed = /^([a-z_]+)!inner\(([a-z_, ]+)\)$/.exec(part);

          return embed
            ? [
                {
                  name: readText(embed[1]),
                  cols: readText(embed[2])
                    .split(",")
                    .map((c) => c.trim()),
                },
              ]
            : [];
        });
        const plain = parts.filter((part) => !part.includes("!inner("));
        cols =
          plain.length === 1 && plain[0] === "*"
            ? "*"
            : plain
                .map((part) => {
                  if (
                    table === "missionaries" &&
                    part === "worker_public_name"
                  ) {
                    return "public.worker_public_name(missionaries) AS worker_public_name";
                  }

                  return table === "gift_receipt_files" &&
                    [
                      "receipt_file_reissue_pending",
                      "receipt_file_frozen_projection",
                    ].includes(part)
                    ? `public.${ident(part)}(gift_receipt_files) AS ${ident(part)}`
                    : column(part, joins.length > 0 ? table : undefined);
                })
                .join(", ");

        return this;
      }
      eq(col: string, val: unknown) {
        filters.push({ op: "eq", col, val });

        return this;
      }
      lte(col: string, val: unknown) {
        filters.push({ op: "lte", col, val });

        return this;
      }
      neq(col: string, val: unknown) {
        filters.push({ op: "neq", col, val });

        return this;
      }
      ilike(col: string, val: unknown) {
        filters.push({ op: "ilike", col, val });

        return this;
      }
      is(col: string, val: null) {
        filters.push({ op: "is", col, val });

        return this;
      }
      not(col: string, operator: "is", val: null) {
        if (operator !== "is" || val !== null) {
          throw new Error(`Unsupported not filter: ${operator}`);
        }

        filters.push({ op: "notnull", col, val });

        return this;
      }
      range(start: number, to: number) {
        offset = start;
        limit = to - start + 1;

        return this;
      }
      in(col: string, val: unknown[]) {
        filters.push({ op: "in", col, val });

        return this;
      }
      order(col: string, options?: { ascending?: boolean }) {
        orders.push({ col, ascending: options?.ascending ?? true });

        return this;
      }
      limit(n: number) {
        limit = n;

        return this;
      }
      single = () => (write ? execWrite(write, "single") : exec("single"));
      maybeSingle = () =>
        write ? execWrite(write, "maybeSingle") : exec("maybeSingle");
    }

    return new MailQuery();
  };

  const rpc = async (name: string, params: Row = {}) => {
    const entries = Object.entries(params);

    const args = entries
      .map(([key], index) => `${ident(key)} => $${index + 1}`)
      .join(", ");

    try {
      const data = await run(async (c) => {
        const { rows: signatures } = await c.query<{
          returns_set: boolean;
          array_args: string[];
        }>(
          `SELECT p.proretset AS returns_set, ARRAY(
              SELECT p.proargnames[arg.position] FROM unnest(p.proargtypes) WITH ORDINALITY AS arg(type_id,position)
              JOIN pg_type t ON t.oid=arg.type_id WHERE t.typcategory='A'
            ) AS array_args
            FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
            WHERE n.nspname='public' AND p.proname=$1
              AND $2::text[] <@ coalesce(p.proargnames,'{}'::text[])`,
          [name, Object.keys(params)],
        );

        const values = entries.map(([key, value]) =>
          (isRecord(value) || Array.isArray(value)) &&
          !signatures.some((sig) => sig.array_args.includes(key))
            ? JSON.stringify(value)
            : value,
        );

        if (signatures.some((sig) => sig.returns_set)) {
          return (
            await c.query<Row>(
              `SELECT * FROM public.${ident(name)}(${args})`,
              values,
            )
          ).rows;
        }

        return (
          (
            await c.query<{ res: unknown }>(
              `SELECT public.${ident(name)}(${args}) AS res`,
              values,
            )
          ).rows[0]?.res ?? null
        );
      });

      return { data, error: null };
    } catch (error) {
      return { data: null, error: errorOf(error) };
    }
  };

  return { from, rpc };
}

export async function receiptAuditRequest(
  url: string,
  serviceKey: string,
  input: RequestInfo | URL,
  init?: RequestInit,
) {
  const { origin, pathname, searchParams } = postgrestRequestUrl(input);
  const headers = new Headers(init?.headers);

  if (
    origin !== FAKE_SUPABASE_URL ||
    init?.method !== "POST" ||
    pathname !== "/rest/v1/rpc/record_export_audit" ||
    searchParams.size !== 0 ||
    headers.get("apikey") !== serviceKey ||
    headers.get("authorization") !== `Bearer ${serviceKey}`
  ) {
    throw new Error("Expected the audit writer's one command");
  }

  const { data, error } = await serviceClient(url).rpc(
    "record_export_audit",
    readRow(await new Response(init.body).json()),
  );

  return error ? Response.json(error, { status: 400 }) : Response.json(data);
}

type ReceiptData = {
  from: ReturnType<typeof serviceClient>["from"];
  rpc: (
    name: string,
    args: ReturnType<typeof readRow>,
  ) => Promise<{ data: unknown; error: unknown }>;
  storage?: ReturnType<typeof receiptFiles>["storage"];
};

const consent = {
  tables: [
    "email_suppressions",
    "email_suppression_groups",
    "donors",
    "account_links",
  ],
  commands: ["mail_suppression_key", "normalize_email", "login_ids_at_address"],
};

const deliveryCommands = [
  "mail_delivery_open_anchored",
  "mail_delivery_claim_anchored",
  "mail_delivery_settle_anchored",
  "mail_delivery_repair_anchored",
  "record_mail_suppression_audit",
];

const authMail = {
  tables: consent.tables,
  commands: [
    ...consent.commands,
    ...deliveryCommands,
    "mail_link_source_id",
    "mail_read_tenant_sender",
  ],
};

const inbound = {
  tables: ["tenants", "email_inbound_messages", "workflow_dispatch_requests"],
  commands: ["mail_inbound_store"],
};

const access = {
  consent,
  authMail,
  testSend: {
    tables: [...consent.tables, "tenant_email_settings"],
    commands: [
      ...consent.commands,
      ...deliveryCommands,
      "tenant_member_profiles",
      "mail_prepare_test_request",
    ],
  },
  eve: {
    tables: [
      ...consent.tables,
      "profiles",
      "eve_notification_recipient_configs",
    ],
    commands: [
      ...consent.commands,
      ...deliveryCommands,
      "tenant_member_profiles",
      "claim_eve_notification_record",
    ],
  },
  receipt: {
    tables: [
      "staged_gifts",
      "contribution_adjustments",
      "donors",
      "profiles",
      "account_links",
      "posted_gifts",
      "email_send_logs",
      "gift_receipt_facts",
      "gift_receipt_files",
      "funds",
      "missionaries",
      "parties",
      "contribution_receipt_delivery_policies",
    ],
    commands: [
      ...deliveryCommands,
      "mail_receipt_clock",
      "receipt_resend_authorized",
    ],
  },
  detail: {
    tables: [
      "donations",
      "donors",
      "donor_pledges",
      "staged_gifts",
      "posted_gifts",
      "staged_gift_allocations",
      "funds",
      "contribution_adjustments",
      "contribution_approval_policies",
      "contribution_operation_audit_events",
      "contribution_corrections",
      "contribution_correction_requests",
      "donation_crm_links",
      "contribution_receipt_delivery_policies",
      "audit_logs",
      "email_send_logs",
    ],
    commands: [
      "staff_contribution_list",
      "staff_staged_gift_holds",
      "staff_receipt_delivery_states",
    ],
  },
  settings: {
    tables: ["tenant_email_settings"],
    commands: ["upsert_tenant_email_settings"],
  },
  facts: { tables: [], commands: ["record_tenant_email_provider_facts"] },
  events: {
    tables: [...inbound.tables, ...authMail.tables],
    commands: [
      ...inbound.commands,
      ...authMail.commands,
      "mail_delivery_apply_event",
    ],
  },
  recovery: {
    tables: [...inbound.tables, "tenant_email_settings"],
    commands: [
      ...inbound.commands,
      "acquire_workflow_work_claim",
      "release_workflow_work_claim",
      "record_workflow_dispatch_outcome",
      "mark_tenant_email_settings_inbound_proven",
    ],
  },
} satisfies Record<string, { tables: string[]; commands: string[] }>;

type Access = keyof typeof access;

const transportFailures: unknown[] = [];

const mailTimeout = new Error("Resend request timed out");

export function guardMailFetch(transport: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await transport(input, init);
    } catch (error) {
      if (error !== mailTimeout) {
        transportFailures.push(error);
      }

      throw error;
    }
  };
}

export async function mailRequest(
  client: ReceiptData,
  scope: Access,
  request: Request,
) {
  const { origin, pathname, searchParams } = postgrestRequestUrl(request);
  const allowed: { tables: string[]; commands: string[] } = access[scope];

  if (origin !== FAKE_SUPABASE_URL) {
    throw new Error("Unexpected Supabase origin");
  }

  const object = /^\/storage\/v1\/object\/(info\/)?gift-files\/(.+)$/.exec(
    pathname,
  );

  if (
    scope === "receipt" &&
    object &&
    client.storage &&
    request.method === "GET" &&
    !searchParams.size
  ) {
    const bucket = client.storage.from("gift-files");
    const key = decodeURIComponent(readText(object[2]));

    if (object[1]) {
      const { data, error } = await bucket.info(key);

      return error
        ? Response.json(error, { status: 404 })
        : Response.json(data);
    }

    const { data } = await bucket.download(key);

    return data
      ? new Response(data)
      : Response.json(
          { statusCode: "404", message: "File not found" },
          { status: 404 },
        );
  }

  if (pathname.startsWith("/rest/v1/rpc/")) {
    const name = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(pathname)?.[1];
    const allowPostgrestFilter = name === "staff_contribution_list";

    if (
      request.method !== "POST" ||
      (!allowPostgrestFilter && searchParams.size !== 0) ||
      !name ||
      !allowed.commands.includes(name)
    ) {
      throw new Error(`Unexpected RPC request ${pathname}`);
    }

    const params = readRow(await request.json());
    const { data, error } = await client.rpc(name, params);

    if (error !== null) {
      return Response.json(error, { status: 400 });
    }

    if (!allowPostgrestFilter || !Array.isArray(data)) {
      return Response.json(data);
    }

    let rows = data.map((row) => readRow(row));

    for (const [field, value] of searchParams) {
      if (field === "select") {
        continue;
      }

      if (!value.startsWith("eq.")) {
        throw new Error(`Unsupported RPC filter ${field}=${value}`);
      }

      const expected = value.slice(3);
      rows = rows.filter((row) => String(row[field]) === expected);
    }

    if (request.headers.get("accept") === "application/vnd.pgrst.object+json") {
      if (rows.length !== 1) {
        return Response.json(
          {
            code: "PGRST116",
            details: `The result contains ${rows.length} rows`,
            message: "JSON object requested, multiple (or no) rows returned",
          },
          { status: 406 },
        );
      }

      return Response.json(rows[0]);
    }

    return Response.json(rows);
  }

  const table = /^\/rest\/v1\/([a-z_]+)$/.exec(pathname)?.[1];

  if (!table || !allowed.tables.includes(table)) {
    throw new Error(`Unexpected receipt request ${pathname}`);
  }

  const { headers, method } = request;
  const counted = headers.get("prefer")?.includes("count=exact");
  const select = searchParams.get("select");
  const query = client.from(table);
  const ledger = scope === "recovery" && table === "workflow_dispatch_requests";

  if (
    ledger &&
    method === "POST" &&
    searchParams.get("on_conflict") === "tenant_id,idempotency_key" &&
    headers.get("prefer")?.includes("resolution=ignore-duplicates")
  ) {
    query.upsert(z.record(z.string(), z.json()).parse(await request.json()), {
      onConflict: "tenant_id,idempotency_key",
      ignoreDuplicates: true,
    });
  } else if (ledger && method === "PATCH") {
    query.update(
      z.record(z.string(), z.json()).parse(await request.json()),
      counted ? { count: "exact" } : {},
    );
  } else if (method !== "GET" || !select) {
    throw new Error("Unexpected receipt operation");
  }

  if (select !== null) {
    query.select(select, counted ? { count: "exact" } : {});
  }

  const offset = searchParams.get("offset");

  for (const [field, value] of searchParams) {
    if (field === "select" || (field === "on_conflict" && method === "POST")) {
      continue;
    }

    if (field === "order") {
      for (const term of value.split(",")) {
        if (!/^[a-z_]+\.(asc|desc)$/.test(term)) {
          throw new Error("Expected receipt sort direction");
        }

        query.order(readText(term.split(".")[0]), {
          ascending: term.endsWith(".asc"),
        });
      }
    } else if (field === "limit" && /^\d+$/.test(value)) {
      const limit = Number.parseInt(value, 10);

      if (offset === null) {
        query.limit(limit);
      } else if (scope === "eve" && /^\d+$/.test(offset)) {
        const start = Number.parseInt(offset, 10);
        query.range(start, start + limit - 1);
      } else {
        throw new Error("Unexpected page offset");
      }
    } else if (
      field === "offset" &&
      scope === "eve" &&
      searchParams.has("limit")
    ) {
      continue;
    } else if (
      value === "not.is.null" &&
      (scope === "eve" || scope === "recovery")
    ) {
      query.not(field, "is", null);
    } else if (
      value.startsWith("ilike.") &&
      field === "email" &&
      table === "donors" &&
      scope !== "receipt"
    ) {
      query.ilike(field, value.slice(6));
    } else if (value.startsWith("eq.")) {
      query.eq(field, value.slice(3));
    } else if (/^in\.\([a-zA-Z0-9_,-]+\)$/.test(value)) {
      query.in(field, value.slice(4, -1).split(","));
    } else {
      throw new Error(`Unexpected receipt filter ${field}`);
    }
  }

  const single = headers.get("accept") === "application/vnd.pgrst.object+json";
  const returning = ledger && method !== "GET" && select !== null;
  let answer;

  if (single) {
    answer = await query.single();
  } else if (returning) {
    answer = await query.maybeSingle();
  } else {
    answer = await query;
  }

  if (answer.error !== null) {
    return Response.json(answer.error, { status: 400 });
  }

  if (table === "gift_receipt_facts" && Array.isArray(answer.data)) {
    return Response.json(
      answer.data.map((value: unknown) => {
        const row = readRow(value);
        const date = row.gift_date;

        if (!(date instanceof Date)) {
          return row;
        }

        const day = [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join("-");

        return { ...row, gift_date: day };
      }),
    );
  }

  const responseHeaders = new Headers();

  if (counted) {
    responseHeaders.set(
      "content-range",
      `*/${readInteger(readRow(answer).count)}`,
    );
  }

  if (returning && !single) {
    return Response.json(answer.data === null ? [] : [answer.data], {
      headers: responseHeaders,
    });
  }

  return Response.json(answer.data, { headers: responseHeaders });
}

export function receiptClient(client: ReceiptData, scope: Access = "receipt") {
  return createFakeSupabaseClient(
    guardMailFetch(async (input, init) => {
      const headers = new Headers(init?.headers);

      if (
        headers.get("apikey") !== "anon-key" ||
        headers.get("authorization") !== "Bearer anon-key"
      ) {
        throw new Error("Unexpected isolated receipt client");
      }

      return await mailRequest(client, scope, new Request(input, init));
    }),
  );
}

export function registerMailGuard() {
  beforeAll(() => {
    vi.stubGlobal(
      "fetch",
      guardMailFetch(async () => {
        throw new Error("Unexpected external fetch in realstack test");
      }),
    );
  });
  afterEach(() => {
    if (transportFailures.length > 0) {
      throw new AggregateError(
        transportFailures.splice(0),
        "Unexpected receipt requests",
      );
    }
  });
  afterAll(() => {
    vi.unstubAllGlobals();
  });
}

type StaffLogin = {
  userId: string;
  tenantId: string;
  assignmentId: string;
  staffRole: "finance" | "development";
  isTenantAdmin: boolean;
  email?: string | null;
};

export function staffMailSession() {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", FAKE_SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "receipt-public");
}

export async function staffMailRequest(
  request: NextRequest,
  who: StaffLogin,
  run: (request: NextRequest) => Promise<Response>,
  session?: {
    client: ReceiptData;
    scope: "settings" | "detail";
    facts?: ReceiptData;
  },
) {
  const bearer = `Bearer receipt-${who.assignmentId}`;
  request.headers.set("authorization", bearer);
  request.headers.set("x-asym-role-class", "staff");
  const previous = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    guardMailFetch(async (input, init) => {
      const req = new Request(input, init);
      const { origin, pathname, searchParams } = postgrestRequestUrl(req);
      const { headers, method } = req;

      if (origin !== FAKE_SUPABASE_URL) {
        throw new Error("Unexpected staff origin");
      }

      if (
        session?.facts &&
        headers.get("apikey") === "mail-event-service" &&
        headers.get("authorization") === "Bearer mail-event-service"
      ) {
        return await mailRequest(session.facts, "facts", req);
      }

      if (
        headers.get("apikey") !== "receipt-public" ||
        headers.get("authorization") !== bearer
      ) {
        throw new Error("Unexpected staff client");
      }

      if (
        method === "GET" &&
        pathname === "/auth/v1/user" &&
        !searchParams.size
      ) {
        return Response.json({
          id: who.userId,
          aud: "authenticated",
          email: who.email ?? null,
        });
      }

      if (
        method === "GET" &&
        pathname === "/rest/v1/profiles" &&
        searchParams.size === 2 &&
        searchParams.get("select") === "id" &&
        searchParams.get("user_id") === `eq.${who.userId}`
      ) {
        return Response.json({ id: who.userId });
      }

      if (
        method === "POST" &&
        pathname === "/rest/v1/rpc/current_user_assignments" &&
        !searchParams.size
      ) {
        return Response.json([
          {
            id: who.assignmentId,
            user_id: who.userId,
            tenant_id: who.tenantId,
            role: "staff",
            staff_role: who.staffRole,
            is_tenant_admin: who.isTenantAdmin,
            updated_at: "2026-11-01T00:00:00Z",
          },
        ]);
      }

      if (
        !session ||
        headers.get("x-asym-tenant") !== who.tenantId ||
        headers.get("x-asym-assignment") !== who.assignmentId
      ) {
        throw new Error("Unexpected receipt request scope");
      }

      return await mailRequest(session.client, session.scope, req);
    }),
  );

  try {
    return await run(request);
  } finally {
    vi.stubGlobal("fetch", previous);
  }
}

const authSubmission = z.strictObject({
  from: z.string(),
  to: z.tuple([z.string().min(1)]),
  html: z.string(),
  text: z.string(),
  subject: z.string(),
  tags: z.tuple([
    z.strictObject({ name: z.literal("asym_record"), value: z.literal("1") }),
  ]),
});

export async function authMailResponse(
  request: Request,
  send: ReturnType<typeof provider>["send"] | undefined,
) {
  const { headers } = request;
  const apiKey = headers.get("authorization")?.slice(7);
  const idempotencyKey = headers.get("idempotency-key");

  if (
    request.method !== "POST" ||
    request.url !== "https://api.resend.com/emails" ||
    headers.get("authorization") !== "Bearer fixture-not-a-key" ||
    !apiKey ||
    !idempotencyKey ||
    !send
  ) {
    throw new Error("Unexpected auth mail submission");
  }

  const { to, from, ...content } = authSubmission.parse(await request.json());
  const name = /^(.+) <accounts@example\.test>$/.exec(from)?.[1];

  if (!name) {
    throw new Error("Unexpected auth mail sender");
  }

  const answer = await send(apiKey, {
    ...content,
    from: { email: "accounts@example.test", name },
    to: { email: to[0] },
    idempotencyKey,
  });

  if (answer.success) {
    return Response.json({ id: readText(answer.messageId) });
  }

  const message = readText(answer.errors?.[0]?.message);

  if (answer.providerStatus === undefined) {
    if (message !== mailTimeout.message) {
      throw new Error("Unexpected provider error");
    }

    throw mailTimeout;
  }

  return Response.json(
    {
      name: answer.providerErrorName,
      message,
      statusCode: answer.providerStatus,
    },
    { status: answer.providerStatus },
  );
}

export function sessionClient(url: string, session: SessionContext) {
  return serviceClient(url, session);
}

export function receiptClockClient(
  url: string,
  readClock: () => Promise<string>,
) {
  const client = serviceClient(url);

  return {
    ...client,
    rpc: async (name: string, args: Row = {}) =>
      name === "mail_receipt_clock"
        ? { data: await readClock(), error: null }
        : await client.rpc(name, args),
  };
}

export function historicalReceiptClient(url: string, db: Client) {
  const client = receiptClockClient(url, async () =>
    readText(
      readRow((await db.query("SELECT clock_timestamp()::text AS at")).rows[0])
        .at,
    ),
  );

  const commands = new Map([
    ["mail_delivery_open_anchored", "mail_delivery_open"],
    ["mail_delivery_claim_anchored", "mail_delivery_claim"],
    ["mail_delivery_settle_anchored", "mail_delivery_settle"],
  ]);

  return {
    ...client,
    rpc(name: string, args: Row = {}) {
      const historical = commands.get(name);

      if (!historical) {
        return client.rpc(name, args);
      }

      const { p_expected_tenant_id, p_source_id, ...delivery } = args;

      if (!z.string().safeParse(p_source_id).success) {
        throw new TypeError("Missing receipt source");
      }

      return client.rpc(historical, {
        p_tenant_id: p_expected_tenant_id,
        ...delivery,
      });
    },
  };
}

export type MailSide = {
  tenant: string;
  donor: string;
  email: string;
  donation: string;
  gift: string;
};

export async function mailGift(
  db: Client,
  side: { tenant: string; donor: string },
  amount = 2500,
) {
  const donation = readRowId(
    (
      await db.query(
        `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status)
       VALUES ($1, $2, $3, 'usd', 'completed') RETURNING id`,
        [side.tenant, side.donor, amount],
      )
    ).rows[0],
  );

  const gift = readRowId(
    (
      await db.query(
        `INSERT INTO public.staged_gifts
         (tenant_id, donation_id, donor_id, amount, currency, intake_format, status)
       VALUES ($1, $2, $3, $4, 'usd', 'legacy_header', 'received') RETURNING id`,
        [side.tenant, donation, side.donor, amount],
      )
    ).rows[0],
  );

  return { donation, gift };
}

export async function mailSide(db: Client, label: string): Promise<MailSide> {
  const tenant = randomUUID();
  const email = `p3-${label.toLowerCase()}-${tenant.slice(0, 8)}@example.test`;
  await db.query(
    "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
    [tenant, `P3 mail ${label}`],
  );
  const party = randomUUID();
  await db.query(
    "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
    [party, tenant, `Giver ${label}`],
  );

  const donor = readRowId(
    (
      await db.query(
        `INSERT INTO public.donors (tenant_id, party_id, name, email)
       VALUES ($1, $2, $3, $4) RETURNING id`,
        [tenant, party, `Giver ${label}`, email],
      )
    ).rows[0],
  );

  return { tenant, donor, email, ...(await mailGift(db, { tenant, donor })) };
}

const MAIL_PART_FILES = "AL-2681 P3 real-stack files that run the mail part";

export const MAIL_PART_WAIT_MS = 900_000;

export async function holdMailPart(db: Client) {
  await db.query(
    "SELECT pg_catalog.pg_advisory_lock(pg_catalog.hashtext($1))",
    [MAIL_PART_FILES],
  );
}

export async function releaseMailPart(db: Client) {
  await db.query(
    "SELECT pg_catalog.pg_advisory_unlock(pg_catalog.hashtext($1))",
    [MAIL_PART_FILES],
  );
}

export async function removeMailSides(db: Client, sides: MailSide[]) {
  const tenants = sides.map((side) => side.tenant);
  await db.query("BEGIN");

  try {
    await db.query("SET LOCAL session_replication_role = replica");

    for (const table of [
      "communication_event_relations",
      "communication_events",
      "account_links",
      "email_events",
      "email_suppressions",
      "email_suppression_groups",
      "staged_gifts",
      "email_send_logs",
      "audit_logs",
      "contribution_receipt_snapshots",
      "contribution_adjustments",
      "donations",
      "donors",
      "parties",
    ]) {
      await db.query(
        `DELETE FROM public.${table} WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      );
    }

    await db.query(
      "DELETE FROM private.donor_email_provenance WHERE tenant_id = ANY($1::uuid[])",
      [tenants],
    );
    await db.query(
      "DELETE FROM private.crm_donor_giving WHERE tenant_id = ANY($1::uuid[])",
      [tenants],
    );
    await db.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [
      tenants,
    ]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export const SENDER: MailSender = {
  apiKey: "fixture-not-a-key",
  fromEmail: "receipts@example.test",
  fromName: "Receipts",
  replyToEmail: null,
};

export const accepted = (): EmailSendResult => ({
  success: true,
  messageId: `msg_${randomUUID()}`,
  correlationId: randomUUID(),
  recipientCount: 1,
});

export const refused = (status = 422): EmailSendResult => ({
  success: false,
  correlationId: randomUUID(),
  recipientCount: 1,
  providerStatus: status,
  providerErrorName: "validation_error",
  errors: [{ code: "validation_error", message: "The provider refused it." }],
});

export const noAnswer = (): EmailSendResult => ({
  success: false,
  correlationId: randomUUID(),
  recipientCount: 1,
  errors: [{ code: "unknown", message: "Resend request timed out" }],
});

type Step = EmailSendResult | Error | (() => Promise<EmailSendResult>);

export function provider(steps: Step[] = []) {
  const calls: { apiKey: string; options: SendEmailOptions }[] = [];

  const send = async (apiKey: string, options: SendEmailOptions) => {
    calls.push({ apiKey, options });
    const step = steps.shift() ?? accepted();

    if (step instanceof Error) {
      throw step;
    }

    return isCallable(step) ? await step() : step;
  };

  return { calls, send };
}

export function mailDeps(
  url: string,
  send: MailDependencies["sendEmail"],
  options: {
    sender?: MailSender | null;
    now?: () => Date;
    audits?: Row[];
  } = {},
): MailDependencies {
  const client = serviceClient(url);

  return {
    sendEmail: send,
    readSender: async () =>
      options.sender === undefined ? SENDER : options.sender,
    evaluateConsent: async (input) => {
      const { evaluateEmailConsentRecord } =
        await import("../../../../packages/api/src/email/consent");

      return await evaluateEmailConsentRecord({
        supabaseAdmin: receiptClient(client, "consent"),
        tenantId: input.tenantId,
        email: input.email,
        donorId: input.donorId,
        everyDonorAtAddress: input.everyDonorAtAddress === true,
        messageType: "transactional",
      });
    },
    audit: async (event) => {
      options.audits?.push({ ...event });
    },
    now: options.now,
  };
}

export async function recordsOf(db: Client, tenant: string) {
  return readRows(
    (
      await db.query(
        `SELECT id, status, purpose, source_kind, source_id, staged_gift_id,
              recipient_kind, recipient_id, consent, resend_of, request_digest,
              idempotency_key, resend_message_id, error_code, error_message,
              metadata, retry_count, requested_at
         FROM public.email_send_logs
        WHERE tenant_id = $1
        ORDER BY requested_at, id`,
        [tenant],
      )
    ).rows,
  );
}

export async function giftReceipt(db: Client, gift: string) {
  return readRow(
    (
      await db.query(
        `SELECT receipt_status, receipt_send_log_id, last_error_code, last_error_message
         FROM public.staged_gifts WHERE id = $1`,
        [gift],
      )
    ).rows[0],
  );
}

export async function setReceipt(
  db: Client,
  gift: string,
  status: string,
  record: string | null = null,
) {
  await db.query(
    "UPDATE public.staged_gifts SET receipt_status = $2, receipt_send_log_id = $3 WHERE id = $1",
    [gift, status, record],
  );
}
