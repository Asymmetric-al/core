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
import { readRow, readRowId, readRows, readText } from "./postgres-result";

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

    const chain = {
      insert(row: JsonObject) {
        write = { kind: "insert", row };

        return chain;
      },
      upsert(
        row: JsonObject,
        options: { onConflict: string; ignoreDuplicates?: boolean },
      ) {
        write = { kind: "upsert", row, ...options };

        return chain;
      },
      update(row: JsonObject, options?: { count?: "exact" }) {
        counted = options?.count === "exact";
        write = { kind: "update", row };

        return chain;
      },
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

        return chain;
      },
      eq(col: string, val: unknown) {
        filters.push({ op: "eq", col, val });

        return chain;
      },
      lte(col: string, val: unknown) {
        filters.push({ op: "lte", col, val });

        return chain;
      },
      neq(col: string, val: unknown) {
        filters.push({ op: "neq", col, val });

        return chain;
      },
      ilike(col: string, val: unknown) {
        filters.push({ op: "ilike", col, val });

        return chain;
      },
      is(col: string, val: null) {
        filters.push({ op: "is", col, val });

        return chain;
      },
      not(col: string, operator: "is", val: null) {
        if (operator !== "is" || val !== null) {
          throw new Error(`Unsupported not filter: ${operator}`);
        }

        filters.push({ op: "notnull", col, val });

        return chain;
      },
      range(start: number, to: number) {
        offset = start;
        limit = to - start + 1;

        return chain;
      },
      in(col: string, val: unknown[]) {
        filters.push({ op: "in", col, val });

        return chain;
      },
      order(col: string, options?: { ascending?: boolean }) {
        orders.push({ col, ascending: options?.ascending ?? true });

        return chain;
      },
      limit(n: number) {
        limit = n;

        return chain;
      },
      single: () => (write ? execWrite(write, "single") : exec("single")),
      maybeSingle: () =>
        write ? execWrite(write, "maybeSingle") : exec("maybeSingle"),
      async then<A, B>(
        resolve: (value: { data: unknown; error: unknown }) => A,
        reject?: (reason: unknown) => B,
      ) {
        let result;

        try {
          result = await (write ? execWrite(write) : exec("many"));
        } catch (error) {
          if (!reject) {
            throw error;
          }

          return reject(error);
        }

        return resolve(result);
      },
    };

    return chain;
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
      "account_links",
      "email_events",
      "email_suppressions",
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
        supabaseAdmin: client as never,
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
