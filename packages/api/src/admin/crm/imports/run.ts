import {
  IMPORT_ACTIVE_PHASES,
  IMPORT_LEASE_SECONDS,
  IMPORT_MAX_CHUNK_BYTES,
  IMPORT_MAX_CHUNK_ROWS,
} from "./contract";
import type {
  Claim,
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "./contract";
import { parseImportChunk } from "./parse";

const MAX_FAILED_CLAIMS = 3;
const WRITE_BUDGET_MS = 2000;
const FAILED_CLAIM_BUDGET_MS = (IMPORT_LEASE_SECONDS * 1000) / 2;
export const IMPORT_RUN_BUDGET_MS = 180_000;
export const IMPORT_READ_TIMEOUT_MS = 10_000;
export const IMPORT_REMOVE_TIMEOUT_MS = 5000;

interface ValidationTail {
  batchId: string;
  objectKey: string;
  nextAttempt: number;
  cursor: number;
  offset: number;
  bytes: Uint8Array;
  eof: boolean;
}

function matchesClaim(tail: ValidationTail, claim: Claim) {
  return (
    claim.phase === "validate" &&
    claim.batch_id === tail.batchId &&
    claim.object_key === tail.objectKey &&
    claim.attempt === tail.nextAttempt &&
    claim.cursor === tail.cursor &&
    claim.byte_offset === tail.offset &&
    Number.isSafeInteger(claim.byte_offset + IMPORT_MAX_CHUNK_BYTES)
  );
}

function hasFullChunk(bytes: Uint8Array) {
  let start = 0;

  for (let row = 0; row < IMPORT_MAX_CHUNK_ROWS; row++) {
    const lf = bytes.indexOf(10, start);

    if (lf === -1) {
      return false;
    }

    start = lf + 1;
  }

  return true;
}

async function stageValidation(
  db: WorkerImports,
  store: ImportStore,
  claim: Claim,
  tail: ValidationTail | null,
): Promise<ValidationTail | null> {
  const input = tail ?? (await store.read(claim, IMPORT_MAX_CHUNK_BYTES));

  if ("problem" in input) {
    await db.stage_import_chunk({
      p_batch_id: claim.batch_id,
      p_attempt: claim.attempt,
      p_offset: claim.byte_offset,
      p_next: claim.byte_offset,
      p_rows: [input],
      p_eof: true,
    });

    return null;
  }

  const stage = parseImportChunk(claim, input);
  const tick = await db.stage_import_chunk(stage);

  if (
    stage.p_eof ||
    !claim.object_key ||
    tick.state !== "validating" ||
    tick.problem !== null ||
    tick.cursor !== claim.cursor + stage.p_rows.length
  ) {
    return null;
  }

  const bytes = input.bytes.subarray(stage.p_next - stage.p_offset);

  if (!input.eof && !hasFullChunk(bytes)) {
    return null;
  }

  return {
    batchId: claim.batch_id,
    objectKey: claim.object_key,
    nextAttempt: claim.attempt + 1,
    cursor: tick.cursor,
    offset: stage.p_next,
    bytes,
    eof: input.eof,
  };
}

async function runClaim(
  db: WorkerImports,
  store: ImportStore,
  claim: Claim,
  latestReadStart: number,
  tail: ValidationTail | null,
) {
  const args = { p_batch_id: claim.batch_id, p_attempt: claim.attempt };

  if (claim.phase === "validate") {
    if (Date.now() > latestReadStart) {
      await db.stage_import_chunk({
        ...args,
        p_offset: claim.byte_offset,
        p_next: claim.byte_offset,
        p_rows: [],
        p_eof: false,
      });

      return { completed: false, tail: null };
    }

    return {
      completed: true,
      tail: await stageValidation(db, store, claim, tail),
    };
  }

  await (claim.phase === "apply"
    ? db.apply_import_chunk(args)
    : db.reverse_import_chunk(args));

  return { completed: true, tail: null };
}

export async function runImports(db: WorkerImports, store: ImportStore) {
  let deadline = Date.now() + IMPORT_RUN_BUDGET_MS;
  let latestReadStart = deadline - WRITE_BUDGET_MS - IMPORT_READ_TIMEOUT_MS;
  let turn = 0;
  let chunks = 0;
  let failed = 0;
  let idle = 0;
  let tail: ValidationTail | null = null;

  try {
    while (
      failed < MAX_FAILED_CLAIMS &&
      idle < IMPORT_ACTIVE_PHASES.length &&
      Date.now() + WRITE_BUDGET_MS < deadline
    ) {
      const phase =
        IMPORT_ACTIVE_PHASES[turn++ % IMPORT_ACTIVE_PHASES.length] ??
        IMPORT_ACTIVE_PHASES[0];

      if (phase === "validate" && Date.now() > latestReadStart) {
        idle++;
        continue;
      }

      const claimStarted = Date.now();
      const claim = await db.claim_import_chunk({ p_phase: phase });

      if (!claim) {
        idle++;
        continue;
      }

      if (claim.phase !== phase) {
        throw new Error("invalid_claim");
      }

      try {
        if (tail && !matchesClaim(tail, claim)) {
          tail = null;
        }

        const result = await runClaim(db, store, claim, latestReadStart, tail);
        tail = result.tail;

        if (!result.completed) {
          idle++;
          continue;
        }

        chunks++;
      } catch {
        tail = null;
        failed++;
        deadline = Math.min(deadline, claimStarted + FAILED_CLAIM_BUDGET_MS);
        latestReadStart = deadline - WRITE_BUDGET_MS - IMPORT_READ_TIMEOUT_MS;
      }

      idle = 0;
    }

    return { chunks, failed };
  } catch {
    throw new Error("import_chunk_failed");
  }
}

const MAX_PURGES = 10;
const PURGE_BUDGET_MS = 10_000;

export async function purgeImports(db: PurgeImports, store: ImportStore) {
  const deadline = Date.now() + PURGE_BUDGET_MS;
  const report = await db.report_import_purge().catch(() => null);

  if (!report) {
    return {
      deletes: false,
      total: 0,
      due: [],
      chunks: 0,
      unremoved: 0,
      failed: 1,
    };
  }

  const { deletes, total, due } = report;

  if (!deletes) {
    return { deletes, total, due, chunks: 0, unremoved: 0, failed: 0 };
  }

  let chunks = 0;
  let unremoved = 0;
  let failed = 0;

  while (
    chunks + unremoved + failed < MAX_PURGES &&
    failed < MAX_FAILED_CLAIMS &&
    Date.now() + IMPORT_REMOVE_TIMEOUT_MS + WRITE_BUDGET_MS < deadline
  ) {
    try {
      const claim = await db.claim_import_purge();

      if (!claim) {
        break;
      }

      if (claim.phase !== "purge") {
        throw new Error("invalid_claim");
      }

      const args = { p_batch_id: claim.batch_id, p_attempt: claim.attempt };
      let removed = true;

      try {
        await store.remove(claim);
      } catch {
        removed = false;
      }

      await db.purge_import_chunk({
        ...args,
        p_problem: removed ? null : "file_not_removed",
      });

      if (removed) {
        chunks++;
      } else {
        unremoved++;
      }
    } catch {
      failed++;
    }
  }

  return { deletes, total, due, chunks, unremoved, failed };
}
