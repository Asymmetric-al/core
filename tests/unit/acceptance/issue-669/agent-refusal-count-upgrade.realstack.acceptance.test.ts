import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
} from "../issue-2681/wp8a-rest1-harness";
import { exchangeFixture } from "./agent-exchange-fixture";
import {
  allowed,
  credential,
  end,
  exchange,
  issued,
  rotate,
} from "./agent-exchange-harness";
import type { Allowed } from "./agent-exchange-harness";
import { addRow, inMinutes } from "./agent-proof-harness";
import { one, refusalCountBackward, refusalCountForward } from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("AL-2898 credential exchanges", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const { audit, run, trim } = exchangeFixture(db);

  it.each(["upgrade", "rollback"])(
    "cancels a slow history check during %s and keeps the starting schema",
    (direction) =>
      inTx(db, async () => {
        if (direction === "upgrade") {
          await db.query(refusalCountBackward());
        }

        await db.query("SET LOCAL statement_timeout = '8s'");
        await db.query("SAVEPOINT before_history_check");

        const migration =
          direction === "upgrade"
            ? refusalCountForward()
            : refusalCountBackward();

        const validation = "IF pg_catalog.row_security_active(";
        expect(migration).toContain(validation);

        const slow = migration.replace(
          validation,
          `PERFORM pg_catalog.pg_sleep(2);\n  ${validation}`,
        );

        await expect(db.query(slow)).rejects.toMatchObject({ code: "57014" });
        await db.query("ROLLBACK TO SAVEPOINT before_history_check");
        await expect(
          one(
            db,
            "SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='authz.agent_tokens'::regclass AND attname='refused_tries' AND NOT attisdropped) AS col",
          ),
        ).resolves.toEqual({ col: direction === "rollback" });
        await db.query(migration);
        await expect(one(db, "SHOW statement_timeout")).resolves.toEqual({
          statement_timeout: "8s",
        });
      }),
  );

  it("refuses upgrade when populated codes have prior refusals or tokens have recent try windows", () =>
    inTx(db, async () => {
      await db.query(refusalCountBackward());

      for (const setup of [
        async (w: Allowed) => {
          await expect(
            exchange(db, w, { challenge: "B".repeat(43) }),
          ).resolves.toEqual(credential);
        },
        async (w: Allowed) => {
          for (let i = 0; i < 20; i += 1) {
            await expect(
              exchange(db, w, { challenge: "B".repeat(43) }),
            ).resolves.toEqual(credential);
          }
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(
            exchange(db, w, { challenge: "B".repeat(43) }),
          ).resolves.toEqual(credential);
        },
        async (w: Allowed) => {
          await expect(
            exchange(db, w, { challenge: "B".repeat(43) }),
          ).resolves.toEqual(credential);
          await db.query(
            "UPDATE authz.agent_authorization_requests SET code_expires_at=now()-interval '1 hour' WHERE id=$1",
            [w.id],
          );
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await db.query(
            "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
            [w.id],
          );
          await db.query(
            "UPDATE authz.agent_connections SET created_at=now()-interval '181 days', expires_at=now()-interval '91 days' WHERE id=$1",
            [w.id],
          );
          await expect(trim(100)).resolves.toBe(2);
          const reusedCode = randomBytes(32);

          await addRow(db, "authz.agent_authorization_requests", {
            ...w.row,
            id: w.id,
            code_digest: reusedCode,
            decided_at: new Date(),
            code_expires_at: inMinutes(1),
          });
          await expect(
            exchange(db, w, { digest: reusedCode }),
          ).resolves.toEqual(credential);
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await db.query(
            "UPDATE authz.agent_connections SET created_at=created_at-interval '2 minutes', expires_at=expires_at-interval '2 minutes' WHERE id=$1",
            [w.id],
          );
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(rotate(db, w, { client: "other" })).resolves.toEqual(
            credential,
          );
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(rotate(db, w)).resolves.toMatchObject(issued);
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(end(db, w.first.access, "other")).resolves.toEqual({
            outcome: "done",
          });
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);

          for (let i = 0; i < 20; i += 1) {
            await expect(rotate(db, w, { client: "other" })).resolves.toEqual(
              credential,
            );
          }

          await db.query(
            "UPDATE authz.agent_tokens SET tries_since=now()-interval '62 minutes' WHERE connection_id=$1",
            [w.id],
          );
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(rotate(db, w, { client: "other" })).resolves.toEqual(
            credential,
          );
          await db.query(
            "UPDATE authz.agent_tokens SET tries_since=now()-interval '120 minutes 30 seconds' WHERE connection_id=$1",
            [w.id],
          );
        },
        async (w: Allowed) => {
          await expect(exchange(db, w)).resolves.toMatchObject(issued);
          await expect(rotate(db, w)).resolves.toMatchObject(issued);
          await db.query(
            "UPDATE authz.agent_tokens SET tries_since=now()-interval '3 hours' WHERE connection_id=$1",
            [w.id],
          );
          await expect(rotate(db, w)).resolves.toEqual(credential);
        },
      ]) {
        await db.query("SAVEPOINT blocked_upgrade");
        const w = await allowed(db);
        await setup(w);
        await expect(attempt(db, refusalCountForward())).resolves.toMatchObject(
          {
            ok: false,
            code: "55000",
          },
        );
        await expect(
          one(
            db,
            "SELECT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='authz.agent_tokens'::regclass AND attname='refused_tries' AND NOT attisdropped) AS col",
          ),
        ).resolves.toEqual({ col: false });
        await db.query("ROLLBACK TO SAVEPOINT blocked_upgrade");
      }
    }));

  it("refuses rollback while populated codes or active or recent token windows exist", () =>
    run(async (w) => {
      await db.query("SAVEPOINT code_refusal");
      await expect(
        exchange(db, w, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query(
        "UPDATE authz.agent_authorization_requests SET code_expires_at=now()-interval '1 hour' WHERE id=$1",
        [w.id],
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT code_refusal");

      await expect(exchange(db, w)).resolves.toMatchObject(issued);

      await db.query("SAVEPOINT allowed_rotation");
      await expect(rotate(db, w)).resolves.toMatchObject(issued);
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '62 minutes' WHERE connection_id=$1",
        [w.id],
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '120 minutes 30 seconds' WHERE connection_id=$1",
        [w.id],
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT allowed_rotation");

      await expect(rotate(db, w, { client: "other" })).resolves.toEqual(
        credential,
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '3 hours' WHERE connection_id=$1",
        [w.id],
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query(
        "UPDATE authz.agent_tokens SET refused_tries_since=now()-interval '60 minutes 30 seconds' WHERE connection_id=$1",
        [w.id],
      );
      await expect(attempt(db, refusalCountBackward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await expect(
        one(
          db,
          "SELECT refused_tries, refused_tries_since IS NOT NULL AS has_window FROM authz.agent_tokens WHERE connection_id=$1",
          [w.id],
        ),
      ).resolves.toEqual({ refused_tries: 1, has_window: true });
    }));

  it("upgrades and replays populated tables without active refusal history and preserves the exact 21-refusal bound", () =>
    inTx(db, async () => {
      await db.query(refusalCountBackward());
      const clean = await allowed(db);
      const freshCode = await allowed(db);
      const expiredHour = await allowed(db);

      const {
        service_account_id: _s,
        credential_epoch: _e,
        legal_entity_id: _l,
        capabilities: _c,
        code_digest: _d,
        code_expires_at: _x,
        ...baseRequest
      } = clean.row;

      await addRow(db, "authz.agent_authorization_requests", {
        ...baseRequest,
        id: randomUUID(),
        decision: null,
        decided_at: null,
      });
      await addRow(db, "authz.agent_authorization_requests", {
        ...baseRequest,
        id: randomUUID(),
        decision: "refused",
        decided_at: new Date(),
      });
      await expect(exchange(db, clean)).resolves.toMatchObject(issued);
      await expect(exchange(db, expiredHour)).resolves.toMatchObject(issued);

      for (let i = 0; i < 20; i += 1) {
        await expect(
          rotate(db, expiredHour, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '2 hours 2 minutes' WHERE connection_id=$1",
        [expiredHour.id],
      );
      await db.query(refusalCountForward());

      await expect(
        one(
          db,
          "SELECT tries, refused_tries FROM authz.agent_authorization_requests WHERE id=$1",
          [clean.id],
        ),
      ).resolves.toEqual({ tries: 1, refused_tries: 0 });
      await expect(
        one(
          db,
          "SELECT tries, refused_tries, refused_tries_since FROM authz.agent_tokens WHERE connection_id=$1",
          [expiredHour.id],
        ),
      ).resolves.toEqual({
        tries: 20,
        refused_tries: 0,
        refused_tries_since: null,
      });

      await db.query("SAVEPOINT post_upgrade_bound");

      for (let i = 0; i < 22; i += 1) {
        await expect(
          exchange(db, clean, { challenge: "B".repeat(43) }),
        ).resolves.toEqual(credential);
      }

      expect((await audit(clean)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);

      for (let i = 0; i < 22; i += 1) {
        await expect(
          rotate(db, expiredHour, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      expect((await audit(expiredHour)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);
      await db.query("ROLLBACK TO SAVEPOINT post_upgrade_bound");

      for (let i = 0; i < 21; i += 1) {
        await expect(
          rotate(db, expiredHour, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '2 hours 2 minutes', refused_tries_since=now()-interval '2 hours 2 minutes' WHERE connection_id=$1",
        [expiredHour.id],
      );
      await db.query(refusalCountBackward());
      await expect(
        one(
          db,
          `SELECT to_regprocedure('private.refuse_agent_exchange(authz.agent_connections,uuid,text,text,text,integer,timestamp with time zone,timestamp with time zone)') AS overload,
                  EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='authz.agent_tokens'::regclass AND attname='refused_tries' AND NOT attisdropped) AS col`,
        ),
      ).resolves.toEqual({ overload: null, col: false });

      await db.query("SAVEPOINT rolled_back_refusal");
      await expect(
        exchange(db, freshCode, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT rolled_back_refusal");

      await db.query("SAVEPOINT rolled_back_62m_window");

      for (let i = 0; i < 20; i += 1) {
        await expect(
          rotate(db, expiredHour, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '62 minutes' WHERE connection_id=$1",
        [expiredHour.id],
      );
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT rolled_back_62m_window");

      await db.query("SAVEPOINT rolled_back_reused_id");
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
        [clean.id],
      );
      await db.query(
        "UPDATE authz.agent_connections SET created_at=now()-interval '181 days', expires_at=now()-interval '91 days' WHERE id=$1",
        [clean.id],
      );
      await expect(trim(100)).resolves.toBe(2);
      const replayReusedCode = randomBytes(32);

      await addRow(db, "authz.agent_authorization_requests", {
        ...clean.row,
        id: clean.id,
        code_digest: replayReusedCode,
        decided_at: new Date(),
        code_expires_at: inMinutes(1),
      });
      await expect(
        exchange(db, clean, { digest: replayReusedCode }),
      ).resolves.toEqual(credential);
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT rolled_back_reused_id");

      await db.query(refusalCountForward());
      await expect(exchange(db, freshCode)).resolves.toMatchObject(issued);

      for (let i = 0; i < 22; i += 1) {
        await expect(
          rotate(db, expiredHour, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      expect((await audit(expiredHour)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);
    }));

  it("reaches safe upgrade on an idle installation after ordinary trimming without rewriting prior evidence", () =>
    inTx(db, async () => {
      await db.query(refusalCountBackward());
      const unconnectedRefused = await allowed(db);
      const reusedId = await allowed(db);
      const connectedRefused = await allowed(db);
      const clean = await allowed(db);
      const recentToken = await allowed(db);

      for (let i = 0; i < 20; i += 1) {
        await expect(
          exchange(db, unconnectedRefused, { challenge: "B".repeat(43) }),
        ).resolves.toEqual(credential);
      }

      await expect(exchange(db, reusedId)).resolves.toMatchObject(issued);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
        [reusedId.id],
      );
      await db.query(
        "UPDATE authz.agent_connections SET created_at=now()-interval '181 days', expires_at=now()-interval '91 days' WHERE id=$1",
        [reusedId.id],
      );
      await expect(trim(100)).resolves.toBe(2);
      const reusedCode = randomBytes(32);

      await addRow(db, "authz.agent_authorization_requests", {
        ...reusedId.row,
        id: reusedId.id,
        code_digest: reusedCode,
        decided_at: new Date(),
        code_expires_at: inMinutes(1),
      });
      await expect(
        exchange(db, reusedId, { digest: reusedCode }),
      ).resolves.toEqual(credential);

      await expect(exchange(db, connectedRefused)).resolves.toMatchObject(
        issued,
      );
      await expect(
        exchange(db, connectedRefused, { challenge: "B".repeat(43) }),
      ).resolves.toEqual(credential);

      await expect(exchange(db, clean)).resolves.toMatchObject(issued);
      await expect(exchange(db, recentToken)).resolves.toMatchObject(issued);

      for (let i = 0; i < 20; i += 1) {
        await expect(
          rotate(db, recentToken, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '62 minutes' WHERE connection_id=$1",
        [recentToken.id],
      );

      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });

      const priorAuditCount = async (w: Allowed) => (await audit(w)).length;
      const priorUnconnected = await priorAuditCount(unconnectedRefused);
      const priorReused = await priorAuditCount(reusedId);
      const priorConnected = await priorAuditCount(connectedRefused);

      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '25 hours' WHERE id=$1",
        [unconnectedRefused.id],
      );
      await expect(trim(100)).resolves.toBe(1);
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });

      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
        [connectedRefused.id],
      );
      await db.query(
        "UPDATE authz.agent_connections SET created_at=now()-interval '181 days', expires_at=now()-interval '91 days' WHERE id=$1",
        [connectedRefused.id],
      );
      await expect(trim(100)).resolves.toBe(2);
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });

      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '25 hours' WHERE id=$1",
        [reusedId.id],
      );
      await expect(trim(100)).resolves.toBe(1);
      await expect(attempt(db, refusalCountForward())).resolves.toMatchObject({
        ok: false,
        code: "55000",
      });

      await db.query(
        "UPDATE authz.agent_tokens SET tries_since=now()-interval '2 hours 2 minutes' WHERE connection_id=$1",
        [recentToken.id],
      );
      await expect(trim(100)).resolves.toBe(0);

      await db.query(refusalCountForward());

      await expect(
        one(
          db,
          "SELECT count(*)::int AS retained FROM authz.agent_connections WHERE id IN ($1,$2)",
          [reusedId.id, connectedRefused.id],
        ),
      ).resolves.toEqual({ retained: 2 });
      await expect(priorAuditCount(unconnectedRefused)).resolves.toBe(
        priorUnconnected,
      );
      await expect(priorAuditCount(reusedId)).resolves.toBe(priorReused);
      await expect(priorAuditCount(connectedRefused)).resolves.toBe(
        priorConnected,
      );

      for (let i = 0; i < 22; i += 1) {
        await expect(
          exchange(db, clean, { challenge: "B".repeat(43) }),
        ).resolves.toEqual(credential);
      }

      expect((await audit(clean)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);

      for (let i = 0; i < 22; i += 1) {
        await expect(
          rotate(db, recentToken, { client: "other" }),
        ).resolves.toEqual(credential);
      }

      expect((await audit(recentToken)).map(({ action }) => action)).toEqual([
        "agent_connected",
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        ...Array.from({ length: 20 }, () => "agent_request_refused"),
        "agent_refresh_limit_reached",
      ]);
    }));
});
