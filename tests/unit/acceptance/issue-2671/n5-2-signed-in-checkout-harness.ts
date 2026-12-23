import { expect } from "vitest";
import { z } from "zod";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";

import {
  attempt,
  claim,
  feeFund,
  paymentIntent,
  removeRest2aTenants,
  report,
  role,
  seedTwoTenants,
  storeEvent,
  uniqueEmail,
  work,
  worker,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Attempt, Side } from "../issue-2681/wp8a-rest2a-harness";

export {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  blockedBy,
  existingDonor,
  inTx,
  paymentIntent,
  person,
  pidOf,
  recordReference,
  role,
  uniqueEmail,
  type Attempt,
  type Side,
} from "../issue-2681/wp8a-rest2a-harness";

export const CORE_DONOR_NAME = "donor.core.example.test";

export type Website = { siteId: string; host: string };

export type World = {
  A: Side;
  B: Side;
  siteA: Website;
  siteB: Website;
  workerA: string;
  workerB: string;
};

export type Giver = {
  user: string;
  email: string;
  confirmed: boolean;
  assignments: Record<string, string>;
};

export type Anchor = { fund: string } | { missionary: string };

export type Line = { fund?: string; missionary?: string; amount: number };

const PROOFS =
  "control_proved_at, attached_at, routing_proved_at, https_proved_at, sign_in_ready_at, activation_proved_at";

export async function website(
  db: Client,
  side: Side,
  isDefault: boolean,
): Promise<Website> {
  await role(db, null);
  const host = `site-${randomUUID().slice(0, 8)}.give.example.test`;

  const siteId = readRowId(
    (
      await db.query(
        `INSERT INTO public.sites (tenant_id, name, is_default, primary_domain)
       VALUES ($1, 'Signed-in checkout Site', $2, $3) RETURNING id`,
        [side.tenant, isDefault, host],
      )
    ).rows[0],
  );

  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${PROOFS})
     VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
    [host, side.tenant, siteId],
  );

  return { siteId, host };
}

export async function siteName(
  db: Client,
  side: Side,
  siteId: string,
  active: boolean,
): Promise<string> {
  await role(db, null);
  const host = `alias-${randomUUID().slice(0, 8)}.give.example.test`;
  const proofs = active ? PROOFS : PROOFS.replace(", activation_proved_at", "");

  const times = proofs
    .split(",")
    .map(() => "now()")
    .join(", ");

  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${proofs})
     VALUES ($1, $2, $3, ARRAY['website'], 'donor', ${times})`,
    [host, side.tenant, siteId],
  );

  return host;
}

export async function world(db: Client): Promise<World> {
  const fx = await seedTwoTenants(db);
  const siteA = await website(db, fx.A, true);
  const siteB = await website(db, fx.B, true);
  await feeFund(db, fx.A);
  await feeFund(db, fx.B);
  const workerA = await worker(db, fx.A, "standard");
  const workerB = await worker(db, fx.B, "standard");

  return { A: fx.A, B: fx.B, siteA, siteB, workerA, workerB };
}

export async function donorAssignment(
  db: Client,
  tenant: string,
  user: string,
) {
  await role(db, null);

  return readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
       VALUES ($1, $2, 'donor', true) RETURNING id`,
        [user, tenant],
      )
    ).rows[0],
  );
}

export async function giver(
  db: Client,
  donorOf: Side[],
  staffOf: Side[] = [],
  options: { confirmed?: boolean; email?: string } = {},
): Promise<Giver> {
  await role(db, null);
  const user = randomUUID();
  const email = options.email ?? uniqueEmail("signed-in");
  const confirmed = options.confirmed !== false;
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, $3)",
    [user, email, confirmed ? new Date() : null],
  );
  const assignments: Record<string, string> = {};

  for (const side of donorOf) {
    assignments[side.tenant] = await donorAssignment(db, side.tenant, user);
  }

  for (const side of staffOf) {
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
       VALUES ($1, $2, 'staff', 'finance', true)`,
      [user, side.tenant],
    );
  }

  return { user, email, confirmed, assignments };
}

export const actorOf = (g: Pick<Giver, "user" | "email" | "confirmed">) => ({
  user_id: g.user,
  email: g.email,
  email_confirmed: g.confirmed,
});

export async function settledDonor(
  db: Client,
  side: Side,
  gift: ReturnType<typeof readCommand>,
) {
  const operation = readText(gift.operation_id);
  const pi = paymentIntent();
  const claimed = await claim(db, operation);
  await report(db, operation, readInteger(claimed.attempt), {
    result: "succeeded",
    provider_object_id: pi,
  });

  const event = await storeEvent(db, side, {
    pi,
    amount: readInteger(gift.amount),
    metadata: { asym_operation: operation, asym_intake: gift.donation_id },
  });

  const outcome = (await work(db, event.id)).outcome;
  await role(db, null);

  const row = readRow(
    (
      await db.query(
        `SELECT d.donor_id, r.party_id
         FROM public.donations AS d
         LEFT JOIN public.donors AS r ON r.id = d.donor_id
        WHERE d.id = $1`,
        [gift.donation_id],
      )
    ).rows[0],
  );

  return {
    outcome,
    donor: row.donor_id === null ? null : readText(row.donor_id),
    party: row.party_id === null ? null : readText(row.party_id),
  };
}

function targetJson(target: Pick<Line, "fund" | "missionary">) {
  const fund = target.fund === undefined ? {} : { fund_id: target.fund };

  return target.missionary === undefined
    ? fund
    : { ...fund, missionary_id: target.missionary };
}

const lineJson = (l: Line) => ({
  ...targetJson(l),
  amount: l.amount,
});

export type StepRequest = {
  giver?: Giver | null;
  actor?: ReturnType<typeof actorOf> | null;
  key?: string;
  lines?: Line[];
  targets?: { fund?: string; missionary?: string }[];
  fee?: number;
  sourceSite?: string | null;
  repeatCheck?: string;
  provider?: Record<string, { fault: boolean }>;
  address?: string;
  contactEmail?: string;
  returnHost?: string | null;
};

export function stepRequest(r: StepRequest) {
  let { actor } = r;

  if (actor === undefined) {
    actor = r.giver ? actorOf(r.giver) : null;
  }

  const request = {
    host: CORE_DONOR_NAME,
    key: r.key ?? randomUUID(),
    lines: (r.lines ?? []).map(lineJson),
    targets: (r.targets ?? []).map(targetJson),
    fee_cover: r.fee ?? 0,
    payment_method: "card",
    is_anonymous: false,
    source_code: null,
    contact: {
      email: r.contactEmail ?? r.giver?.email ?? actor?.email ?? "x@y.test",
      first_name: "Signed",
      last_name: "Giver",
    },
    actor,
    source_site: r.sourceSite ?? null,
    provider: r.provider ?? {},
    repeat_check: r.repeatCheck ?? "clear",
    address: r.address ?? "203.0.113.7",
  };

  return r.returnHost === undefined
    ? request
    : { ...request, return_host: r.returnHost };
}

export const STEP_SQL = {
  fund: "SELECT public.signed_in_gift_for_fund($1::uuid, $2, $3::jsonb) AS r",
  missionary:
    "SELECT public.signed_in_gift_for_worker($1::uuid, $2, $3::jsonb) AS r",
} as const;

export function stepArgs(anchor: Anchor, name: string, r: StepRequest) {
  return "fund" in anchor
    ? {
        sql: STEP_SQL.fund,
        params: [anchor.fund, name, JSON.stringify(stepRequest(r))],
      }
    : {
        sql: STEP_SQL.missionary,
        params: [anchor.missionary, name, JSON.stringify(stepRequest(r))],
      };
}

export async function step(
  db: Client,
  anchor: Anchor,
  name: string,
  r: StepRequest,
  as = "service_role",
): Promise<Attempt> {
  const { sql, params } = stepArgs(anchor, name, r);
  await role(db, null);
  await db.query(
    "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
  );
  await role(db, as);
  const a = await attempt(db, sql, params);
  await role(db, null);

  return a;
}

export const said = (a: Attempt) =>
  a.ok ? "ok" : `${a.code} ${a.message ?? ""}`.trim();

export function answer(a: Attempt) {
  if (!a.ok) {
    throw new Error(`refused: ${a.code} ${a.message}`);
  }

  return readCommand(a.rows[0]);
}

const writeCounts = z.record(
  z.enum([
    "donations",
    "keys",
    "lines",
    "contacts",
    "donors",
    "memberships",
    "outbox",
    "pauses",
    "attempts",
    "audits",
  ]),
  z.int(),
);

export async function writes(db: Client, tenants: string[]) {
  await role(db, null);

  return writeCounts.parse(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM public.donations WHERE tenant_id = ANY($1::uuid[])) AS donations,
              (SELECT count(*)::int FROM public.donation_intake_requests WHERE tenant_id = ANY($1::uuid[])) AS keys,
              (SELECT count(*)::int FROM public.donation_intake_lines WHERE tenant_id = ANY($1::uuid[])) AS lines,
              (SELECT count(*)::int FROM public.donation_intake_contacts WHERE tenant_id = ANY($1::uuid[])) AS contacts,
              (SELECT count(*)::int FROM public.donors WHERE tenant_id = ANY($1::uuid[])) AS donors,
              (SELECT count(*)::int FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])) AS memberships,
              (SELECT count(*)::int FROM public.donation_saga_outbox WHERE tenant_id = ANY($1::uuid[])) AS outbox,
              (SELECT count(*)::int FROM public.signed_in_repeat_checks WHERE tenant_id = ANY($1::uuid[])) AS pauses,
              (SELECT count(*)::int FROM private.intake_rate_attempts WHERE tenant_id = ANY($1::uuid[])) AS attempts,
              (SELECT count(*)::int FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[])) AS audits`,
        [tenants],
      )
    ).rows[0],
  );
}

export async function giftRow(db: Client, donationId: string) {
  await role(db, null);

  return readRow(
    (
      await db.query(
        `SELECT d.tenant_id, d.site_id, d.entry_surface, d.amount::int,
              c.actor_user_id, c.actor_email
         FROM public.donations AS d
         JOIN public.donation_intake_contacts AS c
           ON c.tenant_id = d.tenant_id AND c.donation_id = d.id
        WHERE d.id = $1`,
        [donationId],
      )
    ).rows[0],
  );
}

export async function revoke(db: Client, assignment: string | undefined) {
  await db.query(
    "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
    [readText(assignment)],
  );
}

export async function suspend(db: Client, tenant: string) {
  await db.query(
    "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
    [tenant],
  );
}

export async function committedWorld(db: Client) {
  await db.query("BEGIN");

  try {
    const w = await world(db);
    await db.query("COMMIT");

    return w;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function committedGiver(
  db: Client,
  donorOf: Side[],
  staffOf: Side[] = [],
) {
  await db.query("BEGIN");

  try {
    const g = await giver(db, donorOf, staffOf);
    await db.query("COMMIT");

    return g;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function twoSessions<T>(
  db: Client,
  url: string,
  fn: (s1: Client, s2: Client, w: World) => Promise<T>,
): Promise<T> {
  const s1 = new Client({ connectionString: url });
  const s2 = new Client({ connectionString: url });
  const opened: Client[] = [];
  let w: World | undefined;

  try {
    await s1.connect();
    opened.push(s1);
    await s2.connect();
    opened.push(s2);
    w = await committedWorld(db);

    return await fn(s1, s2, w);
  } finally {
    await Promise.all(
      opened.map((client) => client.end().catch(() => undefined)),
    );
    await db.query("ROLLBACK").catch(() => undefined);

    if (w) {
      const users = readRows(
        (
          await db.query(
            "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
            [[w.A.tenant, w.B.tenant]],
          )
        ).rows,
      ).map((r) => readText(r.user_id));

      await removeRest2aTenants(db, { A: w.A, B: w.B });
      await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
        users,
      ]);
    }
  }
}

export async function stepIn(
  client: Client,
  anchor: Anchor,
  name: string,
  r: StepRequest,
) {
  const { sql, params } = stepArgs(anchor, name, r);
  await client.query("SET ROLE service_role");

  try {
    let result;

    try {
      result = await client.query(sql, params);
    } catch (error) {
      const { code, message } = z
        .object({
          code: z.string().optional(),
          message: z.string().optional(),
        })
        .parse(error);

      return { ok: false as const, code, message };
    }

    return { ok: true as const, r: readCommand(result.rows[0]) };
  } finally {
    await client.query("RESET ROLE");
  }
}

export function wordsOfFund(fund: string): object {
  const words: unknown = expect.objectContaining({
    fund_id: fund,
    name: "R1a fund",
    text: "R1a fund",
  });

  return z.instanceof(Object).parse(words);
}
