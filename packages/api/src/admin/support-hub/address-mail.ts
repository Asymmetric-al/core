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

const mailPageSchema = z.object({
  messages: z.array(z.object({ tenantId: z.guid(), inboundEmailId: z.guid() })),
  next: z.string().nullable(),
});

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

async function* dueSupportMail(
  client: AdminSupabaseClient,
  pageSize: number,
  endsAt: number,
) {
  const asked: string[] = [];
  let fullPage: boolean;

  do {
    let since: string | null = null;
    fullPage = false;

    do {
      if (Date.now() >= endsAt) {
        yield null;

        return;
      }

      const page: z.infer<typeof mailPageSchema> = commandAnswer(
        "support_mail_page",
        mailPageSchema,
        await client.rpc("support_mail_page", {
          p_limit: pageSize,
          p_asked: asked,
          p_since: since,
        }),
      );

      yield* page.messages;
      asked.push(...page.messages.map(({ inboundEmailId }) => inboundEmailId));
      fullPage ||= page.messages.length === pageSize;
      since = page.next;
    } while (since !== null);
  } while (fullPage);
}

export async function releaseDueSupportMail(
  client: AdminSupabaseClient,
  { endsAt = Date.now() + RELEASE_MS, pageSize = RELEASE_PAGE } = {},
) {
  const run = { asked: 0, delivered: 0, failed: 0, finished: true };

  for await (const message of dueSupportMail(client, pageSize, endsAt)) {
    if (message === null || Date.now() >= endsAt) {
      return { ...run, finished: false };
    }

    const { tenantId, inboundEmailId } = message;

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
