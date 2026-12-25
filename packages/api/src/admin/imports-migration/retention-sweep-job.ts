import type { ChunkJob, ChunkWork } from "../../workflows/chunk-job";
import { chunkFacts, runImportsStep, usable } from "./job-step";
import { settleStorageHolds } from "./legal-hold-storage";
import { LIVE_RETENTION_PORTS } from "./retention-ports";
import type { RetentionPorts } from "./retention-ports";
import { openSweepRecords } from "./retention-sweep-records";
import type { SweepArtifact } from "./retention-sweep-records";
import { createTelemetry } from "./telemetry";
import type { TelemetryPorts } from "./telemetry";

const ARTIFACTS_PER_PAGE = 50;
const ROWS_PER_PIECE = 1000;
const LEASE_SECONDS = 300;

export function createRetentionSweepJob(
  telemetry?: TelemetryPorts,
  { storedFiles }: Pick<RetentionPorts, "storedFiles"> = LIVE_RETENTION_PORTS,
): ChunkJob {
  const reports = createTelemetry(telemetry);

  const deleteArtifact = async (work: ChunkWork, artifact: SweepArtifact) => {
    const records = openSweepRecords(work.client, work);

    const nextPiece = async () =>
      await runImportsStep(
        chunkFacts(work),
        async () => await records.deletePiece(artifact, ROWS_PER_PIECE),
        telemetry,
      ).catch(() => "failed" as const);

    let answer = await nextPiece();

    while (answer !== "failed") {
      const { outcome } = await usable(work, answer);

      if (outcome !== "more") {
        return;
      }

      await work.renew();
      answer = await nextPiece();
    }
  };

  return {
    subjectType: "import_sweep",

    boundaryCheck: async () => await Promise.resolve({ proceed: true }),

    limits: async () =>
      await Promise.resolve({
        chunkSize: ARTIFACTS_PER_PAGE,
        leaseSeconds: LEASE_SECONDS,
      }),

    processChunk: async (work) => {
      const facts = chunkFacts(work);
      const records = openSweepRecords(work.client, work);

      const page = await usable(
        work,
        await runImportsStep(facts, records.reportPage, telemetry),
      );

      if (page.outcome === "ended") {
        return { result: {}, hasNext: false };
      }

      for (const artifact of page.delete) {
        await deleteArtifact(work, artifact);
        await work.renew();
      }

      reports.log("progress_recorded", {
        ...facts,
        rowCount: page.seen,
        heldCount: page.kept,
      });

      const files = await settleStorageHolds(work, storedFiles, telemetry);
      const isLast = page.last_page && files.lastPage;

      if (isLast) {
        await usable(
          work,
          await runImportsStep(facts, records.finish, telemetry),
        );
      }

      return {
        result: { seen: page.seen, due: page.due, kept: page.kept },
        hasNext: !isLast,
      };
    },
  };
}
