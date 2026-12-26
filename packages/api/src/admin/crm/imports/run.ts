import {
  IMPORT_ACTIVE_PHASES,
  IMPORT_LEASE_SECONDS,
  IMPORT_MAX_CHUNK_BYTES,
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

async function runClaim(
  db: WorkerImports,
  store: ImportStore,
  claim: Claim,
  latestReadStart: number,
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

      return false;
    }

    const input = await store.read(claim, IMPORT_MAX_CHUNK_BYTES);
    await db.stage_import_chunk(
      "problem" in input
        ? {
            ...args,
            p_offset: claim.byte_offset,
            p_next: claim.byte_offset,
            p_rows: [input],
            p_eof: true,
          }
        : parseImportChunk(claim, input),
    );
  } else if (claim.phase === "apply") {
    await db.apply_import_chunk(args);
  } else {
    await db.reverse_import_chunk(args);
  }

  return true;
}

export async function runImports(db: WorkerImports, store: ImportStore) {
  let deadline = Date.now() + IMPORT_RUN_BUDGET_MS;
  let latestReadStart = deadline - WRITE_BUDGET_MS - IMPORT_READ_TIMEOUT_MS;
  let turn = 0;
  let chunks = 0;
  let failed = 0;
  let idle = 0;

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
        if (!(await runClaim(db, store, claim, latestReadStart))) {
          idle++;
          continue;
        }

        chunks++;
      } catch {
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
