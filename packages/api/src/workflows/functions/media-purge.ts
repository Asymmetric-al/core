import { budgetLimit, requireLimit } from "@asym/lib/cms/capacity-profile";
import { runMediaPurgeAndSweep } from "../../storage/media-store";
import type { MediaPurgeRunSummary } from "../../storage/media-store";
import { inngest } from "../inngest/client";

export async function mediaPurgeHandler(
  run: () => Promise<MediaPurgeRunSummary> = () => runMediaPurgeAndSweep(),
): Promise<MediaPurgeRunSummary> {
  requireLimit("purge.parallelRuns");

  return await run();
}

export const mediaPurge = inngest.createFunction(
  {
    id: "media-purge",
    triggers: [{ cron: "0 4 * * *" }],
    retries: 0,
    concurrency: [{ limit: budgetLimit("purge.parallelRuns") }],
  },
  async () => await mediaPurgeHandler(),
);
