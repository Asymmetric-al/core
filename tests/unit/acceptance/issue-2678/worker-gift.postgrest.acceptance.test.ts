import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  database,
  required,
  service,
  url,
} from "./identity-keys.postgrest-fixture";
import { readColumn, readInteger } from "../../../fixtures/pg-results";

const PEOPLE = ["worker", "split"] as const;

type Person = (typeof PEOPLE)[number];

describe.skipIf(!required && ![url, database, service].some(Boolean))(
  "AL-2678 WP5 rest 2a, fix rounds F1 and F5: begin_donation_saga stores a gift on the donor the login reaches, also through its sole worker row, replays a key as that gift, and refuses a login whose Party has no donor while it holds one on another Party (real PostgREST) (D-18, AL-2681 part C-2a: POST /api/donations and GraphQL createDonation are retired, so the route cases go and the SQL cases stay) (D-18, AL-2681 WP8b: the saga is dropped, so through PostgREST its RPC is not found, PGRST202, and stores nothing)",
  () => {
    const TA = randomUUID();

    const k = Object.fromEntries(
      [
        "pWorker",
        "pTo",
        "worker",
        "to",
        "dWorker",
        "pSplitLink",
        "pSplitOwn",
        "dSplit",
      ].map((key) => [key, randomUUID()]),
    ) as Record<string, string>;

    const user = {} as Record<Person, string>;
    const db = new Client({ connectionString: database });

    const api = (path: string, init: RequestInit) =>
      fetch(`${url}/${path}`, {
        ...init,
        headers: {
          apikey: service!,
          Authorization: `Bearer ${service}`,
          "Content-Type": "application/json",
        },
      });

    const begin = async (who: string, key: string) => {
      const response = await fetch(`${url}/rest/v1/rpc/begin_donation_saga`, {
        method: "POST",
        headers: {
          apikey: service!,
          Authorization: `Bearer ${service}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          p_tenant_id: TA,
          p_profile_id: user[who as Person] ?? who,
          p_actor_user_id: user[who as Person] ?? who,
          p_missionary_id: k.to,
          p_fund_id: null,
          p_amount: 2500,
          p_currency: "usd",
          p_idempotency_key: key,
          p_ip_address: null,
          p_user_agent: null,
        }),
      });

      const answer = (await response.json()) as {
        donation_id?: string;
        replayed?: boolean;
        code?: string;
        message?: string;
      };

      return response.ok
        ? {
            ok: true as const,
            id: answer.donation_id,
            replayed: answer.replayed,
          }
        : { ok: false as const, code: answer.code, message: answer.message };
    };

    const stored = async (key: string) =>
      (
        await db.query<{ donation_id: string; donor_id: string }>(
          `select o.donation_id, d.donor_id
             from public.donation_saga_outbox o
             join public.donations d on d.id = o.donation_id
            where o.tenant_id = $1 and o.idempotency_key = $2`,
          [TA, key],
        )
      ).rows;

    async function prepareWorkerGifts() {
      if (
        !url ||
        !database ||
        !service ||
        ![url, database].every((value) =>
          ["localhost", "127.0.0.1", "[::1]"].includes(new URL(value).hostname),
        )
      ) {
        throw new Error("A disposable local Supabase stack is required");
      }

      for (const who of PEOPLE) {
        const created = await api("auth/v1/admin/users", {
          method: "POST",
          body: JSON.stringify({
            email: `wp5rest2-gift-${who}-${TA}@example.test`,
            password: randomUUID(),
            email_confirm: true,
          }),
        });

        expect(created.ok, `Auth fixture ${who}: ${created.status}`).toBe(true);
        user[who] = (await created.json()).id;
      }

      await db.connect();
      await db.query("begin");

      try {
        await db.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'WP5 rest gift', 'wp5rest2-gift-' || $1::text)",
          [TA],
        );
        await db.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'A', 'US', 'usd', 'A')",
          [TA],
        );
        await db.query(
          "delete from authz.memberships where user_id = any($1::uuid[])",
          [Object.values(user)],
        );

        for (const who of PEOPLE) {
          await db.query(
            "insert into authz.memberships (id, user_id, tenant_id, role) values ($1, $2, $3, 'donor')",
            [randomUUID(), user[who], TA],
          );
        }

        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $3, 'Worker'), ($2, $3, 'Recipient')",
          [k.pWorker, k.pTo, TA],
        );
        await db.query(
          "insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values ($1, $3, $4, $5, $3), ($2, $3, $6, null, $3)",
          [k.worker, k.to, TA, k.pWorker, user.worker, k.pTo],
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, profile_id, name, email) values ($1, $2, $3, null, 'Worker as donor', null)",
          [k.dWorker, TA, k.pWorker],
        );
        await db.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $3, 'Split linked'), ($2, $3, 'Split own')",
          [k.pSplitLink, k.pSplitOwn, TA],
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, profile_id, name, email) values ($1, $2, $3, $4, 'Split donor', $5)",
          [
            k.dSplit,
            TA,
            k.pSplitOwn,
            user.split,
            `wp5rest2-gift-split-${TA}@example.test`,
          ],
        );
        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'account_claim')",
          [TA, user.split, k.pSplitLink],
        );
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      }
    }

    beforeAll(prepareWorkerGifts);

    async function cleanUpWorkerGifts() {
      try {
        await db.query("begin");

        for (const table of [
          "donation_saga_outbox",
          "audit_logs",
          "donations",
          "giving_target_entity_locks",
          "account_links",
          "missionaries",
          "donors",
          "parties",
          "legal_entities",
        ]) {
          await db.query(`delete from public.${table} where tenant_id = $1`, [
            TA,
          ]);
        }

        await db.query("delete from authz.memberships where tenant_id = $1", [
          TA,
        ]);
        await db.query("delete from public.tenants where id = $1", [TA]);
        await db.query("commit");
      } catch (error) {
        await db.query("rollback");
        throw error;
      } finally {
        await db.end();
        const failures: string[] = [];

        for (const id of PEOPLE.map((who) => user[who])) {
          if (id) {
            const deleted = await api(`auth/v1/admin/users/${id}`, {
              method: "DELETE",
            });

            if (!deleted.ok) {
              failures.push(`${id}: ${deleted.status}`);
            }
          }
        }

        expect(failures, "auth users the fixture could not delete").toEqual([]);
      }
    }

    afterAll(cleanUpWorkerGifts);

    it("begin_donation_saga, dropped by WP8b, is not found through PostgREST for the worker (PGRST202) and stores no gift on the worker Party's donor (at the base it stored one gift there and replayed its key)", async () => {
      const key = `worker-${randomUUID()}`;
      const answer = await begin("worker", key);
      expect(answer).toMatchObject({ ok: false, code: "PGRST202" });
      await expect(stored(key)).resolves.toEqual([]);
    });

    it("begin_donation_saga, dropped by WP8b, is not found through PostgREST for a login whose Party has no donor while it holds one on another Party (PGRST202) and stores nothing (21000 at the base, fix round F5)", async () => {
      const refusal = await begin("split", `split-${randomUUID()}`);
      expect(refusal).toMatchObject({ ok: false, code: "PGRST202" });
      expect(
        readInteger(
          readColumn(
            (
              await db.query(
                "select count(*)::int n from public.donations where tenant_id = $1 and donor_id = $2",
                [TA, k.dSplit],
              )
            ).rows[0],
            "n",
          ),
        ),
      ).toBe(0);
    });
  },
);
