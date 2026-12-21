import { workerImports } from "../../admin/crm/imports/rpc";
import { purgeImports, runImports } from "../../admin/crm/imports/run";
import { importStore } from "../../storage/import-store";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

export const importSchedule = inngest.createFunction(
  {
    id: "import-schedule",
    triggers: [{ cron: "*/10 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => {
    const db = workerImports(requireWorkflowAdminClient("import_schedule"));
    const purge = await purgeImports(db, importStore);

    return { ...(await runImports(db, importStore)), purge };
  },
);
