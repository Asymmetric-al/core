import { randomUUID } from "node:crypto";
import type { JsonObject } from "@asym/database/types";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  launch,
  removeRest2aTenants,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Fixture } from "../issue-2681/wp8a-rest2a-harness";
import {
  readCommand,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import {
  DAY,
  RECORD,
  START,
  accountId,
  answerOf,
  component,
  countOf,
  listed,
  nextOf,
  nowSeconds,
  payout,
  readAll,
  sha,
} from "./settlement-kit";

const VOLUME = 100_000;

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1080: two workers, Giving's comparison and volume (committed)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const one = new Client({ connectionString: ADMIN_URL });
    const two = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture;
    let id: string;

    const answer = async (client: Client, sql: string, params: unknown[]) => {
      const result = await launch(client, sql, params);

      if (!result.ok) {
        throw new Error(`${result.code} ${result.message}`);
      }

      return readCommand(result.rows[0]);
    };

    beforeAll(async () => {
      await Promise.all([db.connect(), one.connect(), two.connect()]);
      await db.query("BEGIN");
      fx = await seedTwoTenants(db);
      await db.query("COMMIT");
      id = await accountId(db, fx.A.account);

      for (const client of [one, two]) {
        await client.query("SET ROLE service_role");
        await client.query("SET lock_timeout = '200ms'");
      }
    });

    afterEach(async () => {
      await Promise.all([one.query("ROLLBACK"), two.query("ROLLBACK")]);
    });

    afterAll(async () => {
      await Promise.all([one.end(), two.end()]);
      await removeRest2aTenants(db, fx);
      await db.end();
    });

    const compare = [
      "SELECT public.compare_provider_reversals($1::uuid, $2::jsonb) AS r",
      () => {
        const at = nowSeconds();

        return [
          id,
          JSON.stringify({
            account: fx.A.account,
            livemode: false,
            kind: "refund",
            starting_after: null,
            created_gte: at - 100 * DAY,
            listed_at: at,
            next_cursor: null,
            complete: true,
            items: [],
          }),
        ];
      },
    ] as const;

    it("answers busy instead of waiting when Giving holds the account at the first read", async () => {
      await db.query("BEGIN");

      try {
        await db.query(
          "SELECT 1 FROM public.payment_provider_accounts WHERE id = $1 FOR UPDATE",
          [id],
        );
        await expect(answer(one, START, [id])).resolves.toStrictEqual({
          outcome: "busy",
        });
      } finally {
        await db.query("ROLLBACK");
      }
    });

    it("lets one of two workers read an account and keeps a page sent twice once", async () => {
      const both = await Promise.all([
        launch(one, START, [id]),
        launch(two, START, [id]),
      ]);

      const outcomes = both.map((r) =>
        r.ok ? readCommand(r.rows[0]).outcome : r.code,
      );

      expect(outcomes.filter((o) => o === "read")).toHaveLength(1);

      const winner = both
        .flatMap((r) => (r.ok ? [readCommand(r.rows[0])] : []))
        .find((r) => r.outcome === "read");

      if (!winner) {
        throw new Error("No worker got the account.");
      }

      const page = JSON.stringify(
        answerOf(fx.A.account, nextOf(winner), {
          components: [component(), component()],
          payouts: [],
        }),
      );

      const sent = await Promise.all([
        launch(one, RECORD, [id, winner.ticket, page]),
        launch(two, RECORD, [id, winner.ticket, page]),
      ]);

      expect(
        sent.filter((r) => r.ok && readCommand(r.rows[0]).outcome === "kept"),
      ).toHaveLength(1);
      await expect(
        countOf(
          db,
          "SELECT count(*)::int AS n FROM private.settlement_components WHERE tenant_id = $1",
          [fx.A.tenant],
        ),
      ).resolves.toBe(2);
      await db.query(
        "UPDATE private.settlement_accounts SET ticket = NULL, lease_until = NULL WHERE tenant_id = $1",
        [fx.A.tenant],
      );
      await db.query("BEGIN");
      await readAll(db, id, fx.A.account, { components: [], payouts: [] });
      await db.query("COMMIT");
    });

    it("freezes a payout's list once when two workers send its last page", async () => {
      const members = [component(), component()];
      const paid = payout({ amount: 1882 });

      const provider = {
        components: members,
        payouts: [paid],
        members: { [paid.id]: members },
      };

      let current = await answer(one, START, [id]);
      const { ticket } = current;

      while (nextOf(current).stage !== "payout_members") {
        current = await answer(one, RECORD, [
          id,
          ticket,
          JSON.stringify(answerOf(fx.A.account, nextOf(current), provider)),
        ]);
      }

      const page = JSON.stringify(
        answerOf(fx.A.account, nextOf(current), provider),
      );

      const sent = await Promise.all([
        launch(one, RECORD, [id, ticket, page]),
        launch(two, RECORD, [id, ticket, page]),
      ]);

      expect(
        sent.filter((r) => r.ok && readCommand(r.rows[0]).outcome === "kept"),
      ).toHaveLength(1);
      await expect(
        countOf(
          db,
          `SELECT (count(DISTINCT s.revision) * 10 + count(m.component_id))::int AS n
             FROM private.settlement_snapshots AS s
             JOIN private.settlement_snapshot_members AS m
               ON m.payout_id = s.payout_id AND m.snapshot_revision = s.revision
            WHERE s.payout_id = $1`,
          [paid.id],
        ),
      ).resolves.toBe(12);
    });

    it("keeps evidence and compares Giving's reversals at the same time with neither waiting", async () => {
      const [sql, params] = compare;
      await one.query("BEGIN");
      const compared = await answer(one, sql, params());
      expect(compared).not.toHaveProperty("refused");
      const started = await answer(two, START, [id]);
      expect(started.outcome).toBe("read");

      const page = (items: JsonObject[]) =>
        JSON.stringify(listed(fx.A.account, nextOf(started), items, true));

      const fresh = component({ created: nextOf(started).created_lt - 5 });
      await two.query("BEGIN");
      await expect(
        answer(two, RECORD, [id, started.ticket, page([fresh])]),
      ).resolves.toMatchObject({ outcome: "kept", kept: 1 });
      await one.query("COMMIT");
      await one.query("BEGIN");
      await answer(one, sql, params());
      await one.query("COMMIT");
      await two.query("COMMIT");
    });

    it("keeps a page of 100 in under 200 ms and finds due work in under 50 ms beside 100,000 movements", async () => {
      await answer(one, START, [id]);

      const row = await db.query(
        "SELECT id FROM private.settlement_accounts WHERE tenant_id = $1",
        [fx.A.tenant],
      );

      await db.query(
        `INSERT INTO private.settlement_components (tenant_id, settlement_account_id, component_id,
           revision, amount, fee, net, currency, balance_type, type, reporting_category, first_status,
           provider_created_at, available_on, fee_parts, evidence_sha256, recorded_at)
         SELECT $1, $2, 'txn_volume' || n, 1, 1000, 59, 941, 'usd', 'payments', 'charge', 'charge',
                'available', now() - interval '1 day', now(), '[]', $3, now()
           FROM generate_series(1, $4) AS n`,
        [fx.A.tenant, readText(readRowId(row.rows[0])), sha("volume"), VOLUME],
      );
      await db.query("ANALYZE private.settlement_components");
      await db.query(
        `INSERT INTO public.stripe_connect_events (tenant_id, stripe_event_id, event_type, livemode,
           provider_account_id, event_created_at, payload_sha256, raw_payload)
         SELECT $1, 'evt_volume' || $2 || n, 'charge.succeeded', false, $3, now(), $4, '{}'
           FROM generate_series(1, 20000) AS n`,
        [fx.A.tenant, randomUUID().slice(0, 8), fx.A.account, sha("event")],
      );
      await db.query(
        "UPDATE private.settlement_accounts SET ticket = NULL, lease_until = NULL WHERE tenant_id = $1",
        [fx.A.tenant],
      );
      const dueTimes: number[] = [];

      for (let i = 0; i < 10; i += 1) {
        const at = performance.now();
        await one.query("SELECT public.settlement_due_work(25)");
        dueTimes.push(performance.now() - at);
      }

      expect(Math.min(...dueTimes), "due work").toBeLessThan(50);

      let current = await answer(one, START, [id]);
      const ticket = current.ticket;
      const times: number[] = [];

      for (let i = 0; i < 10; i += 1) {
        const next = nextOf(current);
        const top = next.created_lt - 100 - i * 200;

        const items = Array.from({ length: 100 }, (_, n) =>
          component({ created: top - n }),
        );

        const page = JSON.stringify(listed(fx.A.account, next, items, true));
        const at = performance.now();
        current = await answer(one, RECORD, [id, ticket, page]);
        times.push(performance.now() - at);
        expect(current).toMatchObject({ outcome: "kept", kept: 100 });
      }

      expect(Math.min(...times), "a page of 100").toBeLessThan(200);
    });
  },
);
