import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

import type pg from "pg";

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

import {
  applyImportChunkRpc,
  callAsActor,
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
  ImportActor,
  ImportTenantFixture,
  RpcCallResult,
} from "./wp13-0-harness";

const POSTING_MIGRATION = new URL(
  "../../../../supabase/migrations/20270243010000_al2686_wp13_posting.sql",
  import.meta.url,
);

export async function installPostingRelease(db: pg.Client): Promise<void> {
  await resetRole(db);
  await db.query(readFileSync(POSTING_MIGRATION, "utf-8"));
}

export function ok<T>(result: RpcCallResult<T>): T {
  if (!result.ok) {
    throw new Error(`${result.code ?? "?"} ${result.message}`);
  }

  return result.value;
}

export interface GiftTargets {
  fund: string;
  worker: string;
  donor: string;
}

export async function seedDonor(
  db: pg.Client,
  side: ImportTenantFixture,
  name: string,
  email: string | null = null,
): Promise<string> {
  await resetRole(db);
  const party = randomUUID();
  await db.query(
    "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
    [party, side.tenant, name],
  );

  return (
    await db.query(
      "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, $3, $4) RETURNING id",
      [side.tenant, party, name, email],
    )
  ).rows[0]!.id as string;
}

export async function seedGiftTargets(
  db: pg.Client,
  side: ImportTenantFixture,
): Promise<GiftTargets> {
  await resetRole(db);

  const fund = (
    await db.query(
      `INSERT INTO public.funds (tenant_id, legal_entity_id, name, currency, public_visibility)
       VALUES ($1, $2, 'WP13 general fund', 'usd', 'direct_link_only') RETURNING id`,
      [side.tenant, side.entity],
    )
  ).rows[0]!.id as string;

  const worker = (
    await db.query(
      `WITH party AS (
         INSERT INTO public.parties (tenant_id, display_name, public_alias, security_level, security_level_source)
         VALUES ($1, 'WP13 worker', 'Field partner', 'standard', 'manual') RETURNING id
       )
       INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
       SELECT $1, $2, id FROM party RETURNING id`,
      [side.tenant, side.entity],
    )
  ).rows[0]!.id as string;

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

export function fileTotals(
  rows: ImportGiftFileRow[],
  entity: string,
): Record<string, string> {
  const total = rows.reduce((sum, r) => sum + BigInt(r.amount), 0n);

  return { [`${entity}/usd`]: total.toString() };
}

const PASS_THROUGH_VALIDATOR = `
CREATE OR REPLACE FUNCTION tenant_guard.validate_import_row(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_row_no BIGINT,
  p_input JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $fn$
DECLARE
  v_source TEXT;
  v_id UUID;
  v_entity UUID;
  v_lines JSONB;
  v_first UUID;
BEGIN
  SELECT b.source INTO v_source
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id AND b.id = p_batch_id;

  SELECT ib.target_id INTO v_id
    FROM private.import_bindings AS ib
   WHERE ib.tenant_id = p_tenant_id
     AND ib.source = v_source
     AND ib.external_id = p_input->>'external_id';

  SELECT pg_catalog.jsonb_agg(
           l.value || pg_catalog.jsonb_build_object(
             'target_ref', pg_catalog.regexp_replace(l.value->>'target_ref', '^core:', '')
           )
           ORDER BY l.ord
         )
    INTO v_lines
    FROM pg_catalog.jsonb_array_elements(p_input->'lines') WITH ORDINALITY AS l(value, ord);

  v_first := pg_catalog.regexp_replace(p_input->'lines'->0->>'target_ref', '^core:', '')::uuid;

  SELECT t.legal_entity_id INTO v_entity
    FROM (
      SELECT f.legal_entity_id FROM public.funds AS f WHERE f.tenant_id = p_tenant_id AND f.id = v_first
      UNION ALL
      SELECT m.legal_entity_id FROM public.missionaries AS m WHERE m.tenant_id = p_tenant_id AND m.id = v_first
    ) AS t
   LIMIT 1;

  RETURN pg_catalog.jsonb_build_object(
    'kind', p_input->>'kind',
    'external_id', p_input->>'external_id',
    'row_hash', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_input::text, 'UTF8')), 'hex'),
    'code', NULL,
    'payload', p_input || pg_catalog.jsonb_build_object(
      'id', COALESCE(v_id, pg_catalog.gen_random_uuid()),
      'donor_ref', pg_catalog.regexp_replace(p_input->>'donor_ref', '^core:', ''),
      'lines', v_lines,
      'legal_entity_id', v_entity
    )
  );
END;
$fn$;
`;

export async function withPassThroughValidator<T>(
  db: pg.Client,
  fn: () => Promise<T>,
): Promise<T> {
  await resetRole(db);

  const original = (
    await db.query(
      "SELECT pg_catalog.pg_get_functiondef('tenant_guard.validate_import_row(uuid,uuid,bigint,jsonb)'::regprocedure) AS def",
    )
  ).rows[0]!.def as string;

  await db.query(PASS_THROUGH_VALIDATOR);

  try {
    return await fn();
  } finally {
    await resetRole(db);
    await db.query(original);
  }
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
}

export async function batchRow(
  db: pg.Client,
  batchId: string,
): Promise<BatchRow> {
  await resetRole(db);

  return (
    await db.query(
      "SELECT state, phase, cursor, problem, attempt, expected, actual, committed_at FROM private.import_batches WHERE id = $1",
      [batchId],
    )
  ).rows[0] as BatchRow;
}

export async function claimFor(
  db: pg.Client,
  phase: ImportActivePhase,
  batchId: string,
): Promise<Claim> {
  for (let i = 0; i < 20; i += 1) {
    const claim = ok(await claimImportChunkRpc(db, { p_phase: phase }));

    if (claim?.batch_id === batchId) {
      return claim;
    }

    const row = await batchRow(db, batchId);

    if (row.phase !== phase) {
      throw new Error(
        `batch ${batchId} is ${row.state}/${row.phase ?? "-"} (${row.problem ?? "no problem"}), not claimable in ${phase}`,
      );
    }
  }

  throw new Error(`no ${phase} claim reached batch ${batchId}`);
}

export interface SealedBatch {
  batchId: string;
  status: Status;
  stageMs: number[];
}

export async function sealGiftFile(
  db: pg.Client,
  actor: ImportActor,
  source: string,
  rows: ImportGiftFileRow[],
  rowsPerChunk = 25,
): Promise<SealedBatch> {
  const upload = ok(
    await issueImportUploadRpc(db, actor, {
      p_source: source,
      p_request_id: randomUUID(),
    }),
  );

  const batchId = upload.batch_id;
  ok(await startImportDryRunRpc(db, actor, { p_batch_id: batchId }));

  const lines = rows.map((row) => JSON.stringify(row));
  const stageMs: number[] = [];

  await withPassThroughValidator(db, async () => {
    let offset = 0;

    for (let start = 0; start < lines.length; start += rowsPerChunk) {
      const part = lines.slice(start, start + rowsPerChunk);
      const claim = await claimFor(db, "validate", batchId);

      const bytes = part.reduce(
        (sum, line) => sum + Buffer.byteLength(`${line}\n`),
        0,
      );

      const parsed: Parsed[] = part.map((line, j) => ({
        row_no: start + j + 1,
        raw_hash: sha256Hex(line),
        row: rows[start + j]!,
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
  });

  const status = ok(
    await readImportBatchRpc(db, actor, { p_batch_id: batchId, p_after: 0 }),
  );

  return { batchId, status, stageMs };
}

export function commitSealed(
  db: pg.Client,
  actor: ImportActor,
  sealed: SealedBatch,
): Promise<RpcCallResult<Status>> {
  return commitImportRpc(db, actor, {
    p_batch_id: sealed.batchId,
    p_digest: sealed.status.digest!,
    p_expected: sealed.status.expected!,
    p_reason: "Reviewed the dry run totals",
  });
}

export interface ApplyRun {
  ticks: RpcCallResult<Tick>[];
  applyMs: number[];
}

export async function applyUntilSettled(
  db: pg.Client,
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
  db: pg.Client,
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

  const assignment = (
    await db.query(
      "INSERT INTO authz.memberships (user_id, tenant_id, role) VALUES ($1, $2, 'donor') RETURNING id",
      [user, side.tenant],
    )
  ).rows[0]!.id as string;

  const donor = await seedDonor(db, side, "Avery Imported", email);
  await db.query(
    "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) SELECT tenant_id, $1, party_id, 'account_claim' FROM public.donors WHERE id = $2",
    [user, donor],
  );

  return { actor: { user, assignment, tenant: side.tenant, email }, donor };
}

export async function annualActivity(
  db: pg.Client,
  viewer: ImportActor,
  year: number,
) {
  return callAsActor<{ gifts: Record<string, unknown>[] }>(
    db,
    viewer,
    "SELECT * FROM public.donor_annual_activity($1::integer) ORDER BY page_number",
    [year],
  );
}
