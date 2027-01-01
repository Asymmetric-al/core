import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import { deliverFrozenMail, listDueFrozenMail } from "./frozen-mail";
import type { FrozenMailDependencies } from "./frozen-mail";
import { withoutAddress } from "./gateway";
import { frozenMailDependencies } from "./sender-secrets";

const DUE_LIMIT = 25;

export interface FrozenMailRun {
  listed: number;
  called: number;
  sent: number;
  failures: number;
}

export async function retryFrozenMail(
  client: AdminSupabaseClient,
  purpose: "support_reply" | "reply_route_check" | "reply_mailbox_check",
  deps: FrozenMailDependencies = frozenMailDependencies(client),
): Promise<FrozenMailRun> {
  const run: FrozenMailRun = { listed: 0, called: 0, sent: 0, failures: 0 };

  if (!deps.isEnabled(purpose)) {
    return run;
  }

  const rows = await listDueFrozenMail(client, purpose, purpose, DUE_LIMIT);

  run.listed = rows.length;

  for (const row of rows) {
    try {
      const outcome = await deliverFrozenMail(
        client,
        { tenantId: row.tenant_id, recordId: row.id, purpose },
        deps,
      );

      run.called += outcome?.called ? 1 : 0;
      run.sent += outcome?.called && outcome.status === "sent" ? 1 : 0;
    } catch (error_) {
      run.failures += 1;
      console.warn("The mail schedule left a message for its next run", {
        recordId: row.id,
        tenantId: row.tenant_id,
        error: withoutAddress(
          error_ instanceof Error ? error_.message : String(error_),
        ),
      });
    }
  }

  return run;
}
