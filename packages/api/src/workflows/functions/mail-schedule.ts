import { defaultMailDependencies } from "../../email/gateway";
import { runMailPart } from "../../email/mail-part";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

async function runWithAdminClient() {
  const client = requireWorkflowAdminClient("mail_schedule");

  return await runMailPart({
    supabaseAdmin: client,
    deps: defaultMailDependencies(client),
  });
}

export async function mailScheduleHandler(
  run: () => Promise<unknown> = runWithAdminClient,
) {
  const result = await run();

  if (
    typeof result === "object" &&
    result !== null &&
    "error" in result &&
    typeof result.error === "string"
  ) {
    throw new Error(result.error);
  }

  return result;
}

export const mailSchedule = inngest.createFunction(
  {
    id: "mail-schedule",
    triggers: [{ cron: "*/30 * * * *" }],
    retries: 0,
    concurrency: [{ limit: 1 }],
  },
  async () => await mailScheduleHandler(),
);
