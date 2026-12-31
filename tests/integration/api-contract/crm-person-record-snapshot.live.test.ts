import { afterAll, beforeAll, expect, test, vi } from "vitest";

import { adminDatabase, describeLive, userClient } from "./live-stack";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";
import { crmKeptGivingKit } from "../../unit/acceptance/issue-2681/crm-kept-giving-kit";
import { postingKit } from "../../unit/acceptance/issue-2681/donor-giving-posting-harness";
import { givingKit } from "../../unit/acceptance/issue-2681/staff-report-kit";
import {
  role,
  staff,
} from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../../unit/acceptance/issue-2681/wp8a-rest2a-harness";
import { commitment } from "../../unit/acceptance/issue-2685/monthly-commitment-fixture";

import type { RequestSessionClient } from "../../../packages/api/src/shared/request-session-client";
import type pg from "pg";

type Call = {
  route: string;
  step: number;
  notes: string | null;
  order: string | null;
  body: unknown;
};

async function callsOf<T>(run: () => Promise<T>) {
  const original = globalThis.fetch;
  const calls: Call[] = [];
  let finishedSteps = 0;

  const spy = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const step = finishedSteps + 1;
      const request = new Request(input, init);
      const url = new URL(request.url);
      const route = url.pathname.replace(/^\//, "");
      calls.push({
        route,
        step,
        notes: request.headers.get("x-asym-crm-notes"),
        order: url.searchParams.get("order"),
        body:
          route === "rpc/staff_donor_activities" ? await request.json() : null,
      });
      const response = await original(input, init);
      finishedSteps = Math.max(finishedSteps, step);

      return response;
    });

  try {
    return { record: await run(), calls };
  } finally {
    spy.mockRestore();
  }
}

const routes = (calls: Call[], step: number) =>
  calls.flatMap((call) => (call.step === step ? [call.route] : [])).toSorted();

const FIRST_STEP = [
  "donors",
  "field_policies",
  "rpc/staff_crm_person_record",
  "rpc/staff_donor_activities",
  "rpc/staff_person_communications",
];

describeLive(
  "FR-52: the person record is one read of the giving ledger, however long the history",
  (stack) => {
    let db: pg.Client;
    let finance: Staff;
    let development: Staff;
    let admin: Staff;
    let adminB: Staff;
    const sessions = new Map<string, RequestSessionClient>();

    const person = {
      online: "",
      imported: "",
      legacy: "",
      long: "",
      abroad: "",
      onlyAbroad: "",
      dated: "",
      datedOnly: "",
      pledged: "",
      monthly: "",
      plain: "",
      undated: "",
    };

    async function session(who: Staff) {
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

    async function open(who: Staff, donorId: string) {
      const sessionClient = await session(who);

      return await callsOf(
        async () =>
          await getAdminCrmDonorDetail({
            sessionClient,
            tenantId: who.tenant,
            assignment: staffAssignment(who.tenant),
            donorId,
            isTenantAdministrator: who.assignment === admin.assignment,
            viewerCapabilities: [],
          }),
      );
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      await db.query("BEGIN");

      try {
        const posting = postingKit(db);
        const world = await posting.world();
        const giving = givingKit(db);
        const { A } = world;
        finance = await staff(db, A, "finance");
        development = await staff(db, A, "development");
        admin = world.admin;
        adminB = world.adminB;

        const currencyRule = await db.query<{ definition: string }>(
          `SELECT pg_get_constraintdef(oid) AS definition
             FROM pg_constraint
            WHERE conrelid = 'public.legal_entities'::regclass
              AND conname = 'legal_entities_currency_check'`,
        );

        const books = await crmKeptGivingKit(db).cad(A);

        const online = await posting.giver(A);
        person.online = online.id;
        await posting.approve(
          await posting.stage(A, world.admin, { giver: online }),
        );
        await posting.stage(A, world.admin, { giver: online });

        person.imported = await giving.donor(A, { name: "Imported Giver" });
        await giving.gift(A, person.imported, "2025-02-03", [{ cents: 700 }], {
          imported: true,
        });

        person.legacy = await giving.donor(A, { name: "Legacy Giver" });
        await giving.legacyGift(A, person.legacy, 4200, {
          date: "2024-04-05",
        });
        await db.query(
          `INSERT INTO public.crm_notes (tenant_id, linked_record_id, linked_record_type, title, body, visibility)
           VALUES ($1, $2, 'donor_profile', 'Visit', 'Met in May', 'standard'),
                  ($1, $2, 'donor_profile', 'Bequest', 'Call privately', 'restricted')`,
          [A.tenant, person.legacy],
        );
        await db.query(
          `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date)
           VALUES ($1, $2, 'crm_note_restricted', 'Letter sent', now())`,
          [A.tenant, person.legacy],
        );

        person.long = await giving.donor(A, { name: "Long Giver" });
        await giving.postGifts(
          A,
          person.long,
          1200,
          100,
          "date '2020-01-01' + n",
        );

        person.abroad = await giving.donor(A, { name: "Two Currency Giver" });
        await giving.gift(A, person.abroad, "2019-01-01", [{ cents: 5000 }], {
          books,
        });
        await giving.legacyGift(A, person.abroad, 300, {
          date: "2019-01-02",
          currency: "CAD",
        });
        await giving.legacyGift(A, person.abroad, 250, { date: "2019-01-03" });
        await giving.postGifts(
          A,
          person.abroad,
          100,
          1000,
          "date '2021-01-01' + n",
        );
        await giving.gift(A, person.abroad, "2025-01-01", [{ cents: 90 }], {
          books,
        });

        person.onlyAbroad = await giving.donor(A, { name: "Abroad Giver" });
        await giving.gift(
          A,
          person.onlyAbroad,
          "2025-01-01",
          [{ cents: 640 }],
          { books },
        );

        person.dated = await giving.donor(A, { name: "Dated Giver" });
        await giving.gift(A, person.dated, "2023-01-01", [{ cents: 100 }]);
        await giving.legacyGift(A, person.dated, 100, { date: "2024-06-07" });
        await giving.legacyGift(A, person.dated, 100, {
          date: "2025-08-09",
          status: "pending",
        });

        person.datedOnly = await giving.donor(A, { name: "Date Only Giver" });
        await role(db, null);
        await db.query(
          "UPDATE public.donors SET last_gift_date = '2026-12-01T00:00:00Z' WHERE id = ANY ($1)",
          [[person.dated, person.datedOnly]],
        );

        person.pledged = await giving.donor(A, { name: "Pledged Giver" });
        await db.query(
          `INSERT INTO public.donor_pledges (tenant_id, donor_id, amount, frequency, status, next_payment_date)
           SELECT $1, $2, 1000, 'monthly', s.status,
                  CASE WHEN n <= 55 THEN current_date - 3 ELSE current_date + 30 END
             FROM (VALUES ('active', 60), ('lapsed', 30), ('cancelled', 25)) AS s(status, many)
             CROSS JOIN LATERAL generate_series(1, s.many) AS n`,
          [A.tenant, person.pledged],
        );

        person.monthly = await giving.donor(A, { name: "Monthly Giver" });

        for (const status of [
          "active",
          "past_due",
          "stop_pending",
          "cancelled",
          "pending",
          "not_started",
        ]) {
          await commitment(db, A, {
            donor: person.monthly,
            status,
            invoice: null,
          });
        }

        await commitment(db, A, {
          donor: person.monthly,
          anonymous: true,
          status: "past_due",
          invoice: null,
        });
        await commitment(db, A, {
          donor: person.monthly,
          needsProof: true,
          invoice: null,
        });

        person.plain = await giving.donor(A, { name: "Plain Giver" });
        person.undated = await giving.donor(A, { name: "Undated activities" });
        await role(db, null);

        for (const { definition } of currencyRule.rows) {
          await db.query(
            `ALTER TABLE public.legal_entities
               ADD CONSTRAINT legal_entities_currency_check ${definition.replace(/ NOT VALID$/, "")} NOT VALID`,
          );
        }

        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }, 300_000);

    afterAll(async () => {
      await db?.end();
    });

    test("a person with online or legacy gifts takes eight calls in two steps", async () => {
      for (const who of [finance, development]) {
        for (const id of [person.online, person.legacy]) {
          const { calls } = await open(who, id);

          expect(calls).toHaveLength(8);
          expect(routes(calls, 1)).toEqual(FIRST_STEP);
          expect(routes(calls, 2)).toEqual([
            "rpc/crm_duplicate_pairs",
            "rpc/crm_party_rows",
            "rpc/staff_receipt_delivery_states",
          ]);
        }
      }
    });

    test("FR-206: only the person record's activity request opts into visible CRM notes", async () => {
      const { calls, record } = await open(development, person.legacy);

      expect(calls.filter((call) => call.notes !== null)).toMatchObject([
        {
          route: "rpc/staff_donor_activities",
          notes: "1",
          order: "date.desc,id.asc,title.asc.nullsfirst",
          body: { p_donor_id: person.legacy, p_limit: 51 },
        },
      ]);
      expect(
        record.timeline.filter((entry) => entry.kind === "note"),
      ).toMatchObject([
        { title: "Visit", description: "Met in May", visibility: "standard" },
      ]);
      expect(record.timeline.map((entry) => entry.title)).not.toContain(
        "Bequest",
      );
      expect(record.timeline).toContainEqual(
        expect.objectContaining({
          title: "Letter sent",
          kind: "activity",
          visibility: "standard",
        }),
      );

      const { record: privileged } = await open(admin, person.legacy);

      expect(privileged.timeline).toContainEqual(
        expect.objectContaining({
          kind: "note",
          title: "Bequest",
          visibility: "restricted",
        }),
      );

      const client = await session(admin);

      const legacy = await client
        .rpc("staff_donor_activities", {
          p_donor_id: person.legacy,
          p_limit: 51,
        })
        .select("type, title");

      expect(legacy.error).toBeNull();
      expect(legacy.data).toEqual([
        { type: "crm_note_restricted", title: "Letter sent" },
      ]);
    });

    test("FR-206: a fresh note precedes undated activities in the first 50 returned through PostgREST", async () => {
      await db.query(
        `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date, created_at)
         SELECT $1, $2, 'call', 'Call ' || i, NULL, now() - make_interval(mins => i)
           FROM generate_series(1, 50) AS i`,
        [development.tenant, person.undated],
      );
      await db.query(
        `INSERT INTO public.crm_notes (tenant_id, linked_record_id, linked_record_type, title, body, visibility)
         VALUES ($1, $2, 'donor_profile', 'Latest visit', 'Today', 'standard')`,
        [development.tenant, person.undated],
      );

      async function expectLatestVisit() {
        const { record } = await open(development, person.undated);

        expect(record.timelineActivityTruncated).toBe(true);
        expect(record.timeline.map((entry) => entry.title)).toEqual([
          "Latest visit",
          ...Array.from({ length: 49 }, (_, i) => `Call ${i + 1}`),
        ]);
      }

      await expectLatestVisit();
      await db.query(
        `INSERT INTO public.donor_activities (tenant_id, donor_id, type, title, date, created_at)
         VALUES ($1, $2, 'call', 'Call 51', NULL, NULL)`,
        [development.tenant, person.undated],
      );
      await expectLatestVisit();

      await db.query(
        `INSERT INTO public.crm_notes (id, tenant_id, linked_record_id, linked_record_type, title, body, visibility, created_at)
         SELECT id, tenant_id, donor_id::text, 'donor_profile', 'Visit at the cutoff', 'Earlier', 'standard', created_at
           FROM public.donor_activities
          WHERE tenant_id = $1 AND donor_id = $2 AND title = 'Call 49'`,
        [development.tenant, person.undated],
      );

      const { record } = await open(development, person.undated);

      expect(record.timeline).toHaveLength(50);
      expect(record.timeline.at(-1)).toMatchObject({
        kind: "note",
        title: "Visit at the cutoff",
      });
    });

    test("a person with only imported gifts takes seven calls in two steps, and so does one with 1,200 gifts", async () => {
      for (const id of [person.imported, person.long, person.plain]) {
        const { calls } = await open(finance, id);

        expect(calls).toHaveLength(7);
        expect(routes(calls, 2)).toEqual([
          "rpc/crm_duplicate_pairs",
          "rpc/crm_party_rows",
        ]);
        expect(routes(calls, 1)).toEqual(FIRST_STEP);
      }

      const { record } = await open(finance, person.long);

      expect(record.giftHistory).toHaveLength(100);
      expect(record.giftHistoryTruncated).toBe(true);
      expect(record.support.lifetimeGivingCents).toBe(
        1200 * 100 + (3 * (1199 * 1200)) / 2,
      );
    });

    test("money is given for each currency, listed or not, and unlike currencies are never added in those figures", async () => {
      const { record } = await open(development, person.abroad);

      const dollars = 100 * 1000 + (3 * (99 * 100)) / 2;

      expect(record.support.givingByCurrency).toEqual([
        {
          currencyCode: "CAD",
          lifetimeCents: 5000 + 300 + 90,
          unlistedCents: 5300,
        },
        {
          currencyCode: "USD",
          lifetimeCents: dollars + 250,
          unlistedCents: 250 + 1000,
        },
      ]);
      expect(record.support.lifetimeGivingCents).toBe(dollars + 250 + 5390);

      const { record: abroad } = await open(development, person.onlyAbroad);

      expect(abroad.support.givingByCurrency).toEqual([
        { currencyCode: "CAD", lifetimeCents: 640, unlistedCents: 0 },
      ]);

      const { record: plain } = await open(development, person.plain);

      expect(plain.support.givingByCurrency).toEqual([]);
      expect(plain.support.lifetimeGivingCents).toBe(0);
    });

    test("the last gift is the newest gift that counts, posted or legacy, and never the date kept on the donor", async () => {
      const { record } = await open(finance, person.dated);

      expect(record.support.lastGiftAt).toBe("2024-06-07T00:00:00.000Z");

      const { record: none } = await open(finance, person.datedOnly);

      expect(none.support.lastGiftAt).toBeNull();
    });

    test("every pledge is counted, also past the fiftieth", async () => {
      const { record } = await open(development, person.pledged);

      expect(record.support).toMatchObject({
        activeRecurringCommitments: 60,
        atRiskCommitments: 55,
        lapsedCommitments: 55,
      });
    });

    test("monthly commitments count beside pledges, and only the ones the caller may see", async () => {
      const { record: forDevelopment } = await open(
        development,
        person.monthly,
      );

      expect(forDevelopment.support).toMatchObject({
        activeRecurringCommitments: 3,
        atRiskCommitments: 1,
        lapsedCommitments: 1,
      });

      const { record: forFinance } = await open(finance, person.monthly);

      expect(forFinance.support).toMatchObject({
        activeRecurringCommitments: 4,
        atRiskCommitments: 2,
        lapsedCommitments: 1,
      });
    });

    test("another organization's person, an unknown id and an id that is no id all answer 404", async () => {
      const refused = async (who: Staff, id: string) => {
        try {
          await open(who, id);

          return null;
        } catch (error) {
          return error;
        }
      };

      const refusals = [
        await refused(adminB, person.online),
        await refused(finance, "00000000-0000-4000-8000-000000000001"),
        await refused(finance, "not-an-id"),
      ];

      for (const refusal of refusals) {
        expect(refusal).toMatchObject({
          status: 404,
          message: "CRM donor record not found.",
        });
      }
    });
  },
);
