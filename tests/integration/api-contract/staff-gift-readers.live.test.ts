import { randomUUID } from "node:crypto";

import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";
import { z } from "zod";

import {
  addPaidGift,
  addStaffReader,
  createAnonymousGiverFixture,
  giverStrings,
} from "./anonymous-giver-fixture";
import type {
  AnonymousGiverFixture,
  FixtureGift,
  StaffReader,
  StaffRoleKind,
} from "./anonymous-giver-fixture";
import { collectStrings } from "./fixtures";
import {
  adminDatabase,
  dataApiClient,
  describeLive,
  userClient,
} from "./live-stack";
import type { DataApiClient } from "./live-stack";
import { getAdminCrmDonorDetail } from "../../../packages/api/src/admin/crm/detail/service";
import { staffAssignment } from "../../../packages/api/tests/fixtures/staff-person-communications";
import { readStaffGiftReceiptAttempt } from "../../../packages/api/src/giving/receipt-attempt";
import { readMissionaryGiftHistory } from "../../../packages/api/src/missionaries/metrics";
import {
  readRowId,
  readText,
} from "../../unit/acceptance/issue-2681/postgres-result";
import { worker } from "../../unit/acceptance/issue-2681/wp8a-rest1-harness";

import type pg from "pg";

const SINCE = "2020-01-01T00:00:00.000Z";

const PROCESSOR_COLUMNS =
  "id, amount, stripe_payment_intent_id, stripe_charge_id, stripe_refund_ids, provider_account_ref, has_provider_charge";

const processorRow = z.object({
  id: z.string(),
  amount: z.number(),
  stripe_payment_intent_id: z.string().nullable(),
  stripe_charge_id: z.string().nullable(),
  stripe_refund_ids: z.array(z.string()).nullable(),
  provider_account_ref: z.string().nullable(),
  has_provider_charge: z.boolean(),
});

const intakeGift = z.looseObject({
  id: z.string(),
  amount: z.number(),
  donor_id: z.string().nullable(),
  pledge_id: z.string().nullable(),
  has_provider_charge: z.boolean(),
});

const legacyGift = z.looseObject({
  id: z.string(),
  amount: z.number(),
  donor_id: z.string().nullable(),
  created_at: z.string(),
});

const agreementRow = z.looseObject({
  id: z.string(),
  stripe_subscription_id: z.string().nullable(),
  linked_gift_count: z.number(),
  last_linked_gift_date: z.string().nullable(),
});

const ROLES_WITHOUT_PROVIDER_ACTIONS = [
  "mobilizer",
  "finance",
  "development",
  "hr",
  "member_care",
] as const;

const EVERY_STAFF_ROLE = [...ROLES_WITHOUT_PROVIDER_ACTIONS, "admin"] as const;

const ROLES_WITHOUT_THE_GIVER = [
  "mobilizer",
  "development",
  "hr",
  "member_care",
] as const;

const ROLES_WITH_THE_GIVER = ["finance", "admin"] as const;

describeLive(
  "FR-112: staff read gifts through functions that keep every row and its money and leave out what the role may not see",
  (stack) => {
    let db: pg.Client;
    let f: AnonymousGiverFixture;
    let hidden: FixtureGift;
    let staff: Record<StaffRoleKind, StaffReader>;
    let missionary: DataApiClient;
    let donor: DataApiClient;
    let workerId = "";
    let otherWorkerId = "";
    let pledgeId = "";

    const legacy = { stored: "", unnamed: "", movedIn: "" };
    const mail = { hidden: "", hiddenResend: "", named: "" };
    const charge = `ch_r50a${randomUUID().slice(0, 8)}`;
    const refund = `re_r50a${randomUUID().slice(0, 8)}`;
    const subscription = `sub_r50a${randomUUID().slice(0, 8)}`;
    const customer = `cus_r50a${randomUUID().slice(0, 8)}`;

    const clientOf = (reader: StaffReader) =>
      dataApiClient(stack, reader.token, reader.headers);

    const as = (kind: StaffRoleKind) => clientOf(staff[kind]);

    const donorIdOf = (gift: FixtureGift) => {
      if (!gift.giver.donorId) {
        throw new Error(`no donor for ${gift.giver.first}`);
      }

      return gift.giver.donorId;
    };

    const leaks = (value: unknown, gift: FixtureGift) => {
      const strings = [...collectStrings(value)];

      return giverStrings(gift.giver).filter((needle) =>
        strings.some((text) => text.includes(needle)),
      );
    };

    const idsOf = (rows: { id: string }[]) =>
      rows.map((row) => row.id).toSorted();

    async function one(sql: string, params: unknown[]) {
      const { rows } = await db.query(sql, params);

      return readText(z.object({ value: z.string() }).parse(rows[0]).value);
    }

    async function addLegacyGift(input: {
      donorId: string;
      missionaryId: string;
      amount: number;
      createdAt: string;
    }) {
      const id = randomUUID();
      await db.query(
        `INSERT INTO public.donations
           (id, tenant_id, donor_id, missionary_id, amount, currency, status, intake_format, gift_date, created_at)
         VALUES ($1, $2, $3, $4, $5, 'usd', 'completed', 'legacy_header', $6::timestamptz::date, $6::timestamptz)`,
        [
          id,
          f.fx.A.tenant,
          input.donorId,
          input.missionaryId,
          input.amount,
          input.createdAt,
        ],
      );

      return id;
    }

    async function receiptMail(
      gift: FixtureGift,
      status: string,
      requestedAt: string,
      resendOf: string | null,
    ) {
      const id = randomUUID();

      const staged = await one(
        "SELECT id::text AS value FROM public.staged_gifts WHERE donation_id = $1",
        [gift.donationId],
      );

      await db.query("SET session_replication_role = replica");
      await db.query(
        `INSERT INTO public.email_send_logs
           (id, tenant_id, idempotency_key, correlation_id, status, purpose, source_kind, source_id,
            staged_gift_id, recipient_kind, recipient_id, consent, request_digest, requested_at, resend_of)
         VALUES ($1, $2, $3, $3, $4, 'receipt', 'staged_gift', $5, $5, 'donor', $6, '{}', repeat('a', 64), $7, $8)`,
        [
          id,
          f.fx.A.tenant,
          `r50a:${id}`,
          status,
          staged,
          donorIdOf(gift),
          requestedAt,
          resendOf,
        ],
      );
      await db.query("SET session_replication_role = origin");

      return id;
    }

    async function signedInWorker() {
      const user = randomUUID();
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, 'R50a worker')",
        [party, f.fx.A.tenant],
      );
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, `${user}@example.test`],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $3, 'invitation')`,
        [f.fx.A.tenant, user, party],
      );

      const assignment = await one(
        `INSERT INTO authz.memberships (tenant_id, user_id, role, is_active)
         VALUES ($1, $2, 'missionary', true) RETURNING id::text AS value`,
        [f.fx.A.tenant, user],
      );

      const { rows } = await db.query(
        `INSERT INTO public.missionaries (tenant_id, party_id, legal_entity_id)
         VALUES ($1, $2, $3) RETURNING id`,
        [f.fx.A.tenant, party, f.fx.A.entity],
      );

      const client = await userClient(stack, db, user, {
        "x-asym-tenant": f.fx.A.tenant,
        "x-asym-assignment": assignment,
      });

      return { id: readRowId(rows[0]), client };
    }

    beforeAll(async () => {
      db = await adminDatabase(stack);
      f = await createAnonymousGiverFixture(stack, db);
      const { A } = f.fx;

      staff = {
        ...f.readers,
        development: await addStaffReader(stack, db, A, "development"),
        hr: await addStaffReader(stack, db, A, "hr"),
        member_care: await addStaffReader(stack, db, A, "member_care"),
      };

      const namedGiver = f.gifts.named.giver;
      const namedDonor = donorIdOf(f.gifts.named);

      hidden = await addPaidGift(db, A, namedGiver, {
        anonymous: true,
        amount: 98_765,
      });

      assert.strictEqual(donorIdOf(hidden), namedDonor);

      await db.query("SET session_replication_role = replica");
      await db.query(
        `UPDATE public.donations SET stripe_charge_id = $2, stripe_refund_ids = ARRAY[$3], gift_date = gift_date + 1
          WHERE id = $1`,
        [hidden.donationId, charge, refund],
      );
      await db.query("SET session_replication_role = origin");

      pledgeId = randomUUID();
      await db.query(
        `INSERT INTO public.donor_pledges
           (id, tenant_id, donor_id, fund_id, amount, frequency, status, currency, stripe_subscription_id)
         VALUES ($1, $2, $3, $4, 34567, 'monthly', 'active', 'usd', $5)`,
        [pledgeId, A.tenant, namedDonor, A.fund, subscription],
      );
      await db.query(
        "UPDATE public.donations SET pledge_id = $1 WHERE id = ANY ($2::uuid[])",
        [pledgeId, [hidden.donationId, f.gifts.named.donationId]],
      );

      const signed = await signedInWorker();
      workerId = signed.id;
      missionary = signed.client;
      await db.query("BEGIN");
      otherWorkerId = await worker(db, A, "standard");
      await db.query("COMMIT");

      await db.query(
        `UPDATE public.donors
            SET ministry_assignment_id = $2, stripe_customer_id = $3,
                giving_preferences = '{"defaultAnonymousToRecipient": false}'
          WHERE id = $1`,
        [namedDonor, workerId, customer],
      );

      legacy.stored = await addLegacyGift({
        donorId: namedDonor,
        missionaryId: workerId,
        amount: 1111,
        createdAt: "2026-02-03T10:00:00Z",
      });
      legacy.unnamed = await addLegacyGift({
        donorId: donorIdOf(f.gifts.correctedToNamed),
        missionaryId: workerId,
        amount: 2222,
        createdAt: "2026-02-04T10:00:00Z",
      });
      legacy.movedIn = await addLegacyGift({
        donorId: namedDonor,
        missionaryId: otherWorkerId,
        amount: 3333,
        createdAt: "2026-02-05T10:00:00Z",
      });
      await db.query(
        `INSERT INTO public.contribution_adjustments
           (tenant_id, donation_id, adjustment_type, effective_values, reason, source_surface)
         VALUES ($1, $2, 'missionary', jsonb_build_object('missionaryId', $3::text), 'R50a fixture', 'api')`,
        [A.tenant, legacy.movedIn, workerId],
      );

      await db.query(
        `INSERT INTO public.contribution_receipt_delivery_policies (tenant_id, pdf_capability)
         VALUES ($1, 'admin.gifts.manage')
         ON CONFLICT (tenant_id) DO UPDATE SET pdf_capability = 'admin.gifts.manage'`,
        [A.tenant],
      );

      mail.hidden = await receiptMail(
        f.gifts.anonStaged,
        "failed",
        "2026-03-01T10:00:00Z",
        null,
      );
      mail.hiddenResend = await receiptMail(
        f.gifts.anonStaged,
        "unknown",
        "2026-03-02T10:00:00Z",
        mail.hidden,
      );
      mail.named = await receiptMail(
        f.gifts.named,
        "unknown",
        "2026-03-01T10:00:00Z",
        null,
      );

      const login = namedGiver.login;

      if (!login) {
        throw new Error("the named giver has no login");
      }

      donor = await userClient(stack, db, login.id, {
        "x-asym-tenant": A.tenant,
        "x-asym-assignment": await one(
          "SELECT id::text AS value FROM authz.memberships WHERE user_id = $1 AND tenant_id = $2",
          [login.id, A.tenant],
        ),
      });
    });

    afterAll(async () => {
      await db?.end();
    });

    describe("processor ids", () => {
      async function processorRows(kind: StaffRoleKind) {
        const answer = await as(kind)
          .rpc("staff_contribution_list", {
            p_donation_ids: [hidden.donationId, f.gifts.declined.donationId],
          })
          .select(PROCESSOR_COLUMNS);

        expect(answer.error, kind).toBeNull();

        const rows = z.array(processorRow).parse(answer.data);

        return {
          paid: rows.find((row) => row.id === hidden.donationId),
          declined: rows.find((row) => row.id === f.gifts.declined.donationId),
        };
      }

      async function foundBy(kind: StaffRoleKind, pattern: string) {
        const answer = await as(kind)
          .rpc("staff_contribution_list", { p_search_pattern: pattern })
          .select("id, amount");

        expect(answer.error, kind).toBeNull();

        return answer.data;
      }

      const paymentIntent = () =>
        one(
          "SELECT stripe_payment_intent_id AS value FROM public.donations WHERE id = $1",
          [hidden.donationId],
        );

      it.each(ROLES_WITHOUT_PROVIDER_ACTIONS)(
        "%s staff get the gift, its money and whether it was charged, and no processor id",
        async (kind) => {
          const { paid, declined } = await processorRows(kind);

          expect(paid).toEqual({
            id: hidden.donationId,
            amount: hidden.amount,
            stripe_payment_intent_id: null,
            stripe_charge_id: null,
            stripe_refund_ids: null,
            provider_account_ref: null,
            has_provider_charge: true,
          });
          expect(declined).toMatchObject({
            amount: f.gifts.declined.amount,
            has_provider_charge: false,
          });
        },
      );

      it("the administrator, who holds the provider capability, gets every processor id", async () => {
        const { paid } = await processorRows("admin");

        expect(paid).toEqual({
          id: hidden.donationId,
          amount: hidden.amount,
          stripe_payment_intent_id: await paymentIntent(),
          stripe_charge_id: charge,
          stripe_refund_ids: [refund],
          provider_account_ref: f.fx.A.account,
          has_provider_charge: true,
        });
      });

      it.each(ROLES_WITHOUT_PROVIDER_ACTIONS)(
        "a search by processor id finds nothing for %s staff",
        async (kind) => {
          await expect(foundBy(kind, await paymentIntent())).resolves.toEqual(
            [],
          );
          await expect(foundBy(kind, `%${charge}%`)).resolves.toEqual([]);
        },
      );

      it("a search by processor id finds the gift for the administrator", async () => {
        const found = [{ id: hidden.donationId, amount: hidden.amount }];

        await expect(foundBy("admin", await paymentIntent())).resolves.toEqual(
          found,
        );
        await expect(foundBy("admin", `%${charge}%`)).resolves.toEqual(found);
      });

      it("staff_filtered_contributions follows the same rule and returns every gift to each role", async () => {
        const filtered = async (kind: StaffRoleKind) => {
          const answer = await as(kind)
            .rpc("staff_filtered_contributions", { p_fund_ids: [f.fx.A.fund] })
            .select("id, amount, stripe_payment_intent_id, stripe_charge_id");

          expect(answer.error, kind).toBeNull();

          return answer.data ?? [];
        };

        const admin = await filtered("admin");

        expect(admin.find((row) => row.id === hidden.donationId)).toMatchObject(
          { stripe_charge_id: charge },
        );

        for (const kind of ROLES_WITHOUT_PROVIDER_ACTIONS) {
          const rows = await filtered(kind);

          expect(idsOf(rows), kind).toEqual(idsOf(admin));
          expect(
            rows.filter(
              (row) => row.stripe_payment_intent_id ?? row.stripe_charge_id,
            ),
            kind,
          ).toEqual([]);
        }
      });
    });

    describe("a donor's gifts in the CRM", () => {
      const namedDonor = () => donorIdOf(f.gifts.named);

      async function byDonor(kind: StaffRoleKind, limit = 100) {
        const answer = await as(kind).rpc("staff_donor_intake_gifts", {
          p_donor_id: namedDonor(),
          p_limit: limit,
        });

        expect(answer.error, kind).toBeNull();

        return z.array(intakeGift).parse(answer.data);
      }

      const legacyIds = () => [legacy.stored, legacy.movedIn];

      it.each(ROLES_WITHOUT_THE_GIVER)(
        "%s staff asking by donor are not told of the anonymous gift, before the limit is applied",
        async (kind) => {
          const rows = await byDonor(kind);

          expect(idsOf(rows)).toEqual(
            [f.gifts.named.donationId, ...legacyIds()].toSorted(),
          );
          expect(rows[0]).toMatchObject({
            id: f.gifts.named.donationId,
            amount: f.gifts.named.amount,
            donor_id: namedDonor(),
            pledge_id: pledgeId,
            has_provider_charge: true,
          });
          expect(idsOf(await byDonor(kind, 1))).toEqual([
            f.gifts.named.donationId,
          ]);
        },
      );

      it.each(ROLES_WITH_THE_GIVER)(
        "%s staff get every gift of the donor, the newest first",
        async (kind) => {
          const rows = await byDonor(kind);

          expect(rows.map((row) => row.id)).toEqual([
            hidden.donationId,
            f.gifts.named.donationId,
            legacy.movedIn,
            legacy.stored,
          ]);
          expect(rows[0]).toMatchObject({
            amount: hidden.amount,
            donor_id: namedDonor(),
            pledge_id: pledgeId,
          });
          expect(idsOf(await byDonor(kind, 1))).toEqual([hidden.donationId]);
        },
      );

      it("a posted gift is read by its id: every row and its money for each role, and the giver only for those who may see it", async () => {
        const gifts = [
          f.gifts.anonPosted,
          f.gifts.correctedToAnon,
          f.gifts.correctedToNamed,
        ];

        for (const kind of EVERY_STAFF_ROLE) {
          const answer = await as(kind).rpc("staff_donor_intake_gifts", {
            p_donation_ids: gifts.map((gift) => gift.donationId),
          });

          expect(answer.error, kind).toBeNull();

          const rows = z.array(intakeGift).parse(answer.data);
          const sees = kind === "finance" || kind === "admin";

          expect(rows, kind).toHaveLength(gifts.length);

          for (const gift of gifts) {
            const row = rows.find((item) => item.id === gift.donationId);
            const named = sees || gift === f.gifts.correctedToNamed;

            expect(row, `${kind} ${gift.giver.first}`).toMatchObject({
              amount: gift.amount,
              donor_id: named ? donorIdOf(gift) : null,
              pledge_id: named ? gift.pledgeId : null,
              has_provider_charge: true,
            });
            expect(
              leaks(row, gift),
              `${kind} ${gift.giver.first}`,
            ).toHaveLength(named ? 1 : 0);
          }
        }
      });

      it("the donor's legacy gifts page by id with every amount", async () => {
        for (const kind of EVERY_STAFF_ROLE) {
          const page = async (after?: string) => {
            const answer = await as(kind).rpc("staff_donor_legacy_gifts", {
              p_donor_id: namedDonor(),
              p_after_id: after,
              p_limit: 1,
            });

            expect(answer.error, kind).toBeNull();

            return z
              .array(z.looseObject({ id: z.string(), amount: z.number() }))
              .parse(answer.data);
          };

          const first = await page();
          const second = await page(first[0]?.id);
          const expected = legacyIds().toSorted();

          expect([...first, ...second].map((row) => row.id)).toEqual(expected);
          expect([...first, ...second].map((row) => row.amount)).toEqual(
            expected.map((id) => (id === legacy.stored ? 1111 : 3333)),
          );
          await expect(page(second[0]?.id)).resolves.toEqual([]);
        }
      });

      it("the CRM person record leaves the anonymous gift out for staff who may not see it, and keeps it for finance and the administrator", async () => {
        const { donationId: hiddenId } = hidden;
        const { donationId: namedId } = f.gifts.named;

        for (const kind of EVERY_STAFF_ROLE) {
          const record = await getAdminCrmDonorDetail({
            sessionClient: as(kind),
            tenantId: f.fx.A.tenant,
            assignment: staffAssignment(f.fx.A.tenant),
            donorId: namedDonor(),
            isTenantAdministrator: kind === "admin",
            viewerCapabilities: [],
          });

          const sees = kind === "finance" || kind === "admin";

          expect(
            record.giftHistory.some((gift) => gift.id === hiddenId),
            kind,
          ).toBe(sees);
          expect(JSON.stringify(record).includes(hiddenId), kind).toBe(sees);
          expect(
            record.giftHistory.some((gift) => gift.id === namedId),
            kind,
          ).toBe(true);
          expect(record.support.lifetimeGivingCents, kind).toBe(1111 + 3333);
        }
      });
    });

    describe("a worker's gifts", () => {
      it("every staff role gets each stored and moved-in gift with its amount, and a donor only where the donor is named to the worker", async () => {
        for (const kind of EVERY_STAFF_ROLE) {
          const stored = await as(kind).rpc("staff_worker_legacy_gifts", {
            p_worker_id: workerId,
            p_since: SINCE,
            p_limit: 100,
          });

          const moved = await as(kind).rpc("staff_worker_legacy_gifts", {
            p_worker_id: workerId,
            p_since: SINCE,
            p_donation_ids: [legacy.movedIn],
            p_limit: 100,
          });

          expect([stored.error, moved.error], kind).toEqual([null, null]);

          expect(
            [...(stored.data ?? []), ...(moved.data ?? [])].map((row) => {
              const { id, amount, donor_id } = legacyGift.parse(row);

              return { id, amount, donor_id };
            }),
            kind,
          ).toEqual([
            {
              id: legacy.stored,
              amount: 1111,
              donor_id: donorIdOf(f.gifts.named),
            },
            { id: legacy.unnamed, amount: 2222, donor_id: null },
            { id: legacy.movedIn, amount: 3333, donor_id: null },
          ]);
        }
      });

      it("the worker's stored gifts page by created_at and id", async () => {
        const page = async (after?: { created_at: string; id: string }) => {
          const answer = await as("mobilizer").rpc(
            "staff_worker_legacy_gifts",
            {
              p_worker_id: workerId,
              p_since: SINCE,
              p_after_created_at: after?.created_at,
              p_after_id: after?.id,
              p_limit: 1,
            },
          );

          expect(answer.error).toBeNull();

          return z.array(legacyGift).parse(answer.data);
        };

        const [first] = await page();
        const [second] = await page(first);

        expect([first?.id, second?.id]).toEqual([
          legacy.stored,
          legacy.unnamed,
        ]);
        await expect(page(second)).resolves.toEqual([]);
      });

      it("staff metrics count the same gifts and money for every role", async () => {
        for (const kind of EVERY_STAFF_ROLE) {
          const { data, error } = await readMissionaryGiftHistory(
            as(kind),
            workerId,
            SINCE,
            { tenantId: f.fx.A.tenant, useStaffReader: true },
          );

          expect(error, kind).toBeNull();
          expect(
            data?.map(({ id, amount, donor_id }) => ({ id, amount, donor_id })),
            kind,
          ).toEqual([
            {
              id: legacy.stored,
              amount: 1111,
              donor_id: donorIdOf(f.gifts.named),
            },
            { id: legacy.unnamed, amount: 2222, donor_id: null },
            { id: legacy.movedIn, amount: 3333, donor_id: null },
          ]);
        }
      });
    });

    describe("a gift's recurring agreement", () => {
      async function agreement(kind: StaffRoleKind) {
        const answer = await as(kind).rpc("staff_contribution_agreement", {
          p_pledge_id: pledgeId,
        });

        expect(answer.error, kind).toBeNull();

        return z.array(agreementRow).parse(answer.data);
      }

      const dateOf = (gift: FixtureGift) =>
        one(
          "SELECT gift_date::text AS value FROM public.donations WHERE id = $1",
          [gift.donationId],
        );

      it("staff who may not see an anonymous gift's giver are not told how many anonymous gifts the agreement holds", async () => {
        for (const kind of ROLES_WITHOUT_THE_GIVER) {
          await expect(agreement(kind)).resolves.toMatchObject([
            {
              id: pledgeId,
              amount: 34_567,
              stripe_subscription_id: null,
              linked_gift_count: 1,
              last_linked_gift_date: await dateOf(f.gifts.named),
            },
          ]);
        }
      });

      it("finance and the administrator get the full count, and only the administrator the subscription id", async () => {
        for (const kind of ROLES_WITH_THE_GIVER) {
          await expect(agreement(kind)).resolves.toMatchObject([
            {
              id: pledgeId,
              stripe_subscription_id: kind === "admin" ? subscription : null,
              linked_gift_count: 2,
              last_linked_gift_date: await dateOf(hidden),
            },
          ]);
        }
      });
    });

    describe("a gift's receipt email", () => {
      const stagedOf = (gift: FixtureGift) =>
        one(
          "SELECT id::text AS value FROM public.staged_gifts WHERE donation_id = $1",
          [gift.donationId],
        );

      it("finance and the administrator get the newest attempt of the chain and its recipient", async () => {
        for (const kind of ROLES_WITH_THE_GIVER) {
          await expect(
            readStaffGiftReceiptAttempt(
              as(kind),
              await stagedOf(f.gifts.anonStaged),
            ),
            kind,
          ).resolves.toEqual({
            id: mail.hiddenResend,
            status: "unknown",
            purpose: "receipt",
            recipient_id: donorIdOf(f.gifts.anonStaged),
            resend_of: mail.hidden,
            error_code: null,
          });
        }
      });

      it("one attempt is read by its id", async () => {
        await expect(
          readStaffGiftReceiptAttempt(
            as("finance"),
            await stagedOf(f.gifts.named),
            mail.named,
          ),
        ).resolves.toMatchObject({
          id: mail.named,
          recipient_id: donorIdOf(f.gifts.named),
        });
      });

      it("staff without contributions.manage_receipts are refused", async () => {
        for (const kind of ROLES_WITHOUT_THE_GIVER) {
          const answer = await as(kind).rpc("staff_gift_receipt_attempt", {
            p_staged_gift_id: await stagedOf(f.gifts.anonStaged),
          });

          expect(answer.error?.code, kind).toBe("42501");
          expect(answer.data, kind).toBeNull();
        }
      });
    });

    describe("a gift's command history", () => {
      const history = (reader: DataApiClient, gift: FixtureGift) =>
        reader.rpc("staff_gift_command_history", {
          p_donation_id: gift.donationId,
          p_actions: ["staged_gift_posted", "staged_gift_donor_relinked"],
          p_limit: 50,
        });

      it("every staff role is told which commands ran, when and from which surface, and nothing of the donors the audit record names", async () => {
        const gift = f.gifts.correctedToAnon;
        const other = randomUUID();
        await db.query(
          `INSERT INTO public.audit_logs (id, tenant_id, action, resource_type, resource_id, details, created_at)
           SELECT values.id, values.tenant_id, values.action, 'staged_gift', sg.id::text,
                  jsonb_build_object('source_surface', 'donor_crm_record', 'from_donor_id', $2::text), values.created_at
             FROM public.staged_gifts AS sg,
                  (VALUES (gen_random_uuid(), $3::uuid, 'staged_gift_donor_relinked', '2026-01-02T03:04:05Z'::timestamptz),
                          (gen_random_uuid(), $3::uuid, 'payment_applied', '2026-01-02T03:04:06Z'::timestamptz),
                          ($4::uuid, $5::uuid, 'staged_gift_donor_relinked', now())) AS values(id, tenant_id, action, created_at)
            WHERE sg.donation_id = $1`,
          [
            gift.donationId,
            donorIdOf(gift),
            f.fx.A.tenant,
            other,
            f.fx.B.tenant,
          ],
        );

        const anyText: unknown = expect.any(String);

        for (const kind of EVERY_STAFF_ROLE) {
          const answer = await history(as(kind), gift);

          expect(answer.error, kind).toBeNull();
          expect(answer.data, kind).toEqual([
            {
              id: anyText,
              action: "staged_gift_posted",
              source_surface: null,
              created_at: anyText,
            },
            {
              id: anyText,
              action: "staged_gift_donor_relinked",
              source_surface: "donor_crm_record",
              created_at: anyText,
            },
          ]);
          expect(Date.parse(answer.data?.[1]?.created_at ?? ""), kind).toBe(
            Date.UTC(2026, 0, 2, 3, 4, 5),
          );
          expect(leaks(answer, gift), kind).toEqual([]);
        }
      });
    });

    describe("a gift's receipt file", () => {
      const projection = (kind: StaffRoleKind, gift: FixtureGift) =>
        as(kind).rpc("staff_receipt_file_projection", {
          p_contribution_id: gift.donationId,
        });

      it("staff who may not see an anonymous gift's giver are refused its receipt file whatever capability the organization's setting names", async () => {
        for (const kind of ROLES_WITHOUT_THE_GIVER) {
          for (const gift of [f.gifts.anonPosted, f.gifts.correctedToAnon]) {
            const answer = await projection(kind, gift);

            expect(answer.error, `${kind} ${gift.giver.first}`).toMatchObject({
              code: "42501",
              hint: "missing_pdf_capability",
            });
            expect(leaks(answer, gift)).toEqual([]);
          }

          const named = await projection(kind, f.gifts.correctedToNamed);

          expect(named.error, kind).toBeNull();
          expect(named.data, kind).toHaveLength(1);
        }
      });

      it("finance and the administrator still read it", async () => {
        for (const kind of ROLES_WITH_THE_GIVER) {
          const answer = await projection(kind, f.gifts.anonPosted);

          expect(answer.error, kind).toBeNull();
          expect(answer.data, kind).toHaveLength(1);
        }
      });
    });

    test("the CRM's text-sorted page returns the same donors in the same order and never the processor's customer id", async () => {
      const { rows } = await db.query(
        `SELECT id::text AS id FROM public.donors
          WHERE tenant_id = $1 ORDER BY name ASC NULLS LAST, id ASC LIMIT 100`,
        [f.fx.A.tenant],
      );

      const named = donorIdOf(f.gifts.named);

      const namesTheGiver: unknown = expect.stringContaining(
        f.gifts.named.giver.last,
      );

      for (const kind of EVERY_STAFF_ROLE) {
        const answer = await as(kind)
          .rpc("crm_donor_text_page", {
            p_tenant_id: f.fx.A.tenant,
            p_column: "name",
            p_descending: false,
            p_limit: 100,
          })
          .select("id, name, stripe_customer_id");

        expect(answer.error, kind).toBeNull();
        expect(answer.data?.map(({ id }) => ({ id }))).toEqual(rows);
        expect(answer.data?.find((row) => row.id === named)).toEqual({
          id: named,
          name: namesTheGiver,
          stripe_customer_id: null,
        });
      }
    });

    describe("who may ask", () => {
      const calls = async (client: DataApiClient) => {
        const staged = await one(
          "SELECT id::text AS value FROM public.staged_gifts WHERE donation_id = $1",
          [f.gifts.named.donationId],
        );

        return {
          intakeByDonor: await client.rpc("staff_donor_intake_gifts", {
            p_donor_id: donorIdOf(f.gifts.named),
            p_limit: 10,
          }),
          intakeById: await client.rpc("staff_donor_intake_gifts", {
            p_donation_ids: [f.gifts.named.donationId],
          }),
          legacy: await client.rpc("staff_donor_legacy_gifts", {
            p_donor_id: donorIdOf(f.gifts.named),
            p_limit: 10,
          }),
          worker: await client.rpc("staff_worker_legacy_gifts", {
            p_worker_id: workerId,
            p_since: SINCE,
            p_limit: 10,
          }),
          agreement: await client.rpc("staff_contribution_agreement", {
            p_pledge_id: pledgeId,
          }),
          attempt: await client.rpc("staff_gift_receipt_attempt", {
            p_staged_gift_id: staged,
          }),
          list: await client.rpc("staff_contribution_list", {
            p_donation_ids: [f.gifts.named.donationId],
          }),
          history: await client.rpc("staff_gift_command_history", {
            p_donation_id: f.gifts.correctedToNamed.donationId,
            p_actions: ["staged_gift_posted"],
          }),
        };
      };

      it("a missionary and a donor are refused every staff reader", async () => {
        for (const [who, client] of [
          ["missionary", missionary],
          ["donor", donor],
        ] as const) {
          for (const [name, answer] of Object.entries(await calls(client))) {
            expect(answer.error?.code, `${who} ${name}`).toBe("42501");
            expect(answer.data, `${who} ${name}`).toBeNull();
          }
        }
      });

      it("a missionary and a donor get no donor from the CRM's text-sorted page", async () => {
        for (const client of [missionary, donor]) {
          const answer = await client.rpc("crm_donor_text_page", {
            p_tenant_id: f.fx.A.tenant,
            p_column: "name",
            p_descending: false,
            p_limit: 100,
          });

          expect(answer.error).toBeNull();
          expect(answer.data).toEqual([]);
        }
      });

      it("another organization's finance gets none of these rows", async () => {
        const client = clientOf(f.financeB);

        for (const [name, answer] of Object.entries(await calls(client))) {
          expect(answer.error, name).toBeNull();
          expect(answer.data, name).toEqual([]);
        }

        const page = await client.rpc("crm_donor_text_page", {
          p_tenant_id: f.fx.A.tenant,
          p_column: "name",
          p_descending: false,
          p_limit: 100,
        });

        expect(page.data).toEqual([]);
      });

      it("a donor's gifts are asked for by donor or by id, one of the two", async () => {
        for (const args of [
          {},
          {
            p_donor_id: donorIdOf(f.gifts.named),
            p_donation_ids: [f.gifts.named.donationId],
          },
          { p_donor_id: donorIdOf(f.gifts.named) },
        ]) {
          const answer = await as("finance").rpc(
            "staff_donor_intake_gifts",
            args,
          );

          expect(answer.error?.code).toBe("22023");
        }
      });
    });
  },
);
