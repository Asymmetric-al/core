import { Client } from "pg";
import { expect } from "vitest";

import { blockedBy, pidOf, role } from "../issue-2681/wp8a-rest2a-harness";

export interface Sessions {
  s1: Client;
  s2: Client;
  pid: number;
}

export function sessionsOn(urlOf: () => string, dbOf: () => Client) {
  const commit = async (session: Client) => {
    await role(session, null);
    await session.query("COMMIT");
  };

  const committed = async <Answer>(run: () => Promise<Answer>) => {
    await dbOf().query("BEGIN");
    const answer = await run();
    await commit(dbOf());

    return answer;
  };

  async function withSessions(run: (sessions: Sessions) => Promise<void>) {
    const s1 = new Client({ connectionString: urlOf() });
    const s2 = new Client({ connectionString: urlOf() });
    await Promise.all([s1.connect(), s2.connect()]);

    try {
      await run({ s1, s2, pid: await pidOf(s2) });
    } finally {
      await Promise.all([s1.end(), s2.end()]);
    }
  }

  const race = async <First, Second>(
    { s1, s2, pid }: Sessions,
    first: (session: Client) => Promise<First>,
    second: (session: Client) => Promise<Second>,
  ) => {
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    const one = await first(s1);
    const waiting = second(s2);
    await expect(blockedBy(dbOf(), pid)).resolves.toBe(true);
    await commit(s1);
    const two = await waiting;
    await commit(s2);

    return [one, two];
  };

  return { commit, committed, withSessions, race };
}
