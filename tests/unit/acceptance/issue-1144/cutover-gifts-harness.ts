import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { expect } from "vitest";

import { readRequiredRow } from "../../../fixtures/pg-results";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import { postingKit } from "../issue-2681/donor-giving-posting-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  asCaller,
  outcomeOf,
  role,
  seeded,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { sha256Hex } from "../issue-2686/wp13-0-harness";
import { giftRow } from "../issue-2686/wp13-3-harness";
import {
  assignmentFor,
  committed,
  setDirectly,
  settingArguments,
  source,
} from "./support-sources-harness";

const STARTS = "private.al1144_fixture_starts";

export const HOLD = "SELECT private.hold_field_account_gifts($1,$2,'usd')";

export const HOLD_SCOPE = "SELECT private.hold_field_account_gifts($1,$2,$3)";

export const kitOf = (
  client: Client,
  paidAt = () => Math.floor(Date.now() / 1000),
) => postingKit(client, paidAt);

export async function functionBody(db: Client, signature: string) {
  const { rows } = await db.query<{ body: string }>(
    "SELECT pg_get_functiondef($1::regprocedure) AS body",
    [signature],
  );

  return readRequiredRow(rows[0]).body;
}

export async function startsByScope(db: Client) {
  const original = await functionBody(
    db,
    "private.field_accounts_started_at(uuid,uuid,text)",
  );

  await committed(db, async () => {
    await db.query(`CREATE TABLE ${STARTS} (
      tenant_id uuid NOT NULL, legal_entity_id uuid NOT NULL, currency text NOT NULL,
      started_at timestamptz NOT NULL, PRIMARY KEY (tenant_id, legal_entity_id, currency))`);
    await db.query(`CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
      p_tenant_id uuid, p_legal_entity_id uuid, p_currency text,
      OUT started_at timestamptz, OUT cutover_zone text)
      RETURNS record LANGUAGE sql STABLE SET search_path='' AS $$
      SELECT s.started_at, 'UTC'::text FROM ${STARTS} AS s
       WHERE s.tenant_id=p_tenant_id AND s.legal_entity_id=p_legal_entity_id
         AND s.currency=p_currency $$`);
  });

  return async () => {
    await committed(db, async () => {
      await db.query(original);
      await db.query(`DROP TABLE ${STARTS}`);
    });
  };
}

export async function forgetStarts(db: Client) {
  await db.query(`DELETE FROM ${STARTS}`);
}

export async function organization(db: Client) {
  const tenants = seeded.tenants.length;
  const users = seeded.users.length;

  const world = await committed(db, async () => {
    const { A, B, admin, adminB } = await kitOf(db).world();
    await grantAllEntities(db, admin);
    const org = { ...A, finance: admin };
    await assignmentFor(db, org, "First of the currency");
    await kitOf(db).directCorrections(admin);
    await role(db, null);

    return { A, B, admin, adminB };
  });

  return {
    ...world,
    remove: () =>
      removeTenantsAndLogins(db, {
        tenants: seeded.tenants.slice(tenants),
        users: seeded.users.slice(users),
      }),
  };
}

export type Organization = Awaited<ReturnType<typeof organization>>;

export type Places = Awaited<ReturnType<typeof ground>>;

export async function ground(db: Client, { A, admin }: Organization) {
  return await committed(db, async () => {
    const org = { ...A, finance: admin };
    const own = randomUUID().slice(0, 8);
    const x = await assignmentFor(db, org, `Field work ${own}`, false);
    const y = await assignmentFor(db, org, `Clean water ${own}`, false);
    const worker = await addMissionary(db, org, "Alex Test");
    const toFund = await addFund(db, A, "Field work");
    const fromFund = await addFund(db, A, "Clean water");
    const unlinked = await addFund(db, A, "General");

    for (const [assignment, targets] of [
      [x, [source("missionary", worker), source("fund", toFund)]],
      [y, [source("fund", fromFund)]],
    ] as const) {
      const saved = await setDirectly(
        db,
        admin,
        settingArguments(A, assignment, [...targets]),
      );

      expect(saved.data).toMatchObject({ outcome: "applied" });
    }

    await role(db, null);

    return { x, y, worker, toFund, fromFund, unlinked };
  });
}

export async function stageGift(
  db: Client,
  side: Side,
  who: Staff,
  lines: Line[],
) {
  return await committed(db, () => kitOf(db).stage(side, who, { lines }));
}

export async function postGift(
  db: Client,
  side: Side,
  who: Staff,
  lines: Line[],
) {
  const staged = await stageGift(db, side, who, lines);

  const gift = await committed(
    db,
    async () => (await kitOf(db).approve(staged)).posted_gift_id,
  );

  return { staged, gift };
}

export async function importGifts(
  db: Client,
  side: Side,
  who: Staff,
  targets: { fund: string; worker: string },
  dates: string[],
) {
  const kit = kitOf(db);
  const donor = await kit.giver(side);
  const sourceName = "legacy_crm";

  const file = dates.map((date) =>
    giftRow(
      sourceName,
      randomUUID(),
      { ...targets, donor: donor.id },
      { date },
    ),
  );

  const staff = async (sql: string, params: unknown[]) =>
    outcomeOf(await asCaller(db, who, sql, params));

  const upload = await staff("SELECT public.issue_import_upload($1,$2) r", [
    sourceName,
    randomUUID(),
  ]);

  const batch = readText(upload.batch_id);

  const take = (phase: string) =>
    kit.machine("SELECT tenant_guard.claim_import_chunk($1,$2,$3) r", [
      side.tenant,
      phase,
      batch,
    ]);

  await staff("SELECT public.start_import_dry_run($1) r", [batch]);
  const validate = await take("validate");

  const parsed = file.map((row, index) => ({
    row_no: index + 1,
    raw_hash: sha256Hex(JSON.stringify(row)),
    row,
    code: null,
  }));

  await kit.machine("SELECT public.stage_import_chunk($1,$2,0,$3,$4,true) r", [
    batch,
    validate.attempt,
    file.reduce(
      (sum, row) => sum + Buffer.byteLength(JSON.stringify(row)) + 1,
      0,
    ),
    JSON.stringify(parsed),
  ]);

  const ready = await staff("SELECT public.read_import_batch($1,0) r", [batch]);

  expect(ready.state).toBe("ready");

  await staff("SELECT public.commit_import($1,$2,$3,$4) r", [
    batch,
    ready.digest,
    ready.expected,
    "Reviewed the dated gifts",
  ]);

  const apply = await take("apply");
  await kit.machine("SELECT public.apply_import_chunk($1,$2) r", [
    batch,
    apply.attempt,
  ]);

  const { rows } = await db.query(
    "SELECT id FROM public.posted_gifts WHERE tenant_id=$1 AND import_batch_id=$2 ORDER BY gift_date",
    [side.tenant, batch],
  );

  expect(rows).toHaveLength(dates.length);

  return rows.map(readRowId);
}

export async function linkTo(
  client: Client,
  { A, admin }: Organization,
  assignment: string | null,
  target: ReturnType<typeof source>,
) {
  const saved = await setDirectly(
    client,
    admin,
    settingArguments(A, assignment, [target]),
  );

  expect(saved.data).toMatchObject({ outcome: "applied" });
}

export const linkFund = (
  client: Client,
  org: Organization,
  assignment: string | null,
  fund: string,
  version = 0,
) => linkTo(client, org, assignment, source("fund", fund, version));

export async function linesOf(db: Client, gift: string) {
  const { rows } = await db.query(
    "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id=$1 ORDER BY line_number",
    [gift],
  );

  return rows.map(readRowId);
}

export async function firstLine(db: Client, gift: string) {
  const [line] = await linesOf(db, gift);

  return readText(line);
}

export async function takeBack(
  client: Client,
  side: Side,
  gift: string,
  line: string | null,
  cents: number,
) {
  const { rows } = await client.query(
    `INSERT INTO public.posted_gift_entries
       (tenant_id, posted_gift_id, posted_gift_line_id, legal_entity_id, currency,
        entry_kind, amount_delta_cents, source_key)
     VALUES ($1,$2,$3,$4,'usd','refund_reversal',$5,$6) RETURNING created_at::text AS at`,
    [
      side.tenant,
      gift,
      line,
      side.entity,
      -cents,
      `re_${randomUUID().replaceAll("-", "")}/${line}`,
    ],
  );

  return readText(readRow(rows[0]).at);
}

export async function enterProduction(client: Client, livemode?: Side) {
  await client.query(
    `CREATE OR REPLACE FUNCTION private.environment_kind()
     RETURNS TEXT LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
     AS $$ SELECT 'production'::TEXT $$`,
  );

  if (livemode) {
    await client.query("SET LOCAL session_replication_role = replica");
    await client.query(
      "UPDATE public.payment_account_bindings SET livemode=true WHERE id=$1",
      [livemode.binding],
    );
    await client.query("SET LOCAL session_replication_role = origin");
  }
}

export async function instant(db: Client) {
  const { rows } = await db.query("SELECT clock_timestamp()::text AS at");

  return readText(readRow(rows[0]).at);
}

export async function writeStart(
  client: Client,
  side: Side,
  boundary: string,
  currency = "usd",
) {
  await client.query(`INSERT INTO ${STARTS} VALUES ($1,$2,$3,$4)`, [
    side.tenant,
    side.entity,
    currency,
    boundary,
  ]);
}

export async function sweep(client: Client, side: Side, currency = "usd") {
  const { rows } = await client.query(
    "SELECT private.queue_field_account_gifts_since_start($1,$2,$3)::int AS queued",
    [side.tenant, side.entity, currency],
  );

  return readInteger(readRow(rows[0]).queued);
}

export async function openStart(
  client: Client,
  side: Side,
  boundary: string,
  currency = "usd",
) {
  await client.query("BEGIN");
  await client.query(HOLD_SCOPE, [side.tenant, side.entity, currency]);
  await writeStart(client, side, boundary, currency);

  return await sweep(client, side, currency);
}

export async function runWorker(db: Client, gift: string) {
  return await committed(db, async () => {
    await role(db, "service_role");

    const { rows } = await db.query(
      "SELECT public.settle_due_field_account_gift($1) AS result",
      [gift],
    );

    return readRow(rows[0]).result;
  });
}

export async function stateOf(db: Client, gift: string) {
  const queued = await db.query(
    "SELECT reason FROM private.field_account_gift_work WHERE posted_gift_id=$1",
    [gift],
  );

  const counted = await db.query(
    `SELECT o.kind, sum(e.amount_minor)::int AS cents
       FROM private.field_account_occurrences AS o
       JOIN private.field_account_entries AS e ON e.occurrence_id=o.id AND e.side='account'
      WHERE o.posted_gift_id=$1 GROUP BY o.id ORDER BY o.recorded_at`,
    [gift],
  );

  return {
    waiting: readRows(queued.rows).map(({ reason }) => reason),
    counted: readRows(counted.rows),
  };
}

export async function changesOf(db: Client, side: Side, gift: string) {
  const { rows } = await db.query(
    `SELECT a.support_assignment_id AS account, c.kind, c.amount_minor::int AS cents
       FROM private.field_account_waiting_changes($1,$2) WITH ORDINALITY AS c
       LEFT JOIN private.field_accounts AS a ON a.id=c.field_account_id
      ORDER BY c.ordinality`,
    [side.tenant, gift],
  );

  return readRows(rows);
}

export async function lateFactsOf(db: Client, side: Side, gift: string) {
  const { rows } = await db.query(
    `SELECT COALESCE(COALESCE(l.amount, e.amount_delta_cents)::text, 'gift') AS fact
       FROM private.field_account_late_sources($1,$2) AS s(id)
       LEFT JOIN public.posted_gift_lines AS l ON l.id=s.id
       LEFT JOIN public.posted_gift_entries AS e ON e.id=s.id
      ORDER BY e.entry_number NULLS FIRST, l.line_number`,
    [side.tenant, gift],
  );

  return readRows(rows).map(({ fact }) => fact);
}

export async function balanceOf(db: Client, assignment: string) {
  const { rows } = await db.query(
    `SELECT b.amount_minor::int AS cents, b.pending_count::int AS pending
       FROM private.field_accounts AS a
      CROSS JOIN LATERAL private.field_account_live_balance(a.tenant_id,a.id) AS b
      WHERE a.support_assignment_id=$1`,
    [assignment],
  );

  return readRow(rows[0]);
}

export async function withSessions<T>(
  run: (giving: Client, cutover: Client) => Promise<T>,
) {
  const giving = new Client({ connectionString: ADMIN_URL });
  const cutover = new Client({ connectionString: ADMIN_URL });
  await Promise.all([giving.connect(), cutover.connect()]);

  try {
    return await run(giving, cutover);
  } finally {
    await Promise.all([giving.end(), cutover.end()]);
  }
}
