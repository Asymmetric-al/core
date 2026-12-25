import { NonRetriableError } from "inngest";

import type { ChunkJob, ChunkWork } from "../../workflows/chunk-job";
import { runImportsStep } from "./job-step";
import { openSweepRecords } from "./retention-sweep-records";
import type { SweepArtifact } from "./retention-sweep-records";
import { createTelemetry, identifier } from "./telemetry";
import type { SafeFacts, TelemetryPorts } from "./telemetry";

const ARTIFACTS_PER_PAGE = 50;
const ROWS_PER_PIECE = 1000;
const LEASE_SECONDS = 300;

const factsOf = (work: ChunkWork) =>
  ({
    tenantId: identifier(work.tenantId),
    requestId: identifier(work.dispatchRequestId),
    chunk: work.chunk,
  }) satisfies SafeFacts;

async function usable<Answer>(
  work: ChunkWork,
  answer: Answer | "authority_lost" | "lease_lost" | "refused",
): Promise<Answer> {
  if (answer === "lease_lost") {
    await work.renew();

    throw new Error("unexpected_failure");
  }

  if (answer === "refused" || answer === "authority_lost") {
    throw new NonRetriableError("job_request_refused");
  }

  return answer;
}

export function createRetentionSweepJob(telemetry?: TelemetryPorts): ChunkJob {
  const reports = createTelemetry(telemetry);

  const deleteArtifact = async (work: ChunkWork, artifact: SweepArtifact) => {
    const records = openSweepRecords(work.client, work);

    const nextPiece = async () =>
      await runImportsStep(
        factsOf(work),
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
      const facts = factsOf(work);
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

      if (page.last_page) {
        await usable(
          work,
          await runImportsStep(facts, records.finish, telemetry),
        );
      }

      return {
        result: { seen: page.seen, due: page.due, kept: page.kept },
        hasNext: !page.last_page,
      };
    },
  };
}
