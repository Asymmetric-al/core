import type {
  ImportStore,
  PurgeImports,
  WorkerImports,
} from "../../admin/crm/imports/contract";
import { workerImports } from "../../admin/crm/imports/rpc";
import { purgeImports, runImports } from "../../admin/crm/imports/run";
import { importStore } from "../../storage/import-store";
import { requireWorkflowAdminClient } from "../admin-client";
import { IMPORT_RUN_EVENT } from "../events";
import { inngest } from "../inngest/client";

export interface ImportScheduleParts {
  db: WorkerImports & PurgeImports;
  store: ImportStore;
}

function scheduleParts(): ImportScheduleParts {
  return {
    db: workerImports(requireWorkflowAdminClient("import_schedule")),
    store: importStore,
  };
}

export async function importScheduleHandler(
  parts: ImportScheduleParts = scheduleParts(),
) {
  const imports = await runImports(parts.db, parts.store).catch(() => null);
  const purge = await purgeImports(parts.db, parts.store);

  if (!imports) {
    throw new Error("import_chunk_failed");
  }

  return { ...imports, purge };
}

export const importSchedule = inngest.createFunction(
  {
    id: "import-schedule",
    triggers: [{ cron: "*/10 * * * *" }, { event: IMPORT_RUN_EVENT }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => await importScheduleHandler(),
);
