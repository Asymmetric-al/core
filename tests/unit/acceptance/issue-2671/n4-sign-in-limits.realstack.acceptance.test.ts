import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { readInteger, readRow, readRows } from "../issue-2681/postgres-result";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

function readWindow(value: unknown) {
  if (!(value instanceof Date)) {
    throw new TypeError("Expected a sign-in window timestamp");
  }

  return value;
}

const readReservation = (value: unknown) =>
  value === null ? null : readWindow(value);

function readCounts(value: unknown) {
  const row = readRow(value);

  return {
    ...row,
    refused: readInteger(row.refused),
    in_flight: readInteger(row.in_flight),
  };
}

function refusalCode(error: unknown) {
  if (error === null || error === undefined) {
    throw new TypeError("Missing sign-in query error");
  }

  const code = isRecord(error) ? error.code : undefined;

  return code ?? "error";
}

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const unique = (label: string) =>
  `${label}-${randomUUID().slice(0, 8)}@example.test`;

let addressesMade = 0;

const uniqueAddress = () => {
  addressesMade += 1;

  return `198.51.${200 + Math.floor(addressesMade / 254)}.${1 + (addressesMade % 254)}`;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4 PR 1: Core's sign-in limits reserve each attempt, per account and per address (real stack)",
  () => {
    let db: Client;

    beforeAll(async () => {
      db = new Client({ connectionString: ADMIN_URL });
      await db.connect();
    });

    afterAll(async () => {
      await db?.end();
    });

    async function inTx(work: () => Promise<void>) {
      await db.query("BEGIN");

      try {
        await work();
      } finally {
        await db.query("ROLLBACK");
      }
    }

    async function deletingItsKeys(
      work: (keep: (key: string) => string) => Promise<void>,
    ) {
      const made: string[] = [];

      try {
        await work((key) => {
          made.push(key);

          return key;
        });
      } finally {
        await db.query(
          "DELETE FROM private.sign_in_windows WHERE key_digest = ANY ($1)",
          [made.map(digest)],
        );
      }
    }

    async function asService<T>(work: () => Promise<T>): Promise<T> {
      await db.query("SET LOCAL ROLE service_role");

      try {
        return await work();
      } finally {
        await db.query("RESET ROLE");
      }
    }

    const take = (account: string, address: string) =>
      asService(async () =>
        Boolean(
          readRow(
            (
              await db.query(
                "SELECT public.take_sign_in_attempt($1, $2) AS ok",
                [account, address],
              )
            ).rows[0],
          ).ok,
        ),
      );

    const release = (
      account: string,
      address: string,
      cleared: boolean,
      takenMinutesBack = 0,
    ) =>
      asService(async () => {
        await db.query(
          "SELECT public.release_sign_in_attempt($1, $2, date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00') - make_interval(mins => $4), $3)",
          [account, address, cleared, takenMinutesBack],
        );
      });

    const clear = (account: string) =>
      asService(async () => {
        await db.query("SELECT public.clear_sign_in_account($1)", [account]);
      });

    async function hits(kind: string, key: string) {
      const { rows } = await db.query(
        "SELECT coalesce(sum(hits), 0)::int AS n FROM private.sign_in_windows WHERE kind = $1 AND key_digest = $2",
        [kind, digest(key)],
      );

      return readInteger(readRow(rows[0]).n);
    }

    const WINDOW_NOW =
      "date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00')";

    const TAKE_IN_ITS_WINDOW = `SELECT public.take_sign_in_attempt($1, $2) AS ok, ${WINDOW_NOW} AS w`;

    function readTake(value: unknown) {
      const row = readRow(value);

      return {
        window: readWindow(row.w).getTime(),
        passed: readReservation(row.ok) !== null,
      };
    }

    type Take = ReturnType<typeof readTake>;

    function countedByWindow(taken: Take[], limit: number) {
      const windows = new Map<number, { asked: number; passed: number }>();

      for (const { window, passed } of taken) {
        const counted = windows.get(window) ?? { asked: 0, passed: 0 };

        windows.set(window, {
          asked: counted.asked + 1,
          passed: counted.passed + Number(passed),
        });
      }

      const counted = [...windows.values()];

      return {
        passed: counted.map((window) => window.passed),
        limited: counted.map((window) => Math.min(window.asked, limit)),
      };
    }

    async function concurrentTakes(
      sessions: number,
      account: string,
      addresses: (i: number) => string,
    ) {
      const clients = await Promise.all(
        Array.from({ length: sessions }, async () => {
          const client = new Client({ connectionString: ADMIN_URL });
          await client.connect();
          await client.query("SET ROLE service_role");

          return client;
        }),
      );

      try {
        return await Promise.all(
          clients.map(async (client, i) =>
            readTake(
              (await client.query(TAKE_IN_ITS_WINDOW, [account, addresses(i)]))
                .rows[0],
            ),
          ),
        );
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
    }

    it("an attempt that is answered gives its reservation back: forty sign-ins from one address across accounts all pass", () =>
      inTx(async () => {
        const address = "198.51.100.70";

        for (let i = 0; i < 40; i += 1) {
          const account = `signed-in-${i}@example.test`;
          await expect(take(account, address), String(i)).resolves.toBe(true);
          await release(account, address, true);
        }

        await expect(hits("address", address)).resolves.toBe(0);
      }));

    it("thirty refused passwords from one address, across thirty accounts, refuse that address for every account, while another address passes", () =>
      inTx(async () => {
        const address = "198.51.100.77";

        for (let i = 0; i < 30; i += 1) {
          await expect(take(`person-${i}@example.test`, address)).resolves.toBe(
            true,
          );
        }

        await expect(take("fresh@example.test", address)).resolves.toBe(false);
        await expect(take("fresh@example.test", "203.0.113.8")).resolves.toBe(
          true,
        );
        await expect(hits("address", address)).resolves.toBe(30);
      }));

    it("ten refused passwords for one account, from several addresses, refuse it from every address, while another account still passes", () =>
      inTx(async () => {
        const account = "target@example.test";

        for (let i = 0; i < 10; i += 1) {
          await expect(take(account, `198.51.100.${i}`)).resolves.toBe(true);
        }

        for (const address of ["198.51.100.1", "203.0.113.9"]) {
          await expect(take(account, address), address).resolves.toBe(false);
        }

        await expect(take("other@example.test", "198.51.100.1")).resolves.toBe(
          true,
        );
        await expect(hits("account", account)).resolves.toBe(10);
      }));

    it("a provider failure gives the reservation back without clearing the account", () =>
      inTx(async () => {
        const account = "flaky@example.test";

        for (let i = 0; i < 9; i += 1) {
          await take(account, `198.51.101.${i}`);
        }

        await expect(take(account, "198.51.101.50")).resolves.toBe(true);
        await release(account, "198.51.101.50", false);
        await expect(hits("account", account)).resolves.toBe(9);
        await expect(hits("address", "198.51.101.50")).resolves.toBe(0);
      }));

    it("a success clears the account's count, and so does a recovery", () =>
      inTx(async () => {
        const account = "recovers@example.test";

        for (let i = 0; i < 9; i += 1) {
          await take(account, `198.51.102.${i}`);
        }

        await expect(take(account, "198.51.102.99")).resolves.toBe(true);
        await release(account, "198.51.102.99", true);
        await expect(hits("account", account)).resolves.toBe(0);

        for (let i = 0; i < 10; i += 1) {
          await take(account, `198.51.103.${i}`);
        }

        await expect(take(account, "198.51.103.99")).resolves.toBe(false);
        await clear(account);
        await expect(take(account, "198.51.103.99")).resolves.toBe(true);
      }));

    it("a limit ends with its window: an account refused in an ended window passes in the current one", () =>
      inTx(async () => {
        const account = "earlier@example.test";
        await db.query(
          "INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits) VALUES ('account', $1, now() - interval '1 hour', 50)",
          [digest(account)],
        );
        await expect(take(account, "198.51.100.3")).resolves.toBe(true);
      }));

    it("two sessions at once at one reservation from the limit: exactly one passes", () =>
      deletingItsKeys(async (keep) => {
        const account = keep(unique("two-at-once"));
        const taken: Take[] = [];

        for (let i = 0; i < 9; i += 1) {
          const single = await concurrentTakes(1, account, () =>
            keep(uniqueAddress()),
          );

          expect(
            single.map((one) => one.passed),
            String(i),
          ).toEqual([true]);
          taken.push(...single);
        }

        taken.push(
          ...(await concurrentTakes(2, account, () => keep(uniqueAddress()))),
        );

        const counted = countedByWindow(taken, 10);
        expect(counted.passed).toEqual(counted.limited);
      }));

    it("twenty sessions at once never pass more than the account's limit, nor the address's", () =>
      deletingItsKeys(async (keep) => {
        const burst = countedByWindow(
          await concurrentTakes(20, keep(unique("burst")), () =>
            keep(uniqueAddress()),
          ),
          10,
        );

        expect(burst.passed).toEqual(burst.limited);
        const address = keep(uniqueAddress());

        const oneAddress = countedByWindow(
          await concurrentTakes(20, keep(unique("burst-a")), () => address),
          10,
        );

        expect(Math.max(...oneAddress.passed)).toBeLessThanOrEqual(10);
        const shared = keep(uniqueAddress());

        const accounts = Array.from({ length: 40 }, (_, i) =>
          keep(unique(`burst-${i}`)),
        );

        const clients = await Promise.all(
          accounts.map(async () => {
            const client = new Client({ connectionString: ADMIN_URL });
            await client.connect();
            await client.query("SET ROLE service_role");

            return client;
          }),
        );

        try {
          const byAddress = countedByWindow(
            await Promise.all(
              clients.map(async (client, i) =>
                readTake(
                  (
                    await client.query(TAKE_IN_ITS_WINDOW, [
                      accounts[i],
                      shared,
                    ])
                  ).rows[0],
                ),
              ),
            ),
            30,
          );

          expect(byAddress.passed).toEqual(byAddress.limited);
        } finally {
          await Promise.all(clients.map((client) => client.end()));
        }
      }));

    async function hitsInWindow(
      kind: string,
      key: string,
      minutesBack: number,
    ) {
      const { rows } = await db.query(
        `SELECT coalesce(sum(hits), 0)::int AS n FROM private.sign_in_windows
          WHERE kind = $1 AND key_digest = $2
            AND window_start = date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00') - make_interval(mins => $3)`,
        [kind, digest(key), minutesBack],
      );

      return readInteger(readRow(rows[0]).n);
    }

    it("a reservation given back after its window ended changes only the window it was taken in (N4 closing round, J3)", () =>
      inTx(async () => {
        const account = "straddles@example.test";
        const address = "198.51.105.1";
        await expect(take(account, address)).resolves.toBe(true);
        await db.query(
          "UPDATE private.sign_in_windows SET window_start = window_start - interval '15 minutes' WHERE key_digest = ANY ($1)",
          [[digest(account), digest(address)]],
        );
        await db.query(
          `INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits)
           VALUES ('account', $1, date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00'), 3),
                  ('address', $2, date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00'), 5)`,
          [digest(account), digest(address)],
        );
        await release(account, address, true, 15);
        await expect(hitsInWindow("account", account, 0)).resolves.toBe(3);
        await expect(hitsInWindow("address", address, 0)).resolves.toBe(5);
        await expect(hitsInWindow("account", account, 15)).resolves.toBe(0);
        await expect(hitsInWindow("address", address, 15)).resolves.toBe(0);
      }));

    async function connected(role?: "service_role") {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();

      if (role) {
        await client.query(`SET ROLE ${role}`);
      }

      return client;
    }

    async function waitsForALock(pid: number) {
      for (let tries = 0; tries < 100; tries += 1) {
        const { rows } = await db.query(
          "SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1",
          [pid],
        );

        if (readRows(rows)[0]?.wait_event_type === "Lock") {
          return;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      }

      throw new Error("the call never waited for the account's row");
    }

    async function addressRowFreeWhileWaitingOnAccount(call: string) {
      const account = unique("lock-order");
      const address = uniqueAddress();
      const holder = await connected();
      const caller = await connected("service_role");
      const prober = await connected();

      try {
        await caller.query("BEGIN");

        const callerWindow = readWindow(
          readRow(
            (
              await caller.query(
                "SELECT date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00') AS w",
              )
            ).rows[0],
          ).w,
        );

        for (const [kind, key] of [
          ["address", address],
          ["account", account],
        ] as const) {
          await db.query(
            "INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits) VALUES ($1, $2, $3, 1)",
            [kind, digest(key), callerWindow],
          );
        }

        await holder.query("BEGIN");
        await holder.query(
          "SELECT 1 FROM private.sign_in_windows WHERE kind = 'account' AND key_digest = $1 FOR UPDATE",
          [digest(account)],
        );

        const pid = readInteger(
          readRow(
            (await caller.query("SELECT pg_backend_pid() AS pid")).rows[0],
          ).pid,
        );

        const called = caller.query(call, [account, address]);
        called.catch(() => undefined);
        await waitsForALock(pid);
        await prober.query("BEGIN");

        const probe = await prober
          .query(
            "SELECT 1 FROM private.sign_in_windows WHERE kind = 'address' AND key_digest = $1 FOR UPDATE NOWAIT",
            [digest(address)],
          )
          .then(() => null)
          .catch(refusalCode);

        await prober.query("ROLLBACK");
        await holder.query("ROLLBACK");
        await called;
        await caller.query("COMMIT");

        return probe;
      } finally {
        await Promise.all([holder, caller, prober].map((c) => c.end()));
        await db.query(
          "DELETE FROM private.sign_in_windows WHERE key_digest = ANY ($1)",
          [[digest(account), digest(address)]],
        );
      }
    }

    it("a release takes the account's row before the address's, as a take does, so the two never hold one row each (N4 closing round, J3)", async () => {
      await expect(
        addressRowFreeWhileWaitingOnAccount(
          "SELECT public.release_sign_in_attempt($1, $2, date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00'), false)",
        ),
      ).resolves.toBeNull();
    });

    it("a take waits for the account's row before it takes the address's (twin)", async () => {
      await expect(
        addressRowFreeWhileWaitingOnAccount(
          "SELECT public.take_sign_in_attempt($1, $2)",
        ),
      ).resolves.toBeNull();
    });

    it("the scheduled trim removes every row of a window that ended a full window ago, whether or not anyone signs in again, and keeps the current window", () =>
      inTx(async () => {
        for (const [kind, key] of [
          ["account", "old-a@example.test"],
          ["address", "198.51.104.1"],
        ] as const) {
          await db.query(
            "INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits) VALUES ($1, $2, now() - interval '35 minutes', 3)",
            [kind, digest(key)],
          );
        }

        const removed = await asService(async () =>
          readInteger(
            readRow(
              (await db.query("SELECT public.trim_sign_in_windows() AS n"))
                .rows[0],
            ).n,
          ),
        );

        expect(removed).toBeGreaterThanOrEqual(2);

        const { rows } = await db.query(
          "SELECT count(*)::int AS n FROM private.sign_in_windows WHERE window_start < now() - interval '30 minutes'",
        );

        expect(readRow(rows[0]).n).toBe(0);
        await take("current@example.test", "198.51.104.2");
        await asService(async () => {
          await db.query("SELECT public.trim_sign_in_windows()");
        });
        await expect(hits("account", "current@example.test")).resolves.toBe(1);
      }));

    it("stores digests only: no account address or client address in any row", () =>
      inTx(async () => {
        const account = "stored@example.test";
        const address = "198.51.100.44";
        await take(account, address);

        const raw = readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM private.sign_in_windows AS w WHERE to_jsonb(w)::text LIKE ANY ($1)",
              [[`%${account}%`, `%${address}%`]],
            )
          ).rows[0],
        ).n;

        expect(raw).toBe(0);
        await expect(hits("account", account)).resolves.toBe(1);
        await expect(hits("address", address)).resolves.toBe(1);
      }));

    it("only service_role may call the functions: the publishable key's roles are refused, and blank keys are refused", () =>
      inTx(async () => {
        const grants = (
          await db.query(
            `SELECT r,
                    has_function_privilege(r, 'public.take_sign_in_attempt(text, text)', 'EXECUTE') AS take,
                    has_function_privilege(r, 'public.release_sign_in_attempt(text, text, timestamptz, boolean)', 'EXECUTE') AS release,
                    has_function_privilege(r, 'public.clear_sign_in_account(text)', 'EXECUTE') AS clear,
                    has_function_privilege(r, 'public.trim_sign_in_windows()', 'EXECUTE') AS trim
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`,
          )
        ).rows;

        expect(grants).toEqual([
          { r: "anon", take: false, release: false, clear: false, trim: false },
          {
            r: "authenticated",
            take: false,
            release: false,
            clear: false,
            trim: false,
          },
          {
            r: "service_role",
            take: true,
            release: true,
            clear: true,
            trim: true,
          },
        ]);

        const table = readRows(
          (
            await db.query(
              `SELECT has_table_privilege(r, 'private.sign_in_windows', 'SELECT') AS can
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r`,
            )
          ).rows,
        ).map((row) => row.can);

        expect(table).toEqual([false, false, false]);

        for (const [roleName, sql, args] of [
          [
            "anon",
            "SELECT public.take_sign_in_attempt($1, $2)",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "authenticated",
            "SELECT public.release_sign_in_attempt($1, $2, now(), true)",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.release_sign_in_attempt($1, $2, NULL, true)",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.take_sign_in_attempt($1, $2)",
            ["  ", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.take_sign_in_attempt($1, $2)",
            ["a@example.test", " "],
          ],
          ["service_role", "SELECT public.clear_sign_in_account($1)", [""]],
        ] as const) {
          await db.query("SAVEPOINT n4_limits");
          await db.query(`SET LOCAL ROLE ${roleName}`);

          const refused = await db
            .query(sql, [...args])
            .then(() => null)
            .catch(refusalCode);

          await db.query("ROLLBACK TO SAVEPOINT n4_limits");
          await db.query("RESET ROLE");
          expect(refused, `${roleName} ${sql}`).not.toBeNull();
        }
      }));

    const reserve = (account: string, address: string) =>
      asService(async () =>
        readReservation(
          readRow(
            (
              await db.query(
                "SELECT public.reserve_sign_in_attempt($1, $2) AS w",
                [account, address],
              )
            ).rows[0],
          ).w,
        ),
      );

    const settle = (
      account: string,
      address: string,
      window: Date | null,
      outcome: "accepted" | "refused" | "provider_failed",
    ) =>
      asService(async () => {
        await db.query("SELECT public.settle_sign_in_attempt($1, $2, $3, $4)", [
          account,
          address,
          window,
          outcome,
        ]);
      });

    async function counts(kind: string, key: string, minutesBack = 0) {
      const { rows } = await db.query(
        `SELECT coalesce(sum(hits), 0)::int AS refused, coalesce(sum(in_flight), 0)::int AS in_flight
           FROM private.sign_in_windows
          WHERE kind = $1 AND key_digest = $2
            AND window_start = ${WINDOW_NOW} - make_interval(mins => $3)`,
        [kind, digest(key), minutesBack],
      );

      return readCounts(rows[0]);
    }

    async function nineGuessesInFlight(account: string, block: string) {
      const guesses: { address: string; window: Date }[] = [];

      for (let i = 0; i < 9; i += 1) {
        const address = `${block}.${i}`;
        const window = await reserve(account, address);
        expect(window, address).not.toBeNull();
        guesses.push({ address, window: readWindow(window) });
      }

      return guesses;
    }

    it("nine guesses in flight, the owner's password is accepted, the nine are refused: a tenth guess passes and an eleventh does not (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "owner-signs-in@example.test";
        const guesses = await nineGuessesInFlight(account, "198.51.106");
        const owner = await reserve(account, "203.0.113.20");
        expect(owner).not.toBeNull();
        await settle(account, "203.0.113.20", owner, "accepted");
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 9,
        });

        for (const guess of guesses) {
          await settle(account, guess.address, guess.window, "refused");
        }

        await expect(counts("account", account)).resolves.toEqual({
          refused: 9,
          in_flight: 0,
        });
        await expect(
          reserve(account, "198.51.106.100"),
        ).resolves.not.toBeNull();
        await expect(reserve(account, "198.51.106.101")).resolves.toBeNull();
      }));

    it("nine guesses in flight, the owner saves a password through recovery, the nine are refused: a tenth guess passes and an eleventh does not (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "owner-recovers@example.test";
        const guesses = await nineGuessesInFlight(account, "198.51.107");
        await clear(account);
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 9,
        });

        for (const guess of guesses) {
          await settle(account, guess.address, guess.window, "refused");
        }

        await expect(
          reserve(account, "198.51.107.100"),
        ).resolves.not.toBeNull();
        await expect(reserve(account, "198.51.107.101")).resolves.toBeNull();
      }));

    it("an accepted password and a recovery clear what was refused before them, not what is still in flight (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "refused-then-owner@example.test";

        for (let i = 0; i < 4; i += 1) {
          const address = `198.51.108.${i}`;
          await settle(
            account,
            address,
            await reserve(account, address),
            "refused",
          );
        }

        const waiting = await reserve(account, "198.51.108.50");
        await expect(counts("account", account)).resolves.toEqual({
          refused: 4,
          in_flight: 1,
        });
        const owner = await reserve(account, "203.0.113.21");
        await settle(account, "203.0.113.21", owner, "accepted");
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 1,
        });
        await settle(account, "198.51.108.50", waiting, "refused");
        await clear(account);
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 0,
        });
      }));

    it("a lone accepted attempt leaves zero, in the account's row and the address's (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "lone@example.test";
        const address = "198.51.109.1";
        const window = await reserve(account, address);
        await settle(account, address, window, "accepted");
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 0,
        });
        await expect(counts("address", address)).resolves.toEqual({
          refused: 0,
          in_flight: 0,
        });
      }));

    it("a refused password keeps counting against the address, and the provider's own failure counts for nothing (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "address-counts@example.test";
        const address = "198.51.109.2";
        await settle(
          account,
          address,
          await reserve(account, address),
          "refused",
        );
        await settle(
          account,
          address,
          await reserve(account, address),
          "provider_failed",
        );
        await expect(counts("address", address)).resolves.toEqual({
          refused: 1,
          in_flight: 0,
        });
        await expect(counts("account", account)).resolves.toEqual({
          refused: 1,
          in_flight: 0,
        });
      }));

    it("a settlement in an ended window changes nothing in the current one (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "settles-late@example.test";
        const address = "198.51.109.3";
        const window = await reserve(account, address);
        await db.query(
          "UPDATE private.sign_in_windows SET window_start = window_start - interval '15 minutes' WHERE key_digest = ANY ($1)",
          [[digest(account), digest(address)]],
        );
        await db.query(
          `INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits, in_flight)
           VALUES ('account', $1, ${WINDOW_NOW}, 3, 2), ('address', $2, ${WINDOW_NOW}, 5, 1)`,
          [digest(account), digest(address)],
        );
        const ended = new Date(readWindow(window).getTime() - 15 * 60 * 1000);
        await settle(account, address, ended, "accepted");
        await expect(counts("account", account)).resolves.toEqual({
          refused: 3,
          in_flight: 2,
        });
        await expect(counts("address", address)).resolves.toEqual({
          refused: 5,
          in_flight: 1,
        });
        await expect(counts("account", account, 15)).resolves.toEqual({
          refused: 0,
          in_flight: 0,
        });
      }));

    it("the older build's calls count as before: its attempts are refused from the start and its clears forget them, while an attempt of this build in flight counts against its take and survives its clears (review of pull request 2875)", () =>
      inTx(async () => {
        const account = "two-builds@example.test";

        for (let i = 0; i < 5; i += 1) {
          await expect(
            reserve(account, `198.51.110.${i}`),
          ).resolves.not.toBeNull();
        }

        for (let i = 5; i < 10; i += 1) {
          await expect(take(account, `198.51.110.${i}`)).resolves.toBe(true);
        }

        await expect(take(account, "198.51.110.10")).resolves.toBe(false);
        await expect(reserve(account, "198.51.110.11")).resolves.toBeNull();
        await expect(counts("account", account)).resolves.toEqual({
          refused: 5,
          in_flight: 5,
        });
        await release(account, "198.51.110.9", true);
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 5,
        });
        await expect(take(account, "198.51.110.12")).resolves.toBe(true);
        await clear(account);
        await expect(counts("account", account)).resolves.toEqual({
          refused: 0,
          in_flight: 5,
        });
      }));

    async function reserveConcurrently(
      calls: number,
      sql: string,
      args: (i: number) => unknown[],
    ) {
      const clients = await Promise.all(
        Array.from({ length: calls }, () => connected("service_role")),
      );

      try {
        return await Promise.all(
          clients.map(async (client, i) => {
            const { rows } = await client.query(sql, args(i));
            const answer = readRows(rows)[0]?.answer;

            return answer === undefined ? undefined : readReservation(answer);
          }),
        );
      } finally {
        await Promise.all(clients.map((client) => client.end()));
      }
    }

    const databaseWindow = async () =>
      readWindow(
        readRow((await db.query(`SELECT ${WINDOW_NOW} AS w`)).rows[0]).w,
      ).getTime();

    async function rowIn(kind: string, key: string, window: Date) {
      const { rows } = await db.query(
        `SELECT coalesce(sum(hits), 0)::int AS refused, coalesce(sum(in_flight), 0)::int AS in_flight
           FROM private.sign_in_windows
          WHERE kind = $1 AND key_digest = $2 AND window_start = $3`,
        [kind, digest(key), window],
      );

      return readCounts(rows[0]);
    }

    async function burstsAroundTheOwnersSuccess() {
      const account = unique("bursts");
      const asked: string[] = [];

      const burst = async (label: string) => {
        const addresses = Array.from(
          { length: 20 },
          (_, i) => `${label}-${i}-${uniqueAddress()}`,
        );

        asked.push(...addresses);

        const windows = await reserveConcurrently(
          20,
          "SELECT public.reserve_sign_in_attempt($1, $2) AS answer",
          (i) => [account, addresses[i]],
        );

        return addresses.map((address, i) => ({
          address,
          window: windows[i] ?? null,
        }));
      };

      const startedIn = await databaseWindow();

      try {
        const [first, second] = await Promise.all([burst("a"), burst("b")]);

        const admitted = [...first, ...second].filter(
          (taken): taken is { address: string; window: Date } =>
            taken.window !== null,
        );

        const [settled, ...stillInFlight] = admitted;
        expect(settled, "the first two bursts admitted nothing").toBeDefined();
        assert.isDefined(settled);
        const owner = await connected("service_role");

        const concurrent = Promise.all([
          burst("c"),
          owner.query(
            "SELECT public.settle_sign_in_attempt($1, $2, $3, 'accepted')",
            [account, settled.address, settled.window],
          ),
          owner.query("SELECT public.clear_sign_in_account($1)", [account]),
        ]);

        let third;

        try {
          [third] = await concurrent;
        } finally {
          await owner.end();
        }

        const observed = {
          admitted: admitted.length,
          thirdAdmitted: third.filter((taken) => taken.window !== null).length,
          accountInFlight: (await rowIn("account", account, settled.window))
            .in_flight,
          settledAddress: await rowIn(
            "address",
            settled.address,
            settled.window,
          ),
          othersStillInFlight: readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM private.sign_in_windows WHERE kind = 'address' AND key_digest = ANY ($1) AND window_start = $2 AND in_flight = 1",
                  [
                    stillInFlight.map((taken) => digest(taken.address)),
                    settled.window,
                  ],
                )
              ).rows[0],
            ).n,
          ),
        };

        return {
          ...observed,
          oneWindow: startedIn === (await databaseWindow()),
        };
      } finally {
        await db.query(
          "DELETE FROM private.sign_in_windows WHERE key_digest = ANY ($1)",
          [[account, ...asked].map(digest)],
        );
      }
    }

    it("two bursts at once, then the owner's success and a recovery during a third burst, never put more than the account's limit with the provider (review of pull request 2875)", async () => {
      let run = await burstsAroundTheOwnersSuccess();

      for (let again = 0; !run.oneWindow && again < 2; again += 1) {
        run = await burstsAroundTheOwnersSuccess();
      }

      expect(run.oneWindow, "three runs each crossed a window's end").toBe(
        true,
      );
      expect(run.admitted).toBe(10);
      expect(run.thirdAdmitted).toBeLessThanOrEqual(1);
      expect(run.accountInFlight).toBeLessThanOrEqual(10);
      expect(run.settledAddress).toEqual({ refused: 0, in_flight: 0 });
      expect(run.othersStillInFlight).toBe(9);
    });

    it("a settlement takes the account's row before the address's, as a reservation does (review of pull request 2875)", async () => {
      await expect(
        addressRowFreeWhileWaitingOnAccount(
          `SELECT public.settle_sign_in_attempt($1, $2, ${WINDOW_NOW}, 'refused')`,
        ),
      ).resolves.toBeNull();
      await expect(
        addressRowFreeWhileWaitingOnAccount(
          "SELECT public.reserve_sign_in_attempt($1, $2)",
        ),
      ).resolves.toBeNull();
    });

    it("only service_role may reserve and settle; no API role may run the reservation's shared body; blank keys, no window and an unknown outcome are refused (review of pull request 2875)", () =>
      inTx(async () => {
        const grants = (
          await db.query(
            `SELECT r,
                    has_function_privilege(r, 'public.reserve_sign_in_attempt(text, text)', 'EXECUTE') AS reserve,
                    has_function_privilege(r, 'public.settle_sign_in_attempt(text, text, timestamptz, text)', 'EXECUTE') AS settle,
                    has_function_privilege(r, 'private.sign_in_reserve(text, text, boolean)', 'EXECUTE') AS body
               FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r ORDER BY r`,
          )
        ).rows;

        expect(grants).toEqual([
          { r: "anon", reserve: false, settle: false, body: false },
          { r: "authenticated", reserve: false, settle: false, body: false },
          { r: "service_role", reserve: true, settle: true, body: false },
        ]);

        for (const [roleName, sql, args] of [
          [
            "anon",
            "SELECT public.reserve_sign_in_attempt($1, $2)",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "authenticated",
            "SELECT public.settle_sign_in_attempt($1, $2, now(), 'accepted')",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.settle_sign_in_attempt($1, $2, NULL, 'accepted')",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.settle_sign_in_attempt($1, $2, now(), 'cleared')",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.settle_sign_in_attempt($1, $2, now(), NULL)",
            ["a@example.test", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.reserve_sign_in_attempt($1, $2)",
            ["  ", "198.51.100.5"],
          ],
          [
            "service_role",
            "SELECT public.settle_sign_in_attempt($1, $2, now(), 'refused')",
            ["a@example.test", " "],
          ],
        ] as const) {
          await db.query("SAVEPOINT n4_settle");
          await db.query(`SET LOCAL ROLE ${roleName}`);

          const refused = await db
            .query(sql, [...args])
            .then(() => null)
            .catch(refusalCode);

          await db.query("ROLLBACK TO SAVEPOINT n4_settle");
          await db.query("RESET ROLE");
          expect(refused, `${roleName} ${sql}`).not.toBeNull();
        }
      }));
  },
);
