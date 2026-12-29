import { randomBytes, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  enterAs,
  inTx,
  outcomeOf,
  role,
} from "../issue-2681/wp8a-rest1-harness";
import { endAssignment } from "../issue-3581/assignment-legal-entities-harness";
import { stopAgent } from "./agent-commands-harness";
import {
  CLIENT,
  CODE,
  REFRESH,
  REVOKE_TOKEN,
  allowed,
  credential,
  end,
  exchange,
  issued,
  pair,
  paused,
  right,
  rotate,
} from "./agent-exchange-harness";
import type { Allowed } from "./agent-exchange-harness";
import {
  addRow,
  books,
  connectionRow,
  inMinutes,
  otherOrganization,
  refusedWith,
  request,
  switchOffAddressTriggers,
} from "./agent-proof-harness";
import {
  exchangesBackward,
  exchangesForward,
  one,
  refusalCountBackward,
  refusalCountForward,
} from "./nhi-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).not.toBe(""),
);

const PROOF_ALWAYS_REFUSES = `
  CREATE OR REPLACE FUNCTION tenant_guard.lock_live_agent(
    p_tenant_id UUID, p_agent_id UUID, p_owner_assignment_id UUID, p_credential_epoch BIGINT, p_capability TEXT
  ) RETURNS tenant_guard.command_context LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path = '' AS $f$
  BEGIN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires' USING ERRCODE = '42501';
  END $f$`;

const TRIED_TWENTY_TIMES =
  "UPDATE authz.agent_tokens SET tries=20 WHERE tenant_id=$1";

const REFUSED_TWENTY_TIMES =
  "UPDATE authz.agent_tokens SET tries=20, refused_tries=20, refused_tries_since=now() WHERE tenant_id=$1";

describe.skipIf(!ADMIN_URL)("AL-2898 credential exchanges", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => db.end());

  const run = (work: (world: Allowed) => Promise<void>) =>
    inTx(db, async () => await work(await allowed(db)));

  const audit = async (w: Allowed) => {
    await role(db, null);

    return readRows(
      (
        await db.query(
          `SELECT action, user_id, human_owner_id, acted_by_agent, token_id, details
         FROM public.audit_logs WHERE tenant_id = $1 AND acted_by_agent = $2
        ORDER BY cmin::text::int`,
          [w.tenant, w.agent.id],
        )
      ).rows,
    );
  };

  it("binds one connection to the code, rotates once and keeps both access tokens live", () =>
    run(async (w) => {
      const first = await exchange(db, w, {
        address: w.website.host.toUpperCase(),
      });

      const expiry: unknown = expect.any(String);
      expect(first).toEqual({
        ...issued,
        access_expires_at: expiry,
      });
      await expect(rotate(db, w)).resolves.toMatchObject(issued);

      const rows = readRows(
        (
          await db.query(
            `SELECT t.id, c.expires_at - c.created_at = interval '90 days' AS consent,
          t.access_expires_at - t.created_at = interval '30 minutes' AS access,
          t.refresh_expires_at - t.created_at = interval '35 days' AS refresh,
          t.refresh_used_at IS NOT NULL AS used, t.tries,
          t.access_digest = $2 AS original, t.refresh_digest = $3 AS rotated,
          c.legal_entity_id, c.allowed_by_assignment_id, c.issued_for_host
          FROM authz.agent_tokens t JOIN authz.agent_connections c ON t.connection_id = c.id
          WHERE c.id = $1 ORDER BY t.refresh_used_at NULLS LAST`,
            [w.id, w.first.access, w.next.refresh],
          )
        ).rows,
      );

      const common = {
        consent: true,
        access: true,
        refresh: true,
        tries: 1,
        legal_entity_id: w.north,
        allowed_by_assignment_id: w.anna.assignment,
        issued_for_host: w.website.host,
      };

      expect(rows).toMatchObject([
        { ...common, used: true, original: true, rotated: false },
        { ...common, used: false, original: false, rotated: true },
      ]);
      await expect(audit(w)).resolves.toMatchObject([
        {
          action: "agent_connected",
          user_id: w.anna.user,
          human_owner_id: w.anna.user,
          acted_by_agent: w.agent.id,
          token_id: rows[0]?.id,
          details: {
            connection_id: w.id,
            client_host: "client.example",
          },
        },
      ]);

      for (const { access } of [w.first, w.next]) {
        await expect(request(db, w, { digest: access })).resolves.toMatchObject(
          { rows: [{ refusal: null }] },
        );
      }
    }));

  it.each([
    ["client", { client: "asym" }],
    ["redirect", { redirect: "https://client.example/other" }],
    ["challenge", { challenge: "B".repeat(43) }],
    ["address", { address: "elsewhere.example" }],
    ["not_issued", { judge: true }],
  ] as const)(
    "leaves the code usable after %s and records just its id",
    (cause, ask) =>
      run(async (w) => {
        await expect(exchange(db, w, ask)).resolves.toEqual(credential);
        await expect(audit(w)).resolves.toMatchObject([
          {
            action: "agent_request_refused",
            token_id: w.id,
            details: { step: "code", cause },
          },
        ]);
        await expect(exchange(db, w)).resolves.toMatchObject(issued);
      }),
  );

  it("gives nothing away for unknown digests and cross-tenant calls", () =>
    run(async (w) => {
      const south = await otherOrganization(db);
      const digest = randomBytes(32);
      await expect(exchange(db, w, { digest })).resolves.toEqual(credential);
      await expect(rotate(db, w, { digest })).resolves.toEqual(credential);
      await expect(end(db, digest)).resolves.toEqual({ outcome: "done" });
      await enterAs(db, "service_role", south.tenant);
      await expect(
        one(
          db,
          "SELECT tenant_guard.exchange_agent_code($1,$2,NULL,NULL,NULL,NULL,NULL,NULL) AS r",
          [south.tenant, w.code],
        ),
      ).resolves.toEqual({ r: credential });
      await expect(audit(w)).resolves.toEqual([]);
      await expect(exchange(db, w)).resolves.toMatchObject(issued);
      await enterAs(db, "service_role", south.tenant);
      await expect(
        one(
          db,
          "SELECT tenant_guard.exchange_agent_refresh($1,$2,NULL,NULL,NULL,NULL) AS r",
          [south.tenant, w.first.refresh],
        ),
      ).resolves.toEqual({ r: credential });
      await enterAs(db, "service_role", south.tenant);
      await expect(
        one(
          db,
          "SELECT tenant_guard.end_agent_connection_by_token($1,$2,$3) AS r",
          [south.tenant, w.first.access, CLIENT],
        ),
      ).resolves.toEqual({ r: { outcome: "done" } });
      await expect(rotate(db, w)).resolves.toMatchObject(issued);
    }));

  it.each(["code", "refresh"] as const)(
    "ends the entire grant before any other refusal on %s reuse",
    (step) =>
      run(async (w) => {
        await switchOffAddressTriggers(db);
        await exchange(db, w);
        await rotate(db, w);

        for (const [change, ask] of [
          [
            "DELETE FROM authz.service_account_capability_grants WHERE tenant_id=$1",
            {},
          ],
          [
            "UPDATE authz.assignment_legal_entity_grants SET withdrawn_at=now(),withdrawn_by=granted_by WHERE tenant_id=$1",
            {},
          ],
          ["UPDATE public.tenants SET status='suspended' WHERE id=$1", {}],
          [
            "UPDATE public.sites SET primary_domain=NULL WHERE tenant_id=$1",
            {},
          ],
          ["UPDATE authz.agent_tokens SET tries=25 WHERE tenant_id=$1", {}],
          [
            "UPDATE authz.agent_authorization_requests SET tries=25, code_expires_at=now() WHERE tenant_id=$1",
            {},
          ],
          ...(step === "refresh" ? [["", { client: "other" }] as const] : []),
          ["", { address: "elsewhere.example" }],
          ["", { judge: true }],
        ] as const) {
          await db.query("SAVEPOINT reused");

          if (change) {
            await db.query(change, [w.tenant]);
          }

          await expect(
            (step === "code" ? exchange : rotate)(db, w, ask),
          ).resolves.toEqual(credential);
          await expect(
            one(
              db,
              "SELECT end_cause FROM authz.agent_connections WHERE id=$1",
              [w.id],
            ),
          ).resolves.toEqual({ end_cause: "reuse" });

          for (const { access } of [w.first, w.next]) {
            await expect(request(db, w, { digest: access })).resolves.toEqual(
              refusedWith("credential"),
            );
          }

          await db.query("ROLLBACK TO SAVEPOINT reused");
        }

        await db.query(
          "UPDATE authz.service_accounts SET credential_epoch=1 WHERE id=$1",
          [w.agent.id],
        );
        await expect(
          (step === "code" ? exchange : rotate)(db, w),
        ).resolves.toEqual(credential);
        await expect(audit(w)).resolves.toMatchObject([
          { action: "agent_connected" },
          { action: "agent_request_refused", details: { cause: "reuse" } },
        ]);
        await expect(
          rotate(db, { ...w, next: pair() }, { digest: w.next.refresh }),
        ).resolves.toEqual(credential);
      }),
  );

  it.each([
    ["client", { client: "asym" }],
    ["redirect", { redirect: "https://client.example/other" }],
    ["challenge", { challenge: "B".repeat(43) }],
  ] as const)(
    "keeps a live connection when somebody shows its used code with another %s",
    (_name, ask) =>
      run(async (w) => {
        await exchange(db, w);
        await expect(exchange(db, w, ask)).resolves.toEqual(credential);
        await expect(audit(w)).resolves.toMatchObject([
          { action: "agent_connected" },
          {
            action: "agent_request_refused",
            token_id: w.id,
            details: { step: "code", cause: "reuse" },
          },
        ]);
        await expect(
          request(db, w, { digest: w.first.access }),
        ).resolves.toMatchObject({ rows: [{ refusal: null }] });
        await expect(rotate(db, w)).resolves.toMatchObject(issued);
      }),
  );

  it("answers at another address as it answers an unknown credential, whatever else is wrong", () =>
    run(async (w) => {
      const elsewhere = { address: "elsewhere.example" };

      const suspend =
        "UPDATE public.tenants SET status='suspended' WHERE id=$1";

      const lose =
        "UPDATE public.sites SET primary_domain=NULL WHERE tenant_id=$1";

      await switchOffAddressTriggers(db);
      await db.query("SAVEPOINT fresh");
      await db.query(suspend, [w.tenant]);
      await expect(exchange(db, w)).resolves.toEqual(paused);
      await expect(exchange(db, w, elsewhere)).resolves.toEqual(credential);
      await db.query("ROLLBACK TO SAVEPOINT fresh");
      await exchange(db, w);

      for (const [changes, ask, expected] of [
        [[suspend], elsewhere, { details: { cause: "address" } }],
        [[suspend, lose], {}, { details: { cause: "address" } }],
        [
          [TRIED_TWENTY_TIMES],
          elsewhere,
          {
            action: "agent_request_refused",
            details: { cause: "limit", reason: "credential" },
          },
        ],
        [
          [TRIED_TWENTY_TIMES, lose],
          {},
          {
            action: "agent_request_refused",
            details: { cause: "limit", reason: "credential" },
          },
        ],
        [
          [REFUSED_TWENTY_TIMES],
          elsewhere,
          { action: "agent_refresh_limit_reached" },
        ],
        [
          [REFUSED_TWENTY_TIMES, lose],
          {},
          { action: "agent_refresh_limit_reached" },
        ],
      ] as const) {
        await db.query("SAVEPOINT moved");

        for (const change of changes) {
          await db.query(change, [w.tenant]);
        }

        await expect(rotate(db, w, ask)).resolves.toEqual(credential);
        expect((await audit(w)).at(-1)).toMatchObject(expected);
        await db.query("ROLLBACK TO SAVEPOINT moved");
      }

      await expect(rotate(db, w)).resolves.toMatchObject(issued);
    }));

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

  it("checks a code's own lifetime and attempt limit", () =>
    run(async (w) => {
      await db.query(
        "UPDATE authz.agent_authorization_requests SET code_expires_at=clock_timestamp() WHERE id=$1",
        [w.id],
      );
      await expect(exchange(db, w)).resolves.toEqual(credential);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET code_expires_at=now()+interval '1 minute', tries=19, refused_tries=19 WHERE id=$1",
        [w.id],
      );
      await expect(exchange(db, w, { judge: true })).resolves.toEqual(
        credential,
      );
      await expect(exchange(db, w)).resolves.toEqual(credential);
      expect((await audit(w)).map(({ action }) => action)).toEqual([
        "agent_request_refused",
        "agent_request_refused",
        "agent_refresh_limit_reached",
      ]);
    }));

  it("checks today's authority without consuming a usable refresh token", () =>
    run(async (w) => {
      await exchange(db, w);

      for (const [change, answer, cause] of [
        [
          "UPDATE public.tenants SET status='suspended' WHERE id=$1",
          paused,
          "tenant_inactive",
        ],
        [
          "UPDATE public.tenants SET status='closed' WHERE id=$1",
          credential,
          "tenant_inactive",
        ],
        [
          "UPDATE authz.agent_connections SET host_generation=host_generation+1 WHERE tenant_id=$1",
          credential,
          "address",
        ],
        [
          "DELETE FROM authz.assignment_legal_entity_grants WHERE tenant_id=$1",
          right,
          "entity",
        ],
        [
          "DELETE FROM authz.service_account_capability_grants WHERE tenant_id=$1",
          right,
          "grant",
        ],
        [
          "UPDATE authz.agent_tokens SET refresh_expires_at=clock_timestamp() WHERE tenant_id=$1",
          credential,
          "credential_expired",
        ],
        [
          "UPDATE authz.agent_connections SET expires_at=clock_timestamp() WHERE tenant_id=$1",
          credential,
          "credential_expired",
        ],
      ] as const) {
        await db.query("SAVEPOINT changed");
        await db.query(change, [w.tenant]);
        await expect(rotate(db, w)).resolves.toEqual(answer);
        expect((await audit(w)).at(-1)).toMatchObject({
          action: "agent_request_refused",
          details: { cause },
        });
        await expect(
          one(
            db,
            "SELECT refresh_used_at FROM authz.agent_tokens WHERE connection_id=$1",
            [w.id],
          ),
        ).resolves.toEqual({ refresh_used_at: null });
        await db.query("ROLLBACK TO SAVEPOINT changed");
      }

      await db.query(
        "UPDATE authz.agent_tokens SET access_expires_at=now() WHERE connection_id=$1",
        [w.id],
      );
      await expect(rotate(db, w)).resolves.toMatchObject(issued);
    }));

  it.each(["code", "refresh"] as const)(
    "holds a %s to the epoch it was allowed at, and says why in the audit log alone",
    (step) =>
      run(async (w) => {
        if (step === "refresh") {
          await exchange(db, w);
        }

        for (const [cause, change] of [
          [
            "epoch_mismatch",
            async () => {
              await db.query(
                "UPDATE authz.service_accounts SET credential_epoch=1 WHERE id=$1",
                [w.agent.id],
              );
            },
          ],
          [
            "inactive",
            async () => {
              outcomeOf(await stopAgent(db, w.ben, w.agent.id));
            },
          ],
          [
            "owner_revoked",
            async () => {
              await endAssignment(db, w.ben, w.anna.assignment);
            },
          ],
        ] as const) {
          await db.query("SAVEPOINT over");
          await change();
          await role(db, null);
          await expect(
            (step === "code" ? exchange : rotate)(db, w),
          ).resolves.toEqual(credential);
          expect((await audit(w)).at(-1)).toMatchObject({
            action: "agent_request_refused",
            details: { step, cause, reason: "credential" },
          });
          await db.query("ROLLBACK TO SAVEPOINT over");
        }
      }),
  );

  it.each(["code", "refresh"] as const)(
    "issues nothing for a %s whose proof failed, although every right is there again",
    (step) =>
      run(async (w) => {
        if (step === "refresh") {
          await exchange(db, w);
        }

        const redeem = step === "code" ? exchange : rotate;
        await db.query("SAVEPOINT unproved");
        await db.query(PROOF_ALWAYS_REFUSES);
        await expect(redeem(db, w)).resolves.toEqual({
          ...paused,
          retry_after_seconds: 5,
        });
        expect((await audit(w)).at(-1)).toMatchObject({
          action: "agent_request_refused",
          details: { step, cause: "changed_meanwhile", reason: "wait" },
        });
        await db.query("ROLLBACK TO SAVEPOINT unproved");
        await expect(redeem(db, w)).resolves.toMatchObject(issued);
      }),
  );

  it("ends a connection whose refresh token was left unused past its end", () =>
    run(async (w) => {
      await exchange(db, w);
      await db.query(
        "UPDATE authz.agent_tokens SET refresh_expires_at=clock_timestamp() WHERE connection_id=$1",
        [w.id],
      );
      await enterAs(db, "tenant_guard", w.tenant);
      await expect(
        one(
          db,
          `SELECT s.cause, s.ended_at = t.refresh_expires_at AS dated
             FROM authz.agent_connections AS c
             JOIN authz.agent_tokens AS t ON t.connection_id = c.id
            CROSS JOIN LATERAL private.agent_connection_state(c) AS s
            WHERE c.id = $1`,
          [w.id],
        ),
      ).resolves.toEqual({ cause: "idle", dated: true });
      await expect(request(db, w, { digest: w.first.access })).resolves.toEqual(
        refusedWith("credential"),
      );
      expect((await audit(w)).at(-1)).toMatchObject({
        details: { cause: "credential_expired" },
      });
    }));

  it("requires only one live right and returns the whole scope, with both ends capped", () =>
    run(async (w) => {
      await db.query(
        "UPDATE authz.agent_authorization_requests SET capabilities=ARRAY['accounting.release','accounting.view'] WHERE id=$1",
        [w.id],
      );
      await expect(exchange(db, w)).resolves.toMatchObject({
        outcome: "issued",
        scope: ["accounting.release", "accounting.view"],
      });
      await db.query(
        "UPDATE authz.agent_connections SET expires_at=now()+interval '5 minutes' WHERE id=$1",
        [w.id],
      );
      await expect(rotate(db, w)).resolves.toMatchObject({ outcome: "issued" });
      await expect(
        one(
          db,
          `SELECT t.access_expires_at=c.expires_at AND t.refresh_expires_at=c.expires_at AS capped
      FROM authz.agent_tokens t JOIN authz.agent_connections c ON t.connection_id=c.id WHERE t.refresh_digest=$1`,
          [w.next.refresh],
        ),
      ).resolves.toEqual({ capped: true });
    }));

  it.each(["access", "refresh", "used"] as const)(
    "revokes by %s only for its own program and never reopens",
    (kind) =>
      run(async (w) => {
        await exchange(db, w);
        await rotate(db, w);
        const shown = kind === "used" ? w.first.refresh : w.next[kind];
        await expect(end(db, shown, "other")).resolves.toEqual({
          outcome: "done",
        });
        await expect(end(db, shown)).resolves.toEqual({ outcome: "done" });
        await expect(end(db, shown)).resolves.toEqual({ outcome: "done" });
        await expect(audit(w)).resolves.toMatchObject([
          { action: "agent_connected" },
          { action: "agent_request_refused", details: { cause: "client" } },
          { action: "agent_connection_ended", details: { cause: "client" } },
        ]);
        await expect(
          attempt(
            db,
            "UPDATE authz.agent_connections SET ended_at=NULL,end_cause=NULL WHERE id=$1",
            [w.id],
          ),
        ).resolves.toMatchObject({ code: "23514" });
        await expect(
          rotate(db, w, { digest: w.next.refresh }),
        ).resolves.toEqual(credential);
      }),
  );

  it("fails closed for browser roles, even the signed-in owner, on every entry", () =>
    run(async (w) => {
      for (const [sql, args] of [
        [CODE, [w.code, CLIENT, null, null, null, null, null]],
        [REFRESH, [w.first.refresh, CLIENT, null, null, null]],
        [REVOKE_TOKEN, [w.first.refresh, CLIENT]],
        ["SELECT public.trim_agent_credentials($1)", [1]],
        [
          "SELECT tenant_guard.exchange_agent_code($1,$2,$3,NULL,NULL,NULL,NULL,NULL)",
          [w.tenant, w.code, CLIENT],
        ],
        [
          "SELECT tenant_guard.exchange_agent_refresh($1,$2,$3,NULL,NULL,NULL)",
          [w.tenant, w.first.refresh, CLIENT],
        ],
        [
          "SELECT tenant_guard.end_agent_connection_by_token($1,$2,$3)",
          [w.tenant, w.first.access, CLIENT],
        ],
      ] as const) {
        await expect(
          asCaller(db, w.anna, sql, [...args]),
        ).resolves.toMatchObject({ code: "42501" });

        for (const who of ["anon", "authenticated"]) {
          await enterAs(db, who, w.tenant);
          await expect(attempt(db, sql, [...args])).resolves.toMatchObject({
            code: "42501",
          });
        }
      }

      await enterAs(db, "service_role", w.tenant);

      for (const sql of [
        "SELECT * FROM authz.agent_authorization_requests",
        "SELECT assignment_id FROM authz.agent_authorization_requests",
        "SELECT refused_tries FROM authz.agent_authorization_requests",
        "SELECT refresh_expires_at FROM authz.agent_tokens",
        "SELECT refused_tries FROM authz.agent_tokens",
        "SELECT refused_tries_since FROM authz.agent_tokens",
        "SELECT private.agent_client_host('asym')",
      ]) {
        await expect(attempt(db, sql)).resolves.toMatchObject({
          code: "42501",
        });
      }
    }));

  it("keeps one unused refresh digest and refuses incomplete requests, malformed digests and cross-tenant anchors", () =>
    run(async (w) => {
      const south = await otherOrganization(db);
      const constraintCode: unknown = expect.stringMatching(/^235(?:03|14)$/);

      for (const values of [
        { code_digest: randomBytes(31) },
        { code_challenge: "x".repeat(43) },
        { client_name: "x\u202E" },
        { client_state: "\n" },
        { client_read_at: null },
        { decision: null },
        { decision: "refused" },
        { legal_entity_id: south.entity },
        { tenant_id: south.tenant },
        { capabilities: [] },
        { code_expires_at: "infinity" },
        { refused_tries: -1 },
      ]) {
        await db.query("SAVEPOINT invalid");
        await expect(
          addRow(db, "authz.agent_authorization_requests", {
            ...w.row,
            id: randomUUID(),
            code_digest: randomBytes(32),
            ...values,
          }),
        ).rejects.toMatchObject({
          code: constraintCode,
        });
        await db.query("ROLLBACK TO SAVEPOINT invalid");
      }

      await exchange(db, w);

      for (const [values, code] of [
        [{ refresh_digest: randomBytes(32) }, "23505"],
        [{ refresh_digest: randomBytes(31) }, "23514"],
        [
          {
            refresh_digest: randomBytes(32),
            refresh_used_at: new Date(),
            refused_tries: -1,
          },
          "23514",
        ],
        [
          {
            refresh_digest: randomBytes(32),
            refresh_used_at: new Date(),
            refused_tries: 1,
            refused_tries_since: null,
          },
          "23514",
        ],
        [
          {
            refresh_digest: randomBytes(32),
            refresh_used_at: new Date(),
            refused_tries: 0,
            refused_tries_since: new Date(),
          },
          "23514",
        ],
        [
          {
            refresh_digest: randomBytes(32),
            refresh_used_at: new Date(),
            refused_tries: 1,
            refused_tries_since: "infinity",
          },
          "23514",
        ],
      ] as const) {
        await db.query("SAVEPOINT invalid");
        await expect(
          addRow(db, "authz.agent_tokens", {
            tenant_id: w.tenant,
            connection_id: w.id,
            access_digest: randomBytes(32),
            access_expires_at: inMinutes(10),
            refresh_expires_at: inMinutes(15),
            ...values,
          }),
        ).rejects.toMatchObject({ code });
        await db.query("ROLLBACK TO SAVEPOINT invalid");
      }
    }));

  it.each([null, 0, -1, 10_001])(
    "cleans up in batches of 1 to 10000 rows, not %s",
    (limit) =>
      run(async (w) => {
        await enterAs(db, "service_role", w.tenant);
        await expect(
          attempt(db, "SELECT public.trim_agent_credentials($1)", [limit]),
        ).resolves.toMatchObject({ ok: false, code: "22023" });
      }),
  );

  it("keeps the evidence through the replay period and limits a batch across both tables", () =>
    run(async (w) => {
      await db.query(`
        SET LOCAL plan_cache_mode = force_custom_plan;
        SET LOCAL enable_hashjoin = off;
        SET LOCAL enable_mergejoin = off;
        SET LOCAL enable_material = off;
        SET LOCAL enable_indexscan = off;
        SET LOCAL enable_bitmapscan = off;
      `);
      await db.query("SAVEPOINT request");
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '1 day' WHERE id=$1",
        [w.id],
      );

      const trim = async (limit: number) => {
        await enterAs(db, "service_role", "");

        const { removed } = await one(
          db,
          "SELECT public.trim_agent_credentials($1) AS removed",
          [limit],
        );

        await role(db, null);

        return removed;
      };

      await expect(trim(1)).resolves.toBe(0);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '25 hours' WHERE id=$1",
        [w.id],
      );
      await db.query("ANALYZE authz.agent_authorization_requests");
      const newer = await allowed(db);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '24 hours 30 minutes' WHERE id=$1",
        [newer.id],
      );
      await expect(trim(1)).resolves.toBe(1);
      await expect(
        one(
          db,
          "SELECT id FROM authz.agent_authorization_requests WHERE id=$1",
          [newer.id],
        ),
      ).resolves.toEqual({ id: newer.id });
      await expect(trim(1)).resolves.toBe(1);
      await db.query("ROLLBACK TO SAVEPOINT request");
      await exchange(db, w);
      await rotate(db, w);
      await end(db, w.first.refresh);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
        [w.id],
      );
      await expect(trim(100)).resolves.toBe(0);
      await db.query("ROLLBACK TO SAVEPOINT request");
      await exchange(db, w);
      await db.query("ANALYZE authz.agent_connections, authz.agent_tokens");
      await rotate(db, w);
      await db.query(
        "UPDATE authz.agent_authorization_requests SET expires_at=now()-interval '200 days' WHERE id=$1",
        [w.id],
      );
      await db.query(
        "UPDATE authz.agent_connections SET expires_at=now()-interval '90 days' WHERE id=$1",
        [w.id],
      );
      await expect(trim(100)).resolves.toBe(0);
      await db.query(
        "UPDATE authz.agent_connections SET expires_at=now()-interval '91 days' WHERE id=$1",
        [w.id],
      );
      await expect(trim(2)).resolves.toBe(2);
      await expect(trim(2)).resolves.toBe(1);
      await expect(trim(2)).resolves.toBe(0);
      await expect(
        one(db, "SELECT id FROM authz.agent_connections WHERE id=$1", [w.id]),
      ).resolves.toEqual({ id: w.id });
    }));

  it("propagates a missing grant and rolls back a bad replacement pair", () =>
    run(async (w) => {
      await exchange(db, w);
      await db.query("SAVEPOINT missing");
      await db.query(
        "REVOKE EXECUTE ON FUNCTION tenant_guard.lock_live_agent(uuid,uuid,uuid,bigint,text) FROM tenant_guard",
      );
      await enterAs(db, "service_role", "");

      const values = [
        w.first.refresh,
        CLIENT,
        w.website.host,
        w.next.access,
        w.next.refresh,
      ];

      await expect(attempt(db, REFRESH, values)).resolves.toMatchObject({
        ok: false,
        code: "42501",
      });
      await db.query("ROLLBACK TO SAVEPOINT missing");
      await enterAs(db, "service_role", "");
      await expect(
        attempt(db, REFRESH, [...values.slice(0, 4), w.next.access]),
      ).resolves.toMatchObject({ ok: false, code: "22023" });
      await expect(rotate(db, w)).resolves.toMatchObject(issued);
    }));

  it("refuses to destroy consent or issue records on rollback", () =>
    run(async (w) => {
      await expect(attempt(db, exchangesBackward())).resolves.toMatchObject({
        code: "55000",
      });
      await exchange(db, w);
      await db.query(
        "DELETE FROM authz.agent_authorization_requests WHERE id=$1",
        [w.id],
      );
      await expect(attempt(db, exchangesBackward())).resolves.toMatchObject({
        code: "55000",
      });
    }));

  it("restores the earlier proof and privileges, refuses legacy tokens, and replays on an empty table", () =>
    inTx(db, async () => {
      const functions = async () =>
        readRows(
          (
            await db.query(`SELECT p.oid::regprocedure::text AS name, pg_get_functiondef(p.oid) AS body,
      p.proowner::regrole::text AS owner, p.proacl::text AS grants, obj_description(p.oid,'pg_proc') AS comment
      FROM pg_proc p WHERE p.pronamespace IN ('private'::regnamespace,'tenant_guard'::regnamespace,'public'::regnamespace,'authz'::regnamespace)
      AND p.prokind='f' AND p.proname ~ 'agent' ORDER BY 1`)
          ).rows,
        );

      const after = await functions();
      await db.query(exchangesBackward());
      await expect(
        one(
          db,
          `SELECT to_regclass('authz.agent_authorization_requests') AS requests,
      has_table_privilege('tenant_guard','authz.agent_tokens','INSERT') AS issue,
      has_column_privilege('tenant_guard','authz.agent_connections','end_cause','UPDATE') AS close,
      has_column_privilege('tenant_guard','authz.agent_connections','ended_at','UPDATE') AS lock`,
        ),
      ).resolves.toEqual({
        requests: null,
        issue: false,
        close: false,
        lock: true,
      });
      await db.query("SAVEPOINT old");
      const w = await books(db);

      const { id } = await addRow(
        db,
        "authz.agent_connections",
        connectionRow(w),
      );

      await addRow(db, "authz.agent_tokens", {
        tenant_id: w.tenant,
        connection_id: id,
        access_digest: randomBytes(32),
        access_expires_at: inMinutes(5),
      });
      await expect(attempt(db, exchangesForward())).resolves.toMatchObject({
        code: "55000",
      });
      await db.query("ROLLBACK TO SAVEPOINT old");
      await db.query(exchangesForward());
      await expect(functions()).resolves.toEqual(after);
      await expect(exchange(db, await allowed(db))).resolves.toMatchObject(
        issued,
      );
    }));

  const trim = async (limit: number) => {
    await enterAs(db, "service_role", "");

    const { removed } = await one(
      db,
      "SELECT public.trim_agent_credentials($1) AS removed",
      [limit],
    );

    await role(db, null);

    return removed;
  };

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
