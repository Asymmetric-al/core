import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import { answered, asPerson, login, session, value } from "./identity-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
} from "../issue-2678/harness";
import { copyOfDatabase } from "../shared/database-copy";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

async function register(db: Client) {
  const { id } = await login(db);
  await db.query(
    "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'test', 'test')",
    [id],
  );

  return { sub: id, session_id: await session(db, id), aal: "aal2" };
}

describe.skipIf(!ADMIN_URL)("AL-2683 operator locks", () => {
  it("refuses a simultaneous lock by an operator whose own login just ended", async () => {
    const copy = await copyOfDatabase();
    const first = new Client({ connectionString: copy.url });
    const second = new Client({ connectionString: copy.url });
    const observer = new Client({ connectionString: copy.url });
    const dbs = [first, second, observer];
    const sql = "SELECT public.lock_login($1, 'Suspend access') AS r";

    try {
      await Promise.all(dbs.map((db) => db.connect()));
      await first.query("begin");
      const a = await register(first);
      const b = await register(first);
      await first.query("commit");

      const holder = await backendPid(first);
      const waiter = await backendPid(second);

      await first.query("begin");
      await second.query("begin");
      expect(answered(await asPerson(first, a, sql, [b.sub]))).toMatchObject({
        outcome: "lock_recorded",
      });

      const call = asPerson(second, b, sql, [a.sub]);
      const state = await waitsOrSettles(observer, call, waiter, holder);
      await first.query("commit");
      const result = await call;
      await second.query("commit");

      expect(result).toMatchObject({ ok: false, code: "42501" });
      expect(state).toBe("waiting");
      await observer.query("begin");
      await expect(
        value(
          observer,
          "count(*)::int FROM private.login_locks WHERE user_id IN ($1,$2)",
          [a.sub, b.sub],
        ),
      ).resolves.toBe(1);

      const other = await login(observer);
      expect(
        answered(await asPerson(observer, a, sql, [other.id])),
      ).toMatchObject({
        outcome: "lock_recorded",
      });
      await observer.query("rollback");
    } finally {
      await Promise.allSettled(dbs.map((db) => db.end()));
      await copy.drop();
    }
  }, 90_000);
});
