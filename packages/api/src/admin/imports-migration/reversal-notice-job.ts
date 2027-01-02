import type { ChunkJob } from "../../workflows/chunk-job";
import { LIVE_IMPORT_NOTICES } from "./import-notices";
import type { ImportNotices } from "./import-notices";
import { systemSteps } from "./job-step";
import type { OutcomeCode } from "./outcome-codes";
import { openReversalNotice } from "./reversal-notice-records";
import type { TelemetryPorts } from "./telemetry";

const SUBJECT = "import_reversal_notice";
const LEASE_SECONDS = 300;

const GONE = {
  stopped: "job_request_refused",
} as const satisfies { readonly stopped: OutcomeCode };

export interface ReversalNoticeJobPorts {
  readonly notices?: ImportNotices | undefined;
  readonly telemetry?: TelemetryPorts;
}

export function createReversalNoticeJob({
  notices = LIVE_IMPORT_NOTICES,
  telemetry,
}: ReversalNoticeJobPorts = {}): ChunkJob {
  return {
    subjectType: SUBJECT,

    boundaryCheck: async () => await Promise.resolve({ proceed: true }),

    limits: async () =>
      await Promise.resolve({ chunkSize: 1, leaseSeconds: LEASE_SECONDS }),

    processChunk: async (work) => {
      if (notices === undefined) {
        return { paused: true };
      }

      const { step, usable } = systemSteps(work, SUBJECT, telemetry);
      const records = openReversalNotice(work.client, work);
      const read = await step(records.read);

      if (read === "refused") {
        return GONE;
      }

      const notice = await usable(read);

      if (notice.outcome === "found") {
        const taken = await step(
          async () =>
            await notices.accept({
              tenantId: work.tenantId,
              occurrence: notice.occurrence,
              recipientUserId: notice.recipient_user_id,
              importId: notice.import_id,
              kind: "finished",
              inApp: true,
              email: "if_unread",
            }),
        );

        if (taken === "unavailable") {
          return { paused: true };
        }
      }

      const acknowledged = await step(records.acknowledge);

      if (acknowledged === "refused") {
        return GONE;
      }

      await usable(acknowledged);

      return { result: { accepted: true }, hasNext: false };
    },
  };
}
