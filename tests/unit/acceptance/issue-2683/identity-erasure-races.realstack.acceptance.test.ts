import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { describe, expect, it, test } from "vitest";

import {
  answer,
  answered,
  erase,
  said,
  setting,
  value,
} from "./identity-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOrSettles,
} from "../issue-2678/harness";
import { readRowId } from "../issue-2681/postgres-result";
import { asCaller, staff, uniqueEmail } from "../issue-2681/wp8a-rest1-harness";
import { commitment } from "../issue-2685/monthly-commitment-fixture";
import { copyOfDatabase } from "../shared/database-copy";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("AL-2683 erasure beside other staff work", () => {
  it.each([
    { gift: "pending", owedBeforeTheWait: 1 },
    { gift: "active", owedBeforeTheWait: 0 },
  ])(
    "refuses a Party that staff make an organization while the erasure waits, and undoes the stop of its $gift gift",
    async ({ gift, owedBeforeTheWait }) => {
      const copy = await copyOfDatabase();
      const classifier = new Client({ connectionString: copy.url });
      const eraser = new Client({ connectionString: copy.url });
      const observer = new Client({ connectionString: copy.url });
      const dbs = [classifier, eraser, observer];

      try {
        await Promise.all(dbs.map((db) => db.connect()));
        await classifier.query("begin");
        const { A, admin } = await setting(classifier);
        const nonAdministrator = await staff(classifier, A, "development");
        const party = randomUUID();
        await classifier.query(
          "INSERT INTO public.parties (id, tenant_id, display_name, tags) VALUES ($1, $2, 'Grace Chapel', ARRAY['choir'])",
          [party, A.tenant],
        );

        const { rows } = await classifier.query(
          "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, 'Grace Chapel', $3) RETURNING id",
          [A.tenant, party, uniqueEmail("chapel")],
        );

        const donor = readRowId(rows[0]);

        const { group } = await commitment(classifier, A, {
          donor,
          status: gift,
        });

        await classifier.query("commit");

        const holder = await backendPid(classifier);
        const waiter = await backendPid(eraser);

        const partyNow = async () =>
          answer.parse(
            await value(
              observer,
              "jsonb_build_object('kind', p.party_kind, 'name', p.display_name, 'tags', p.tags, 'erased', EXISTS (SELECT 1 FROM private.erased_parties AS e WHERE e.party_id = p.id)) FROM public.parties AS p WHERE p.id = $1",
              [party],
            ),
          );

        await expect(partyNow()).resolves.toMatchObject({ kind: null });

        await classifier.query("begin");
        expect(
          answered(
            await asCaller(
              classifier,
              nonAdministrator,
              "SELECT public.set_crm_party_kind($1, ARRAY[$2]::uuid[], 'org', 'church') AS r",
              [A.tenant, party],
            ),
          ),
        ).toMatchObject({ records: [{ outcome: "changed" }] });

        await eraser.query("begin");
        const call = erase(eraser, admin, party);
        const state = await waitsOrSettles(observer, call, waiter, holder);

        const owedWhileWaiting = await value(
          observer,
          "count(*)::int FROM pg_locks AS l WHERE l.pid = $1 AND l.granted AND l.mode = 'RowExclusiveLock' AND l.relation = 'private.identity_obligations'::regclass",
          [waiter],
        );

        await classifier.query("commit");
        const result = await call;
        await eraser.query("commit");

        expect(said(result)).toBe("party_is_not_a_person");
        expect(result).toMatchObject({ ok: false, code: "22023" });
        expect(state).toBe("waiting");
        expect(owedWhileWaiting).toBe(owedBeforeTheWait);
        await expect(partyNow()).resolves.toEqual({
          kind: "org",
          name: "Grace Chapel",
          tags: ["choir"],
          erased: false,
        });
        await expect(
          value(
            observer,
            "jsonb_build_object('owed', (SELECT count(*) FROM private.identity_obligations), 'erasures', (SELECT count(*) FROM private.person_erasures), 'cancels', (SELECT count(*) FROM public.recurring_provider_ops WHERE group_id = $1), 'gift', (SELECT commitment_status FROM public.recurring_groups WHERE id = $1))",
            [group],
          ),
        ).resolves.toEqual({ owed: 0, erasures: 0, cancels: 0, gift });
      } finally {
        await Promise.allSettled(dbs.map((db) => db.end()));
        await copy.drop();
      }
    },
    90_000,
  );
});
