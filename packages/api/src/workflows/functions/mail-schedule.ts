import type { JsonObject } from "@asym/database/types";
import { z } from "zod";

import { defaultMailDependencies } from "../../email/gateway";
import { runMailPart } from "../../email/mail-part";
import { requireWorkflowAdminClient } from "../admin-client";
import { inngest } from "../inngest/client";

const mailScheduleErrorSchema = z.object({ error: z.string() });

async function runWithAdminClient() {
  const client = requireWorkflowAdminClient("mail_schedule");

  return await runMailPart({
    supabaseAdmin: client,
    deps: defaultMailDependencies(client),
  });
}

type MailScheduleResult =
  | Awaited<ReturnType<typeof runWithAdminClient>>
  | JsonObject;

export async function mailScheduleHandler(
  run: () => Promise<MailScheduleResult> = runWithAdminClient,
): Promise<MailScheduleResult> {
  const result = await run();
  const parsedError = mailScheduleErrorSchema.safeParse(result);

  if (parsedError.success) {
    throw new Error(parsedError.data.error);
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
