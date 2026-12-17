import { workerImports } from "../../admin/crm/imports/rpc";
import { runImports } from "../../admin/crm/imports/run";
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
  async () =>
    await runImports(
      workerImports(requireWorkflowAdminClient("import_schedule")),
      importStore,
    ),
);
