import type { Client } from "pg";

import { attempt, role } from "../issue-2681/wp8a-rest2a-harness";

export const asServiceRole = (db: Client) => ({
  query: async (text: string, values: unknown[]) => {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const answer = await attempt(db, text, values);
    await role(db, null);

    if (!answer.ok) {
      throw Object.assign(new Error(answer.message), { code: answer.code });
    }

    return answer;
  },
});
