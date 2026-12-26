import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";

import { adminDatabase, describeLive, userClient } from "./live-stack";
import { resolveSharedDesignationLabel } from "../../../packages/api/src/admin/contribution-shared";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";
import { postingKit } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import { readRowId } from "../../unit/acceptance/issue-2681/postgres-result";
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

type ImportLine = { fund?: string; missionary?: string; amount: number };

const personRecordAnswer = z.object({
  gifts: z.array(z.unknown()),
  donations: z.array(z.unknown()),
});

async function withRecordAnswers<T>(
  run: () => Promise<T>,
): Promise<{ result: T; answers: { gifts: number; donations: number }[] }> {
  const original = globalThis.fetch;
  const answers: { gifts: number; donations: number }[] = [];

  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const response = await original(input, init);
      const { pathname } = new URL(new Request(input).url);

      if (pathname.endsWith("/rpc/staff_crm_person_record")) {
        const { gifts, donations } = personRecordAnswer.parse(
          await response.clone().json(),
        );

        answers.push({ gifts: gifts.length, donations: donations.length });
      }

      return response;
    });

  try {
    return { result: await run(), answers };
  } finally {
    spy.mockRestore();
  }
}

function giftDays(detail: CrmDonorDetailResponse): string[] {
  return detail.giftHistory.map((row) => (row.giftDate ?? "").slice(0, 10));
}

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
      legacyP6: "",
      lateRecordedP7: "",
      oldestP7: "",
      workerNamedP8: "",
      workerNoLoginP8: "",
      generalP8: "",
      splitP8: "",
    };

    const worker = { named: "", noLogin: "" };
    const tiedP9: string[] = [];

    const person = {
      p1: "",
      p2: "",
      p3: "",
      p4: "",
      p5: "",
      p6: "",
      p7: "",
      p8: "",
      p9: "",
      p10: "",
      otherTenant: "",
    };

    async function legacyGift(
      side: Side,
      donorId: string,
      amount: number,
      giftDate: string,
      createdAt: string,
    ): Promise<string> {
      const id = randomUUID();
      await role(db, null);
      await db.query(
        `INSERT INTO public.donations
           (id, tenant_id, donor_id, fund_id, amount, currency, status, intake_format, gift_date, created_at)
         VALUES ($1, $2, $3, $4, $5, 'usd', 'completed', 'legacy_header', $6::date, $7::timestamptz)`,
        [id, side.tenant, donorId, side.fund, amount, giftDate, createdAt],
      );

      return id;
    }

    async function addWorker(
      side: Side,
      displayName: string | null,
    ): Promise<string> {
      await role(db, null);
      const partyId = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [partyId, side.tenant, displayName ?? "Worker without a login"],
      );

      if (displayName !== null) {
        const user = randomUUID();
        await db.query(
          "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
          [user, `${user}@example.test`],
        );
        await db.query(
          "UPDATE public.profiles SET display_name = $2 WHERE user_id = $1",
          [user, `Login of ${displayName}`],
        );
        await db.query(
          "INSERT INTO authz.memberships (tenant_id, user_id, role, is_active) VALUES ($1, $2, 'missionary', true)",
          [side.tenant, user],
        );
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
          [side.tenant, user, partyId],
        );
      }

      return readRowId(
        (
          await db.query(
            "INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id) VALUES ($1, $2, $3) RETURNING id",
            [side.tenant, partyId, side.entity],
          )
        ).rows[0],
      );
    }

    async function importGift(
      side: Side,
      donorId: string,
      amount: number,
      giftDate: string,
      anonymous = false,
      lines: ImportLine[] = [{ fund: side.fund, amount }],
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

      for (const [index, line] of lines.entries()) {
        await db.query(
          `INSERT INTO public.posted_gift_lines
             (tenant_id, posted_gift_id, legal_entity_id, currency, line_number, fund_id,
              missionary_id, is_fee_cover, amount)
           VALUES ($1, $2, $3, 'usd', $4, $5, $6, false, $7)`,
          [
            side.tenant,
            id,
            side.entity,
            index + 1,
            line.fund ?? null,
            line.missionary ?? null,
            line.amount,
          ],
        );
      }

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
        assignment: staffAssignment(who.tenant),
        donorId,
        isTenantAdministrator: false,
        viewerCapabilities: [],
      });
    }

    async function mailReceipt(side: Side, donorId: string, staged: string) {
      await role(db, null);
      await db.query(
        `WITH mail AS (
           INSERT INTO public.communication_events
             (tenant_id, recipient_kind, recipient_party_id, direction, channel, kind, status, occurred_at,
              retention_class, actor_kind, idempotency_key)
           SELECT tenant_id, 'party', party_id, 'outbound', 'email', 'receipt', 'delivered', now(),
                  'official', 'system', $4
             FROM public.donors WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id
         )
         INSERT INTO public.communication_event_relations (tenant_id, event_id, related_type, related_id)
         SELECT tenant_id, id, 'gift', $3 FROM mail`,
        [side.tenant, donorId, staged, randomUUID()],
      );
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
        await mailReceipt(world.A, p1.id, online.stageId);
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
        await mailReceipt(world.A, p5.id, anonymousOnline.stageId);
        gift.anonymousAsymP5 = anonymousOnline.donation;
        gift.importedP5 = await importGift(world.A, p5.id, 3000, "2024-04-01");

        const p6 = await kit.giver(world.A);
        person.p6 = p6.id;
        gift.legacyP6 = await legacyGift(
          world.A,
          p6.id,
          4200,
          "2021-06-01",
          "2021-06-01T12:00:00Z",
        );

        for (let count = 0; count < 101; count += 1) {
          await kit.approve(
            await kit.stage(world.A, world.admin, {
              giver: p6,
              lines: [{ amount: 100 }],
              anonymous: true,
            }),
          );
        }

        const p7 = await kit.giver(world.A);
        person.p7 = p7.id;

        gift.lateRecordedP7 = await legacyGift(
          world.A,
          p7.id,
          5555,
          "2024-12-31",
          "2024-01-01T09:00:00Z",
        );

        for (let day = 0; day < 101; day += 1) {
          const id = await legacyGift(
            world.A,
            p7.id,
            100,
            new Date(Date.UTC(2020, 0, 1 + day)).toISOString().slice(0, 10),
            new Date(Date.UTC(2025, 0, 1, 0, 0, day)).toISOString(),
          );

          if (day === 0) {
            gift.oldestP7 = id;
          }
        }

        const p8 = await kit.giver(world.A);
        person.p8 = p8.id;
        worker.named = await addWorker(world.A, "Grace Ndlovu");
        worker.noLogin = await addWorker(world.A, null);

        const generalFund = readRowId(
          (
            await db.query(
              `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'General Fund', 'direct_link_only') RETURNING id`,
              [world.A.tenant, world.A.entity],
            )
          ).rows[0],
        );

        gift.workerNamedP8 = await importGift(
          world.A,
          p8.id,
          6000,
          "2024-08-01",
          false,
          [{ missionary: worker.named, amount: 6000 }],
        );

        gift.workerNoLoginP8 = await importGift(
          world.A,
          p8.id,
          4000,
          "2024-08-02",
          false,
          [{ missionary: worker.noLogin, amount: 4000 }],
        );

        gift.generalP8 = await importGift(
          world.A,
          p8.id,
          2500,
          "2024-08-03",
          false,
          [{ fund: generalFund, amount: 2500 }],
        );

        gift.splitP8 = await importGift(
          world.A,
          p8.id,
          3000,
          "2024-08-04",
          false,
          [
            { fund: world.A.fund, amount: 1000 },
            { missionary: worker.named, amount: 2000 },
          ],
        );

        const p9 = await kit.giver(world.A);
        person.p9 = p9.id;

        for (let count = 0; count < 102; count += 1) {
          tiedP9.push(
            await legacyGift(
              world.A,
              p9.id,
              100,
              "2019-05-05",
              "2019-05-05T10:00:00Z",
            ),
          );
        }

        const p10 = await kit.giver(world.A);
        person.p10 = p10.id;

        for (let count = 0; count < 151; count += 1) {
          await importGift(world.A, p10.id, 101 + count, "2018-06-01");
        }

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

    test("the timeline shows a receipt mail to all CRM staff, and that of an anonymous gift to finance only", async () => {
      const messages = async (who: Staff, donorId: string) =>
        (await detail(who, donorId)).timeline.flatMap(
          ({ kind, title, description }) =>
            kind === "communication" ? [[title, description]] : [],
        );

      const receipt = [["Receipt", "Email · Delivered"]];

      await expect(messages(finance, person.p1)).resolves.toEqual(receipt);
      await expect(messages(development, person.p1)).resolves.toEqual(receipt);
      await expect(messages(finance, person.p5)).resolves.toEqual(receipt);
      await expect(messages(development, person.p5)).resolves.toEqual([]);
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

    test("staff without finance still see an older gift behind 101 newer gifts hidden from them, and the bound counts only what they may see", async () => {
      const forDevelopment = await detail(development, person.p6);

      expect(forDevelopment.giftHistory.map((row) => row.id)).toEqual([
        gift.legacyP6,
      ]);
      expect(forDevelopment.giftHistoryTruncated).toBe(false);
      expect(forDevelopment.support.lifetimeGivingCents).toBe(4200);
      expect(forDevelopment.support.unlistedGivingCents).toBe(0);

      const { result: forFinance, answers } = await withRecordAnswers(
        async () => await detail(finance, person.p6),
      );

      expect(answers).toEqual([{ gifts: 100, donations: 100 }]);
      expect(forFinance.giftHistory).toHaveLength(100);
      expect(forFinance.giftHistoryTruncated).toBe(true);
      expect(forFinance.giftHistory.map((row) => row.id)).not.toContain(
        gift.legacyP6,
      );
      expect(forFinance.support.lifetimeGivingCents).toBe(101 * 100 + 4200);
      expect(forFinance.support.unlistedGivingCents).toBe(100 + 4200);
    });

    test("the list follows gift dates, not entry order, and the reader answers no more gifts than it holds", async () => {
      for (const who of [finance, development]) {
        const { result: record, answers } = await withRecordAnswers(
          async () => await detail(who, person.p7),
        );

        expect(record.giftHistory[0]?.id).toBe(gift.lateRecordedP7);
        expect(record.giftHistory).toHaveLength(100);
        expect(record.giftHistoryTruncated).toBe(true);
        expect(record.giftHistory.map((row) => row.id)).not.toContain(
          gift.oldestP7,
        );
        const days = giftDays(record);

        expect(days).not.toContain("");
        expect(days).toEqual(days.toSorted().toReversed());
        expect(record.support.lifetimeGivingCents).toBe(101 * 100 + 5555);
        expect(record.support.unlistedGivingCents).toBe(2 * 100);

        expect(answers).toEqual([{ gifts: 100, donations: 100 }]);
      }
    });

    test("gifts tied on gift date and entry time keep one order by id, past the bound as within it", async () => {
      const record = await detail(development, person.p9);

      expect(record.giftHistory.map((row) => row.id)).toEqual(
        tiedP9.toSorted().toReversed().slice(0, 100),
      );
      expect(record.giftHistoryTruncated).toBe(true);
      expect(record.support.unlistedGivingCents).toBe(200);
    });

    test("a person with more imported gifts than the list holds has each one counted, from one answer that carries only the listed ones", async () => {
      for (const who of [finance, development]) {
        const { result: record, answers } = await withRecordAnswers(
          async () => await detail(who, person.p10),
        );

        const lifetime = (151 * (101 + 251)) / 2;

        expect(record.support.lifetimeGivingCents).toBe(lifetime);
        expect(record.giftHistory).toHaveLength(100);
        expect(record.giftHistoryTruncated).toBe(true);
        expect(record.support.unlistedGivingCents).toBe(
          lifetime - listedCurrentCents(record),
        );
        expect(answers).toEqual([{ gifts: 100, donations: 0 }]);
      }
    });

    test("an imported gift to a worker reads as that worker, by their own record and with or without a login, beside a genuine General Fund gift and a split gift", async () => {
      const record = await detail(finance, person.p8);

      const summaries = new Map(
        record.giftHistory.map((row) => [
          row.id,
          row.shared.designationSummary,
        ]),
      );

      expect(summaries.get(gift.workerNamedP8)).toMatchObject({
        fundId: null,
        missionaryId: worker.named,
        missionaryName: "Grace Ndlovu",
        lineCount: 1,
      });
      expect(summaries.get(gift.workerNoLoginP8)).toMatchObject({
        fundId: null,
        missionaryId: worker.noLogin,
        missionaryName: "Worker without a login",
        lineCount: 1,
      });
      expect(summaries.get(gift.splitP8)?.lineCount).toBe(2);

      const labels = new Map(
        [...summaries].map(([id, summary]) => [
          id,
          resolveSharedDesignationLabel(summary),
        ]),
      );

      expect(Object.fromEntries(labels)).toEqual({
        [gift.workerNamedP8]: "Grace Ndlovu",
        [gift.workerNoLoginP8]: "Worker without a login",
        [gift.generalP8]: "General Fund",
        [gift.splitP8]: "2 designations",
      });
      expect(record.support.lifetimeGivingCents).toBe(
        6000 + 4000 + 2500 + 3000,
      );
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
