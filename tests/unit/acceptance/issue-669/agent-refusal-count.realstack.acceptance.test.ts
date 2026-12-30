import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2681/wp8a-rest1-harness";
import { exchangeFixture } from "./agent-exchange-fixture";
import {
  credential,
  end,
  exchange,
  issued,
  pair,
  rotate,
} from "./agent-exchange-harness";
import { one } from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-2898 credential exchanges", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const { audit, run } = exchangeFixture(db);

  it("carries tries and refused_tries separately across rotation, caps refusal audit rows at 21 per refusal hour, and resets each hour independently", () =>
    run(async (w) => {
      await exchange(db, w);

      for (let i = 0; i < 19; i += 1) {
        await expect(rotate(db, w, { client: "other" })).resolves.toEqual(
          credential,
        );
      }

      await expect(rotate(db, w)).resolves.toMatchObject(issued);
      const next = { ...w, first: w.next, next: pair() };
      const seconds: unknown = expect.any(Number);

      for (let i = 0; i < 3; i += 1) {
        await expect(rotate(db, next)).resolves.toEqual({
          outcome: "wait",
          because: "limit",
          retry_after_seconds: seconds,
        });
      }

      const entries = await audit(w);
      expect(entries.map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);
      expect(entries.at(-2)).toMatchObject({
        action: "agent_request_refused",
        details: { step: "refresh", cause: "limit", reason: "wait" },
      });
      await expect(
        one(
          db,
          "SELECT tries, refused_tries, refused_tries_since IS NOT NULL AS has_refusal_window, refresh_used_at FROM authz.agent_tokens WHERE refresh_digest=$1",
          [next.first.refresh],
        ),
      ).resolves.toEqual({
        tries: 23,
        refused_tries: 22,
        has_refusal_window: true,
        refresh_used_at: null,
      });
      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '1 hour' WHERE refresh_digest=$1",
        [next.first.refresh],
      );
      await expect(rotate(db, next)).resolves.toMatchObject(issued);
      const afterRateReset = { ...w, first: next.next, next: pair() };
      await expect(
        one(
          db,
          "SELECT tries, refused_tries FROM authz.agent_tokens WHERE refresh_digest=$1",
          [afterRateReset.first.refresh],
        ),
      ).resolves.toEqual({ tries: 1, refused_tries: 22 });
      await expect(
        rotate(db, afterRateReset, { client: "other" }),
      ).resolves.toEqual(credential);
      await expect(audit(w)).resolves.toHaveLength(entries.length);
      await db.query(
        "UPDATE authz.agent_tokens SET refused_tries_since=now()-interval '1 hour' WHERE refresh_digest=$1",
        [afterRateReset.first.refresh],
      );
      await expect(
        rotate(db, afterRateReset, { client: "other" }),
      ).resolves.toEqual(credential);
      expect((await audit(w)).at(-1)).toMatchObject({
        action: "agent_request_refused",
        details: { step: "refresh", cause: "client", reason: "credential" },
      });
      await expect(
        one(
          db,
          "SELECT refused_tries FROM authz.agent_tokens WHERE refresh_digest=$1",
          [afterRateReset.first.refresh],
        ),
      ).resolves.toEqual({ refused_tries: 1 });
      await db.query(
        "UPDATE authz.agent_tokens SET refused_tries_since=now()-interval '1 hour' WHERE refresh_digest=$1",
        [afterRateReset.first.refresh],
      );
      await expect(rotate(db, afterRateReset)).resolves.toMatchObject(issued);
      await expect(
        one(
          db,
          "SELECT refused_tries, refused_tries_since FROM authz.agent_tokens WHERE refresh_digest=$1",
          [afterRateReset.next.refresh],
        ),
      ).resolves.toEqual({ refused_tries: 0, refused_tries_since: null });
    }));

  it("records the first 21 refused refreshes after 20 allowed rotations while keeping the 20-try rate limit and retry_after_seconds from tries_since", () =>
    run(async (w) => {
      await expect(exchange(db, w)).resolves.toMatchObject(issued);
      let current = { ...w };

      for (let i = 0; i < 20; i += 1) {
        await expect(rotate(db, current)).resolves.toMatchObject(issued);
        current = { ...w, first: current.next, next: pair() };
      }

      await expect(
        one(
          db,
          "SELECT tries, refused_tries, refused_tries_since FROM authz.agent_tokens WHERE refresh_digest=$1",
          [current.first.refresh],
        ),
      ).resolves.toEqual({
        tries: 20,
        refused_tries: 0,
        refused_tries_since: null,
      });
      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '50 minutes' WHERE refresh_digest=$1",
        [current.first.refresh],
      );
      await expect(audit(w)).resolves.toHaveLength(1);

      for (let i = 0; i < 22; i += 1) {
        const answer = await rotate(db, current);
        expect(answer).toMatchObject({
          outcome: "wait",
          because: "limit",
        });
        expect(answer.retry_after_seconds).toBeGreaterThanOrEqual(1);
        expect(answer.retry_after_seconds).toBeLessThanOrEqual(600);
      }

      const entries = await audit(w);
      expect(entries.map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);

      const stored = await one(
        db,
        "SELECT tries, refused_tries, to_jsonb(refused_tries_since) AS refusal_since, to_jsonb(tries_since) AS rate_since FROM authz.agent_tokens WHERE refresh_digest=$1",
        [current.first.refresh],
      );

      expect(stored.tries).toBe(42);
      expect(stored.refused_tries).toBe(22);
      expect(stored.refusal_since).not.toEqual(stored.rate_since);
      expect(entries.at(-1)).toMatchObject({
        action: "agent_refresh_limit_reached",
        details: {
          connection_id: w.id,
          client_host: "client.example",
          step: "refresh",
          since: stored.refusal_since,
        },
      });
    }));

  it("records the first 21 refused code reuses after an allowed exchange and still records ending the connection after the limit", () =>
    run(async (w) => {
      await expect(exchange(db, w)).resolves.toMatchObject(issued);

      for (let i = 0; i < 21; i += 1) {
        await expect(
          exchange(db, w, { challenge: "B".repeat(43) }),
        ).resolves.toEqual(credential);
      }

      await expect(exchange(db, w)).resolves.toEqual(credential);
      const entries = await audit(w);
      expect(entries.map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
        "agent_connection_ended",
      ]);

      const decided = await one(
        db,
        "SELECT to_jsonb(decided_at) AS since, tries, refused_tries FROM authz.agent_authorization_requests WHERE id=$1",
        [w.id],
      );

      expect(decided.tries).toBe(23);
      expect(decided.refused_tries).toBe(22);
      expect(entries.at(-2)).toMatchObject({
        action: "agent_refresh_limit_reached",
        details: { step: "code", since: decided.since },
      });
    }));

  it("allows the 20th try on a code after 19 refusals and names the 21st refused try across pre-issue and reuse refusals", () =>
    run(async (w) => {
      for (let i = 0; i < 19; i += 1) {
        await expect(
          exchange(db, w, { challenge: "B".repeat(43) }),
        ).resolves.toEqual(credential);
      }

      await expect(exchange(db, w)).resolves.toMatchObject(issued);
      await expect(
        exchange(db, w, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);
      await expect(
        exchange(db, w, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);
      await expect(
        exchange(db, w, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);
      expect((await audit(w)).map(({ action }) => action)).toEqual([
        ...Array.from({ length: 19 }, () => "agent_request_refused"),
        "agent_connected",
        "agent_request_refused",
        "agent_refresh_limit_reached",
      ]);
    }));

  it("does not consume refused_tries on allowed revokes, records the first 21 refused revokes, and still records ending a live connection after the limit", () =>
    run(async (w) => {
      await expect(exchange(db, w)).resolves.toMatchObject(issued);
      await expect(rotate(db, w)).resolves.toMatchObject(issued);

      await db.query("SAVEPOINT allowed_revokes");

      for (let i = 0; i < 5; i += 1) {
        await expect(end(db, w.next.access)).resolves.toEqual({
          outcome: "done",
        });
      }

      await expect(
        one(
          db,
          "SELECT tries, refused_tries, refused_tries_since FROM authz.agent_tokens WHERE access_digest=$1",
          [w.next.access],
        ),
      ).resolves.toEqual({
        tries: 6,
        refused_tries: 0,
        refused_tries_since: null,
      });

      for (let i = 0; i < 22; i += 1) {
        await expect(end(db, w.next.access, "other")).resolves.toEqual({
          outcome: "done",
        });
      }

      expect((await audit(w)).map(({ action }) => action)).toEqual([
        "agent_connected",
        "agent_connection_ended",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);
      await db.query("ROLLBACK TO SAVEPOINT allowed_revokes");

      for (let i = 0; i < 22; i += 1) {
        await expect(end(db, w.first.access, "other")).resolves.toEqual({
          outcome: "done",
        });
      }

      await db.query("SAVEPOINT end_after_limit");
      await expect(end(db, w.first.access)).resolves.toEqual({
        outcome: "done",
      });
      expect((await audit(w)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
        "agent_connection_ended",
      ]);
      await db.query("ROLLBACK TO SAVEPOINT end_after_limit");

      await expect(rotate(db, w)).resolves.toEqual(credential);
      expect((await audit(w)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
        "agent_connection_ended",
      ]);
      await expect(
        one(db, "SELECT end_cause FROM authz.agent_connections WHERE id=$1", [
          w.id,
        ]),
      ).resolves.toEqual({ end_cause: "reuse" });
    }));
});
