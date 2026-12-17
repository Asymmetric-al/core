import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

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

function isText(value: unknown): value is string {
  return typeof value === "string";
}

type Outcome = { ok: boolean; code?: string; message?: string };

type Fixture = { tenant: string; who: Caller; ctx: HumanContext };

const SET_EMAIL =
  "SELECT public.set_eve_notification_channel('email', true, NULL, NULL, NULL, $1::uuid) AS r";

const SET_FORCE_APPROVAL =
  "SELECT public.set_eve_kill_switch_for_operator($1::uuid, 'force_approval', $2::boolean, $3::bigint, $4::uuid, 'AL-2910 operator removal lock') AS r";

const NOT_AN_OPERATOR = "platform: the caller is not a platform operator";

function refusal(error: unknown): Outcome {
  if (!(error instanceof Error)) {
    return { ok: false, message: String(error) };
  }

  const code = "code" in error && isText(error.code) ? error.code : undefined;

  return { ok: false, code, message: error.message };
}

async function settle(call: Promise<unknown>): Promise<Outcome> {
  try {
    await call;

    return { ok: true };
  } catch (error) {
    return refusal(error);
  }
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2910 lane A2b fix round, items 2 and 3: an Eve write holds its operator's row on the operator list from its operator check to its end, and waits for a row only as long as its own bound (real stack, separate sessions, committed fixtures removed afterwards)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sessions: Client[] = [];
    const pending: Promise<unknown>[] = [];
    const fixtures: Fixture[] = [];

    beforeAll(() => db.connect());

    afterEach(async () => {
      await Promise.all(
        sessions.splice(0).map((client) => client.end().catch(() => undefined)),
      );
      await Promise.allSettled(pending.splice(0));
    });

    async function removeFixture({ tenant, who }: Fixture) {
      await db.query("BEGIN");

      try {
        await db.query(
          "DELETE FROM public.eve_audit_events WHERE tenant_id = $1",
          [tenant],
        );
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
        await db.query("DELETE FROM public.profiles WHERE id = $1", [who.user]);
        await db.query("DELETE FROM auth.users WHERE id = $1", [who.user]);
        await db.query("DELETE FROM public.tenants WHERE id = $1", [tenant]);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    afterAll(async () => {
      const failures: unknown[] = [];

      try {
        for (const fixture of fixtures) {
          try {
            await removeFixture(fixture);
          } catch (error) {
            failures.push(error);
          }
        }
      } finally {
        await db.end();
      }

      if (failures.length > 0) {
        throw new AggregateError(
          failures,
          "a committed fixture was not removed",
        );
      }
    });

    async function session() {
      const client = new Client({ connectionString: ADMIN_URL });
      await client.connect();
      sessions.push(client);

      return { client, pid: await backendPid(client) };
    }

    function inFlight<T>(call: Promise<T>): Promise<T> {
      pending.push(call.catch(() => undefined));

      return call;
    }

    async function committedOperator(label: string): Promise<Fixture> {
      await db.query("BEGIN");

      try {
        const tenant = await eveOrg(db, label);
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

    async function remove(client: Client, who: Caller) {
      await client.query("SET LOCAL lock_timeout = '30s'");
      await client.query(
        "LOCK TABLE authz.platform_operators IN SHARE ROW EXCLUSIVE MODE",
      );
      await client.query(
        "DELETE FROM authz.platform_operators WHERE user_id = $1",
        [who.user],
      );
    }

    async function committedAttempt(
      client: Client,
      ctx: HumanContext,
      sql: string,
      params: unknown[],
    ): Promise<Outcome> {
      await client.query("BEGIN");
      const outcome = await settle(asHumanInTx(client, ctx, sql, params));
      await client.query(outcome.ok ? "COMMIT" : "ROLLBACK");

      return outcome;
    }

    const emailEnabled = async (tenant: string) =>
      (
        await db.query<{ enabled: boolean }>(
          "SELECT enabled FROM public.eve_notification_channel_configs WHERE tenant_id = $1 AND channel = 'email'",
          [tenant],
        )
      ).rows;

    async function governance() {
      const { rows } = await db.query<{
        version: string;
        force_approval: boolean;
      }>(
        "SELECT state_version::text AS version, (kill_switch_state ->> 'force_approval')::boolean AS force_approval FROM public.eve_governance_state WHERE id = 'global'",
      );

      const [row] = rows;

      if (row === undefined) {
        throw new Error("the global Eve governance row is missing");
      }

      return row;
    }

    async function auditRows(audit: string) {
      const { rows } = await db.query<{ n: string }>(
        "SELECT count(*) AS n FROM public.eve_audit_events WHERE id = $1",
        [audit],
      );

      const [row] = rows;

      if (row === undefined) {
        throw new Error("count(*) returned no row");
      }

      return Number(row.n);
    }

    describe("the tenant Eve opening (tenant_guard.begin_eve_operator_command, through set_eve_notification_channel)", () => {
      it("makes a removal wait for a command in flight; a command that starts after the removal commits is refused and writes nothing", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "removal lock tenant in flight",
        );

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

        const command = inFlight(
          settle(asHumanInTx(a.client, ctx, SET_EMAIL, [randomUUID()])),
        );

        const heldAtWrite = await waitsOrSettles(db, command, a.pid, c.pid);

        await b.client.query("BEGIN");
        const removal = inFlight(settle(remove(b.client, who)));
        const removalSeen = await waitsOrSettles(db, removal, b.pid, a.pid);

        await c.client.query("ROLLBACK");
        const outcome = await command;
        await a.client.query("ROLLBACK");
        const removed = await removal;
        await b.client.query(removed.ok ? "COMMIT" : "ROLLBACK");

        expect(heldAtWrite).toBe("waiting");
        expect(removalSeen).toBe("waiting");
        expect(outcome).toEqual({ ok: true });
        expect(removed).toEqual({ ok: true });

        const next = await committedAttempt(a.client, ctx, SET_EMAIL, [
          randomUUID(),
        ]);

        expect(next).toEqual({
          ok: false,
          code: "42501",
          message: NOT_AN_OPERATOR,
        });
        await expect(emailEnabled(tenant)).resolves.toEqual([
          { enabled: false },
        ]);
      }, 30_000);

      it("makes a command that opens while a removal is in flight wait for it, then refuses it, and it writes nothing", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "removal lock tenant opening",
        );

        const a = await session();
        const b = await session();

        await b.client.query("BEGIN");
        await remove(b.client, who);

        const command = inFlight(
          committedAttempt(a.client, ctx, SET_EMAIL, [randomUUID()]),
        );

        const seen = await waitsOrSettles(db, command, a.pid, b.pid);
        await b.client.query("COMMIT");
        const outcome = await command;

        expect(seen).toBe("waiting");
        expect(outcome).toEqual({
          ok: false,
          code: "42501",
          message: NOT_AN_OPERATOR,
        });
        await expect(emailEnabled(tenant)).resolves.toEqual([
          { enabled: false },
        ]);
      }, 30_000);
    });

    describe("a platform Eve command (platform.set_eve_kill_switch, through set_eve_kill_switch_for_operator)", () => {
      it("makes a removal wait for a command in flight; a command that starts after the removal commits is refused and writes nothing", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "removal lock platform in flight",
        );

        const before = await governance();
        const a = await session();
        const b = await session();
        const c = await session();

        await c.client.query("BEGIN");
        await c.client.query(
          "SELECT 1 FROM public.eve_governance_state WHERE id = 'global' FOR UPDATE",
        );

        await a.client.query("BEGIN");
        await a.client.query("SET LOCAL lock_timeout = '15s'");

        const command = inFlight(
          settle(
            asHumanInTx(a.client, ctx, SET_FORCE_APPROVAL, [
              tenant,
              before.force_approval,
              before.version,
              randomUUID(),
            ]),
          ),
        );

        const heldAtWrite = await waitsOrSettles(db, command, a.pid, c.pid);

        await b.client.query("BEGIN");
        const removal = inFlight(settle(remove(b.client, who)));
        const removalSeen = await waitsOrSettles(db, removal, b.pid, a.pid);

        await c.client.query("ROLLBACK");
        const outcome = await command;
        await a.client.query("ROLLBACK");
        const removed = await removal;
        await b.client.query(removed.ok ? "COMMIT" : "ROLLBACK");

        expect(heldAtWrite).toBe("waiting");
        expect(removalSeen).toBe("waiting");
        expect(outcome).toEqual({ ok: true });
        expect(removed).toEqual({ ok: true });

        const audit = randomUUID();

        const next = await committedAttempt(a.client, ctx, SET_FORCE_APPROVAL, [
          tenant,
          before.force_approval,
          before.version,
          audit,
        ]);

        expect(next).toEqual({
          ok: false,
          code: "42501",
          message: NOT_AN_OPERATOR,
        });
        await expect(governance()).resolves.toEqual(before);
        await expect(auditRows(audit)).resolves.toBe(0);
      }, 30_000);

      it("makes a command that starts while a removal is in flight wait for it, then refuses it, and it writes nothing", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "removal lock platform opening",
        );

        const before = await governance();
        const a = await session();
        const b = await session();

        await b.client.query("BEGIN");
        await remove(b.client, who);

        const audit = randomUUID();

        const command = inFlight(
          committedAttempt(a.client, ctx, SET_FORCE_APPROVAL, [
            tenant,
            before.force_approval,
            before.version,
            audit,
          ]),
        );

        const seen = await waitsOrSettles(db, command, a.pid, b.pid);
        await b.client.query("COMMIT");
        const outcome = await command;

        expect(seen).toBe("waiting");
        expect(outcome).toEqual({
          ok: false,
          code: "42501",
          message: NOT_AN_OPERATOR,
        });
        await expect(governance()).resolves.toEqual(before);
        await expect(auditRows(audit)).resolves.toBe(0);
      }, 30_000);
    });

    describe("item 3: a command behind a demotion or a removal that does not commit ends within the opening's own bound, whatever its session allows, refused and with nothing written", () => {
      const GUARD_MS = 12_000;

      async function behindUncommitted<T>(
        hold: (client: Client) => Promise<T>,
        attempt: (client: Client) => Promise<Outcome>,
      ) {
        const a = await session();
        const b = await session();
        await a.client.query("SET lock_timeout = 0");
        await a.client.query("SET statement_timeout = 0");
        await b.client.query("BEGIN");
        await hold(b.client);
        const command = inFlight(attempt(a.client));
        let guard: ReturnType<typeof setTimeout> | undefined;

        const first = await Promise.race([
          command,
          new Promise<null>((resolve) => {
            guard = setTimeout(() => resolve(null), GUARD_MS);
          }),
        ]);

        clearTimeout(guard);

        if (first === null) {
          await db.query("SELECT pg_cancel_backend($1)", [a.pid]);
        }

        const outcome = await command;
        await b.client.query("ROLLBACK");

        return { endedBeforeTheHolder: first !== null, outcome };
      }

      async function rolledBackAttempt(
        client: Client,
        ctx: HumanContext,
        sql: string,
        params: unknown[],
      ): Promise<Outcome> {
        await client.query("BEGIN");

        try {
          return await settle(asHumanInTx(client, ctx, sql, params));
        } finally {
          await client.query("ROLLBACK");
        }
      }

      it("bounds the opening and the operator-row helper each by its own lock_timeout=5s in pg_proc.proconfig", async () => {
        const { rows } = await db.query<{
          fn: string;
          config: string[] | null;
        }>(
          `SELECT p.oid::regprocedure::text AS fn, p.proconfig AS config
             FROM pg_proc AS p
            WHERE p.oid IN (
              'tenant_guard.begin_eve_operator_command(uuid)'::regprocedure,
              'private.lock_platform_operator_row(uuid)'::regprocedure)
            ORDER BY 1`,
        );

        expect(
          rows.map(({ fn, config }) => ({
            fn,
            lockTimeout: (config ?? []).filter((entry) =>
              entry.startsWith("lock_timeout="),
            ),
          })),
        ).toEqual([
          {
            fn: "private.lock_platform_operator_row(uuid)",
            lockTimeout: ["lock_timeout=5s"],
          },
          {
            fn: "tenant_guard.begin_eve_operator_command(uuid)",
            lockTimeout: ["lock_timeout=5s"],
          },
        ]);
      });

      it("refuses a tenant Eve command behind its operator's uncommitted demotion", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "lock bound demotion",
        );

        const seen = await behindUncommitted(
          (client) =>
            client.query(
              "UPDATE authz.memberships SET is_tenant_admin = false WHERE id = $1",
              [who.assignment],
            ),
          (client) => rolledBackAttempt(client, ctx, SET_EMAIL, [randomUUID()]),
        );

        expect(seen).toMatchObject({
          endedBeforeTheHolder: true,
          outcome: { ok: false, code: "55P03" },
        });
        await expect(emailEnabled(tenant)).resolves.toEqual([
          { enabled: false },
        ]);
      }, 30_000);

      it("refuses a tenant Eve command behind its operator's uncommitted removal", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "lock bound removal tenant",
        );

        const seen = await behindUncommitted(
          (client) => remove(client, who),
          (client) => rolledBackAttempt(client, ctx, SET_EMAIL, [randomUUID()]),
        );

        expect(seen).toMatchObject({
          endedBeforeTheHolder: true,
          outcome: { ok: false, code: "55P03" },
        });
        await expect(emailEnabled(tenant)).resolves.toEqual([
          { enabled: false },
        ]);
      }, 30_000);

      it("refuses a platform Eve command behind its operator's uncommitted removal", async () => {
        const { tenant, who, ctx } = await committedOperator(
          "lock bound removal platform",
        );

        const before = await governance();
        const audit = randomUUID();

        const seen = await behindUncommitted(
          (client) => remove(client, who),
          (client) =>
            rolledBackAttempt(client, ctx, SET_FORCE_APPROVAL, [
              tenant,
              before.force_approval,
              before.version,
              audit,
            ]),
        );

        expect(seen).toMatchObject({
          endedBeforeTheHolder: true,
          outcome: { ok: false, code: "55P03" },
        });
        await expect(governance()).resolves.toEqual(before);
        await expect(auditRows(audit)).resolves.toBe(0);
      }, 30_000);
    });
  },
);
