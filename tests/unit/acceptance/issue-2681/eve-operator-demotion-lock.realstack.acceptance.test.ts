import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asHumanInTx,
  eveOrg,
  humanContext,
  verifiedOperator,
} from "./eve-human-commands-harness";
import type { Caller, HumanContext } from "./eve-human-commands-harness";
import { backendPid, waitsOrSettles } from "../issue-2678/harness";
import { readRow, readRows, readText } from "./postgres-result";

type Outcome = { ok: boolean; code?: string; message?: string };

type Fixture = { tenant: string; who: Caller; ctx: HumanContext };

const SET_EMAIL =
  "SELECT public.set_eve_notification_channel('email', true, NULL, NULL, NULL, $1::uuid) AS r";

const NOT_AN_ADMINISTRATOR =
  "eve: an Eve command needs the operator's administrator row in this organization";

async function settle(call: Promise<unknown>): Promise<Outcome> {
  try {
    await call;

    return { ok: true };
  } catch (error) {
    const e = readRow(error);

    return {
      ok: false,
      code: e.code === undefined ? undefined : readText(e.code),
      message: e.message === undefined ? undefined : readText(e.message),
    };
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2910 carry item 12: an Eve command holds its operator's administrator row from its opening to its end (real stack, separate sessions, committed fixtures removed afterwards)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sessions: Client[] = [];
    const fixtures: Fixture[] = [];

    beforeAll(() => db.connect());

    afterAll(async () => {
      for (const client of sessions) {
        await client.end().catch(() => undefined);
      }

      for (const { tenant, who } of fixtures) {
        await db.query("BEGIN");

        try {
          await db.query(
            "DELETE FROM public.eve_notification_channel_configs WHERE tenant_id = $1",
            [tenant],
          );
          await db.query("DELETE FROM authz.memberships WHERE tenant_id = $1", [
            tenant,
          ]);
          await db.query(
            "DELETE FROM authz.platform_operators WHERE user_id = $1",
            [who.user],
          );
          await db.query("DELETE FROM auth.sessions WHERE user_id = $1", [
            who.user,
          ]);
          await db.query("DELETE FROM public.profiles WHERE id = $1", [
            who.user,
          ]);
          await db.query("DELETE FROM auth.users WHERE id = $1", [who.user]);
          await db.query("DELETE FROM public.tenants WHERE id = $1", [tenant]);
          await db.query("COMMIT");
        } catch (error) {
          await db.query("ROLLBACK");
          throw error;
        }
      }

      await db.end();
    });

    async function session() {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();
      sessions.push(client);

      return { client, pid: await backendPid(client) };
    }

    async function committedOperator(): Promise<Fixture> {
      await db.query("BEGIN");

      try {
        const tenant = await eveOrg(db, "demotion lock");
        const who = await verifiedOperator(db, tenant);
        const ctx = await humanContext(db, who);
        await db.query(
          `INSERT INTO public.eve_notification_channel_configs
             (tenant_id, channel, minimum_severity, destination_key, dedupe_window_seconds, max_attempts, retry_base_seconds, policy_version)
           VALUES ($1, 'email', 'medium', 'platform-owners', 21600, 3, 60, 1)`,
          [tenant],
        );
        await db.query("COMMIT");
        const fixture = { tenant, who, ctx };
        fixtures.push(fixture);

        return fixture;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    const demote = (client: Client, who: Caller) =>
      client.query(
        "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
        [who.assignment],
      );

    const emailEnabled = async (tenant: string) =>
      readRows(
        (
          await db.query(
            "SELECT enabled FROM public.eve_notification_channel_configs WHERE tenant_id = $1 AND channel = 'email'",
            [tenant],
          )
        ).rows,
      );

    it("refuses a command whose operator's demotion commits while the command opens, and the command writes nothing", async () => {
      const { tenant, who, ctx } = await committedOperator();
      const a = await session();
      const b = await session();

      await b.client.query("BEGIN");
      await demote(b.client, who);

      await a.client.query("BEGIN");
      await a.client.query("SET LOCAL lock_timeout = '15s'");

      const command = settle(
        asHumanInTx(a.client, ctx, SET_EMAIL, [randomUUID()]),
      );

      const seen = await waitsOrSettles(db, command, a.pid, b.pid);
      await b.client.query("COMMIT");
      const outcome = await command;
      await a.client.query("ROLLBACK");

      expect(seen).toBe("waiting");
      expect(outcome).toEqual({
        ok: false,
        code: "42501",
        message: NOT_AN_ADMINISTRATOR,
      });
      await expect(emailEnabled(tenant)).resolves.toEqual([{ enabled: false }]);
    }, 30_000);

    it("keeps a demotion from committing between a command's opening and its write: the demotion waits for the command to end, and the next command is refused", async () => {
      const { tenant, who, ctx } = await committedOperator();
      const a = await session();
      const b = await session();
      const c = await session();

      await c.client.query("BEGIN");
      await c.client.query(
        "SELECT 1 FROM public.eve_notification_channel_configs WHERE tenant_id = $1 AND channel = 'email' FOR UPDATE",
        [tenant],
      );

      await a.client.query("BEGIN");
      await a.client.query("SET LOCAL lock_timeout = '15s'");

      const command = settle(
        asHumanInTx(a.client, ctx, SET_EMAIL, [randomUUID()]),
      );

      const heldAtWrite = await waitsOrSettles(db, command, a.pid, c.pid);

      await b.client.query("BEGIN");
      await b.client.query("SET LOCAL lock_timeout = '1s'");
      const demotion = await settle(demote(b.client, who));
      await b.client.query(demotion.ok ? "COMMIT" : "ROLLBACK");

      await c.client.query("ROLLBACK");
      const outcome = await command;
      await a.client.query("ROLLBACK");

      expect(heldAtWrite).toBe("waiting");
      expect(demotion).toMatchObject({ ok: false, code: "55P03" });
      expect(outcome).toEqual({ ok: true });

      await b.client.query("BEGIN");
      await demote(b.client, who);
      await b.client.query("COMMIT");
      await a.client.query("BEGIN");

      const next = await settle(
        asHumanInTx(a.client, ctx, SET_EMAIL, [randomUUID()]),
      );

      await a.client.query("ROLLBACK");
      expect(next).toEqual({
        ok: false,
        code: "42501",
        message: NOT_AN_ADMINISTRATOR,
      });
      await expect(emailEnabled(tenant)).resolves.toEqual([{ enabled: false }]);
    }, 30_000);
  },
);
