import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import {
  CHALLENGE,
  CLIENT,
  REDIRECT,
  allowed,
  issued,
} from "./agent-exchange-harness";
import type { Allowed } from "./agent-exchange-harness";
import { request } from "./agent-proof-harness";
import { requireLocalStack } from "./local-stack";
import { one } from "./nhi-harness";

const url = process.env.WP3_TENANT_IT_URL;
const database = process.env.WP3_TENANT_IT_DATABASE_URL;
const service = process.env.WP3_TENANT_IT_SERVICE_KEY;
const present = [url, database, service].every(Boolean);

test.runIf(present || process.env.GITHUB_JOB === "local-supabase")(
  "the job supplies all three local stack settings",
  () => expect(present).toBe(true),
);

test.each([
  ["another address", "https://db.example.com", "postgres://127.0.0.1/app"],
  ["another database", "http://127.0.0.1", "postgres://db.example.com/app"],
  [
    "another host behind a local address",
    "http://127.0.0.1",
    "postgres://127.0.0.1/app?host=db.example.com",
  ],
  ["a socket", "http://127.0.0.1", "postgres://127.0.0.1/app?host=%2Ftmp"],
  ["no address", undefined, "postgres://127.0.0.1/app"],
])("refuses %s before it connects", (_name, address, connectionString) => {
  expect(() =>
    requireLocalStack(address, new Client({ connectionString })),
  ).toThrow("A disposable local Supabase stack is required");
});

test.each(["localhost", "127.0.0.1", "[::1]"])("takes %s", (host) => {
  expect(() =>
    requireLocalStack(
      `http://${host}:54321`,
      new Client({ connectionString: `postgres://${host}:54322/app` }),
    ),
  ).not.toThrow();
});

const digest = (bytes: Buffer) => `\\x${bytes.toString("hex")}`;

describe.skipIf(!present)(
  "AL-2898 credential lifetimes through PostgREST",
  () => {
    const db = new Client({ connectionString: database });

    let fixture: Allowed | undefined;

    beforeAll(async () => {
      requireLocalStack(url, db);
      await db.connect();
      await db.query("BEGIN");
      fixture = await allowed(db);
      await db.query("COMMIT");
    }, 60_000);

    afterAll(async () => {
      await db.query("ROLLBACK");

      if (fixture) {
        await removeTenantsAndLogins(db, {
          tenants: [fixture.tenant],
          users: [fixture.anna.user, fixture.ben.user],
        });
      }

      await db.end();
    }, 60_000);

    const rpc = async (name: string, body: Record<string, string>) => {
      if (!service) {
        throw new Error("Missing disposable local service key");
      }

      const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: {
          apikey: service,
          authorization: `Bearer ${service}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
        redirect: "error",
      });

      expect(response.status).toBe(200);

      return (await response.json()) as unknown;
    };

    it("allows an ending to wait out a five-second request and commits it", async () => {
      const w = fixture;

      if (!w) {
        throw new Error("The local exchange setup did not finish");
      }

      const common = { p_client_id: CLIENT, p_address: w.website.host };

      await expect(
        rpc("exchange_agent_code", {
          ...common,
          p_code_digest: digest(w.code),
          p_redirect_uri: REDIRECT,
          p_challenge: CHALLENGE,
          p_access_digest: digest(w.first.access),
          p_refresh_digest: digest(w.first.refresh),
        }),
      ).resolves.toMatchObject(issued);
      await expect(
        rpc("exchange_agent_refresh", {
          ...common,
          p_refresh_digest: digest(w.first.refresh),
          p_access_digest: digest(w.next.access),
          p_new_refresh_digest: digest(w.next.refresh),
        }),
      ).resolves.toMatchObject(issued);
      await db.query("BEGIN");
      await expect(
        request(db, w, { digest: w.first.access }),
      ).resolves.toMatchObject({ rows: [{ refusal: null }] });

      const ending = rpc("end_agent_connection_by_token", {
        p_digest: digest(w.first.refresh),
        p_client_id: CLIENT,
      });

      await db.query(`RESET ROLE;
        DO $$
        BEGIN
          FOR i IN 1..400 LOOP
            PERFORM pg_stat_clear_snapshot();
            IF EXISTS (SELECT 1 FROM pg_stat_activity
                        WHERE pg_backend_pid() = ANY (pg_blocking_pids(pid))) THEN
              PERFORM pg_sleep(5.05);
              RETURN;
            END IF;
            PERFORM pg_sleep(0.01);
          END LOOP;
          RAISE EXCEPTION 'The revocation did not wait for the proof';
        END;
        $$;
        COMMIT;`);
      await expect(ending).resolves.toEqual({ outcome: "done" });
      await expect(
        one(db, "SELECT end_cause FROM authz.agent_connections WHERE id=$1", [
          w.id,
        ]),
      ).resolves.toEqual({ end_cause: "client" });
    }, 30_000);
  },
);
