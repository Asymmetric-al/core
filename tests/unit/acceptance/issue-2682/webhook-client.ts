import type { Client } from "pg";

import { asService } from "./supabase-client";

export const asServiceRole = (db: Client) => ({
  query: async (text: string, values: unknown[]) => {
    const answer = await asService(db, text, values);

    if (!answer.ok) {
      throw Object.assign(new Error(answer.message), { code: answer.code });
    }

    return answer;
  },
});
