import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import { z } from "zod";

import { heldSupportMailAnswer } from "./address-mail-answers";
import type { HeldSupportMail } from "./address-mail-answers";
import { commandAnswer } from "./conflict";
import type { SupportCommandPorts } from "./conflict";
import { withoutAddress } from "../../email/gateway";
import { routeReadyInboundEmail } from "../../workflows/adapters/inbound-email";

const RELEASE_PAGE = 100;
const RELEASE_MS = 30_000;
const EXPIRY_LIMIT = 1000;
const EXPIRY_MS = 10_000;

const dueMailSchema = z.array(
  z.object({ tenantId: z.guid(), inboundEmailId: z.guid() }),
);

export async function readHeldSupportMail({
  session,
  tenantId,
}: SupportCommandPorts): Promise<HeldSupportMail> {
  return commandAnswer(
    "read_support_held_mail",
    heldSupportMailAnswer,
    await session.rpc("read_support_held_mail", { p_tenant_id: tenantId }),
  );
}

async function* dueSupportMail(client: AdminSupabaseClient, pageSize: number) {
  const asked: string[] = [];
  let due: z.infer<typeof dueMailSchema>;

  do {
    due = commandAnswer(
      "support_mail_due",
      dueMailSchema,
      await client.rpc("support_mail_due", {
        p_limit: pageSize,
        p_asked: asked,
      }),
    );

    yield* due;
    asked.push(...due.map(({ inboundEmailId }) => inboundEmailId));
  } while (due.length === pageSize);
}

export async function releaseDueSupportMail(
  client: AdminSupabaseClient,
  { endsAt = Date.now() + RELEASE_MS, pageSize = RELEASE_PAGE } = {},
) {
  const run = { asked: 0, delivered: 0, failed: 0, finished: true };

  for await (const { tenantId, inboundEmailId } of dueSupportMail(
    client,
    pageSize,
  )) {
    if (Date.now() >= endsAt) {
      return { ...run, finished: false };
    }

    run.asked += 1;

    try {
      const { status, reason, problem } = await routeReadyInboundEmail(client, {
        tenantId,
        inboundEmailRowId: inboundEmailId,
      });

      if (
        problem !== undefined ||
        status === "skipped" ||
        status === "skipped_no_body"
      ) {
        throw new Error(
          problem === undefined ? reason : `${reason} (${problem})`,
        );
      }

      run.delivered +=
        status === "routed" || status === "already_routed" ? 1 : 0;
    } catch (error) {
      run.failed += 1;
      console.warn("Support left a kept message for the next run", {
        inboundEmailId,
        tenantId,
        error: withoutAddress(
          error instanceof Error ? error.message : String(error),
        ),
      });
    }
  }

  return run;
}

export async function expireSupportMail(
  client: AdminSupabaseClient,
  { endsAt = Date.now() + EXPIRY_MS } = {},
) {
  let emptied = 0;
  let ended: number;

  do {
    ended = commandAnswer(
      "expire_support_mail",
      z.int().nonnegative(),
      await client.rpc("expire_support_mail", { p_limit: EXPIRY_LIMIT }),
    );
    emptied += ended;
  } while (ended > 0 && Date.now() < endsAt);

  return emptied;
}
