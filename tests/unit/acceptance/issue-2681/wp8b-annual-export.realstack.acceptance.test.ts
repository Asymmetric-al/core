import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  inTx,
  seedTwoTenants,
  type Side,
} from "./wp8a-rest1-harness";

const sql =
  "SELECT * FROM public.donor_annual_activity($1::integer) ORDER BY page_number";
it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the annual export database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("donor annual activity on PostgreSQL", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());
  afterAll(() => db.end());
  async function viewer(
    side: Side,
    kind: "donor" | "staff" | "missionary" = "donor",
    withProfile = true,
  ) {
    const user = randomUUID();
    await db.query("INSERT INTO auth.users(id,email) VALUES($1,$2)", [
      user,
      user + "@example.test",
    ]);
    if (withProfile)
      await db.query(
        "INSERT INTO public.profiles(id,email) VALUES($1,$2) ON CONFLICT(id) DO NOTHING",
        [user, user + "@example.test"],
      );
    else await db.query("DELETE FROM public.profiles WHERE user_id=$1", [user]);
    const assignment = (
      await db.query(
        "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role) VALUES($1,$2,$3::authz.membership_role,CASE WHEN $3::authz.membership_role='staff' THEN 'finance'::authz.staff_role END) RETURNING id",
        [user, side.tenant, kind],
      )
    ).rows[0].id;
    const donor = await existingDonor(db, side, {
      name: "Avery Donor",
      email: user + "@example.test",
    });
    await db.query(
      "INSERT INTO public.account_links(tenant_id,user_id,party_id,linked_via) SELECT tenant_id,$1,party_id,'account_claim' FROM public.donors WHERE id=$2",
      [user, donor],
    );
    return { user, tenant: side.tenant, assignment, donor };
  }
  it("returns 1,001 owned gifts once across numbered pages, including an anonymous previous-system gift, with separate currency and refund amounts", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db),
        owner = await viewer(A),
        peer = await viewer(A),
        outsider = await viewer(B);
      const legacy = await db.query(
        "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date) SELECT $1,$2,125,'jpy','completed','2024-02-01'::date FROM generate_series(1,999) RETURNING id",
        [A.tenant, owner.donor],
      );
      const worker = (
        await db.query(
          `WITH party AS (
             INSERT INTO public.parties(tenant_id,display_name,public_alias,do_not_publish)
             VALUES($1,'Private worker name','Withdrawn alias',true) RETURNING id)
           INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id)
           SELECT $1,$2,id FROM party RETURNING id`,
          [A.tenant, A.entity],
        )
      ).rows[0].id;
      const workerFund = (
        await db.query(
          "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,'Staff-only worker fund',$3,'direct_link_only') RETURNING id",
          [A.tenant, A.entity, worker],
        )
      ).rows[0].id;
      const legacyWorkerGift = legacy.rows[0].id;
      expect(
        (
          await db.query(
            "UPDATE public.donations SET fund_id=$1 WHERE id=$2 RETURNING id",
            [workerFund, legacyWorkerGift],
          )
        ).rowCount,
      ).toBe(1);
      const posted = randomUUID();
      await db.query(
        "INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,receipt_eligibility,posted_by_mode) VALUES($1,$2,$1::uuid::text,'manual',$3,$4,1000,'usd','2024-12-31','eligible','human')",
        [posted, A.tenant, owner.donor, A.entity],
      );
      await db.query(
        "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,1000)",
        [A.tenant, posted, A.entity, workerFund],
      );
      const imported = randomUUID();
      await db.query(
        "INSERT INTO public.posted_gifts(id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,is_anonymous,amount,currency,gift_date,recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode) VALUES($1,$2,$1::uuid::text,'import',$3,$4,true,12000,'usd','2024-02-01',true,$5,'recorded_outside_asym','recorded_outside_asym','import')",
        [imported, A.tenant, owner.donor, A.entity, randomUUID()],
      );
      await db.query(
        "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,8000),($1,$2,$3,'usd',2,$4,4000)",
        [A.tenant, imported, A.entity, A.fund],
      );
      for (const [kind, delta] of [
        ["refund_reversal", -2000],
        ["refund_reinstatement", 500],
        ["dispute_reversal", -400],
      ]) {
        await db.query(
          "INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) VALUES($1,$2,$3,'usd',$4,$5,$4::text)",
          [A.tenant, imported, A.entity, kind, delta],
        );
      }
      for (const other of [peer, outsider])
        await db.query(
          "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date) VALUES($1,$2,999,'usd','completed','2024-02-01')",
          [other.tenant, other.donor],
        );
      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      const result = await asCaller(db, owner, sql, [2024]);
      expect(result.message).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(
        result.rows.map((r) => [
          Number(r.page_number),
          Number(r.gift_count),
          r.gifts.length,
          r.donor_name,
        ]),
      ).toEqual([
        [1, 1001, 500, "Avery Donor"],
        [2, 1001, 500, "Avery Donor"],
        [3, 1001, 1, "Avery Donor"],
      ]);
      const gifts = result.rows.flatMap((row) => row.gifts);
      expect(gifts.map((row) => row.id).sort()).toEqual(
        [...legacy.rows.map((row) => row.id), posted, imported].sort(),
      );
      expect(
        gifts
          .filter((row) => row.currency === "JPY")
          .reduce((sum, row) => sum + row.gross, 0),
      ).toBe(124875);
      expect(
        gifts
          .filter((row) => row.currency === "USD")
          .reduce((sum, row) => sum + row.gross, 0),
      ).toBe(13000);
      expect(gifts.find((row) => row.id === posted)).toMatchObject({
        gross: 1000,
        refunded: 0,
        currency: "USD",
        source: "posted",
      });
      expect(gifts.find((row) => row.id === imported)).toMatchObject({
        gross: 12000,
        refunded: 1500,
        currency: "USD",
        source: "previous_system",
      });
      for (const id of [legacyWorkerGift, posted]) {
        expect(gifts.find((gift) => gift.id === id)?.designation).toBe(
          "Project",
        );
      }
      expect(JSON.stringify(gifts)).not.toMatch(
        /Private worker name|Withdrawn alias|Staff-only worker fund/,
      );
      expect(
        (
          await db.query(
            "UPDATE public.parties SET do_not_publish=false WHERE id=(SELECT party_id FROM public.missionaries WHERE id=$1) RETURNING id",
            [worker],
          )
        ).rowCount,
      ).toBe(1);
      const publishable = await asCaller(db, owner, sql, [2024]);
      const namedGifts = publishable.rows.flatMap((r) => r.gifts);
      for (const id of [legacyWorkerGift, posted]) {
        expect(namedGifts.find((gift) => gift.id === id)?.designation).toBe(
          "Withdrawn alias",
        );
      }
      for (const other of [peer, outsider]) {
        const own = await asCaller(db, other, sql, [2024]);
        expect(own.rows.flatMap((r) => r.gifts)).toEqual([
          expect.objectContaining({ gross: 999 }),
        ]);
      }
      for (const who of [
        await viewer(A, "staff"),
        await viewer(A, "missionary"),
        await viewer(A, "donor", false),
      ]) {
        expect((await asCaller(db, who, sql, [2024])).rows).toEqual([]);
      }
    }));
});
