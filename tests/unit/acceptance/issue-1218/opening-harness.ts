import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import {
  addEntity,
  grantAllEntities,
} from "../issue-1041/accounting-doorway-harness";
import { fieldAccountsFor } from "../issue-1133/field-accounts-harness";
import { openAccount, supportOrg } from "../issue-1140/occurrences-harness";
import {
  setDirectly,
  settingArguments,
} from "../issue-1144/support-sources-harness";
import type { source } from "../issue-1144/support-sources-harness";
import { setZone } from "../issue-1184/expense-program-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  role,
  seedTwoTenants,
  staff,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { addDonor } from "../issue-3702/native-books-harness";

export const MIGRATIONS = [
  "20270357366974_al1218_opening_manifest.sql",
  "20270357366975_al1218_opening_withdrawal.sql",
  "20270357366976_al1218_opening_setup.sql",
  "20270357366977_al1218_opening_worker_funds.sql",
] as const;

export const FIRST_DAY = "2026-03-01";

export const LAST_SECOND_BEFORE = "2026-03-01T04:59:59Z";

export const FIRST_INSTANT = "2026-03-01T05:00:00Z";

export type OpeningOrg = Awaited<ReturnType<typeof openingOrg>>;

export type GivingOrg = Awaited<ReturnType<typeof givingOrg>>;

export function oneWorld<World>(db: Client, make: () => Promise<World>) {
  let made: Promise<World> | undefined;

  return async (run: (world: World) => Promise<void>) => {
    if (!made) {
      await db.query("BEGIN");
      made = make();
    }

    const world = await made;
    await role(db, null);
    await db.query("SAVEPOINT one_test");

    try {
      await run(world);
    } finally {
      await db.query("ROLLBACK TO SAVEPOINT one_test");
    }
  };
}

export async function givingOrg(db: Client) {
  const { A, B } = await seedTwoTenants(db);
  const finance = await staff(db, A, "finance");
  await grantAllEntities(db, finance);
  const org = { tenant: A.tenant, entity: A.entity, finance };
  const x = await openAccount(db, org, "Ana and Bo, Tirana");

  return { ...org, side: A, other: B, x };
}

export async function link(
  db: Client,
  org: { tenant: string; entity: string; finance: Staff },
  account: string | null,
  ...targets: ReturnType<typeof source>[]
) {
  await role(db, null);

  const { rows } = await db.query(
    "SELECT support_assignment_id AS id FROM private.field_accounts WHERE id = $1",
    [account],
  );

  const { data, error } = await setDirectly(
    db,
    org.finance,
    settingArguments(
      org,
      account === null ? null : readText(readRow(rows[0]).id),
      targets,
    ),
  );

  await role(db, null);

  if (error || readRow(data).outcome !== "applied") {
    throw new Error(`Not linked: ${JSON.stringify(error ?? data)}`);
  }
}

export interface PostedLine {
  readonly amount: number;
  readonly id?: string;
  readonly fund?: string;
  readonly missionary?: string;
  readonly fee?: boolean;
}

export async function posted(
  db: Client,
  org: { tenant: string; entity: string },
  lines: readonly PostedLine[],
  {
    on = "2026-02-15",
    at = null,
    binding = null,
    donation = null,
  }: {
    on?: string;
    at?: string | null;
    binding?: string | null;
    donation?: string | null;
  } = {},
) {
  await role(db, null);
  const donor = await addDonor(db, org.tenant);
  const gift = randomUUID();
  await db.query(
    `INSERT INTO public.posted_gifts
       (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id, amount,
        currency, gift_date, receipt_eligibility, posted_by_mode, posted_at, payment_account_binding_id,
        donation_id)
     VALUES ($1::uuid, $2, 'manual:' || $1::uuid::text, 'manual', $3, $4, $5, 'usd', $6, 'eligible',
             'human', COALESCE($7::timestamptz, clock_timestamp()), $8, $9)`,
    [
      gift,
      org.tenant,
      donor,
      org.entity,
      lines.reduce((sum, line) => sum + line.amount, 0),
      on,
      at,
      binding,
      donation,
    ],
  );

  const { rows } = await db.query(
    `INSERT INTO public.posted_gift_lines
       (id, tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id, missionary_id,
        is_fee_cover, amount)
     SELECT COALESCE((l.line ->> 'id')::uuid, gen_random_uuid()), $1, $2, $3, 'usd', l.place,
            (l.line ->> 'fund')::uuid, (l.line ->> 'missionary')::uuid,
            COALESCE((l.line ->> 'fee')::boolean, false), (l.line ->> 'amount')::bigint
       FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS l(line, place)
      ORDER BY l.place RETURNING id`,
    [org.tenant, gift, org.entity, JSON.stringify(lines)],
  );

  return { gift, lines: readRows(rows).map(({ id }) => readText(id)) };
}

export async function moveTo(
  db: Client,
  org: { tenant: string; finance: Staff },
  { gift, lines }: Awaited<ReturnType<typeof posted>>,
  fund: string,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.posted_gift_successors
       (tenant_id, posted_gift_id, revision, command_id, command_digest, action, posted_gift_line_id,
        previous_fund_id, fund_id, reason, actor_user_id, actor_assignment_id)
     SELECT l.tenant_id, l.posted_gift_id, 1, gen_random_uuid(), decode(repeat('01', 32), 'hex'),
            'fund_correction', l.id, l.fund_id, $4, 'Meant for the other work', $5, $6
       FROM public.posted_gift_lines AS l
      WHERE l.tenant_id = $1 AND l.posted_gift_id = $2 AND l.id = $3`,
    [
      org.tenant,
      gift,
      lines[0],
      fund,
      org.finance.user,
      org.finance.assignment,
    ],
  );
}

export async function tellAt(
  db: Client,
  side: Pick<Side, "tenant">,
  at: string,
) {
  await role(db, null);
  await db.query(
    "UPDATE public.stripe_connect_events SET event_created_at = $2 WHERE tenant_id = $1",
    [side.tenant, at],
  );
}

export async function oldPayment(
  db: Client,
  tenant: string,
  status: string | null,
  {
    amount = 900,
    currency = "usd",
  }: { amount?: number; currency?: string } = {},
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.donations (tenant_id, donor_id, gift_date, amount, currency, status)
     VALUES ($1, $2, '2026-02-28', $3, $4, $5)`,
    [tenant, await addDonor(db, tenant), amount, currency, status],
  );
}

export async function openEuroAccount(db: Client, beside: string) {
  await role(db, null);
  await db.query(
    `WITH beside AS (
       SELECT a.tenant_id, a.legal_entity_id, a.support_assignment_id, c.confirmed_by,
              c.confirmed_by_assignment_id
         FROM private.field_accounts AS a
         JOIN private.field_account_default_currencies AS c
           ON c.tenant_id = a.tenant_id AND c.legal_entity_id = a.legal_entity_id
          AND c.version = a.currency_version
        WHERE $1 IN (a.id, a.support_assignment_id)
     ), euro AS (
       INSERT INTO private.field_account_default_currencies
         (tenant_id, legal_entity_id, version, currency, effective_from, confirmed_by,
          confirmed_by_assignment_id, command_id)
       SELECT tenant_id, legal_entity_id, 2, 'eur', now(), confirmed_by,
              confirmed_by_assignment_id, gen_random_uuid()
         FROM beside RETURNING version, currency)
     INSERT INTO private.field_accounts
       (tenant_id, legal_entity_id, support_assignment_id, currency, currency_version)
     SELECT b.tenant_id, b.legal_entity_id, b.support_assignment_id, e.currency, e.version
       FROM beside AS b CROSS JOIN euro AS e`,
    [beside],
  );
}

export async function addReadyEntity(
  db: Client,
  org: { tenant: string; finance: Staff },
) {
  const entity = await addEntity(db, org.tenant);
  await grantAllEntities(db, org.finance);
  await setZone(db, entity, "America/Chicago");
  await openAccount(db, { ...org, entity }, "Clinic, Osh");

  return entity;
}

export async function addCohorts(db: Client, org: OpeningOrg) {
  await openEuroAccount(db, org.x);

  return await addReadyEntity(db, org);
}

export async function outsideFinance(db: Client, org: { tenant: string }) {
  const administrator = await staff(db, org, "mobilizer");
  await db.query(
    "UPDATE authz.memberships SET is_tenant_admin = true WHERE id = $1",
    [administrator.assignment],
  );

  const colleagues = [
    administrator,
    await staff(db, org, "development"),
    await staff(db, org, "member_care"),
    await staff(db, org, "mobilizer"),
  ];

  for (const who of colleagues) {
    await grantAllEntities(db, who);
  }

  return colleagues;
}

export async function startAt(db: Client, instant: string, zone: string) {
  await role(db, null);
  await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
    p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
    OUT started_at timestamptz, OUT cutover_zone text)
    RETURNS record LANGUAGE sql STABLE SET search_path = '' AS $$
    SELECT '${instant}'::timestamptz, '${zone}'::text $$`);
}

export const look = async (
  db: Client,
  org: Pick<OpeningOrg, "entity" | "finance">,
  changes: JsonObject = {},
) =>
  await fieldAccountsFor(db, org.finance).service.reviewOpening(
    scope(org, changes),
  );

export async function openingOrg(db: Client) {
  const org = await supportOrg(db);
  await role(db, null);

  await db.query(
    "UPDATE public.legal_entities SET tax_time_zone = 'America/Chicago' WHERE tenant_id = $1",
    [org.tenant],
  );

  return org;
}

export const scope = (
  org: Pick<OpeningOrg, "entity">,
  changes: JsonObject = {},
) => ({
  legalEntityId: org.entity,
  currency: "usd",
  throughDate: FIRST_DAY,
  ...changes,
});

export async function review(
  db: Client,
  org: Pick<OpeningOrg, "entity" | "finance">,
  changes: JsonObject = {},
) {
  const answer = await look(db, org, changes);

  if (answer.outcome !== "reviewed") {
    throw new Error(`Nothing to prepare: ${JSON.stringify(answer)}`);
  }

  return answer;
}

export async function preparation(
  db: Client,
  org: Pick<OpeningOrg, "entity" | "finance">,
  changes: JsonObject = {},
) {
  const { version, reviewedSha256, throughDate } = await review(db, org);

  return {
    ...scope(org, { throughDate }),
    expectedVersion: version,
    reviewedSha256,
    stated: true,
    commandId: randomUUID(),
    ...changes,
  };
}

export const saveArguments = (
  org: { tenant: string },
  command: Awaited<ReturnType<typeof preparation>>,
) => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: command.legalEntityId,
  p_currency: command.currency,
  p_expected_version: command.expectedVersion,
  p_state: "prepared",
  p_through_date: command.throughDate,
  p_reviewed_sha256: command.reviewedSha256,
  p_stated: true,
  p_command_id: command.commandId,
  p_correlation_id: randomUUID(),
});

export async function prepared(
  db: Client,
  org: Pick<OpeningOrg, "entity" | "finance">,
  changes: JsonObject = {},
) {
  const answer = await fieldAccountsFor(db, org.finance).service.prepareOpening(
    await preparation(db, org, changes),
  );

  if (answer.outcome !== "applied" || answer.manifestSha256 === null) {
    throw new Error(`Not prepared: ${JSON.stringify(answer)}`);
  }

  return { ...answer, manifestSha256: answer.manifestSha256 };
}

export async function checksAtCommit(db: Client, who: Staff) {
  const waitForCommit = async () =>
    await db.query("SET CONSTRAINTS ALL DEFERRED");

  await waitForCommit();
  const checked = await asCaller(db, who, "SET CONSTRAINTS ALL IMMEDIATE");
  await waitForCommit();

  return checked;
}

export async function commitAsCaller(session: Client) {
  await role(session, "authenticated");
  await session.query("COMMIT");
}

export async function copyManifest(
  db: Client,
  manifestId: string,
  changes: Readonly<Record<string, string>>,
  positions: string | null,
) {
  const next = {
    basis: "basis",
    boundary_at: "boundary_at",
    content: "content",
    manifest_sha256: "manifest_sha256",
    through_date: "through_date",
    ...changes,
  };

  const { rows } = await db.query(
    `INSERT INTO private.field_account_opening_manifests
       (tenant_id, legal_entity_id, currency, version, state, basis, through_date, time_zone,
        boundary_at, content, manifest_sha256, recorded_at, recorded_by,
        recorded_by_assignment_id, command_id)
     SELECT tenant_id, legal_entity_id, currency,
            (SELECT max(version) + 1 FROM private.field_account_opening_manifests),
            state, ${next.basis},
            ${next.through_date}, time_zone, ${next.boundary_at}, ${next.content},
            ${next.manifest_sha256}, recorded_at, recorded_by, recorded_by_assignment_id,
            gen_random_uuid()
       FROM private.field_account_opening_manifests WHERE id = $1 RETURNING id`,
    [manifestId],
  );

  const copy = readText(readRow(rows[0]).id);

  if (positions) {
    await db.query(
      `INSERT INTO private.field_account_opening_manifest_positions
       SELECT tenant_id, legal_entity_id, currency, $2, field_account_id, ${positions}
         FROM private.field_account_opening_manifest_positions WHERE manifest_id = $1`,
      [manifestId, copy],
    );
  }

  return copy;
}

export async function manifestsOf(db: Client, tenant: string) {
  await role(db, null);

  return readRows(
    (
      await db.query(
        `SELECT m.version::int AS version, m.state, m.basis, m.through_date::text AS through_date,
                m.time_zone, to_char(m.boundary_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS') AS boundary_utc,
                m.recorded_by,
                (SELECT jsonb_object_agg(p.field_account_id, p.position_minor)
                   FROM private.field_account_opening_manifest_positions AS p
                  WHERE p.tenant_id = m.tenant_id AND p.manifest_id = m.id) AS positions
           FROM private.field_account_opening_manifests AS m
          WHERE m.tenant_id = $1 ORDER BY m.version`,
        [tenant],
      )
    ).rows,
  );
}

export async function writesOf(db: Client, run: () => Promise<void>) {
  const written = async () => {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT schemaname || '.' || relname AS name, (n_tup_ins + n_tup_upd + n_tup_del)::int AS changes
         FROM pg_stat_xact_user_tables WHERE n_tup_ins + n_tup_upd + n_tup_del > 0`,
    );

    return readRows(rows).map(({ name, changes }) => ({
      name: readText(name),
      changes: readInteger(changes),
    }));
  };

  const earlier = new Map(
    (await written()).map(({ name, changes }) => [name, changes]),
  );

  await run();
  const during: Record<string, number> = {};

  for (const { name, changes } of await written()) {
    const added = changes - (earlier.get(name) ?? 0);

    if (added) {
      during[name] = added;
    }
  }

  return during;
}

export async function faults(
  db: Client,
  org: Pick<OpeningOrg, "tenant" | "entity">,
  manifest: { manifestId: string; manifestSha256: string },
) {
  await role(db, null);
  await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
    org.tenant,
  ]);

  const { rows } = await db.query(
    `SELECT private.field_account_opening_manifest_faults($1, $2, 'usd', $3, $4) AS faults`,
    [org.tenant, org.entity, manifest.manifestId, manifest.manifestSha256],
  );

  return readRow(rows[0]).faults;
}
