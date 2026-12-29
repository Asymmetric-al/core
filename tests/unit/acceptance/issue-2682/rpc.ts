import type { JsonObject } from "@asym/database/types";

import type { Attempt } from "../issue-2681/wp8a-p2r1a-harness";

export const rpcOver =
  (ask: (sql: string, values: unknown[]) => Promise<Attempt>) =>
  async (name: string, args: JsonObject) => {
    const names = Object.keys(args).map((arg, i) => `${arg} => $${i + 1}`);

    const answer = await ask(
      `select public.${name}(${names.join(", ")}) as r`,
      Object.values(args).map((value) =>
        value instanceof Object ? JSON.stringify(value) : value,
      ),
    );

    return answer.ok
      ? { data: answer.rows[0]?.r ?? null, error: null }
      : {
          data: null,
          error: { code: answer.code, message: answer.message ?? "" },
        };
  };
