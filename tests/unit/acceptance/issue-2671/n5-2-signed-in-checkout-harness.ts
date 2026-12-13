import { randomUUID } from "node:crypto";

import pg from "pg";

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
  launch,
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
  db: pg.Client,
  side: Side,
  isDefault: boolean,
): Promise<Website> {
  await role(db, null);
  const host = `site-${randomUUID().slice(0, 8)}.give.example.test`;

  const siteId = (
    await db.query(
      `INSERT INTO public.sites (tenant_id, name, is_default, primary_domain)
       VALUES ($1, 'Signed-in checkout Site', $2, $3) RETURNING id`,
      [side.tenant, isDefault, host],
    )
  ).rows[0].id as string;

  await db.query(
    `INSERT INTO public.site_domains (host, tenant_id, site_id, surfaces, expected_project, ${PROOFS})
     VALUES ($1, $2, $3, ARRAY['website'], 'donor', now(), now(), now(), now(), now(), now())`,
    [host, side.tenant, siteId],
  );

  return { siteId, host };
}

export async function siteName(
  db: pg.Client,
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

export async function world(db: pg.Client): Promise<World> {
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
  db: pg.Client,
  tenant: string,
  user: string,
) {
  await role(db, null);

  return (
    await db.query(
      `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
       VALUES ($1, $2, 'donor', true) RETURNING id`,
      [user, tenant],
    )
  ).rows[0].id as string;
}

export async function giver(
  db: pg.Client,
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
  db: pg.Client,
  side: Side,
  gift: Record<string, unknown>,
) {
  const operation = gift.operation_id as string;
  const pi = paymentIntent();
  const claimed = await claim(db, operation);
  await report(db, operation, claimed.attempt as number, {
    result: "succeeded",
    provider_object_id: pi,
  });

  const event = await storeEvent(db, side, {
    pi,
    amount: gift.amount as number,
    metadata: { asym_operation: operation, asym_intake: gift.donation_id },
  });

  const outcome = (await work(db, event.id)).outcome;
  await role(db, null);

  const row = (
    await db.query(
      `SELECT d.donor_id, r.party_id
         FROM public.donations AS d
         LEFT JOIN public.donors AS r ON r.id = d.donor_id
        WHERE d.id = $1`,
      [gift.donation_id],
    )
  ).rows[0] as { donor_id: string | null; party_id: string | null };

  return { outcome, donor: row.donor_id, party: row.party_id };
}

const lineJson = (l: Line) => ({
  ...(l.fund === undefined ? {} : { fund_id: l.fund }),
  ...(l.missionary === undefined ? {} : { missionary_id: l.missionary }),
  amount: l.amount,
});

export type StepRequest = {
  giver?: Giver | null;
  actor?: Record<string, unknown> | null;
  key?: string;
  lines?: Line[];
  targets?: { fund?: string; missionary?: string }[];
  fee?: number;
  sourceSite?: string | null;
  repeatCheck?: string;
  provider?: Record<string, unknown>;
  address?: string;
  contactEmail?: string;
  returnHost?: string | null;
};

export function stepRequest(r: StepRequest) {
  const actor =
    r.actor === undefined ? (r.giver ? actorOf(r.giver) : null) : r.actor;

  return {
    host: CORE_DONOR_NAME,
    key: r.key ?? randomUUID(),
    lines: (r.lines ?? []).map(lineJson),
    targets: (r.targets ?? []).map((t) => ({
      ...(t.fund === undefined ? {} : { fund_id: t.fund }),
      ...(t.missionary === undefined ? {} : { missionary_id: t.missionary }),
    })),
    fee_cover: r.fee ?? 0,
    payment_method: "card",
    is_anonymous: false,
    source_code: null,
    contact: {
      email:
        r.contactEmail ??
        r.giver?.email ??
        (actor?.email as string | undefined) ??
        "x@y.test",
      first_name: "Signed",
      last_name: "Giver",
    },
    actor,
    source_site: r.sourceSite ?? null,
    provider: r.provider ?? {},
    repeat_check: r.repeatCheck ?? "clear",
    address: r.address ?? "203.0.113.7",
    ...(r.returnHost === undefined ? {} : { return_host: r.returnHost }),
  };
}

export const STEP_SQL = {
  fund: "SELECT public.signed_in_gift_for_fund($1::uuid, $2, $3::jsonb) AS r",
  missionary:
    "SELECT public.signed_in_gift_for_worker($1::uuid, $2, $3::jsonb) AS r",
} as const;

export function stepArgs(anchor: Anchor, step: string, r: StepRequest) {
  return "fund" in anchor
    ? {
        sql: STEP_SQL.fund,
        params: [anchor.fund, step, JSON.stringify(stepRequest(r))],
      }
    : {
        sql: STEP_SQL.missionary,
        params: [anchor.missionary, step, JSON.stringify(stepRequest(r))],
      };
}

export async function step(
  db: pg.Client,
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

  return a.rows[0]!.r as Record<string, unknown>;
}

export async function writes(db: pg.Client, tenants: string[]) {
  await role(db, null);

  return (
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
  ).rows[0] as Record<string, number>;
}

export async function giftRow(db: pg.Client, donationId: string) {
  await role(db, null);

  return (
    await db.query(
      `SELECT d.tenant_id, d.site_id, d.entry_surface, d.amount::int,
              c.actor_user_id, c.actor_email
         FROM public.donations AS d
         JOIN public.donation_intake_contacts AS c
           ON c.tenant_id = d.tenant_id AND c.donation_id = d.id
        WHERE d.id = $1`,
      [donationId],
    )
  ).rows[0] as Record<string, unknown>;
}

export async function revoke(db: pg.Client, assignment: string) {
  await db.query(
    "UPDATE authz.memberships SET revoked_at = now() WHERE id = $1",
    [assignment],
  );
}

export async function suspend(db: pg.Client, tenant: string) {
  await db.query(
    "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
    [tenant],
  );
}

export async function committedWorld(db: pg.Client) {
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
  db: pg.Client,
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
  db: pg.Client,
  url: string,
  fn: (s1: pg.Client, s2: pg.Client, w: World) => Promise<T>,
): Promise<T> {
  const s1 = new pg.Client({ connectionString: url });
  const s2 = new pg.Client({ connectionString: url });
  const opened: pg.Client[] = [];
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
      const users = (
        await db.query(
          "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = ANY($1::uuid[])",
          [[w.A.tenant, w.B.tenant]],
        )
      ).rows.map((r) => r.user_id as string);

      await removeRest2aTenants(db, { A: w.A, B: w.B });
      await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
        users,
      ]);
    }
  }
}

export async function stepIn(
  client: pg.Client,
  anchor: Anchor,
  name: string,
  r: StepRequest,
) {
  const { sql, params } = stepArgs(anchor, name, r);
  await client.query("SET ROLE service_role");

  try {
    return await client.query(sql, params).then(
      (res) => ({
        ok: true as const,
        r: res.rows[0].r as Record<string, unknown>,
      }),
      (error: { code?: string; message?: string }) => ({
        ok: false as const,
        code: error.code,
        message: error.message,
      }),
    );
  } finally {
    await client.query("RESET ROLE");
  }
}
