import type { Client } from "pg";

import { readRows } from "../issue-2681/postgres-result";
import { enterAs, inTx, role } from "../issue-2681/wp8a-rest1-harness";
import { allowed } from "./agent-exchange-harness";
import type { Allowed } from "./agent-exchange-harness";
import { one } from "./nhi-harness";

export function exchangeFixture(db: Client) {
  const run = (work: (world: Allowed) => Promise<void>) =>
    inTx(db, async () => await work(await allowed(db)));

  const audit = async (w: Allowed) => {
    await role(db, null);

    return readRows(
      (
        await db.query(
          `SELECT action, user_id, human_owner_id, acted_by_agent, token_id, details
         FROM public.audit_logs WHERE tenant_id = $1 AND acted_by_agent = $2
        ORDER BY cmin::text::int`,
          [w.tenant, w.agent.id],
        )
      ).rows,
    );
  };

  const trim = async (limit: number) => {
    await enterAs(db, "service_role", "");

    const { removed } = await one(
      db,
      "SELECT public.trim_agent_credentials($1) AS removed",
      [limit],
    );

    await role(db, null);

    return removed;
  };

  return { audit, run, trim };
}
