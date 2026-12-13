import { runMediaPurgeAndSweep } from "../../storage/media-store";
import type { MediaPurgeRunSummary } from "../../storage/media-store";
import { inngest } from "../inngest/client";

export async function mediaPurgeHandler(
  run: () => Promise<MediaPurgeRunSummary> = () => runMediaPurgeAndSweep(),
): Promise<MediaPurgeRunSummary> {
  return await run();
}

export const mediaPurge = inngest.createFunction(
  {
    id: "media-purge",
    triggers: [{ cron: "0 4 * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => await mediaPurgeHandler(),
);
