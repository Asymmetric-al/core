import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test } from "vitest";

import { adminDatabase, describeLive, userClient } from "./live-stack";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { postingKit } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import {
  asCaller,
  outcomeOf,
  role,
  staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import type {
  Side,
  Staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";

import type { RequestSessionClient } from "../../../packages/api/src/shared/request-session-client";
import type { CrmDonorDetailResponse } from "@asym/database/types";
import type pg from "pg";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

type ListedGift = {
  id: string;
  amountCents: number;
  paymentStatus: string;
  recordedOutsideAsym: boolean;
  voided: boolean;
};

function listed(detail: CrmDonorDetailResponse): ListedGift[] {
  return detail.giftHistory
    .map((gift) => ({
      id: gift.id,
      amountCents: gift.amountCents,
      paymentStatus: gift.shared.paymentStatus,
      recordedOutsideAsym: gift.recordedOutsideAsym === true,
      voided: gift.voided === true,
    }))
    .toSorted((left, right) => (left.id < right.id ? -1 : 1));
}

function sortedById(gifts: ListedGift[]): ListedGift[] {
  return gifts.toSorted((left, right) => (left.id < right.id ? -1 : 1));
}

function listedCurrentCents(
  detail: CrmDonorDetailResponse,
  awaitingReview: readonly string[] = [],
): number {
  let total = 0;

  for (const { id, shared } of detail.giftHistory) {
    if (shared.paymentStatus === "completed" && !awaitingReview.includes(id)) {
      total += shared.amountNetOfRefunds
        ? shared.amountCents
        : shared.amountCents - shared.refundedAmountCents;
    }
  }

  return total;
}

describeLive(
  "FR-34: the person record lists posted gifts whatever their origin, and its lifetime figure is what it lists",
  (stack) => {
    let db: pg.Client;
    let kit: ReturnType<typeof postingKit>;
    let finance: Staff;
    let development: Staff;
    let adminB: Staff;
    const sessions = new Map<string, RequestSessionClient>();

    const gift = {
      asym: "",
      imported: "",
      anonymous: "",
      voided: "",
      onlyA: "",
      onlyB: "",
      reviewP3: "",
      importedP3: "",
      reviewP4: "",
      oldestP4: "",
      secondOldestP4: "",
      anonymousAsymP5: "",
      importedP5: "",
      otherTenant: "",
    };

    const person = {
      p1: "",
      p2: "",
      p3: "",
      p4: "",
      p5: "",
      otherTenant: "",
    };

    async function importGift(
      side: Side,
      donorId: string,
      amount: number,
      giftDate: string,
      anonymous = false,
    ): Promise<string> {
      const id = randomUUID();
      await role(db, null);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
      await db.query(
        `INSERT INTO public.posted_gifts
           (id, tenant_id, source_occurrence_key, posting_kind, donor_id, legal_entity_id,
            is_anonymous, amount, fee_cover_amount_cents, currency, gift_date, entry_surface,
            recorded_outside_asym, import_batch_id, receipt_eligibility,
            receipt_ineligibility_reason, posted_by_mode)
         VALUES ($1::uuid, $2, 'fr34-file:' || $1::uuid::text, 'import', $3, $4, $5, $6, 0, 'usd', $7::date,
                 'import', true, $8, 'recorded_outside_asym', 'recorded_outside_asym', 'import')`,
        [
          id,
          side.tenant,
          donorId,
          side.entity,
          anonymous,
          amount,
          giftDate,
          randomUUID(),
        ],
      );
      await db.query(
        `INSERT INTO public.posted_gift_lines
           (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id,
            missionary_id, is_fee_cover, amount)
         VALUES ($1, $2, $3, 'usd', 1, $4, NULL, false, $5)`,
        [side.tenant, id, side.entity, side.fund, amount],
      );
      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return id;
    }

    async function session(who: Staff): Promise<RequestSessionClient> {
      const existing = sessions.get(who.assignment);

      if (existing) {
        return existing;
      }

      const client = await userClient(stack, db, who.user, {
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      });

      sessions.set(who.assignment, client);

      return client;
    }

    async function detail(who: Staff, donorId: string) {
      return await getAdminCrmDonorDetail({
        sessionClient: await session(who),
        tenantId: who.tenant,
        donorId,
        isTenantAdministrator: false,
        viewerCapabilities: [],
      });
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      kit = postingKit(db);
      await db.query("BEGIN");

      try {
        const world = await kit.world();
        finance = await staff(db, world.A, "finance");
        development = await staff(db, world.A, "development");
        adminB = world.adminB;
        await kit.directCorrections(world.admin);

        const p1 = await kit.giver(world.A);
        person.p1 = p1.id;

        const online = await kit.stage(world.A, world.admin, {
          giver: p1,
          lines: [{ amount: 12_345 }],
        });

        await kit.approve(online);
        gift.asym = online.donation;
        gift.imported = await importGift(world.A, p1.id, 250_000, "2024-03-15");

        gift.anonymous = await importGift(
          world.A,
          p1.id,
          70_000,
          "2024-05-01",
          true,
        );

        gift.voided = await importGift(world.A, p1.id, 4400, "2024-02-01");
        outcomeOf(
          await asCaller(
            db,
            world.admin,
            "select public.correct_posted_gift($1,0,$2,'imported_void','{}','Void imported gift',true) r",
            [gift.voided, randomUUID()],
          ),
        );
        await role(db, null);
        await db.query(
          "UPDATE public.donors SET total_given = 999900 WHERE tenant_id = $1 AND id = $2",
          [world.A.tenant, p1.id],
        );

        const p2 = await kit.giver(world.A);
        person.p2 = p2.id;
        gift.onlyA = await importGift(world.A, p2.id, 100_000, "2023-06-01");
        gift.onlyB = await importGift(world.A, p2.id, 23_456, "2023-07-01");

        const p3 = await kit.giver(world.A);
        person.p3 = p3.id;
        gift.importedP3 = await importGift(
          world.A,
          p3.id,
          10_000,
          "2024-01-10",
        );

        gift.reviewP3 = (
          await kit.stage(world.A, world.admin, {
            giver: p3,
            lines: [{ amount: 1000 }],
          })
        ).donation;

        const p4 = await kit.giver(world.A);
        person.p4 = p4.id;
        gift.oldestP4 = await importGift(world.A, p4.id, 777, "2022-01-01");
        gift.secondOldestP4 = await importGift(
          world.A,
          p4.id,
          1111,
          "2022-01-02",
        );

        for (let day = 0; day < 99; day += 1) {
          const date = new Date(Date.UTC(2022, 0, 3 + day))
            .toISOString()
            .slice(0, 10);

          await importGift(world.A, p4.id, 500, date);
        }

        gift.reviewP4 = (
          await kit.stage(world.A, world.admin, {
            giver: p4,
            lines: [{ amount: 2000 }],
          })
        ).donation;

        const p5 = await kit.giver(world.A);
        person.p5 = p5.id;

        const anonymousOnline = await kit.stage(world.A, world.admin, {
          giver: p5,
          lines: [{ amount: 5000 }],
          anonymous: true,
        });

        await kit.approve(anonymousOnline);
        gift.anonymousAsymP5 = anonymousOnline.donation;
        gift.importedP5 = await importGift(world.A, p5.id, 3000, "2024-04-01");

        const other = await kit.giver(world.B);
        person.otherTenant = other.id;

        gift.otherTenant = await importGift(
          world.B,
          other.id,
          31_000,
          "2024-03-15",
        );

        await role(db, null);
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }, 300_000);

    afterAll(async () => {
      await db?.end();
    });

    test("finance staff see every posted gift of P1, imported ones labelled, the voided one voided, and a lifetime figure equal to the list", async () => {
      const record = await detail(finance, person.p1);

      expect.soft(listed(record)).toEqual(
        sortedById([
          {
            id: gift.asym,
            amountCents: 12_345,
            paymentStatus: "completed",
            recordedOutsideAsym: false,
            voided: false,
          },
          {
            id: gift.imported,
            amountCents: 250_000,
            paymentStatus: "completed",
            recordedOutsideAsym: true,
            voided: false,
          },
          {
            id: gift.anonymous,
            amountCents: 70_000,
            paymentStatus: "completed",
            recordedOutsideAsym: true,
            voided: false,
          },
          {
            id: gift.voided,
            amountCents: 4400,
            paymentStatus: "reversed",
            recordedOutsideAsym: true,
            voided: true,
          },
        ]),
      );

      expect(record.support.lifetimeGivingCents).toBe(
        12_345 + 250_000 + 70_000,
      );
      expect(listedCurrentCents(record)).toBe(
        record.support.lifetimeGivingCents,
      );
      expect(record.giftHistoryTruncated).toBe(false);
      expect(record.support.unlistedGivingCents).toBe(0);
      expect(JSON.stringify(record)).not.toContain(gift.otherTenant);
    });

    test("staff without finance neither see nor count P1's anonymous imported gift, as for gifts given through Asym", async () => {
      const record = await detail(development, person.p1);

      expect
        .soft(listed(record).map((row) => row.id))
        .toEqual([gift.asym, gift.imported, gift.voided].toSorted());
      expect(JSON.stringify(record)).not.toContain(gift.anonymous);
      expect(record.support.lifetimeGivingCents).toBe(262_345);
      expect(listedCurrentCents(record)).toBe(
        record.support.lifetimeGivingCents,
      );
      expect(record.support.unlistedGivingCents).toBe(0);
    });

    test("a person with only imported gifts has them listed, so the record never reads 'No gifts recorded yet'", async () => {
      for (const who of [finance, development]) {
        const record = await detail(who, person.p2);

        expect(listed(record)).toEqual(
          sortedById([
            {
              id: gift.onlyA,
              amountCents: 100_000,
              paymentStatus: "completed",
              recordedOutsideAsym: true,
              voided: false,
            },
            {
              id: gift.onlyB,
              amountCents: 23_456,
              paymentStatus: "completed",
              recordedOutsideAsym: true,
              voided: false,
            },
          ]),
        );
        expect(record.support.lifetimeGivingCents).toBe(123_456);
        expect(listedCurrentCents(record)).toBe(123_456);
      }
    });

    test("a paid gift awaiting review is listed as it is today and not counted; nothing is left out of the list", async () => {
      const record = await detail(finance, person.p3);

      expect(listed(record).map((row) => row.id)).toEqual(
        [gift.importedP3, gift.reviewP3].toSorted(),
      );
      expect(record.support.lifetimeGivingCents).toBe(10_000);
      expect(listedCurrentCents(record, [gift.reviewP3])).toBe(10_000);
      expect(record.giftHistoryTruncated).toBe(false);
      expect(record.support.unlistedGivingCents).toBe(0);
    });

    test("an anonymous gift given through Asym is listed and counted for finance staff, and neither for staff without finance", async () => {
      const forFinance = await detail(finance, person.p5);

      expect(listed(forFinance).map((row) => row.id)).toEqual(
        [gift.anonymousAsymP5, gift.importedP5].toSorted(),
      );
      expect(forFinance.support.lifetimeGivingCents).toBe(8000);
      expect(listedCurrentCents(forFinance)).toBe(8000);

      const forDevelopment = await detail(development, person.p5);

      expect(listed(forDevelopment).map((row) => row.id)).toEqual([
        gift.importedP5,
      ]);
      expect(JSON.stringify(forDevelopment)).not.toContain(
        gift.anonymousAsymP5,
      );
      expect(forDevelopment.support.lifetimeGivingCents).toBe(3000);
      expect(listedCurrentCents(forDevelopment)).toBe(3000);
      expect(forDevelopment.support.unlistedGivingCents).toBe(0);
    });

    test("past the bound the list stays at 100 and says so, the lifetime figure counts every posted gift, and the server names what the list leaves out", async () => {
      for (const who of [finance, development]) {
        const record = await detail(who, person.p4);

        expect(record.giftHistory).toHaveLength(100);
        expect(record.giftHistoryTruncated).toBe(true);

        const ids = new Set(record.giftHistory.map((row) => row.id));
        expect(ids.has(gift.reviewP4)).toBe(true);
        expect(ids.has(gift.oldestP4)).toBe(false);
        expect(ids.has(gift.secondOldestP4)).toBe(false);

        expect(record.support.lifetimeGivingCents).toBe(99 * 500 + 777 + 1111);
        expect(record.support.unlistedGivingCents).toBe(777 + 1111);
        expect(listedCurrentCents(record, [gift.reviewP4]) + 1888).toBe(
          record.support.lifetimeGivingCents,
        );
      }
    });

    test("the other organization's staff cannot read P1, and A's staff cannot read B's person", async () => {
      await expect(detail(adminB, person.p1)).rejects.toMatchObject({
        status: 404,
      });
      await expect(detail(finance, person.otherTenant)).rejects.toMatchObject({
        status: 404,
      });
    });
  },
);
