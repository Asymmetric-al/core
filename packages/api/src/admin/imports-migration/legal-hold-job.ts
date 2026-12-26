import type { ChunkJob } from "../../workflows/chunk-job";
import { systemSteps } from "./job-step";
import { settleStorageHolds } from "./legal-hold-storage";
import { LIVE_RETENTION_PORTS } from "./retention-ports";
import type { RetentionPorts } from "./retention-ports";
import type { TelemetryPorts } from "./telemetry";

const FILES_PER_PAGE = 50;
const LEASE_SECONDS = 300;

export function createLegalHoldJob(
  telemetry?: TelemetryPorts,
  { storedFiles }: Pick<RetentionPorts, "storedFiles"> = LIVE_RETENTION_PORTS,
): ChunkJob {
  return {
    subjectType: "import_legal_hold",

    boundaryCheck: async () => await Promise.resolve({ proceed: true }),

    limits: async () =>
      await Promise.resolve({
        chunkSize: FILES_PER_PAGE,
        leaseSeconds: LEASE_SECONDS,
      }),

    processChunk: async (work) => {
      const { lastPage } = await settleStorageHolds(
        work,
        storedFiles,
        systemSteps(work, "import_legal_hold", telemetry),
      );

      return { result: {}, hasNext: !lastPage };
    },
  };
}
