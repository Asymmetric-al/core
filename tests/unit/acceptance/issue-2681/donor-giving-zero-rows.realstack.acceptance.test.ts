import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { addPartnerHarness } from "../issue-2678/add-partner.harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  apply,
  asCaller,
  attempt,
  claim,
  claimEvent,
  enqueue,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  paymentIntent,
  person,
  removeTwoTenants,
  replica,
  report,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side } from "./wp8a-rest2a-harness";
import {
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

const MIGRATION =
  "supabase/migrations/20270197010000_al2681_donor_giving_zero_rows.sql";

const AFTER = "private.donor_giving_after_donors()";
const BEFORE_DELETE = "private.donor_giving_before_donor_delete()";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const REQUEST_ROLES = [
  "anon",
  "authenticated",
  "service_role",
  "tenant_guard",
] as const;

const FIGURES = `tenant_id::text, donor_id::text, currency, designated_cents::text, fee_cover_cents::text,
  gift_count::text, named_designated_cents::text, named_fee_cover_cents::text, named_gift_count::text,
  last_gift_date::text, last_gift_id::text, last_designated_cents::text, last_fee_cover_cents::text,
  named_last_gift_date::text, named_last_gift_id::text, named_last_designated_cents::text,
  named_last_fee_cover_cents::text, ready`;

const read = (file: string) => readFileSync(file, "utf-8");

const upOf = (file: string) => {
  const sql = read(file);

  return sql.slice(
    sql.indexOf("\nBEGIN;\n") + "\nBEGIN;\n".length,
    sql.lastIndexOf("\nCOMMIT;"),
  );
};

const downOf = (file: string) => {
  const body =
    /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
      .exec(read(file))?.[1]
      ?.replaceAll(/^-- ?/gm, "");

  if (!body) {
    throw new Error(`${file} has no Down block`);
  }

  return body;
};

const zero = (tenant: string, donor: string, currency = "usd") => ({
  tenant_id: tenant,
  donor_id: donor,
  currency,
  designated_cents: "0",
  fee_cover_cents: "0",
  gift_count: "0",
  named_designated_cents: "0",
  named_fee_cover_cents: "0",
  named_gift_count: "0",
  last_gift_date: null,
  last_gift_id: null,
  last_designated_cents: null,
  last_fee_cover_cents: null,
  named_last_gift_date: null,
  named_last_gift_id: null,
  named_last_designated_cents: null,
  named_last_fee_cover_cents: null,
  ready: true,
});

type Books = { entity: string; currency: string; fund: string; fee: string };

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 donor giving zero rows: every donor has a ready row at zero from creation, and a row at zero never blocks a delete",
  { timeout: 300_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    beforeAll(async () => {
      await db.connect();
      await other.connect();
    });

    afterAll(async () => {
      await other.end();
      await db.end();
    });

    async function rowsOf(tenants: string[], q = db) {
      await role(q, null);

      return readRows(
        (
          await q.query(
            `SELECT ${FIGURES} FROM private.donor_giving WHERE tenant_id = ANY($1::uuid[])
            ORDER BY tenant_id, donor_id, currency`,
            [tenants],
          )
        ).rows,
      );
    }

    async function rowsOfDonor(tenant: string, donorId: string) {
      return (await rowsOf([tenant])).filter((r) => r.donor_id === donorId);
    }

    async function donor(side: Pick<Side, "tenant">, id = randomUUID()) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'Zero row fixture')",
        [party, side.tenant],
      );
      await db.query(
        "INSERT INTO public.donors (id, tenant_id, party_id, name) VALUES ($1, $2, $3, 'Zero row fixture')",
        [id, side.tenant, party],
      );

      return id;
    }

    async function usd(side: Side): Promise<Books> {
      return {
        entity: side.entity,
        currency: "usd",
        fund: side.fund,
        fee: await feeFund(db, side),
      };
    }

    async function cad(side: Side) {
      await role(db, null);
      await db.query(
        "ALTER TABLE public.legal_entities DROP CONSTRAINT IF EXISTS legal_entities_currency_check",
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'Canadian entity', 'US', 'cad', 'Canadian Legal Inc.')`,
        [randomUUID(), side.tenant],
      );
    }

    async function post(
      side: Side,
      books: Books,
      donorId: string,
      date: string,
      amount: number,
    ) {
      await role(db, null);
      const id = randomUUID();
      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
           amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,receipt_eligibility,
           receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$1::uuid::text,'manual',$3,$4,$5,0,$6,$7::date,false,false,'issuer_tax_id_missing',
           'issuer_tax_id_missing','human')`,
        [id, side.tenant, donorId, books.entity, amount, books.currency, date],
      );

      const line = readRowId(
        (
          await db.query(
            `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
             fund_id,amount,is_fee_cover)
           VALUES($1,$2,$3,$4,1,$5,$6,false) RETURNING id`,
            [side.tenant, id, books.entity, books.currency, books.fund, amount],
          )
        ).rows[0],
      );

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return { id, line };
    }

    async function refund(
      side: Side,
      books: Books,
      gift: string,
      line: string,
      cents: number,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key)
         VALUES($1,$2,$3,$4,$5,'refund_reversal',$6,gen_random_uuid()::text)`,
        [side.tenant, gift, line, books.entity, books.currency, -cents],
      );
    }

    async function rebuildAll(tenant: string, q = db) {
      await role(q, null);
      let after: string | null = null;

      do {
        const cursor: unknown = readRow(
          (
            await q.query(
              "SELECT private.rebuild_donor_giving($1, $2, 200)::text AS last",
              [tenant, after],
            )
          ).rows[0],
        ).last;

        after = cursor === null ? null : readText(cursor);
      } while (after !== null);
    }

    async function coverage(tenant: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT complete, expected_keys::int, stored_keys::int, missing_keys::int, extra_keys::int,
                  unready_keys::int, mismatched_keys::int
             FROM private.check_donor_giving_coverage($1)`,
            [tenant],
          )
        ).rows,
      )[0];
    }

    async function committedFixture() {
      await role(db, null);
      await db.query("BEGIN");

      try {
        const fx = await seedTwoTenants(db);
        await db.query("COMMIT");

        return fx;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function parkedAdoption(side: Side) {
      const admin = await staff(db, side, "admin");

      const gift = await giftIntake(db, side, {
        contact: {
          first: "Ray",
          last: "Moss",
          address: { street: "2 Main St", city: "Springfield", zip: "11111" },
        },
      });

      const queued = await enqueue(db, side, gift.donationId);
      expect(queued.ok, queued.message).toBe(true);
      const op = readRowId(queued.rows[0]);
      await replica(
        db,
        "UPDATE public.donation_saga_outbox SET max_attempts = 1 WHERE id = $1",
        [op],
      );
      const sent = await claim(db, op, 900);
      expect(sent.outcome).toBe("claimed");
      await report(db, op, Number(sent.attempt), {
        result: "unknown",
        retry_delay_seconds: 30,
      });

      const pi = paymentIntent();

      const paid = await storeEvent(db, side, {
        pi,
        amount: gift.amount,
        metadata: { asym_operation: op, asym_intake: gift.donationId },
      });

      const lease = await claimEvent(db, paid.id);
      await expect(
        apply(db, paid.id, Number(lease.attempt)),
      ).resolves.toMatchObject({ outcome: "case_evidence" });
      expect((await giftOf(db, gift.donationId))?.donor_id ?? null).toBeNull();

      const adopted = await asCaller(
        db,
        admin,
        "SELECT public.resolve_parked_provider_work($1,$2,$3,$4,$5,true,$6,$7::jsonb) r",
        [
          "operation",
          op,
          1,
          "adopt",
          "Reviewed payment evidence",
          paid.id,
          null,
        ],
      );

      expect(adopted.ok, adopted.message).toBe(true);

      return readText(
        readStagedGift(await giftOf(db, gift.donationId)).donor_id,
      );
    }

    it("writes one ready row at zero in the organization's currency for a donor created by settlement as a guest or a linked giver, by parked-work adoption and by the owner, and none in the other organization", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const before = await rowsOf([fx.B.tenant]);

        const guestIntake = await giftIntake(db, fx.A, {
          contact: {
            first: "Ann",
            last: "Lee",
            address: { street: "1 Main St", city: "Springfield", zip: "11111" },
          },
        });

        expect((await pay(db, guestIntake)).outcome).toMatchObject({
          outcome: "applied",
        });

        const guest = readText(
          readStagedGift(await giftOf(db, guestIntake.donationId)).donor_id,
        );

        const login = await person(db, fx.A, { link: true });

        const linkedIntake = await giftIntake(db, fx.A, {
          actor: { user: login.user, email: login.email, confirmed: true },
          contact: { email: login.email },
        });

        await pay(db, linkedIntake);

        const linked = readText(
          readStagedGift(await giftOf(db, linkedIntake.donationId)).donor_id,
        );

        const adopted = await parkedAdoption(fx.A);
        const owned = await donor(fx.A);

        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT party_id::text FROM public.donors WHERE id = $1",
              [linked],
            )
          ).rows,
        ).toEqual([{ party_id: login.party }]);

        const created = { guest, linked, adopted, owned };
        expect(new Set(Object.values(created)).size).toBe(4);

        for (const [path, id] of Object.entries(created)) {
          await expect(rowsOfDonor(fx.A.tenant, id), path).resolves.toEqual([
            zero(fx.A.tenant, id),
          ]);
        }

        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(before);
      }));

    it("writes the row for a donor that Add Partner creates under the previous release's grants, and none in the other organization", async () => {
      const { tx, partner, attempt: as, caller } = addPartnerHarness(db);

      await tx(async (id) => {
        const before = await rowsOf([id.TB]);

        const out = await as(
          id,
          caller(id, "UM", "mM", "TA"),
          partner(id.TA, randomUUID()),
        );

        expect(out.code).toBeNull();
        const created = readText(readRow(out.r).donorId);
        await expect(rowsOf([id.TA])).resolves.toEqual(
          expect.arrayContaining([zero(id.TA, created)]),
        );
        await expect(rowsOfDonor(id.TA, created)).resolves.toEqual([
          zero(id.TA, created),
        ]);
        await expect(rowsOf([id.TB])).resolves.toEqual(before);
      });
    });

    it("gives the request roles of the previous release no right on the table or either function, and their settlement and Add Partner calls above pass all the same", () =>
      inTx(db, async () => {
        await role(db, null);

        for (const name of REQUEST_ROLES) {
          const rights = await db.query(
            `SELECT has_table_privilege($1, 'private.donor_giving', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS table_access,
                    has_function_privilege($1, $2, 'EXECUTE') AS after_donors,
                    has_function_privilege($1, $3, 'EXECUTE') AS before_delete`,
            [name, AFTER, BEFORE_DELETE],
          );

          expect(rights.rows, name).toEqual([
            { table_access: false, after_donors: false, before_delete: false },
          ]);
        }
      }));

    it("creates every row of a statement that inserts several donors across both organizations and currencies", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await cad(fx.A);

        const ids = [
          randomUUID(),
          randomUUID(),
          randomUUID(),
          randomUUID(),
        ] as const;

        const tenants = [fx.A.tenant, fx.B.tenant, fx.A.tenant, fx.B.tenant];
        const parties = ids.map(() => randomUUID());

        await db.query(
          `INSERT INTO public.parties (id, tenant_id, display_name)
           SELECT p.id, p.tenant, 'Zero row batch' FROM unnest($1::uuid[], $2::uuid[]) AS p(id, tenant)`,
          [parties, tenants],
        );

        const inserted = await db.query(
          `INSERT INTO public.donors (id, tenant_id, party_id, name)
           SELECT d.id, d.tenant, d.party, 'Zero row batch'
             FROM unnest($1::uuid[], $2::uuid[], $3::uuid[]) AS d(id, tenant, party)`,
          [ids, tenants, parties],
        );

        expect(inserted.rowCount).toBe(4);

        const expected = [
          ...[ids[0], ids[2]].flatMap((d) => [
            zero(fx.A.tenant, d, "cad"),
            zero(fx.A.tenant, d, "usd"),
          ]),
          ...[ids[1], ids[3]].map((d) => zero(fx.B.tenant, d)),
        ];

        await expect(rowsOf([fx.A.tenant, fx.B.tenant])).resolves.toEqual(
          [...expected].sort(
            (x, y) =>
              x.tenant_id.localeCompare(y.tenant_id) ||
              x.donor_id.localeCompare(y.donor_id) ||
              x.currency.localeCompare(y.currency),
          ),
        );
      }));

    it("lets a donor be created while a rebuild holds its batch, and a rebuild over the new donor leaves exactly its one row", async () => {
      let fx: Fixture | undefined;

      try {
        fx = await committedFixture();
        const A = fx.A;
        const theirs = await rowsOf([fx.B.tenant]);
        const first = await donor(A);

        await other.query("BEGIN");
        await rebuildAll(A.tenant, other);

        const created = randomUUID();
        await db.query("BEGIN");
        await db.query("SET LOCAL lock_timeout = '2s'");
        await donor(A, created);
        await db.query("COMMIT");
        await other.query("COMMIT");

        await expect(rowsOf([A.tenant])).resolves.toEqual(
          [zero(A.tenant, first), zero(A.tenant, created)].sort((x, y) =>
            x.donor_id.localeCompare(y.donor_id),
          ),
        );

        await db.query("BEGIN");
        const late = await donor(A);
        await other.query("BEGIN");
        await other.query("SET LOCAL lock_timeout = '2s'");
        await rebuildAll(A.tenant, other);
        await other.query("COMMIT");
        await db.query("COMMIT");

        await rebuildAll(A.tenant);
        await expect(rowsOfDonor(A.tenant, created)).resolves.toEqual([
          zero(A.tenant, created),
        ]);
        await expect(rowsOfDonor(A.tenant, late)).resolves.toEqual([
          zero(A.tenant, late),
        ]);
        await expect(coverage(A.tenant)).resolves.toMatchObject({
          complete: true,
          expected_keys: 3,
        });
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);
      } finally {
        await other.query("ROLLBACK").catch(() => undefined);
        await db.query("ROLLBACK").catch(() => undefined);

        if (fx) {
          await removeTwoTenants(db, fx);
        }
      }
    });

    it("turns the row at zero into the donor's figures at the first gift, ready and equal to the rebuild", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const theirs = await rowsOf([fx.B.tenant]);
        const books = await usd(fx.A);
        const id = await donor(fx.A);
        const gift = await post(fx.A, books, id, "2026-05-01", 4200);

        const stored = await rowsOfDonor(fx.A.tenant, id);
        expect(stored).toEqual([
          {
            ...zero(fx.A.tenant, id),
            designated_cents: "4200",
            gift_count: "1",
            named_designated_cents: "4200",
            named_gift_count: "1",
            last_gift_date: "2026-05-01",
            last_gift_id: gift.id,
            last_designated_cents: "4200",
            last_fee_cover_cents: "0",
            named_last_gift_date: "2026-05-01",
            named_last_gift_id: gift.id,
            named_last_designated_cents: "4200",
            named_last_fee_cover_cents: "0",
          },
        ]);

        await rebuildAll(fx.A.tenant);
        await expect(rowsOfDonor(fx.A.tenant, id)).resolves.toEqual(stored);
        await expect(coverage(fx.A.tenant)).resolves.toMatchObject({
          complete: true,
        });
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);
      }));

    it("keeps coverage complete when a donor is created after a complete backfill, with no second run", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const books = await usd(fx.A);
        const gifted = await donor(fx.A);
        await post(fx.A, books, gifted, "2026-02-01", 900);
        await donor(fx.A);

        for (const t of [fx.A.tenant, fx.B.tenant]) {
          await rebuildAll(t);
        }

        await expect(coverage(fx.A.tenant)).resolves.toMatchObject({
          complete: true,
          expected_keys: 2,
        });

        await donor(fx.A);
        await donor(fx.B);

        await expect(coverage(fx.A.tenant)).resolves.toEqual({
          complete: true,
          expected_keys: 3,
          stored_keys: 3,
          missing_keys: 0,
          extra_keys: 0,
          unready_keys: 0,
          mismatched_keys: 0,
        });
        await expect(coverage(fx.B.tenant)).resolves.toMatchObject({
          complete: true,
          expected_keys: 1,
          missing_keys: 0,
        });
      }));

    it("creates no row for a donor of an organization without a legal entity, and a rebuild fills it once a legal entity exists", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const theirs = await rowsOf([fx.A.tenant, fx.B.tenant]);
        await role(db, null);
        const tenant = randomUUID();
        await db.query(
          "INSERT INTO public.tenants (id, name, slug) VALUES ($1::uuid, 'No entity yet', $1::uuid::text)",
          [tenant],
        );

        const id = await donor({ tenant });
        await expect(rowsOf([tenant])).resolves.toEqual([]);

        await db.query(
          `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
           VALUES ($1, $2, 'Late entity', 'US', 'usd', 'Late Legal Inc.')`,
          [randomUUID(), tenant],
        );

        await expect(coverage(tenant)).resolves.toMatchObject({
          complete: false,
          missing_keys: 1,
        });

        await rebuildAll(tenant);
        await expect(rowsOf([tenant])).resolves.toEqual([zero(tenant, id)]);
        await expect(coverage(tenant)).resolves.toMatchObject({
          complete: true,
        });
        await expect(rowsOf([fx.A.tenant, fx.B.tenant])).resolves.toEqual(
          theirs,
        );
      }));

    it("removes a donor who never gave with its rows at zero in every currency, both by the owner and by a role that holds the table's delete right, as the service role does on a hosted database; the other donor's and the other organization's rows stay (D-18, AL-2681: the earlier wording said the service role holds no delete right, which is true only without the hosted default privileges)", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        await cad(fx.A);
        await role(db, null);
        await db.query("GRANT DELETE ON public.donors TO service_role");
        const first = await donor(fx.A);
        const second = await donor(fx.A);
        await donor(fx.B);
        const theirs = await rowsOf([fx.B.tenant]);
        const secondRows = await rowsOfDonor(fx.A.tenant, second);

        await expect(rowsOfDonor(fx.A.tenant, first)).resolves.toHaveLength(2);
        expect(secondRows).toHaveLength(2);

        await role(db, "service_role");

        const viaService = await db.query(
          "DELETE FROM public.donors WHERE id = $1",
          [first],
        );

        expect(
          viaService.rowCount,
          "a role with the table's delete right removes a donor whose rows are all at zero",
        ).toBe(1);
        await role(db, null);
        await expect(rowsOfDonor(fx.A.tenant, first)).resolves.toEqual([]);
        await expect(rowsOfDonor(fx.A.tenant, second)).resolves.toEqual(
          secondRows,
        );
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);

        const removed = await db.query(
          "DELETE FROM public.donors WHERE id = $1",
          [second],
        );

        expect(removed.rowCount).toBe(1);
        await expect(rowsOfDonor(fx.A.tenant, second)).resolves.toEqual([]);
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);
      }));

    it("still refuses to delete a donor with giving with 23503 donor_giving_donor_fkey and changes no row, its rows at zero in other currencies included", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const theirs = await rowsOf([fx.B.tenant]);
        await cad(fx.A);
        const id = await donor(fx.A);

        await db.query(
          `UPDATE private.donor_giving SET designated_cents = 100, gift_count = 1, last_gift_date = '2026-01-01',
             last_gift_id = gen_random_uuid(), last_designated_cents = 100, last_fee_cover_cents = 0
           WHERE tenant_id = $1 AND donor_id = $2 AND currency = 'usd'`,
          [fx.A.tenant, id],
        );

        const rows = await rowsOfDonor(fx.A.tenant, id);
        expect(rows.map((r) => [r.currency, r.gift_count])).toEqual([
          ["cad", "0"],
          ["usd", "1"],
        ]);

        await expect(
          attempt(db, "DELETE FROM public.donors WHERE id = $1", [id]),
        ).resolves.toMatchObject({
          ok: false,
          code: "23503",
          constraint: "donor_giving_donor_fkey",
        });
        await expect(rowsOfDonor(fx.A.tenant, id)).resolves.toEqual(rows);
        expect(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.donors WHERE id = $1",
              [id],
            )
          ).rows,
        ).toEqual([{ n: 1 }]);

        const books = await usd(fx.A);
        const ledger = await donor(fx.A);
        await post(fx.A, books, ledger, "2026-03-01", 700);
        const posted = await rowsOfDonor(fx.A.tenant, ledger);

        await expect(
          attempt(db, "DELETE FROM public.donors WHERE id = $1", [ledger]),
        ).resolves.toMatchObject({ ok: false, code: "23503" });
        await expect(rowsOfDonor(fx.A.tenant, ledger)).resolves.toEqual(posted);
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);
      }));

    it("leaves a row at zero for a donor whose only gift was taken back in full, and the posted ledger's own key, posted_gifts_donor_same_tenant_fk, refuses the delete with every row kept", () =>
      inTx(db, async () => {
        const fx = await seedTwoTenants(db);
        const theirs = await rowsOf([fx.B.tenant]);
        const books = await usd(fx.A);
        const id = await donor(fx.A);
        const gift = await post(fx.A, books, id, "2026-04-01", 2500);
        await refund(fx.A, books, gift.id, gift.line, 2500);

        const rows = await rowsOfDonor(fx.A.tenant, id);
        expect(rows).toEqual([zero(fx.A.tenant, id)]);

        await expect(
          attempt(db, "DELETE FROM public.donors WHERE id = $1", [id]),
        ).resolves.toMatchObject({
          ok: false,
          code: "23503",
          constraint: "posted_gifts_donor_same_tenant_fk",
        });
        await expect(rowsOfDonor(fx.A.tenant, id)).resolves.toEqual(rows);
        await expect(rowsOf([fx.B.tenant])).resolves.toEqual(theirs);
      }));

    it("leaves no row without its donor after the replica cleanup of the shared two-organization harness", async () => {
      let fx: Fixture | undefined;
      let tenants: string[] = [];

      try {
        fx = await committedFixture();
        tenants = [fx.A.tenant, fx.B.tenant];
        await db.query("BEGIN");
        await donor(fx.A);
        await donor(fx.B);
        await db.query("COMMIT");

        await expect(rowsOf([fx.A.tenant, fx.B.tenant])).resolves.toHaveLength(
          2,
        );
        await removeTwoTenants(db, fx);
        fx = undefined;
      } finally {
        await db.query("ROLLBACK").catch(() => undefined);

        if (fx) {
          await removeTwoTenants(db, fx);
        }
      }

      expect(
        (
          await db.query(
            `SELECT count(*)::int AS n FROM private.donor_giving g
              WHERE g.tenant_id = ANY($1::uuid[])
                AND NOT EXISTS (SELECT 1 FROM public.donors d WHERE d.tenant_id = g.tenant_id AND d.id = g.donor_id)`,
            [tenants],
          )
        ).rows,
      ).toEqual([{ n: 0 }]);
    });

    it("installs both triggers on public.donors with owner-only definer functions and their marks, and its Down drops both and keeps every row while Up restores the catalog", () =>
      inTx(db, async () => {
        await role(db, null);

        const triggers = async () =>
          readRows(
            (
              await db.query(
                `SELECT t.tgname AS name, t.tgfoid::regprocedure::text AS fn, t.tgtype::int AS type,
                      t.tgenabled::text AS enabled, t.tgnewtable AS new_rows, t.tgoldtable AS old_rows
                 FROM pg_trigger t
                WHERE t.tgrelid = 'public.donors'::regclass AND NOT t.tgisinternal AND t.tgname ~ 'donor_giving'
                ORDER BY 1`,
              )
            ).rows,
          );

        await expect(triggers()).resolves.toEqual([
          {
            name: "donors_donor_giving",
            fn: AFTER,
            type: 4,
            enabled: "O",
            new_rows: "new_rows",
            old_rows: null,
          },
          {
            name: "donors_donor_giving_delete",
            fn: BEFORE_DELETE,
            type: 11,
            enabled: "O",
            new_rows: null,
            old_rows: null,
          },
        ]);

        for (const signature of [AFTER, BEFORE_DELETE]) {
          const marks = await db.query(
            `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.provolatile::text AS volatility,
                    p.proparallel::text AS parallel, p.proconfig AS config, p.proacl::text AS acl, l.lanname
               FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE p.oid = $1::regprocedure`,
            [signature],
          );

          expect(marks.rows, signature).toEqual([
            {
              owner: "postgres",
              definer: true,
              volatility: "v",
              parallel: "u",
              config: ['search_path=""'],
              acl: "{postgres=X/postgres}",
              lanname: "plpgsql",
            },
          ]);
        }

        expect(
          (
            await db.query(
              `SELECT count(*)::int AS n FROM pg_proc p
                WHERE p.pronamespace = 'private'::regnamespace AND p.prosecdef
                  AND p.oid IN ($1::regprocedure, $2::regprocedure)
                  AND (has_function_privilege('anon', p.oid, 'EXECUTE')
                    OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))`,
              [AFTER, BEFORE_DELETE],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);

        const catalog = async () => {
          const objects = readRow(
            (
              await db.query(
                `SELECT array_agg(x ORDER BY x) AS objects FROM (
                 SELECT 'proc ' || p.oid::regprocedure::text || ' ' || pg_get_userbyid(p.proowner) || ' '
                        || COALESCE(p.proacl::text, '') || ' ' || md5(pg_get_functiondef(p.oid))
                   FROM pg_proc p WHERE p.pronamespace IN ('public'::regnamespace, 'private'::regnamespace) AND p.prokind = 'f'
                 UNION ALL
                 SELECT 'trigger ' || t.tgrelid::regclass::text || ' ' || t.tgname || ' ' || t.tgfoid::regproc::text
                        || ' ' || t.tgtype::text || ' ' || t.tgenabled::text
                   FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
                  WHERE NOT t.tgisinternal AND c.relnamespace IN ('public'::regnamespace, 'private'::regnamespace)
               ) s(x)`,
              )
            ).rows[0],
          ).objects;

          if (!Array.isArray(objects)) {
            throw new TypeError("Expected catalog object names");
          }

          return objects.map((name: unknown) => readText(name));
        };

        const fx = await seedTwoTenants(db);
        const kept = await donor(fx.A);
        const live = await catalog();
        const stored = await rowsOf([fx.A.tenant]);
        expect(stored).toEqual([zero(fx.A.tenant, kept)]);

        await db.query(downOf(MIGRATION));
        await expect(triggers()).resolves.toEqual([]);
        expect(
          (
            await db.query(
              "SELECT to_regprocedure($1) AS a, to_regprocedure($2) AS b",
              [AFTER, BEFORE_DELETE],
            )
          ).rows,
        ).toEqual([{ a: null, b: null }]);
        await expect(catalog()).resolves.toEqual(
          live.filter(
            (x) =>
              !x.startsWith("proc private.donor_giving_after_donors(") &&
              !x.startsWith("proc private.donor_giving_before_donor_delete(") &&
              !x.startsWith("trigger donors donors_donor_giving"),
          ),
        );
        await expect(rowsOf([fx.A.tenant])).resolves.toEqual(stored);

        const without = await donor(fx.A);
        await expect(rowsOfDonor(fx.A.tenant, without)).resolves.toEqual([]);

        await db.query(upOf(MIGRATION));
        await expect(catalog()).resolves.toEqual(live);
        await expect(rowsOf([fx.A.tenant])).resolves.toEqual(stored);
      }));
  },
);
