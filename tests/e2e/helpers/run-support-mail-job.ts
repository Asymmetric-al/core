import { InngestTestEngine } from "@inngest/test";
import { z } from "zod";

import { inboundEmailProcessing } from "../../../packages/api/src/workflows/functions/inbound-email-processing";
import { mailSchedule } from "../../../packages/api/src/workflows/functions/mail-schedule";
import { isLocalHostname } from "../playwright-shared";

for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "RESEND_BASE_URL"]) {
  const { hostname } = new URL(process.env[name] ?? "https://not-set.invalid");

  if (!isLocalHostname(hostname)) {
    throw new Error(`The Support mail jobs need ${name} on this machine.`);
  }
}

const eventSchema = z.object({
  id: z.string(),
  name: z.string(),
  data: z.record(z.string(), z.json()),
});

const [received] = process.argv.slice(2);

const run = received
  ? await new InngestTestEngine({ function: inboundEmailProcessing }).execute({
      events: [eventSchema.parse(JSON.parse(received))],
    })
  : await new InngestTestEngine({ function: mailSchedule }).execute();

if (run.error !== undefined) {
  throw new Error("The Support mail job failed.", { cause: run.error });
}
