import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  readBoolean,
  readInteger,
  readRow,
  readText,
} from "../issue-2681/postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const WINDOW_NOW =
  "date_bin('15 minutes', now(), TIMESTAMPTZ '2000-01-01 00:00:00+00')";

const CLOCK = "pg_catalog.now()";
const BEGAN_EARLIER = "core_test.began_earlier";
const RESERVE = "private.sign_in_reserve(text,text,boolean)";
const ISSUE = "private.count_link_issuance(text,text,integer)";

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const unique = (label: string) =>
  `${label}-${randomUUID().slice(0, 8)}@example.test`;

const firstPass = (limit: number, asked: number) =>
  Array.from({ length: asked }, (_, i) => i < limit);

describe.skipIf(!ADMIN_URL)(
  "AL-2671 N4: a call that began before its fifteen-minute window ended still counts in that window after a later call or the trim has cleaned up (real stack)",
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

    async function began(earlier: "0" | "15 minutes" | "30 minutes") {
      await db.query("SELECT set_config($1, $2, true)", [
        BEGAN_EARLIER,
        earlier,
      ]);
    }

    async function withAClockThisTransactionSetsBack(signature: string) {
      const { rows } = await db.query(
        "SELECT pg_get_functiondef($1::regprocedure) AS text",
        [signature],
      );

      const text = readText(readRow(rows[0]).text);
      expect(text.split(CLOCK), signature).toHaveLength(2);
      await began("0");
      await db.query(
        text.replace(
          CLOCK,
          `(${CLOCK} - pg_catalog.current_setting('${BEGAN_EARLIER}')::interval)`,
        ),
      );
    }

    async function asService<T>(work: () => Promise<T>): Promise<T> {
      await db.query("SET LOCAL ROLE service_role");

      try {
        return await work();
      } finally {
        await db.query("RESET ROLE");
      }
    }

    const signIn = (call: string, account: string, address: string) =>
      asService(
        async () =>
          readRow(
            (
              await db.query(`SELECT public.${call}($1, $2) AS answer`, [
                account,
                address,
              ])
            ).rows[0],
          ).answer !== null,
      );

    const issue = (account: string, address: string) =>
      asService(async () =>
        readBoolean(
          readRow(
            (
              await db.query(
                "SELECT public.take_link_issuance($1, $2) AS answer",
                [account, address],
              )
            ).rows[0],
          ).answer,
        ),
      );

    async function signInsCounted(account: string, minutesBack: number) {
      const { rows } = await db.query(
        `SELECT coalesce(sum(hits + in_flight), 0)::int AS n
           FROM private.sign_in_windows
          WHERE kind = 'account' AND key_digest = $1
            AND window_start = ${WINDOW_NOW} - make_interval(mins => $2)`,
        [digest(account), minutesBack],
      );

      return readInteger(readRow(rows[0]).n);
    }

    it.each(["reserve_sign_in_attempt", "take_sign_in_attempt"])(
      "%s: after ten of twelve attempts passed in a window and another account's later attempt cleaned up, an attempt that began in that window is refused",
      (call) =>
        inTx(async () => {
          await withAClockThisTransactionSetsBack(RESERVE);
          const account = unique("began-earlier");
          const older = unique("began-older");
          const answers: boolean[] = [];
          await began("30 minutes");
          await expect(signIn(call, older, "198.51.111.102")).resolves.toBe(
            true,
          );
          await began("15 minutes");

          for (let i = 0; i < 12; i += 1) {
            answers.push(await signIn(call, account, `198.51.111.${i}`));
          }

          expect(answers).toEqual(firstPass(10, 12));
          await began("0");
          await expect(
            signIn(call, unique("later"), "198.51.111.100"),
          ).resolves.toBe(true);
          await began("15 minutes");
          await expect(signIn(call, account, "198.51.111.101")).resolves.toBe(
            false,
          );
          await expect(signInsCounted(account, 15)).resolves.toBe(10);
          await expect(signInsCounted(account, 0)).resolves.toBe(0);
          await expect(signInsCounted(older, 30)).resolves.toBe(0);
        }),
    );

    it("the scheduled trim keeps the window that has just ended, so an attempt that began in it is refused past the account's limit, and removes the window before it", () =>
      inTx(async () => {
        await withAClockThisTransactionSetsBack(RESERVE);
        const account = unique("trim-earlier");
        const older = unique("trim-older");
        await db.query(
          `INSERT INTO private.sign_in_windows (kind, key_digest, window_start, hits)
           VALUES ('account', $1, ${WINDOW_NOW} - interval '30 minutes', 10)`,
          [digest(older)],
        );
        await began("15 minutes");

        for (let i = 0; i < 10; i += 1) {
          await expect(
            signIn("reserve_sign_in_attempt", account, `198.51.112.${i}`),
            String(i),
          ).resolves.toBe(true);
        }

        await began("0");
        await asService(() => db.query("SELECT public.trim_sign_in_windows()"));
        await began("15 minutes");
        await expect(
          signIn("reserve_sign_in_attempt", account, "198.51.112.100"),
        ).resolves.toBe(false);
        await expect(signInsCounted(account, 15)).resolves.toBe(10);
        await expect(signInsCounted(older, 30)).resolves.toBe(0);
      }));

    it("after three of four link issuances passed in a window and another account's later issuance cleaned up, an issuance that began in that window is refused", () =>
      inTx(async () => {
        await withAClockThisTransactionSetsBack(ISSUE);
        const account = unique("issued-earlier");
        const older = unique("issued-older");
        const answers: boolean[] = [];
        await began("30 minutes");
        await expect(issue(older, "198.51.113.102")).resolves.toBe(true);
        await began("15 minutes");

        for (let i = 0; i < 4; i += 1) {
          answers.push(await issue(account, `198.51.113.${i}`));
        }

        expect(answers).toEqual(firstPass(3, 4));
        await began("0");
        await expect(
          issue(unique("issued-later"), "198.51.113.100"),
        ).resolves.toBe(true);
        await began("15 minutes");
        await expect(issue(account, "198.51.113.101")).resolves.toBe(false);
        await expect(
          db.query(
            "SELECT FROM private.link_issuance_windows WHERE key_digest = $1",
            [digest(older)],
          ),
        ).resolves.toHaveProperty("rowCount", 0);
      }));
  },
);
