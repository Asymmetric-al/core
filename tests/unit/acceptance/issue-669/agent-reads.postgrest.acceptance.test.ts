import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import {
  gapsAnswerOf,
  gapsResultOf,
  reportAnswerOf,
  reportResultOf,
} from "../../../../packages/api/src/admin/accounting/reports-results";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readRow, readRows, readText } from "../issue-2681/postgres-result";
import { LAST_MONTH } from "../issue-3702/accounting-reports-book";
import { CHANGE_ROLE } from "./agent-queue-commands";
import {
  agentWithBooks,
  annasGaps,
  annasReport,
  inOrder,
} from "./agent-reads-harness";
import type { AgentWithBooks } from "./agent-reads-harness";
import { requireLocalStack } from "./local-stack";

const url = process.env.WP3_TENANT_IT_URL;

const database = process.env.WP3_TENANT_IT_DATABASE_URL;

const service = process.env.WP3_TENANT_IT_SERVICE_KEY;

const required = process.env.GITHUB_JOB === "local-supabase";

const INNER =
  "private.accounting_report(tenant_guard.command_context,uuid,date,date)";

test.runIf(required)(
  "the local-supabase job names the stack of this suite (fails, never skips)",
  () => expect([url, database, service].every(Boolean)).toBe(true),
);

describe.skipIf(![url, database, service].every(Boolean))(
  "AL-2898: an agent's reads through the server's module and PostgREST",
  () => {
    const db = new Client({ connectionString: database });

    let world: AgentWithBooks;

    let server: typeof import("../../../../packages/api/src/agents/database");

    beforeAll(async () => {
      requireLocalStack(url, db);
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", service);
      server = await import("../../../../packages/api/src/agents/database");
      await db.connect();
      await db.query("BEGIN");
      world = await agentWithBooks(db, `a-${randomUUID()}.example`);
      await db.query("COMMIT");
    }, 60_000);

    afterAll(async () => {
      vi.unstubAllEnvs();
      await db.query("ROLLBACK");

      const { rows } = await db.query(
        "SELECT DISTINCT user_id FROM authz.memberships WHERE tenant_id = $1",
        [world.tenant],
      );

      await removeTenantsAndLogins(db, {
        tenants: [world.tenant],
        users: readRows(rows).map(({ user_id }) => readText(user_id)),
      });
      await db.end();
    }, 60_000);

    const request = (
      token = world.connected.secret,
      address = world.website.host,
    ) => ({ token, address });

    const annas = async <Answer>(read: () => Promise<Answer>) => {
      await db.query("BEGIN");
      const answer = await read();
      await db.query("ROLLBACK");

      return z.json().parse(answer);
    };

    const reportIn = (said: unknown) =>
      inOrder(readRow(readRow(said).answer).report);

    const withoutNames = (said: unknown) =>
      z
        .json()
        .parse(
          JSON.parse(JSON.stringify(said), (field, value: unknown) =>
            field === "name" ? undefined : value,
          ),
        );

    it("answers the agent what Anna's page shows her, without the names people type", async () => {
      const report = await annas(() => annasReport(db, world, [null, null]));
      const gaps = await annas(() => annasGaps(db, world, LAST_MONTH));

      const expected = reportAnswerOf(
        reportResultOf({ data: report, error: null }),
      );

      const answer = await server.readReportForAgent(request(), {});

      for (const { outcome, ...said } of [answer, expected]) {
        expect(outcome).toBe("answered");
        expect(said).toMatchObject({
          answer: { state: "found", report: { legalEntityId: world.north } },
        });
      }

      expect(JSON.stringify(expected)).toContain('"name":"Bank account"');
      expect(JSON.stringify(answer)).not.toContain('"name"');
      expect(reportIn(answer)).toEqual(reportIn(withoutNames(expected)));
      await expect(
        server.readReportGapsForAgent(request(), { lastMonth: LAST_MONTH }),
      ).resolves.toEqual(
        gapsAnswerOf(gapsResultOf({ data: gaps, error: null })),
      );
    });

    it("answers credential for another token, for another address, and for no more", async () => {
      const credential = { outcome: "credential" };

      await expect(
        server.readReportForAgent(request("another token"), {}),
      ).resolves.toEqual(credential);
      await expect(
        server.readReportForAgent(
          request(world.connected.secret, "b.example"),
          {},
        ),
      ).resolves.toEqual(credential);
    });

    it("is busy behind a person's command that holds the organization for longer", async () => {
      await db.query("BEGIN");
      const command = await CHANGE_ROLE.prepare(db, world);
      await expect(command(db)).resolves.toMatchObject({ ok: true });
      await expect(server.readReportForAgent(request(), {})).resolves.toEqual({
        outcome: "busy",
      });
      await db.query("ROLLBACK");
      await expect(
        server.readReportForAgent(request(), {}),
      ).resolves.toMatchObject({ outcome: "answered" });
    }, 30_000);

    it("ends a report after five seconds, though service_role itself has no limit, and holds nothing then", async () => {
      const { rows } = await db.query(
        "SELECT pg_get_functiondef($1::regprocedure) AS text",
        [INNER],
      );

      const text = readText(readRow(rows[0]).text);

      const slow = text.replace(
        /^BEGIN$/m,
        `BEGIN IF p_legal_entity_id = '${world.north}' THEN PERFORM pg_catalog.pg_sleep(20); END IF;`,
      );

      expect(slow).not.toBe(text);
      await db.query(slow);

      try {
        const started = performance.now();
        await expect(server.readReportForAgent(request(), {})).resolves.toEqual(
          {
            outcome: "too_long",
            read: "accounting.report.read",
            message: "This report took too long to read. Ask for fewer months.",
          },
        );
        const lasted = performance.now() - started;
        expect(lasted).toBeGreaterThan(4900);
        expect(lasted).toBeLessThan(12_000);
      } finally {
        await db.query(text);
      }

      await db.query("BEGIN");

      const { rowCount } = await db.query(
        "SELECT 1 FROM authz.memberships WHERE id = $1 FOR UPDATE NOWAIT",
        [world.anna.assignment],
      );

      await db.query("ROLLBACK");
      expect(rowCount).toBe(1);
      await expect(
        server.readReportForAgent(request(), {}),
      ).resolves.toMatchObject({ outcome: "answered" });
    }, 40_000);
  },
);
