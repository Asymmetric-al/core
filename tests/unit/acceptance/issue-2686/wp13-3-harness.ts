import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

import { Client } from "pg";
import { afterAll, afterEach, beforeAll, expect, vi } from "vitest";

import type {
  Claim,
  ImportActivePhase,
  ImportGiftFileRow,
  ImportGiftLineKind,
  Parsed,
  Status,
  Summary,
  Tick,
} from "@asym/database/types";

import { isText } from "../../../../packages/api/src/shared/json-coerce";
import { readRequiredRow } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  connectImportSuite,
  deactivateTestBatches,
  seedImportWorld,
  applyImportChunkRpc,
  callAsActor,
  chainImportDigest,
  claimImportChunkRpc,
  commitImportRpc,
  issueImportUploadRpc,
  readImportBatchRpc,
  resetRole,
  sha256Hex,
  stageImportChunkRpc,
  startImportDryRunRpc,
} from "./wp13-0-harness";
import type {
  ImportWorld,
  ImportActor,
  ImportTenantFixture,
  RpcCallResult,
} from "./wp13-0-harness";

export function ok<T>(result: RpcCallResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code ?? "?"} ${result.message}`);
  }

  return result.value;
}

export function fixtureId(id: unknown): string {
  if (!isText(id) || !id) {
    throw new Error("Expected a nonempty ID from the import fixture");
  }

  return id;
}

export interface GiftTargets {
  fund: string;
  worker: string;
  donor: string;
}

export async function seedDonor(
  db: Client,
  side: ImportTenantFixture,
  name: string,
  email: string | null = null,
  id: string = randomUUID(),
): Promise<string> {
  await resetRole(db);
  const party = randomUUID();
  await db.query(
    "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
    [party, side.tenant, name],
  );

  return fixtureId(
    (
      await db.query<{ id: unknown }>(
        "INSERT INTO public.donors (tenant_id, party_id, name, email, id) VALUES ($1, $2, $3, $4, $5) RETURNING id",
        [side.tenant, party, name, email, id],
      )
    ).rows[0]?.id,
  );
}

export async function postPriorGiving(
  db: Client,
  side: ImportTenantFixture,
  targets: GiftTargets,
  room: bigint,
) {
  await resetRole(db);
  const id = randomUUID();
  const amount = 9_223_372_036_854_775_807n - room;
  await db.query("BEGIN");

  try {
    await db.query(
      `INSERT INTO public.posted_gifts
         (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
          amount, fee_cover_amount_cents, currency, gift_date, receipt_eligibility, posted_by_mode)
       VALUES ($1, $2, $3, 'manual', $4, $5, $6, 1, 'usd', '2024-03-15', 'eligible', 'human')`,
      [id, side.tenant, `manual:${id}`, targets.donor, side.entity, amount],
    );
    await db.query(
      `WITH fee AS (
         INSERT INTO public.funds (tenant_id, legal_entity_id, name, system_purpose, currency)
         VALUES ($1, $2, 'WP13 fee cover', 'fee_cover', 'usd') RETURNING id
       )
       INSERT INTO public.posted_gift_lines
         (tenant_id, legal_entity_id, posted_gift_id, currency, line_number, fund_id, amount, is_fee_cover)
       VALUES ($1, $2, $3, 'usd', 1, $4, $5, false),
              ($1, $2, $3, 'usd', 2, (SELECT id FROM fee), 1, true)`,
      [side.tenant, side.entity, id, targets.fund, amount - 1n],
    );
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}

export async function seedGiftTargets(
  db: Client,
  side: ImportTenantFixture,
): Promise<GiftTargets> {
  await resetRole(db);

  const fund = fixtureId(
    (
      await db.query<{ id: unknown }>(
        `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, public_visibility)
       VALUES ($1, $2, 'WP13 general fund', 'usd', 'direct_link_only') RETURNING id`,
        [side.tenant, side.entity],
      )
    ).rows[0]?.id,
  );

  const worker = fixtureId(
    (
      await db.query<{ id: unknown }>(
        `WITH party AS (
         INSERT INTO public.parties (tenant_id, display_name, public_alias, security_level, security_level_source)
         VALUES ($1, 'WP13 worker', 'Field partner', 'standard', 'manual') RETURNING id
       )
       INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
       SELECT $1, $2, id FROM party RETURNING id`,
        [side.tenant, side.entity],
      )
    ).rows[0]?.id,
  );

  const donor = await seedDonor(db, side, "WP13 donor");

  return { fund, worker, donor };
}

export function giftRow(
  source: string,
  externalId: string,
  targets: GiftTargets,
  options: {
    lines?: { kind: ImportGiftLineKind; amount: string }[];
    date?: string;
    anonymous?: boolean;
    donor?: string;
  } = {},
): ImportGiftFileRow {
  const lines = options.lines ?? [{ kind: "fund", amount: "2500" }];

  return {
    kind: "gift",
    source,
    external_id: externalId,
    donor_ref: `core:${options.donor ?? targets.donor}`,
    gift_date: options.date ?? "2024-03-15",
    currency: "usd",
    amount: lines.reduce((sum, l) => sum + BigInt(l.amount), 0n).toString(),
    is_anonymous: options.anonymous ?? false,
    lines: lines.map((l) => ({
      kind: l.kind,
      target_ref: `core:${l.kind === "fund" ? targets.fund : targets.worker}`,
      amount: l.amount,
    })),
  };
}

export function fileTotals(rows: ImportGiftFileRow[], entity: string) {
  const total = rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);

  return { [`${entity}/usd`]: total.toString() } satisfies Summary["totals"];
}

export interface BatchRow {
  state: string;
  phase: string | null;
  cursor: string;
  problem: string | null;
  attempt: string;
  expected: Summary | null;
  actual: Summary | null;
  committed_at: Date | null;
  apply_not_due: boolean;
}

export async function batchRow(db: Client, batchId: string): Promise<BatchRow> {
  await resetRole(db);

  const row = (
    await db.query<BatchRow>(
      `SELECT state, phase, cursor, problem, attempt, expected, actual, committed_at,
              state = 'committing' AND phase = 'apply' AND problem IS NULL
                AND lease_until IS NULL AND next_at IS NOT NULL
                AND next_at > clock_timestamp() AS apply_not_due
         FROM private.import_batches WHERE id = $1`,
      [batchId],
    )
  ).rows[0];

  if (!row) {
    throw new Error(`Missing import batch ${batchId}`);
  }

  return row;
}

export async function claimFor(
  db: Client,
  phase: ImportActivePhase,
  batchId: string,
): Promise<Claim> {
  const claimOnce = () => claimImportChunkRpc(db, { p_phase: phase }, batchId);
  const applyNotDue = async () => (await batchRow(db, batchId)).apply_not_due;
  let claim = ok(await claimOnce());

  if (claim === null && phase === "apply" && (await applyNotDue())) {
    await vi.waitUntil(async () => !(await applyNotDue()), { timeout: 2000 });

    claim = ok(await claimOnce());
  }

  if (claim?.batch_id !== batchId || claim.phase !== phase) {
    const row = await batchRow(db, batchId);

    throw new Error(
      `batch ${batchId} is ${row.state}/${row.phase ?? "-"} (${row.problem ?? "no problem"}), not claimable in ${phase}`,
    );
  }

  return claim;
}

export interface SealedBatch {
  batchId: string;
  status: Status;
  stageMs: number[];
}

async function beginGiftFile(
  db: Client,
  actor: ImportActor,
  source: string,
): Promise<string> {
  const upload = ok(
    await issueImportUploadRpc(db, actor, {
      p_source: source,
      p_request_id: randomUUID(),
    }),
  );

  const batchId = upload.batch_id;
  ok(await startImportDryRunRpc(db, actor, { p_batch_id: batchId }));

  return batchId;
}

export async function seedForeignDonorBatch(
  db: Client,
  side: ImportTenantFixture,
  source: string,
  targets: GiftTargets,
  foreignDonor: string,
): Promise<SealedBatch> {
  const batchId = await beginGiftFile(db, side.admin, source);
  const staged: ({ row_hash: string; body: string } | undefined)[] = [];

  const rows = [targets.donor, foreignDonor].map((donor, index) =>
    giftRow(source, `g-${index + 1}`, targets, { donor }),
  );

  for (const [index, row] of rows.entries()) {
    const payload = {
      ...row,
      id: randomUUID(),
      legal_entity_id: side.entity,
      donor_ref: row.donor_ref.slice("core:".length),
      lines: row.lines.map((line) => ({ ...line, target_ref: targets.fund })),
    };

    const inserted = await db.query<{ row_hash: string; body: string }>(
      `INSERT INTO private.import_rows
         (tenant_id, batch_id, row_no, kind, external_id, payload, row_hash)
       VALUES ($1, $2, $3, 'gift', $4, $5::jsonb, encode(sha256(convert_to($6::jsonb::text, 'UTF8')), 'hex'))
       RETURNING row_hash, payload::text AS body`,
      [side.tenant, batchId, index + 1, row.external_id, payload, row],
    );

    staged.push(inserted.rows[0]);
  }

  const expected: Summary = {
    counts: { worker: 0, fund: 0, donor: 0, gift: 2 },
    totals: fileTotals(rows, side.entity),
    created: 2,
    unchanged: 0,
  };

  await db.query(
    `UPDATE private.import_batches
        SET state = 'ready', phase = NULL, cursor = 2, next_at = NULL,
            digest = $3, expected = $4::jsonb
      WHERE tenant_id = $1 AND id = $2 AND state = 'validating'`,
    [
      side.tenant,
      batchId,
      chainImportDigest(staged.map(readRequiredRow)),
      expected,
    ],
  );

  const status = ok(
    await readImportBatchRpc(db, side.admin, {
      p_batch_id: batchId,
      p_after: 0,
    }),
  );

  return { batchId, status, stageMs: [] };
}

export async function sealGiftFile(
  db: Client,
  actor: ImportActor,
  source: string,
  rows: ImportGiftFileRow[],
  rowsPerChunk = 25,
): Promise<SealedBatch> {
  const batchId = await beginGiftFile(db, actor, source);
  const lines = rows.map((row) => ({ row, line: JSON.stringify(row) }));
  const stageMs: number[] = [];

  let offset = 0;

  for (let start = 0; start < lines.length; start += rowsPerChunk) {
    const part = lines.slice(start, start + rowsPerChunk);
    const claim = await claimFor(db, "validate", batchId);

    const bytes = part.reduce(
      (sum, { line }) => sum + Buffer.byteLength(`${line}\n`),
      0,
    );

    const parsed: Parsed[] = part.map(({ line, row }, j) => ({
      row_no: start + j + 1,
      raw_hash: sha256Hex(line),
      row,
      code: null,
    }));

    const begun = performance.now();

    ok(
      await stageImportChunkRpc(db, {
        p_batch_id: batchId,
        p_attempt: claim.attempt,
        p_offset: offset,
        p_next: offset + bytes,
        p_rows: parsed,
        p_eof: start + rowsPerChunk >= lines.length,
      }),
    );
    stageMs.push(performance.now() - begun);
    offset += bytes;
  }

  const status = ok(
    await readImportBatchRpc(db, actor, { p_batch_id: batchId, p_after: 0 }),
  );

  return { batchId, status, stageMs };
}

export function commitSealed(
  db: Client,
  actor: ImportActor,
  sealed: SealedBatch,
): Promise<RpcCallResult<Status>> {
  return commitImportRpc(db, actor, {
    p_batch_id: sealed.batchId,
    p_digest: sealed.status.digest,
    p_expected: sealed.status.expected,
    p_reason: "Reviewed the dry run totals",
  });
}

export interface ApplyRun {
  ticks: RpcCallResult<Tick>[];
  applyMs: number[];
}

export async function applyUntilSettled(
  db: Client,
  batchId: string,
  maxChunks = 50,
): Promise<ApplyRun> {
  const ticks: RpcCallResult<Tick>[] = [];
  const applyMs: number[] = [];

  for (let i = 0; i < maxChunks; i += 1) {
    if ((await batchRow(db, batchId)).state !== "committing") {
      break;
    }

    const claim = await claimFor(db, "apply", batchId);
    const begun = performance.now();

    const tick = await applyImportChunkRpc(db, {
      p_batch_id: batchId,
      p_attempt: claim.attempt,
    });

    applyMs.push(performance.now() - begun);
    ticks.push(tick);

    if (!tick.ok) {
      break;
    }
  }

  return { ticks, applyMs };
}

export async function donorViewer(
  db: Client,
  side: ImportTenantFixture,
): Promise<{ actor: ImportActor; donor: string }> {
  await resetRole(db);
  const user = randomUUID();
  const email = `wp13-viewer-${user.slice(0, 8)}@example.test`;
  await db.query(
    "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
    [user, email],
  );
  await db.query(
    "INSERT INTO public.profiles (id, email) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING",
    [user, email],
  );

  const assignment = fixtureId(
    (
      await db.query<{ id: unknown }>(
        "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'donor') RETURNING id",
        [user, side.tenant],
      )
    ).rows[0]?.id,
  );

  const donor = await seedDonor(db, side, "Avery Imported", email);
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) SELECT tenant_id, $1, party_id, 'account_claim' FROM public.donors WHERE id = $2",
    [user, donor],
  );

  return { actor: { user, assignment, tenant: side.tenant, email }, donor };
}

export function annualActivity(db: Client, viewer: ImportActor, year: number) {
  return callAsActor<{ gifts: { id: unknown; source: unknown }[] }>(
    db,
    viewer,
    "SELECT * FROM public.donor_annual_activity($1::integer) ORDER BY page_number",
    [year],
  );
}

export function staleOf(result: Awaited<ReturnType<typeof commitSealed>>) {
  return result.ok ? result.value.state : [result.code, result.message];
}

export function setupPostingSuite() {
  const db = new Client({ connectionString: ADMIN_URL });
  const createdTenants: string[] = [];

  beforeAll(() => connectImportSuite(db));

  afterEach(async () => {
    await deactivateTestBatches(db, createdTenants);
    createdTenants.length = 0;
  });

  afterAll(() => db.end());

  async function fresh(): Promise<{
    w: ImportWorld;
    targets: GiftTargets;
    targetsB: GiftTargets;
  }> {
    const w = await seedImportWorld(db);
    createdTenants.push(w.A.tenant, w.B.tenant);

    return {
      w,
      targets: await seedGiftTargets(db, w.A),
      targetsB: await seedGiftTargets(db, w.B),
    };
  }

  async function importFile(
    actor: ImportActor,
    source: string,
    rows: ImportGiftFileRow[],
  ): Promise<SealedBatch> {
    const sealed = await sealGiftFile(db, actor, source, rows);
    expect(sealed.status.state).toBe("ready");
    ok(await commitSealed(db, actor, sealed));
    const run = await applyUntilSettled(db, sealed.batchId);
    expect(
      run.ticks.map((t) => (t.ok ? t.value.state : t.message)).at(-1),
    ).toBe("committed");

    return sealed;
  }

  async function giftTotals(tenant: string) {
    await resetRole(db);

    const result = (
      await db.query<{
        gifts: number;
        keys: number;
        amount: string;
        lines: string;
      }>(
        `SELECT (SELECT count(*)::int FROM public.posted_gifts WHERE tenant_id = $1) AS gifts,
                  (SELECT count(DISTINCT source_occurrence_key)::int FROM public.posted_gifts WHERE tenant_id = $1) AS keys,
                  (SELECT COALESCE(sum(amount), 0)::text FROM public.posted_gifts WHERE tenant_id = $1) AS amount,
                  (SELECT COALESCE(sum(amount), 0)::text FROM public.posted_gift_lines WHERE tenant_id = $1) AS lines`,
        [tenant],
      )
    ).rows[0];

    if (!result) {
      throw new Error("Expected gift totals");
    }

    return result;
  }

  async function outcomes(tenant: string, batchId: string) {
    await resetRole(db);

    return (
      await db.query<{ row_no: number; result: string; target_id: string }>(
        `SELECT row_no::int AS row_no, result, target_id
             FROM private.import_outcomes
            WHERE tenant_id = $1 AND batch_id = $2 AND phase = 'apply'
            ORDER BY row_no`,
        [tenant, batchId],
      )
    ).rows;
  }

  function summary(
    rows: ImportGiftFileRow[],
    entity: string,
    created: number,
  ): Summary {
    return {
      counts: { worker: 0, fund: 0, donor: 0, gift: rows.length },
      totals: fileTotals(rows, entity),
      created,
      unchanged: rows.length - created,
    };
  }

  return { db, fresh, importFile, giftTotals, outcomes, summary };
}
