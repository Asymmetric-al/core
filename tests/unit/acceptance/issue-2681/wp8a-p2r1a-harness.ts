import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Json } from "@asym/database/types";
import type pg from "pg";
import {
  readBoolean,
  readText,
  readCommand,
  readRow,
  readRowId,
  readRows,
  readQueryRows,
} from "./postgres-result";

export { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

const GIFT_DATE_AT_PAYMENT =
  "supabase/migrations/20270257020000_al2671_gift_date_at_payment.sql";

const GIFT_DATE_AT_PAYMENT_ROLLBACK =
  "supabase/migrations/rollback_20270257020000_al2671_gift_date_at_payment.sql";

const FAIR_QUEUES =
  "supabase/migrations/20270315010000_al2671_fair_posting_and_receipt_queues.sql";

const FAIR_QUEUES_ROLLBACK =
  "supabase/migrations/rollback_20270315010000_al2671_fair_posting_and_receipt_queues.sql";

function transactionBody(file: string) {
  const sql = readFileSync(file, "utf-8");

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
}

export async function unwindGiftDateAtPayment(db: pg.Client) {
  await db.query(transactionBody(FAIR_QUEUES_ROLLBACK));
  await db.query(transactionBody(GIFT_DATE_AT_PAYMENT_ROLLBACK));
}

export async function reapplyGiftDateAtPayment(db: pg.Client) {
  await db.query(transactionBody(GIFT_DATE_AT_PAYMENT));
  await db.query(transactionBody(FAIR_QUEUES));
}

export type Row = ReturnType<typeof readRow>;

export type Outcome = ReturnType<typeof readCommand>;

export type Attempt = {
  ok: boolean;
  rows: Row[];
  code?: string;
  message?: string;
  constraint?: string;
  hint?: string;
};

export const account = () =>
  `acct_${randomUUID().replaceAll("-", "").slice(0, 16)}`;

export const paymentIntent = () =>
  `pi_${randomUUID().replaceAll("-", "").slice(0, 24)}`;

const GRANT_LOCK =
  "SELECT pg_advisory_xact_lock(hashtext('wp8a-p2r1a test grants'))";

export const GUARD_TEST_GRANTS = [
  "GRANT INSERT (max_attempts) ON TABLE public.donation_saga_outbox TO tenant_guard",
];

export const GUARD_TEST_REVOKES = [
  GRANT_LOCK,
  "REVOKE INSERT (max_attempts) ON TABLE public.donation_saga_outbox FROM tenant_guard",
];

export const GUARD_WIDE_INSERT_GRANTS = [
  "GRANT INSERT ON TABLE public.donation_saga_outbox TO tenant_guard",
];

export const GUARD_UPDATE_GRANTS = [
  "GRANT UPDATE ON TABLE public.donations, public.donation_saga_outbox TO tenant_guard",
];

export const HOSTED_SERVICE_GRANTS = [
  "GRANT INSERT, UPDATE, DELETE ON TABLE public.donations, public.donation_saga_outbox, public.donors, public.audit_logs TO service_role",
];

export const PROVIDER_STATUSES = [
  "queued",
  "sending",
  "retry_wait",
  "parked",
  "linked",
  "refused",
  "dead_letter",
  "adopted",
  "abandoned",
] as const;

export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

export async function inTx<T>(db: pg.Client, fn: () => Promise<T>) {
  await db.query("BEGIN");

  try {
    return await fn();
  } finally {
    await db.query("ROLLBACK");
  }
}

export async function role(db: pg.Client, name: string | null) {
  await db.query(name ? `SET LOCAL ROLE ${name}` : "RESET ROLE");
}

export async function attempt(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
): Promise<Attempt> {
  await db.query("SAVEPOINT r1a_attempt");

  try {
    const rows = readQueryRows(await db.query(sql, params));
    await db.query("RELEASE SAVEPOINT r1a_attempt");

    return { ok: true, rows };
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT r1a_attempt");
    const e = readRow(error);

    const optionalText = (value: unknown) =>
      value === undefined ? undefined : readText(value);

    return {
      ok: false,
      rows: [],
      code: optionalText(e.code),
      message: optionalText(e.message),
      constraint: optionalText(e.constraint),
      hint: optionalText(e.hint),
    };
  }
}

export const refusal = (a: Attempt) => `${a.code} ${a.message}`;

export async function legacySagaGift(
  db: pg.Client,
  tenantId: string,
  amount = 4000,
  key = `legacy-${randomUUID()}`,
) {
  await role(db, null);

  const donorId = readRowId(
    (
      await db.query(
        `INSERT INTO public.donors (tenant_id, party_id, giving_preferences, total_given)
       VALUES ($1, public.donor_party_for_insert($1, NULL, NULL, NULL), '{}'::jsonb, 0)
       RETURNING id`,
        [tenantId],
      )
    ).rows[0],
  );

  const donationId = readRowId(
    (
      await db.query(
        `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status)
       VALUES ($1, $2, $3, 'usd', 'processing') RETURNING id`,
        [tenantId, donorId, amount],
      )
    ).rows[0],
  );

  const outboxId = readRowId(
    (
      await db.query(
        `INSERT INTO public.donation_saga_outbox
         (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status, next_attempt_at)
       VALUES ($1, $2, $3, $4, 'usd', $5, 'pending', now()) RETURNING id`,
        [tenantId, donationId, donorId, amount, key],
      )
    ).rows[0],
  );

  return { donation_id: donationId, outbox_id: outboxId, donor_id: donorId };
}

export async function grant(db: pg.Client, statements: string[]) {
  await role(db, null);
  await db.query(GRANT_LOCK);

  for (const statement of statements) {
    await db.query(statement);
  }
}

export async function enterAs(
  db: pg.Client,
  roleName: string,
  tenantId: string,
) {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, roleName);

  if (roleName === "tenant_guard") {
    await db.query("SELECT tenant_guard.enter($1::uuid)", [tenantId]);
  }
}

export type Side = {
  tenant: string;
  entity: string;
  otherEntity: string;
  account: string;
  binding: string;
  fund: string;
};

export type Fixture = { A: Side; B: Side };

export async function seedTwoTenants(db: pg.Client): Promise<Fixture> {
  const side = (): Side => ({
    tenant: randomUUID(),
    entity: randomUUID(),
    otherEntity: randomUUID(),
    account: account(),
    binding: randomUUID(),
    fund: randomUUID(),
  });

  const fx = { A: side(), B: side() };
  await role(db, null);

  const zoned = await db.query<{ present: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM pg_catalog.pg_attribute
        WHERE attrelid = 'public.legal_entities'::regclass
          AND attname = 'tax_time_zone' AND NOT attisdropped
     ) AS present`,
  );

  for (const [label, s] of Object.entries(fx)) {
    const intent = randomUUID();
    await db.query(
      "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, $2, $1::uuid::text)",
      [s.tenant, `R1a ${label}`],
    );
    await db.query(
      `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
       VALUES ($1, $3, 'R1a entity', 'US', 'usd', 'R1a Legal Inc.'),
              ($2, $3, 'R1a second entity', 'US', 'usd', 'R1a Second Inc.')`,
      [s.entity, s.otherEntity, s.tenant],
    );

    if (zoned.rows[0]?.present === true) {
      await db.query(
        "UPDATE public.legal_entities SET tax_time_zone = 'America/New_York' WHERE tenant_id = $1",
        [s.tenant],
      );
    }

    await db.query(
      `INSERT INTO public.payment_onboarding_intents
         (id, tenant_id, legal_entity_id, livemode, version, status, reason, created_by, assignment_id,
          provider_account_id, confirmed_at, confirmed_by_event)
       VALUES ($1, $2, $3, false, 1, 'confirmed', 'R1a fixture', gen_random_uuid(), gen_random_uuid(),
               $4, now(), 'evt_r1a')`,
      [intent, s.tenant, s.entity, s.account],
    );
    await db.query(
      `INSERT INTO public.payment_provider_accounts
         (tenant_id, legal_entity_id, provider_account_id, livemode, onboarding_intent_id, confirmed_at)
       VALUES ($1, $2, $3, false, $4, now())`,
      [s.tenant, s.entity, s.account, intent],
    );
    await db.query(
      `INSERT INTO public.payment_account_bindings
         (id, tenant_id, legal_entity_id, version, status, provider_account_ref, livemode,
          onboarding_intent_id, activated_at)
       VALUES ($1, $2, $3, 1, 'active', $4, false, $5, now())`,
      [s.binding, s.tenant, s.entity, s.account, intent],
    );
    await db.query(
      `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, public_visibility)
       VALUES ($1, $2, $3, 'R1a fund', 'direct_link_only')`,
      [s.fund, s.tenant, s.entity],
    );
  }

  return fx;
}

export async function removeTwoTenants(db: pg.Client, fx: Fixture) {
  let tenants = [fx.A.tenant, fx.B.tenant];
  await db.query("BEGIN");

  try {
    const pinned = new Set<string>();

    for (const immutable of [
      "public.posted_gifts",
      "public.gift_receipt_facts",
      "public.legal_entity_receipt_sequences",
    ]) {
      const hasTable = readBoolean(
        readRow(
          (
            await db.query("SELECT to_regclass($1) IS NOT NULL AS present", [
              immutable,
            ])
          ).rows[0],
        ).present,
      );

      if (!hasTable) {
        continue;
      }

      const found = await db.query<{ tenant_id: string }>(
        `SELECT DISTINCT tenant_id FROM ${immutable} WHERE tenant_id = ANY($1::uuid[])`,
        [tenants],
      );

      for (const r of found.rows) {
        pinned.add(r.tenant_id);
      }
    }

    tenants = tenants.filter((t) => !pinned.has(t));

    if (tenants.length === 0) {
      await db.query("COMMIT");

      return;
    }

    await db.query("SET LOCAL session_replication_role = replica");

    for (const table of [
      "public.mission_control_attention_items",
      "public.mission_control_task_links",
      "public.mission_control_tasks",
      "public.audit_logs",
      "public.payment_observations",
      "public.staged_gift_holds",
      "public.staged_gift_allocations",
      "public.staged_gifts",
      "public.payment_repair_cases",
      "public.payment_event_cases",
      "public.donation_saga_outbox",
      "public.donation_intake_lines",
      "public.donation_intake_contacts",
      "public.contribution_adjustments",
      "public.donations",
      "public.contribution_approval_policies",
      "public.account_links",
      "authz.memberships",
      "private.giving_month",
      "private.donor_giving",
      "public.donors",
      "public.missionaries",
      "public.parties",
      "private.staff_session_proofs",
      "public.stripe_connect_events",
      "public.giving_target_entity_locks",
      "public.funds",
      "public.payment_account_bindings",
      "public.payment_provider_accounts",
      "public.payment_onboarding_intents",
      "public.legal_entities",
    ]) {
      const present = readBoolean(
        readRow(
          (
            await db.query("SELECT to_regclass($1) IS NOT NULL AS present", [
              table,
            ])
          ).rows[0],
        ).present,
      );

      if (present) {
        await db.query(
          `DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`,
          [tenants],
        );
      }
    }

    await db.query("DELETE FROM public.tenants WHERE id = ANY($1::uuid[])", [
      tenants,
    ]);
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export type Method = "card" | "ach" | "wallet";

export function requestParams(
  operationId: string,
  donationId: string,
  amount: number,
  currency = "usd",
  method?: Method,
) {
  const ids = { asym_operation: operationId, asym_intake: donationId };

  if (!method) {
    return {
      amount,
      currency,
      metadata: ids,
      automatic_payment_methods: { enabled: true },
    };
  }

  return {
    amount,
    currency,
    metadata: { ...ids, payment_method: method },
    payment_method_types: method === "ach" ? ["us_bank_account"] : ["card"],
  };
}

export type Intake = {
  side: Side;
  donationId: string;
  operationId: string;
  amount: number;
};

export type IntakeOptions = {
  amount?: number;
  maxAttempts?: number;
  params?: (operationId: string, donationId: string, amount: number) => Json;
};

export async function guardIntake(
  db: pg.Client,
  side: Side,
  options: IntakeOptions = {},
): Promise<Intake> {
  const amount = options.amount ?? 10_300;
  const donationId = randomUUID();
  const operationId = randomUUID();

  const params = (options.params ?? requestParams)(
    operationId,
    donationId,
    amount,
  );

  await grant(db, GUARD_TEST_GRANTS);
  await enterAs(db, "tenant_guard", side.tenant);
  await db.query(
    `INSERT INTO public.donations
       (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode, amount, currency)
     VALUES ($1, $2, $3, $4, $5, false, $6, 'usd')`,
    [donationId, side.tenant, side.entity, side.binding, side.account, amount],
  );
  await db.query(
    `INSERT INTO public.donation_intake_lines
       (tenant_id, donation_id, legal_entity_id, line_number, fund_id, is_fee_cover, amount)
     VALUES ($1, $2, $3, 1, $4, false, $5)`,
    [side.tenant, donationId, side.entity, side.fund, amount],
  );
  await db.query(
    `INSERT INTO public.donation_saga_outbox
       (id, tenant_id, donation_id, amount, currency, idempotency_key, status, request_kind,
        provider_account_ref, livemode, request_params, request_digest, max_attempts)
     VALUES ($1, $2, $3, $4, 'usd', 'gift:' || $3::uuid::text || ':create_payment', 'queued', 'create_payment',
             $5, false, $6::jsonb,
             encode(sha256(convert_to($6::jsonb::text, 'UTF8')), 'hex'), $7)`,
    [
      operationId,
      side.tenant,
      donationId,
      amount,
      side.account,
      JSON.stringify(params),
      options.maxAttempts ?? 5,
    ],
  );
  await role(db, null);

  return { side, donationId, operationId, amount };
}

export async function replica(
  db: pg.Client,
  sql: string,
  params: unknown[] = [],
) {
  await role(db, null);
  await db.query("SAVEPOINT r1a_replica");
  await db.query("SET LOCAL session_replication_role = replica");

  try {
    const rows = readQueryRows(await db.query(sql, params));
    await db.query("SET LOCAL session_replication_role = origin");
    await db.query("RELEASE SAVEPOINT r1a_replica");

    return rows;
  } catch (error) {
    await db.query("ROLLBACK TO SAVEPOINT r1a_replica");
    throw error;
  }
}

export async function stopAutoPostingElsewhere(db: pg.Client, tenant: string) {
  await replica(
    db,
    "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE auto_posting_enabled AND tenant_id <> $1",
    [tenant],
  );
}

export async function rowOf(db: pg.Client, operationId: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT kind, status, attempt_count, max_attempts, outcome_unknown, provider_object_id,
              last_error_code, first_sent_at, send_deadline, lease_expires_at, parked_at, next_attempt_at
         FROM public.donation_saga_outbox WHERE id = $1`,
        [operationId],
      )
    ).rows[0],
  );
}

export async function claim(
  db: pg.Client,
  operationId: string,
  leaseSeconds = 300,
): Promise<Outcome> {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");

  const r = await db.query(
    "SELECT public.claim_provider_operation($1::uuid, $2::integer) AS r",
    [operationId, leaseSeconds],
  );

  await role(db, null);

  return readCommand(r.rows[0]);
}

export async function report(
  db: pg.Client,
  operationId: string,
  attemptNumber: number,
  result: unknown,
): Promise<Outcome> {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");

  const r = await db.query(
    "SELECT public.record_provider_operation_result($1::uuid, $2::integer, $3::jsonb) AS r",
    [operationId, attemptNumber, JSON.stringify(result)],
  );

  await role(db, null);

  return readCommand(r.rows[0]);
}

export async function tryClaim(
  db: pg.Client,
  operationId: string,
  leaseSeconds: number | null = 300,
) {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");

  const r = await attempt(
    db,
    "SELECT public.claim_provider_operation($1::uuid, $2::integer) AS r",
    [operationId, leaseSeconds],
  );

  await role(db, null);

  return r;
}

export async function tryReport(
  db: pg.Client,
  operationId: string,
  attemptNumber: number | null,
  result: unknown,
) {
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, "service_role");

  const r = await attempt(
    db,
    "SELECT public.record_provider_operation_result($1::uuid, $2::integer, $3::jsonb) AS r",
    [
      operationId,
      attemptNumber,
      result === undefined ? null : JSON.stringify(result),
    ],
  );

  await role(db, null);

  return r;
}

export async function expireLease(db: pg.Client, operationId: string) {
  return await replica(
    db,
    `UPDATE public.donation_saga_outbox
        SET lease_expires_at = clock_timestamp() - interval '1 second'
      WHERE id = $1`,
    [operationId],
  );
}

export async function windowEndsIn(
  db: pg.Client,
  operationId: string,
  seconds: number,
) {
  return await replica(
    db,
    `WITH clock AS (SELECT clock_timestamp() + make_interval(secs => $2) AS deadline)
     UPDATE public.donation_saga_outbox
        SET first_sent_at = clock.deadline - interval '23 hours',
            send_deadline = clock.deadline,
            lease_expires_at = CASE WHEN lease_expires_at IS NULL THEN NULL
                                    ELSE LEAST(lease_expires_at, clock.deadline) END,
            next_attempt_at = CASE WHEN status = 'retry_wait'
                                   THEN LEAST(next_attempt_at, clock.deadline - interval '900 seconds')
                                   ELSE next_attempt_at END
       FROM clock
      WHERE id = $1`,
    [operationId, seconds],
  );
}

export async function makeDue(db: pg.Client, operationId: string) {
  return await replica(
    db,
    `UPDATE public.donation_saga_outbox
        SET next_attempt_at = LEAST(next_attempt_at, clock_timestamp() - interval '1 second')
      WHERE id = $1`,
    [operationId],
  );
}

export async function tasksOf(db: pg.Client, tenantId: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT t.issue_type, t.urgency, t.source_module, l.record_type, l.record_id, l.relationship
         FROM public.mission_control_tasks AS t
         JOIN public.mission_control_task_links AS l ON l.task_id = t.id AND l.tenant_id = t.tenant_id
        WHERE t.tenant_id = $1
        ORDER BY t.created_at, t.id`,
        [tenantId],
      )
    ).rows,
  );
}

export async function casesOf(db: pg.Client, operationId: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT id, kind, resolution, resolved_at FROM public.payment_repair_cases
        WHERE operation_id = $1 ORDER BY created_at, id`,
        [operationId],
      )
    ).rows,
  );
}

export async function auditOf(db: pg.Client, operationId: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT action, resource_type, details FROM public.audit_logs
        WHERE resource_type = 'donation_saga_outbox' AND resource_id = $1
        ORDER BY created_at`,
        [operationId],
      )
    ).rows,
  );
}

export async function resolveCase(
  db: pg.Client,
  caseId: string,
  resolution: "adopted" | "abandoned" | "retried",
) {
  await role(db, null);
  await db.query(
    `UPDATE public.payment_repair_cases
        SET resolution = $2, resolution_reason = 'Resolved by the R1a suite',
            resolved_by = gen_random_uuid(), resolved_assignment_id = gen_random_uuid(),
            resolved_at = clock_timestamp(), resolution_details = '{}'::jsonb
      WHERE id = $1`,
    [caseId, resolution],
  );
}

export async function guardUpdate(
  db: pg.Client,
  tenantId: string,
  sql: string,
  params: unknown[] = [],
) {
  await enterAs(db, "tenant_guard", tenantId);
  const r = await attempt(db, sql, params);
  await role(db, null);

  return r;
}

export const keysOf = (o: Outcome) => Object.keys(o).sort();

type QueryResult = { data: Row[] | null; error: { message: string } | null };

export function pgQueryClient(db: pg.Client, roleName: string) {
  const ident = (name: string) => {
    if (!/^[a-z_][a-z0-9_]*$/.test(name)) {
      throw new Error(`not a plain identifier: ${name}`);
    }

    return name;
  };

  let queue: Promise<unknown> = Promise.resolve();

  return {
    from(table: string) {
      const filters: string[] = [];
      const params: unknown[] = [];
      let columns = "*";
      let orderBy = "";
      let limitTo: number | null = null;

      const run = async (): Promise<QueryResult> => {
        await db.query(`SET LOCAL ROLE ${ident(roleName)}`);

        try {
          const where = filters.length ? ` WHERE ${filters.join(" AND ")}` : "";
          const limit = limitTo === null ? "" : ` LIMIT ${limitTo}`;

          const result = await db.query(
            `SELECT ${columns} FROM public.${ident(table)}${where}${orderBy}${limit}`,
            params,
          );

          return { data: readRows(result.rows), error: null };
        } catch (error) {
          return {
            data: null,
            error: { message: readText(readRow(error).message) },
          };
        } finally {
          await db.query("RESET ROLE");
        }
      };

      function execute() {
        const next = queue.then(run);
        queue = next.catch(() => undefined);

        return next;
      }

      const builder = {
        select(list: string) {
          columns = list
            .split(",")
            .map((name) => ident(name.trim()))
            .join(", ");

          return builder;
        },
        eq(column: string, value: unknown) {
          params.push(value);
          filters.push(`${ident(column)} = $${params.length}`);

          return builder;
        },
        in(column: string, values: unknown[]) {
          params.push(values.map(String));
          filters.push(
            `${ident(column)}::text = ANY($${params.length}::text[])`,
          );

          return execute();
        },
        lte(column: string, value: unknown) {
          params.push(value);
          filters.push(`${ident(column)} <= $${params.length}`);

          return builder;
        },
        order(column: string, options: { ascending?: boolean } = {}) {
          orderBy = ` ORDER BY ${ident(column)} ${options.ascending === false ? "DESC" : "ASC"}`;

          return builder;
        },
        limit(count: number) {
          limitTo = Math.trunc(count);

          return execute();
        },
      };

      return builder;
    },
  };
}
