import { IMPORT_ACTIVE_PHASES, IMPORT_MAX_CHUNK_BYTES } from "./contract";
import type { WorkerImports, ImportStore } from "./contract";
import { parseImportChunk } from "./parse";

export async function runImports(db: WorkerImports, store: ImportStore) {
  const deadline = Date.now() + 20_000;
  let turn = 0;
  let chunks = 0;
  let idle = 0;

  try {
    while (
      chunks < 20 &&
      idle < IMPORT_ACTIVE_PHASES.length &&
      Date.now() < deadline
    ) {
      const phase = IMPORT_ACTIVE_PHASES[turn++ % IMPORT_ACTIVE_PHASES.length]!;
      const claim = await db.claim_import_chunk({ p_phase: phase });

      if (!claim) {
        idle++;
        continue;
      }

      if (claim.phase !== phase) {
        throw new Error("invalid_claim");
      }

      if (Date.now() >= deadline) {
        break;
      }

      idle = 0;
      const args = { p_batch_id: claim.batch_id, p_attempt: claim.attempt };

      if (phase === "validate") {
        const input = await store.read(claim, IMPORT_MAX_CHUNK_BYTES);

        if (Date.now() >= deadline) {
          break;
        }

        await db.stage_import_chunk(parseImportChunk(claim, input));
      } else if (phase === "apply") {
        await db.apply_import_chunk(args);
      } else {
        await db.reverse_import_chunk(args);
      }

      chunks++;
    }

    return { chunks };
  } catch {
    throw new Error("import_chunk_failed");
  }
}
