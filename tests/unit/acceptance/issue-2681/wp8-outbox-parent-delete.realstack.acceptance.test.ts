import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  grant,
  guardIntake,
  inTx,
  legacySagaGift,
  refusal,
  role,
  seedTwoTenants,
} from "./wp8a-p2r1a-harness";
import { migrationBody } from "../issue-2674/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8 donation outbox parent deletion",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    function inTxWithoutVacuum(run: () => Promise<void>) {
      return inTx(db, async () => {
        await db.query(`SET LOCAL lock_timeout = '5s';
          LOCK TABLE public.donations, public.donation_saga_outbox
          IN SHARE UPDATE EXCLUSIVE MODE`);
        await run();
      });
    }

    async function donationKeys() {
      return (
        await db.query<{ oid: number; name: string; definition: string }>(
          `SELECT oid, quote_ident(conname) AS name, pg_get_constraintdef(oid) AS definition
           FROM pg_catalog.pg_constraint
          WHERE conrelid = 'public.donation_saga_outbox'::regclass
            AND confrelid = 'public.donations'::regclass AND contype = 'f'
          ORDER BY conname = 'donation_saga_outbox_donation_id_fkey', conname`,
        )
      ).rows;
    }

    const swap = migrationBody(
      "supabase/migrations/20270157020000_wp8_outbox_donation_cascade.sql",
    );

    const validate = migrationBody(
      "supabase/migrations/20270157020100_validate_wp8_outbox_donation_cascade.sql",
    );

    it.each([
      ["donations", "SELECT 1 FROM public.donations LIMIT 1"],
      [
        "donation_saga_outbox",
        "UPDATE public.donation_saga_outbox SET status = status WHERE false",
      ],
      [
        "donations",
        "SELECT 1 FROM public.donations, public.donation_saga_outbox LIMIT 1",
      ],
    ])(
      "refuses immediately at %s, parent first, when another transaction holds %s",
      async (table, holder) => {
        const busy = new Client({ connectionString: ADMIN_URL });
        await busy.connect();

        try {
          await inTxWithoutVacuum(async () => {
            await inTx(busy, async () => {
              await busy.query(holder);
              await expect(db.query(swap)).rejects.toMatchObject({
                code: "55P03",
                message: `could not obtain lock on relation "public.${table}"`,
              });
            });
          });
        } finally {
          await busy.end();
        }
      },
    );

    it("replaces only the tenant key and leaves only that key for the later validation", () =>
      inTxWithoutVacuum(async () => {
        const tenant = "donation_saga_outbox_donation_same_tenant_fk";
        const before = await donationKeys();
        await db.query(swap);
        const swapped = await donationKeys();
        expect(swapped.filter((key) => key.name !== tenant)).toEqual(
          before.filter((key) => key.name !== tenant),
        );
        const replacement = swapped.find((key) => key.name === tenant);
        expect(replacement?.definition).toMatch(/ON DELETE CASCADE NOT VALID$/);
        await db.query(validate);
        await expect(donationKeys()).resolves.toEqual(
          before.map((key) =>
            key.name === tenant ? { ...key, oid: replacement?.oid } : key,
          ),
        );
      }));

    it("keeps all four validated immediate MATCH SIMPLE keys, with deletes cascading only on ID and tenant and no update cascade", () =>
      inTx(db, async () => {
        await db.query("SET LOCAL search_path = pg_catalog");
        const keys = await donationKeys();
        expect(
          Object.fromEntries(keys.map((k) => [k.name, k.definition])),
        ).toEqual({
          donation_saga_outbox_donation_id_fkey:
            "FOREIGN KEY (donation_id) REFERENCES public.donations(id) ON DELETE CASCADE",
          donation_saga_outbox_donation_same_tenant_fk:
            "FOREIGN KEY (tenant_id, donation_id) REFERENCES public.donations(tenant_id, id) ON DELETE CASCADE",
          donation_saga_outbox_account_fk:
            "FOREIGN KEY (tenant_id, donation_id, provider_account_ref, livemode) REFERENCES public.donations(tenant_id, id, provider_account_ref, livemode)",
          donation_saga_outbox_intake_amount_fk:
            "FOREIGN KEY (tenant_id, donation_id, provider_account_ref, livemode, checkout_amount, currency) REFERENCES public.donations(tenant_id, id, provider_account_ref, livemode, amount, currency)",
        });
      }));

    const history = (tenant: string) =>
      db.query(
        `SELECT to_jsonb(d) AS gift, to_jsonb(o) AS operation
         FROM public.donations d JOIN public.donation_saga_outbox o
           ON o.tenant_id = d.tenant_id AND o.donation_id = d.id
         WHERE d.tenant_id = $1 ORDER BY d.id`,
        [tenant],
      );

    it.each(["first", "last"])(
      "deleting a legacy gift preserves the other tenant's gift and history with the single-column key created %s",
      (order) =>
        inTxWithoutVacuum(async () => {
          await grant(db, [
            "GRANT SELECT, DELETE ON public.donations TO service_role",
          ]);
          const keys = await donationKeys();

          for (const key of order === "first" ? keys.reverse() : keys) {
            await db.query(
              `ALTER TABLE public.donation_saga_outbox
               DROP CONSTRAINT ${key.name}, ADD CONSTRAINT ${key.name} ${key.definition}`,
            );
          }

          const { A, B } = await seedTwoTenants(db);
          const gift = await legacySagaGift(db, A.tenant);
          const retained = await legacySagaGift(db, A.tenant);
          const other = await legacySagaGift(db, B.tenant, 5700);
          const before = await history(B.tenant);
          expect(before.rows).toMatchObject([
            {
              gift: { id: other.donation_id },
              operation: { id: other.outbox_id },
            },
          ]);
          await db.query(
            `INSERT INTO public.gift_receipt_records (tenant_id, donation_id, receipt_number, status)
             VALUES ($1, $2, gen_random_uuid()::text, 'processing')`,
            [A.tenant, retained.donation_id],
          );
          await role(db, "service_role");

          const deleted = await db.query(
            "DELETE FROM public.donations WHERE id = $1 RETURNING id",
            [gift.donation_id],
          );

          expect(deleted.rows).toEqual([{ id: gift.donation_id }]);

          const restricted = await attempt(
            db,
            "DELETE FROM public.donations WHERE id = $1",
            [retained.donation_id],
          );

          expect(restricted).toMatchObject({
            code: "23503",
            constraint: "gift_receipt_records_donation_id_fkey",
          });
          await role(db, null);
          expect((await history(B.tenant)).rows).toEqual(before.rows);

          const remaining = await db.query(
            "SELECT id, donation_id, provider_account_ref, livemode FROM public.donation_saga_outbox WHERE tenant_id = $1",
            [A.tenant],
          );

          expect(remaining.rows).toEqual([
            {
              id: retained.outbox_id,
              donation_id: retained.donation_id,
              provider_account_ref: null,
              livemode: null,
            },
          ]);
        }),
    );

    it("keeps provider evidence sealed and rolls back a mixed delete blocked by a protected intake", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const gift = await legacySagaGift(db, A.tenant);
        const intake = await guardIntake(db, A);
        const before = await history(A.tenant);
        expect(before.rows).toHaveLength(2);

        const direct = await attempt(
          db,
          "DELETE FROM public.donation_saga_outbox WHERE id = $1",
          [intake.operationId],
        );

        expect(refusal(direct)).toBe("23514 provider_request_sealed");

        const mixed = await attempt(
          db,
          "DELETE FROM public.donations WHERE id IN ($1, $2)",
          [gift.donation_id, intake.donationId],
        );

        expect(refusal(mixed)).toBe("23514 donation_line_intake_sealed");
        expect((await history(A.tenant)).rows).toEqual(before.rows);
      }));
  },
);
