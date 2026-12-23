import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  feeFund,
  giftIntake,
  inTx,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest1-harness";
import type { Side } from "./wp8a-rest1-harness";
import { readInteger, readRow, readRowId, readRows } from "./postgres-result";
import { allowOlderEntriesWithoutLine } from "../shared/older-gift-entries";

function annualGifts(page: unknown) {
  const { gifts } = readRow(page);

  if (!Array.isArray(gifts)) {
    throw new TypeError("Expected a page of annual gifts");
  }

  return readRows(gifts);
}

const sql =
  "SELECT * FROM public.donor_annual_activity($1::integer) ORDER BY page_number";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the annual export database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("donor annual activity on PostgreSQL", () => {
  const db = new Client({ connectionString: ADMIN_URL });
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
      `${user}@example.test`,
    ]);

    await (withProfile
      ? db.query(
          "INSERT INTO public.profiles(id,email) VALUES($1,$2) ON CONFLICT(id) DO NOTHING",
          [user, `${user}@example.test`],
        )
      : db.query("DELETE FROM public.profiles WHERE user_id=$1", [user]));

    const assignment = readRowId(
      (
        await db.query(
          "INSERT INTO authz.memberships(user_id,tenant_id,role,staff_role) VALUES($1,$2,$3::authz.membership_role,CASE WHEN $3::authz.membership_role='staff' THEN 'finance'::authz.staff_role END) RETURNING id",
          [user, side.tenant, kind],
        )
      ).rows[0],
    );

    const donor = await existingDonor(db, side, {
      name: "Avery Donor",
      email: `${user}@example.test`,
    });

    await db.query(
      "INSERT INTO public.account_links(tenant_id,user_id,party_id,linked_via) SELECT tenant_id,$1,party_id,'account_claim' FROM public.donors WHERE id=$2",
      [user, donor],
    );

    return { user, tenant: side.tenant, assignment, donor };
  }

  it("returns 1,001 owned gifts once across numbered pages, including an anonymous previous-system gift, with separate currency and refund/dispute reversal amounts (D-18, AL-2681: refunded includes dispute_reversal net of dispute_reinstatement so gross - refunded matches donor_portal_login_lifetime)", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await viewer(A);
      const peer = await viewer(A);
      const outsider = await viewer(B);

      const legacy = await db.query(
        "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date) SELECT $1,$2,125,'jpy','completed','2024-02-01'::date FROM generate_series(1,999) RETURNING id",
        [A.tenant, owner.donor],
      );

      const privateWorkerId = readRowId(
        (
          await db.query(
            `WITH party AS (
             INSERT INTO public.parties(tenant_id,display_name,public_alias,do_not_publish)
             VALUES($1,'Private worker name','Withdrawn alias',true) RETURNING id)
           INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id)
           SELECT $1,$2,id FROM party RETURNING id`,
            [A.tenant, A.entity],
          )
        ).rows[0],
      );

      const workerFund = readRowId(
        (
          await db.query(
            "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,'Staff-only worker fund',$3,'direct_link_only') RETURNING id",
            [A.tenant, A.entity, privateWorkerId],
          )
        ).rows[0],
      );

      const legacyWorkerGift = readRow(legacy.rows[0]).id;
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

      await allowOlderEntriesWithoutLine(db);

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

      for (const other of [peer, outsider]) {
        await db.query(
          "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date) VALUES($1,$2,999,'usd','completed','2024-02-01')",
          [other.tenant, other.donor],
        );
      }

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      const result = await asCaller(db, owner, sql, [2024]);
      expect(result.message).toBeUndefined();
      expect(result.ok).toBe(true);
      expect(
        result.rows.map((r) => [
          Number(r.page_number),
          Number(r.gift_count),
          annualGifts(r).length,
          r.donor_name,
        ]),
      ).toEqual([
        [1, 1001, 500, "Avery Donor"],
        [2, 1001, 500, "Avery Donor"],
        [3, 1001, 1, "Avery Donor"],
      ]);
      const gifts = result.rows.flatMap(annualGifts);
      expect(gifts.map(readRowId).sort()).toEqual(
        [...legacy.rows.map(readRowId), posted, imported].sort(),
      );
      expect(
        gifts
          .filter((row) => row.currency === "JPY")
          .reduce((sum, row) => sum + readInteger(row.gross), 0),
      ).toBe(124_875);
      expect(
        gifts
          .filter((row) => row.currency === "USD")
          .reduce((sum, row) => sum + readInteger(row.gross), 0),
      ).toBe(13_000);
      expect(gifts.find((row) => row.id === posted)).toMatchObject({
        gross: 1000,
        refunded: 0,
        currency: "USD",
        source: "posted",
      });
      expect(gifts.find((row) => row.id === imported)).toMatchObject({
        gross: 12_000,
        refunded: 1900,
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
            [privateWorkerId],
          )
        ).rowCount,
      ).toBe(1);
      const publishable = await asCaller(db, owner, sql, [2024]);
      const namedGifts = publishable.rows.flatMap(annualGifts);

      for (const id of [legacyWorkerGift, posted]) {
        expect(namedGifts.find((gift) => gift.id === id)?.designation).toBe(
          "Withdrawn alias",
        );
      }

      for (const other of [peer, outsider]) {
        const own = await asCaller(db, other, sql, [2024]);
        expect(own.rows.flatMap(annualGifts)).toEqual([
          expect.objectContaining({ gross: 999 }),
        ]);
      }

      for (const who of [
        await viewer(A, "staff"),
        await viewer(A, "missionary"),
        await viewer(A, "donor", false),
      ]) {
        await expect(asCaller(db, who, sql, [2024])).resolves.toEqual({
          ok: true,
          rows: [],
        });
      }
    }));

  async function postedLine(initial: "fund" | "worker" = "fund") {
    const { A } = await seedTwoTenants(db);
    const donor = await viewer(A);
    const finance = await staff(db, A, "finance");
    const workerId = await worker(db, A, "standard");

    const newFunds = await db.query<{
      id: string;
      missionary_id: string | null;
    }>(
      `INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
       VALUES ($1,$2,'Field education',null,'direct_link_only'),
              ($1,$2,'Internal worker fund',$3,'direct_link_only') RETURNING id, missionary_id`,
      [A.tenant, A.entity, workerId],
    );

    const newFund = readRowId(
      newFunds.rows.find((f) => f.missionary_id === null),
    );

    const workerFund = readRowId(
      newFunds.rows.find((f) => f.missionary_id === workerId),
    );

    const { donationId } = await giftIntake(db, A, {
      lines: [{ amount: 1000 }],
    });

    expect(
      (
        await db.query(
          "UPDATE public.donations SET donor_id=$1 WHERE tenant_id=$2 AND id=$3",
          [donor.donor, A.tenant, donationId],
        )
      ).rowCount,
    ).toBe(1);
    const gift = randomUUID();
    await db.query(
      `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
         legal_entity_id,amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       VALUES ($1,$2,$3,$1::uuid::text,'manual',$4,$5,1000,'usd','2024-12-31','issuer_tax_id_missing','issuer_tax_id_missing','human')`,
      [gift, A.tenant, donationId, donor.donor, A.entity],
    );

    const line = await db.query<{ id: string }>(
      `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
       VALUES ($1,$2,$3,'usd',1,$4,1000) RETURNING id`,
      [A.tenant, gift, A.entity, initial === "worker" ? workerFund : A.fund],
    );

    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await db.query(`CREATE FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean)
      RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
        SELECT private.append_posted_gift_successor($1,$2,$3,$4,$5,$6,$7) $$;
        GRANT EXECUTE ON FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated`);

    let revision = 0;

    async function correct(
      action: string,
      proposal: { fundId: string } | { designation: string },
    ) {
      const result = await asCaller(
        db,
        finance,
        "SELECT pg_temp.apply_successor($1,$2,$3,$4,$5,'Reviewed correction',true)",
        [
          gift,
          revision,
          randomUUID(),
          action,
          { lineId: readRowId(line.rows[0]), ...proposal },
        ],
      );

      expect(result.ok, result.message).toBe(true);
      revision++;
    }

    async function names(
      field: "fund_name" | "worker_public_name",
      historyName: string,
      exportName = historyName,
    ) {
      await db.query("SET LOCAL ROLE service_role");

      const history = await db.query(
        "SELECT fund_name, worker_public_name FROM public.line_based_gift_lines($1,ARRAY[$2::uuid])",
        [A.tenant, donationId],
      );

      await db.query("RESET ROLE");
      expect(history.rows).toEqual([
        expect.objectContaining({ [field]: historyName }),
      ]);
      const annual = await asCaller(db, donor, sql, [2024]);
      expect(annual.ok, annual.message).toBe(true);
      expect(annual.rows).toMatchObject([
        {
          gifts: [
            {
              id: donationId,
              gross: 1000,
              refunded: 0,
              designation: exportName,
            },
          ],
        },
      ]);

      return JSON.stringify(annual.rows);
    }

    async function protectWorker(
      doNotPublish: boolean,
      securityLevel: "standard" | "restricted" = "standard",
    ) {
      const changed = await db.query(
        `UPDATE public.parties p SET do_not_publish=$3,security_level=$4
           FROM public.missionaries m
          WHERE (p.tenant_id,p.id)=(m.tenant_id,m.party_id) AND m.tenant_id=$1 AND m.id=$2`,
        [A.tenant, workerId, doNotPublish, securityLevel],
      );

      expect(changed.rowCount).toBe(1);
    }

    return {
      newFund,
      workerFund,
      names,
      protectWorker,
      move: (fundId: string) => correct("fund_correction", { fundId }),
      designate: (designation: string) =>
        correct("designation_correction", { designation }),
    };
  }

  it("names the original fund before any correction", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await expect(gift.names("fund_name", "R1a fund")).resolves.toContain(
        "R1a fund",
      );
    }));

  it("names the corrected fund from giving history", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await gift.move(gift.newFund);
      await expect(
        gift.names("fund_name", "Field education"),
      ).resolves.toContain("Field education");
    }));

  it("names the public worker after a transfer to a worker fund", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await gift.move(gift.workerFund);
      await expect(
        gift.names("worker_public_name", "Field partner"),
      ).resolves.toContain("Field partner");
    }));

  it("exports Project when a transfer targets a do-not-publish worker whose alias history can show", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await gift.protectWorker(true);
      await gift.move(gift.workerFund);
      await expect(
        gift.names("worker_public_name", "Field partner", "Project"),
      ).resolves.not.toContain("Field partner");
    }));

  it("names the new fund after a transfer away from a do-not-publish worker", () =>
    inTx(db, async () => {
      const gift = await postedLine("worker");
      await gift.protectWorker(true);
      await gift.move(gift.newFund);
      await expect(
        gift.names("fund_name", "Field education"),
      ).resolves.toContain("Field education");
    }));

  it("names the current designation from giving history", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await gift.designate("Training places");
      await expect(
        gift.names("fund_name", "Training places"),
      ).resolves.toContain("Training places");
    }));

  it("drops a superseded designation when the next correction changes the fund", () =>
    inTx(db, async () => {
      const gift = await postedLine();
      await gift.designate("Former designation");
      await gift.move(gift.newFund);
      await expect(
        gift.names("fund_name", "Field education"),
      ).resolves.not.toContain("Former designation");
    }));

  it("withdraws a worker's corrected label from the whole export when publication stops", () =>
    inTx(db, async () => {
      const gift = await postedLine("worker");
      await gift.designate("Field team placement");
      await gift.names("fund_name", "Field team placement");
      await gift.protectWorker(true);

      const document = await gift.names(
        "worker_public_name",
        "Field partner",
        "Project",
      );

      expect(document).not.toContain("Field team placement");
      expect(document).not.toContain("Field partner");
    }));

  it("applies receipt designation safety when a worker with a corrected label becomes restricted", () =>
    inTx(db, async () => {
      const gift = await postedLine("worker");
      await gift.designate("Field team placement");
      await gift.protectWorker(false, "restricted");
      await expect(
        gift.names("fund_name", "Field partner"),
      ).resolves.not.toContain("Field team placement");
    }));

  it("omits an imported_void gift from rows and counts while keeping amount-corrected, fully refunded, fund-corrected, and legacy controls (D-18, AL-2681: amount_correction adjusts gross so gross - refunded matches donor_portal_login_lifetime)", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const owner = await viewer(A);
      const finance = await staff(db, A, "finance");

      const newFund = readRowId(
        (
          await db.query<{ id: string }>(
            "INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility) VALUES($1,$2,'Relief fund','direct_link_only') RETURNING id",
            [A.tenant, A.entity],
          )
        ).rows[0],
      );

      await db.query("SET CONSTRAINTS ALL DEFERRED");

      const voidedImport = randomUUID();
      await db.query(
        `INSERT INTO public.posted_gifts
           (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
            recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES ($1,$2,$1::uuid::text,'import',$3,$4,12000,'usd','2024-03-10',true,$5,'recorded_outside_asym','recorded_outside_asym','import')`,
        [voidedImport, A.tenant, owner.donor, A.entity, randomUUID()],
      );
      await db.query(
        "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,12000)",
        [A.tenant, voidedImport, A.entity, A.fund],
      );

      const amountCorrected = randomUUID();
      await db.query(
        `INSERT INTO public.posted_gifts
           (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
            receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES ($1,$2,$1::uuid::text,'manual',$3,$4,5000,'usd','2024-04-10','issuer_tax_id_missing','issuer_tax_id_missing','human')`,
        [amountCorrected, A.tenant, owner.donor, A.entity],
      );
      await db.query(
        "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,5000)",
        [A.tenant, amountCorrected, A.entity, A.fund],
      );

      const fullyRefunded = randomUUID();
      await db.query(
        `INSERT INTO public.posted_gifts
           (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
            receipt_eligibility,posted_by_mode)
         VALUES ($1,$2,$1::uuid::text,'manual',$3,$4,4000,'usd','2024-05-10','eligible','human')`,
        [fullyRefunded, A.tenant, owner.donor, A.entity],
      );
      await db.query(
        "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,4000)",
        [A.tenant, fullyRefunded, A.entity, A.fund],
      );
      await allowOlderEntriesWithoutLine(db);
      await db.query(
        "INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key) VALUES($1,$2,$3,'usd','refund_reversal',-4000,'full-refund')",
        [A.tenant, fullyRefunded, A.entity],
      );
      await db.query(
        `INSERT INTO public.gift_receipt_facts
           (tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,fact_reason,donor_legal_name,
            issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,total_amount_cents,tax_deductible_amount_cents,lines_snapshot)
         VALUES
           ($1,$2,$3,$4,1,1,'initial','Avery Donor','Issuer','US','tax-1','usd','2024-05-10',4000,4000,
            jsonb_build_array(jsonb_build_object('line_number',1,'amount_cents',4000,'fund_id',$5::uuid,'is_fee_cover',false,'label','R1a fund'))),
           ($1,$2,$3,$4,1,2,'void','Avery Donor','Issuer','US','tax-1','usd','2024-05-10',0,0,
            jsonb_build_array(jsonb_build_object('line_number',1,'amount_cents',0,'fund_id',$5::uuid,'is_fee_cover',false,'label','R1a fund')))`,
        [A.tenant, fullyRefunded, A.entity, owner.donor, A.fund],
      );

      const retargeted = randomUUID();
      await db.query(
        `INSERT INTO public.posted_gifts
           (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,currency,gift_date,
            receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES ($1,$2,$1::uuid::text,'manual',$3,$4,2500,'usd','2024-06-10','issuer_tax_id_missing','issuer_tax_id_missing','human')`,
        [retargeted, A.tenant, owner.donor, A.entity],
      );

      const retargetLine = readRowId(
        (
          await db.query<{ id: string }>(
            "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount) VALUES($1,$2,$3,'usd',1,$4,2500) RETURNING id",
            [A.tenant, retargeted, A.entity, A.fund],
          )
        ).rows[0],
      );

      const legacyId = readRowId(
        (
          await db.query<{ id: string }>(
            "INSERT INTO public.donations(tenant_id,donor_id,amount,currency,status,gift_date) VALUES($1,$2,1500,'usd','completed','2024-07-10') RETURNING id",
            [A.tenant, owner.donor],
          )
        ).rows[0],
      );

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query(`CREATE FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean)
        RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
          SELECT private.append_posted_gift_successor($1,$2,$3,$4,$5,$6,$7) $$;
        GRANT EXECUTE ON FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated`);

      const apply = async (
        giftId: string,
        revision: number,
        action: string,
        proposal: JsonObject,
      ) => {
        const res = await asCaller(
          db,
          finance,
          "SELECT pg_temp.apply_successor($1,$2,$3,$4,$5,'Reviewed adjustment',true)",
          [giftId, revision, randomUUID(), action, proposal],
        );

        expect(res.ok, res.message).toBe(true);
      };

      await apply(voidedImport, 0, "imported_void", {});
      await apply(amountCorrected, 0, "amount_correction", {
        amountCents: 3500,
      });
      await apply(retargeted, 0, "fund_correction", {
        lineId: retargetLine,
        fundId: newFund,
      });
      await apply(retargeted, 1, "designation_correction", {
        lineId: retargetLine,
        designation: "Emergency relief",
      });

      const refundState = (
        await db.query<{ is_void: boolean }>(
          "SELECT is_void FROM private.posted_gift_revision_state WHERE tenant_id=$1 AND posted_gift_id=$2",
          [A.tenant, fullyRefunded],
        )
      ).rows[0];

      expect(refundState?.is_void).toBe(true);

      const annual = await asCaller(db, owner, sql, [2024]);
      expect(annual.ok, annual.message).toBe(true);
      expect(annual.rows).toHaveLength(1);
      expect(Number(readRow(annual.rows[0]).page_number)).toBe(1);
      expect(Number(readRow(annual.rows[0]).gift_count)).toBe(4);

      const gifts = annualGifts(annual.rows[0]);

      expect(gifts.map((g) => g.id)).toEqual([
        amountCorrected,
        fullyRefunded,
        retargeted,
        legacyId,
      ]);
      expect(gifts.find((g) => g.id === voidedImport)).toBeUndefined();
      expect(gifts.find((g) => g.id === amountCorrected)).toMatchObject({
        gross: 3500,
        refunded: 0,
        source: "posted",
      });
      expect(gifts.find((g) => g.id === fullyRefunded)).toMatchObject({
        gross: 4000,
        refunded: 4000,
        source: "posted",
      });
      expect(gifts.find((g) => g.id === retargeted)).toMatchObject({
        gross: 2500,
        refunded: 0,
        designation: "Emergency relief",
        source: "posted",
      });
      expect(gifts.find((g) => g.id === legacyId)).toMatchObject({
        gross: 1500,
        refunded: 0,
        source: "legacy",
      });
    }));

  it("trims whitespace on donor name and falls through on a login with a blank address", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const owner = await viewer(A);
      await db.query(
        "UPDATE public.donors SET name = '   ', email = '  fallback@example.test  ' WHERE id = $1",
        [owner.donor],
      );

      const setLogin = (address: string) =>
        db.query("UPDATE auth.users SET email = $1 WHERE id = $2", [
          address,
          owner.user,
        ]);

      await setLogin("   ");
      await db.query(
        "UPDATE public.profiles SET display_name = '  Profile Display  ' WHERE user_id = $1",
        [owner.user],
      );
      const annual = await asCaller(db, owner, sql, [2024]);
      expect(annual.ok, annual.message).toBe(true);
      expect(annual.rows).toHaveLength(1);
      expect(annual.rows[0]).toMatchObject({
        donor_name: "Profile Display",
        donor_email: "fallback@example.test",
      });

      await db.query(
        "UPDATE public.donors SET name = E' \t\n ', email = E'\t fallback2@example.test \r\n' WHERE id = $1",
        [owner.donor],
      );
      await db.query(
        "UPDATE public.profiles SET display_name = E' \t\u00A0 ', full_name = E'\n  Profile Full Name \t' WHERE user_id = $1",
        [owner.user],
      );
      await setLogin("\r\n\t");
      const tabNewline = await asCaller(db, owner, sql, [2024]);
      expect(tabNewline.ok, tabNewline.message).toBe(true);
      expect(tabNewline.rows).toHaveLength(1);
      expect(tabNewline.rows[0]).toMatchObject({
        donor_name: "Profile Full Name",
        donor_email: "fallback2@example.test",
      });

      await db.query(
        "UPDATE public.donors SET name = $1, email = 'victor@example.com' WHERE id = $2",
        ["\u000B\f", owner.donor],
      );
      await db.query(
        "UPDATE public.profiles SET display_name = 'Slav' WHERE user_id = $1",
        [owner.user],
      );
      await setLogin("\u000B");
      const vBoundary = await asCaller(db, owner, sql, [2024]);
      expect(vBoundary.ok, vBoundary.message).toBe(true);
      expect(vBoundary.rows).toHaveLength(1);
      expect(vBoundary.rows[0]).toMatchObject({
        donor_name: "Slav",
        donor_email: "victor@example.com",
      });
    }));

  it("reflects dispute reversals, dispute reinstatements, downward and upward amount corrections, fund transfers, fee-cover adjustments, and zeroing corrections to match donor_portal_login_lifetime and posted_gift_effective_lines while preserving tenant isolation and withheld-worker masking", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const owner = await viewer(A);
      const peer = await viewer(A);
      const outsider = await viewer(B);
      const finance = await staff(db, A, "finance");
      const financeB = await staff(db, B, "finance");

      const reliefFund = readRowId(
        (
          await db.query<{ id: string }>(
            "INSERT INTO public.funds(tenant_id,legal_entity_id,name,public_visibility) VALUES($1,$2,'Relief fund','direct_link_only') RETURNING id",
            [A.tenant, A.entity],
          )
        ).rows[0],
      );

      const hiddenWorker = readRowId(
        (
          await db.query<{ id: string }>(
            `WITH party AS (
             INSERT INTO public.parties(tenant_id,display_name,public_alias,do_not_publish)
             VALUES($1,'Hidden worker legal','Hidden worker alias',true) RETURNING id)
           INSERT INTO public.missionaries(tenant_id,legal_entity_id,party_id)
           SELECT $1,$2,id FROM party RETURNING id`,
            [A.tenant, A.entity],
          )
        ).rows[0],
      );

      const hiddenFund = readRowId(
        (
          await db.query<{ id: string }>(
            "INSERT INTO public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility) VALUES($1,$2,'Internal hidden fund',$3,'direct_link_only') RETURNING id",
            [A.tenant, A.entity, hiddenWorker],
          )
        ).rows[0],
      );

      const feeFundId = await feeFund(db, A);

      const postGift = async (
        side: Side,
        donorId: string,
        opts: {
          date: string;
          amount: number;
          fee?: number;
          kind?: "manual" | "import";
          outside?: boolean;
          fundId?: string;
        },
      ) => {
        const giftId = randomUUID();
        const fee = opts.fee ?? 0;
        const outside = opts.outside ?? false;
        await db.query(
          `INSERT INTO public.posted_gifts
             (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,
              recorded_outside_asym,import_batch_id,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
           VALUES ($1,$2,$1::uuid::text,$3,$4,$5,$6,$7,'usd',$8::date,$9,$10,$11,$12,$13)`,
          [
            giftId,
            side.tenant,
            opts.kind ?? "manual",
            donorId,
            side.entity,
            opts.amount,
            fee,
            opts.date,
            outside,
            outside ? randomUUID() : null,
            outside ? "recorded_outside_asym" : "issuer_tax_id_missing",
            outside ? "recorded_outside_asym" : "issuer_tax_id_missing",
            outside ? "import" : "human",
          ],
        );

        const primaryLineId = readRowId(
          (
            await db.query<{ id: string }>(
              "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover) VALUES($1,$2,$3,'usd',1,$4,$5,false) RETURNING id",
              [
                side.tenant,
                giftId,
                side.entity,
                opts.fundId ?? side.fund,
                opts.amount - fee,
              ],
            )
          ).rows[0],
        );

        let feeLineId: string | null = null;

        if (fee > 0) {
          feeLineId = readRowId(
            (
              await db.query<{ id: string }>(
                "INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover) VALUES($1,$2,$3,'usd',2,$4,$5,true) RETURNING id",
                [side.tenant, giftId, side.entity, feeFundId, fee],
              )
            ).rows[0],
          );
        }

        return { giftId, primaryLineId, feeLineId };
      };

      const addEntry = async (
        side: Side,
        giftId: string,
        kind:
          | "correction_delta"
          | "refund_reversal"
          | "refund_reinstatement"
          | "dispute_reversal"
          | "dispute_reinstatement",
        delta: number,
        sourceKey: string,
        lineId: string | null = null,
      ) => {
        await db.query(
          `INSERT INTO public.posted_gift_entries
             (tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,amount_delta_cents,source_key)
           VALUES ($1,$2,$3,$4,'usd',$5,$6,$7)`,
          [side.tenant, giftId, lineId, side.entity, kind, delta, sourceKey],
        );
      };

      await db.query("SET CONSTRAINTS ALL DEFERRED");

      const partialDispute = await postGift(A, owner.donor, {
        date: "2024-01-10",
        amount: 10_000,
      });

      await addEntry(
        A,
        partialDispute.giftId,
        "dispute_reversal",
        -3500,
        "dp_partial/line1",
        partialDispute.primaryLineId,
      );

      const fullDispute = await postGift(A, owner.donor, {
        date: "2024-02-10",
        amount: 8000,
      });

      await addEntry(
        A,
        fullDispute.giftId,
        "dispute_reversal",
        -8000,
        "dp_full/line1",
        fullDispute.primaryLineId,
      );

      const wonFullDispute = await postGift(A, owner.donor, {
        date: "2024-03-10",
        amount: 6000,
      });

      await addEntry(
        A,
        wonFullDispute.giftId,
        "dispute_reversal",
        -6000,
        "dp_won_full/line1",
        wonFullDispute.primaryLineId,
      );

      const wonPartialDispute = await postGift(A, owner.donor, {
        date: "2024-03-20",
        amount: 7000,
      });

      await addEntry(
        A,
        wonPartialDispute.giftId,
        "dispute_reversal",
        -2500,
        "dp_won_partial/line1",
        wonPartialDispute.primaryLineId,
      );
      await addEntry(
        A,
        wonPartialDispute.giftId,
        "dispute_reinstatement",
        2500,
        "dp_won_partial/line1",
        wonPartialDispute.primaryLineId,
      );

      const downCorrected = await postGift(A, owner.donor, {
        date: "2024-04-10",
        amount: 5000,
      });

      const upCorrected = await postGift(A, owner.donor, {
        date: "2024-05-10",
        amount: 5000,
      });

      const combined = await postGift(A, owner.donor, {
        date: "2024-06-10",
        amount: 10_000,
      });

      const feeCovered = await postGift(A, owner.donor, {
        date: "2024-07-10",
        amount: 1050,
        fee: 50,
      });

      const zeroedManual = await postGift(A, owner.donor, {
        date: "2024-08-10",
        amount: 3000,
      });

      await addEntry(
        A,
        zeroedManual.giftId,
        "correction_delta",
        -3000,
        "manual-zero",
        zeroedManual.primaryLineId,
      );

      const voidedImport = await postGift(A, owner.donor, {
        date: "2024-08-20",
        amount: 9000,
        kind: "import",
        outside: true,
      });

      const hiddenTarget = await postGift(A, owner.donor, {
        date: "2024-09-10",
        amount: 4000,
        fundId: hiddenFund,
      });

      const peerGift = await postGift(A, peer.donor, {
        date: "2024-06-15",
        amount: 4500,
      });

      await addEntry(
        A,
        peerGift.giftId,
        "dispute_reversal",
        -1500,
        "dp_peer/line1",
        peerGift.primaryLineId,
      );

      const outsiderGift = await postGift(B, outsider.donor, {
        date: "2024-06-15",
        amount: 9500,
      });

      await addEntry(
        B,
        outsiderGift.giftId,
        "dispute_reversal",
        -2000,
        "dp_outsider/line1",
        outsiderGift.primaryLineId,
      );

      await db.query("SET CONSTRAINTS ALL IMMEDIATE");
      await db.query(`CREATE FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean)
        RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
          SELECT private.append_posted_gift_successor($1,$2,$3,$4,$5,$6,$7) $$;
        GRANT EXECUTE ON FUNCTION pg_temp.apply_successor(uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated`);

      const applyFor = async (
        actor: Awaited<ReturnType<typeof staff>>,
        giftId: string,
        revision: number,
        action: string,
        proposal: JsonObject,
      ) => {
        const res = await asCaller(
          db,
          actor,
          "SELECT pg_temp.apply_successor($1,$2,$3,$4,$5,'Reviewed adjustment',true)",
          [giftId, revision, randomUUID(), action, proposal],
        );

        expect(res.ok, res.message).toBe(true);
      };

      await applyFor(finance, downCorrected.giftId, 0, "amount_correction", {
        amountCents: 3500,
      });
      await applyFor(finance, upCorrected.giftId, 0, "amount_correction", {
        amountCents: 6500,
      });
      await applyFor(finance, combined.giftId, 0, "amount_correction", {
        amountCents: 8500,
      });
      await applyFor(finance, combined.giftId, 1, "fund_correction", {
        lineId: combined.primaryLineId,
        fundId: reliefFund,
      });
      await addEntry(
        A,
        combined.giftId,
        "refund_reversal",
        -2000,
        "re_comb/line1",
        combined.primaryLineId,
      );
      await addEntry(
        A,
        combined.giftId,
        "refund_reinstatement",
        500,
        "re_comb/line1",
        combined.primaryLineId,
      );
      await addEntry(
        A,
        combined.giftId,
        "dispute_reversal",
        -1200,
        "dp_comb/line1",
        combined.primaryLineId,
      );
      await addEntry(
        A,
        combined.giftId,
        "dispute_reinstatement",
        200,
        "dp_comb/line1",
        combined.primaryLineId,
      );

      await applyFor(finance, feeCovered.giftId, 0, "amount_correction", {
        amountCents: 1250,
      });
      await addEntry(
        A,
        feeCovered.giftId,
        "dispute_reversal",
        -286,
        "dp_fee/line1",
        feeCovered.primaryLineId,
      );
      await addEntry(
        A,
        feeCovered.giftId,
        "dispute_reversal",
        -14,
        "dp_fee/fee",
        feeCovered.feeLineId,
      );

      await applyFor(finance, voidedImport.giftId, 0, "imported_void", {});
      await applyFor(finance, hiddenTarget.giftId, 0, "amount_correction", {
        amountCents: 3200,
      });
      await addEntry(
        A,
        hiddenTarget.giftId,
        "dispute_reversal",
        -700,
        "dp_hidden/line1",
        hiddenTarget.primaryLineId,
      );
      await applyFor(financeB, outsiderGift.giftId, 1, "amount_correction", {
        amountCents: 7000,
      });

      const readGifts = async (who: Awaited<ReturnType<typeof viewer>>) => {
        const res = await asCaller(db, who, sql, [2024]);
        expect(res.ok, res.message).toBe(true);
        expect(res.rows).toHaveLength(1);

        return annualGifts(res.rows[0]);
      };

      const readLifetimeAndEffective = async (
        side: Side,
        who: Awaited<ReturnType<typeof viewer>>,
      ) => {
        const lifetime = (
          await db.query<{ given_cents: string }>(
            "SELECT given_cents::text FROM public.donor_portal_login_lifetime($1,$2,$3)",
            [side.tenant, who.donor, who.user],
          )
        ).rows[0];

        const effective = (
          await db.query<{ total_cents: string }>(
            `SELECT COALESCE(SUM(per_gift.total_cents), 0)::bigint::text AS total_cents
               FROM (
                 SELECT v.posted_gift_id,
                        CASE
                          WHEN bool_or(rs.is_void) THEN 0::bigint
                          ELSE COALESCE(SUM(v.effective_amount_cents), 0)::bigint
                             + private.refund_fee_balance($1, v.posted_gift_id)
                        END AS total_cents
                   FROM public.posted_gift_effective_lines v
                   JOIN private.posted_gift_revision_state rs
                     ON rs.tenant_id = v.tenant_id AND rs.posted_gift_id = v.posted_gift_id
                  WHERE v.tenant_id = $1 AND v.donor_id = $2
                  GROUP BY v.posted_gift_id
               ) per_gift`,
            [side.tenant, who.donor],
          )
        ).rows[0];

        return {
          lifetimeCents: Number(readRow(lifetime).given_cents),
          effectiveCents: Number(readRow(effective).total_cents),
        };
      };

      const beforeWin = await readGifts(owner);
      expect(
        beforeWin.find((g) => g.id === wonFullDispute.giftId),
      ).toMatchObject({ gross: 6000, refunded: 6000 });
      const beforeTotals = await readLifetimeAndEffective(A, owner);
      expect(
        beforeWin.reduce(
          (sum, g) => sum + (readInteger(g.gross) - readInteger(g.refunded)),
          0,
        ),
        "annual net before dispute reinstatement matches lifetime and effective lines",
      ).toBe(beforeTotals.lifetimeCents);
      expect(beforeTotals.lifetimeCents).toBe(beforeTotals.effectiveCents);

      await addEntry(
        A,
        wonFullDispute.giftId,
        "dispute_reinstatement",
        6000,
        "dp_won_full/line1",
        wonFullDispute.primaryLineId,
      );

      const afterWin = await readGifts(owner);
      expect(afterWin).toHaveLength(10);
      expect(
        afterWin.find((g) => g.id === voidedImport.giftId),
      ).toBeUndefined();
      expect(afterWin.find((g) => g.id === peerGift.giftId)).toBeUndefined();
      expect(
        afterWin.find((g) => g.id === outsiderGift.giftId),
      ).toBeUndefined();

      expect(
        afterWin.find((g) => g.id === partialDispute.giftId),
      ).toMatchObject({ gross: 10_000, refunded: 3500 });
      expect(afterWin.find((g) => g.id === fullDispute.giftId)).toMatchObject({
        gross: 8000,
        refunded: 8000,
      });
      expect(
        afterWin.find((g) => g.id === wonFullDispute.giftId),
      ).toMatchObject({ gross: 6000, refunded: 0 });
      expect(
        afterWin.find((g) => g.id === wonPartialDispute.giftId),
      ).toMatchObject({ gross: 7000, refunded: 0 });
      expect(afterWin.find((g) => g.id === downCorrected.giftId)).toMatchObject(
        { gross: 3500, refunded: 0 },
      );
      expect(afterWin.find((g) => g.id === upCorrected.giftId)).toMatchObject({
        gross: 6500,
        refunded: 0,
      });
      expect(afterWin.find((g) => g.id === combined.giftId)).toMatchObject({
        gross: 8500,
        refunded: 2500,
        designation: "Relief fund",
      });
      expect(afterWin.find((g) => g.id === feeCovered.giftId)).toMatchObject({
        gross: 1250,
        refunded: 300,
      });
      expect(afterWin.find((g) => g.id === zeroedManual.giftId)).toMatchObject({
        gross: 0,
        refunded: 0,
      });
      expect(afterWin.find((g) => g.id === hiddenTarget.giftId)).toMatchObject({
        gross: 3200,
        refunded: 700,
        designation: "Project",
      });
      expect(JSON.stringify(afterWin)).not.toMatch(
        /Hidden worker legal|Hidden worker alias|Internal hidden fund/,
      );

      for (const item of afterWin) {
        expect(item.gross).toBeGreaterThanOrEqual(0);
        expect(item.refunded).toBeGreaterThanOrEqual(0);
        expect(item.refunded).toBeLessThanOrEqual(readInteger(item.gross));
      }

      const afterTotals = await readLifetimeAndEffective(A, owner);

      const annualNet = afterWin.reduce(
        (sum, g) => sum + (readInteger(g.gross) - readInteger(g.refunded)),
        0,
      );

      expect(annualNet).toBe(38_950);
      expect(annualNet).toBe(afterTotals.lifetimeCents);
      expect(annualNet).toBe(afterTotals.effectiveCents);

      const peerGifts = await readGifts(peer);
      expect(peerGifts).toHaveLength(1);
      expect(peerGifts[0]).toMatchObject({
        id: peerGift.giftId,
        gross: 4500,
        refunded: 1500,
      });
      expect(
        peerGifts.reduce(
          (sum, g) => sum + (readInteger(g.gross) - readInteger(g.refunded)),
          0,
        ),
      ).toBe((await readLifetimeAndEffective(A, peer)).lifetimeCents);

      const outsiderGifts = await readGifts(outsider);
      expect(outsiderGifts).toHaveLength(1);
      expect(outsiderGifts[0]).toMatchObject({
        id: outsiderGift.giftId,
        gross: 9000,
        refunded: 2000,
      });
      expect(
        outsiderGifts.reduce(
          (sum, g) => sum + (readInteger(g.gross) - readInteger(g.refunded)),
          0,
        ),
      ).toBe(7000);
      expect(
        outsiderGifts.reduce(
          (sum, g) => sum + (readInteger(g.gross) - readInteger(g.refunded)),
          0,
        ),
      ).toBe((await readLifetimeAndEffective(B, outsider)).lifetimeCents);
    }));
});
