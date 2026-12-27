import { cleanUpPrivateFiles } from "../../storage/media-store";
import { inngest } from "../inngest/client";

export const fileCleanup = inngest.createFunction(
  {
    id: "file-cleanup",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => await cleanUpPrivateFiles(),
);
