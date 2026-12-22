import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  GUARD_TEST_REVOKES,
  asCaller,
  claimEvent,
  feeFund,
  giftIntake,
  giftOf,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest1-harness";
import type { Fixture, GiftIntake } from "./wp8a-rest1-harness";
import {
  matchesContributionSearch,
  summarizeContributions,
} from "../../../../apps/admin/app/(app)/contributions/hub-model";
import { crmGivingByYear } from "../../../../apps/admin/app/(app)/crm/giving-by-year";
import { loadContributionDetailFromSupabase } from "../../../../packages/api/src/admin/contribution-operations/operations";
import { sweepAgedPendingContributionRefunds } from "../../../../packages/api/src/admin/contribution-operations/pending-refund-sweep";
import {
  adoptLegacyRefundForReview,
  advanceContributionRefundAttempt,
  finalizeContributionRefundAttempt,
  listLegacyRefundsForReview,
  loadContributionRefundAttemptByProviderReference,
  loadContributionRefundAttempt,
} from "../../../../packages/api/src/admin/contribution-operations/store";
import { getAdminCrmDonorDetail } from "../../../../packages/api/src/admin/crm/detail/service";
import { parseAdminContributionsParams } from "../../../../packages/api/src/admin/contributions/query";
import { listAdminContributions } from "../../../../packages/api/src/admin/contributions/service";
import { parseAdminCrmParams } from "../../../../packages/api/src/admin/crm/query";
import { serializeAdminCrmReportCsv } from "../../../../packages/api/src/admin/crm/reports/export-projection";
import { parseAdminCrmReportParams } from "../../../../packages/api/src/admin/crm/reports/query";
import {
  buildAdminCrmExportGroups,
  buildAdminCrmReport,
} from "../../../../packages/api/src/admin/crm/reports/service";
import { listAdminCrmRecords } from "../../../../packages/api/src/admin/crm/service";
import { getDonorPortalSnapshot } from "../../../../packages/api/src/donor-portal/service";
import { readMissionaryGiftHistory } from "../../../../packages/api/src/missionaries/metrics";
import { getMissionaryPortalSnapshot } from "../../../../packages/api/src/missionary-portal/service";
import { getDashboardStats } from "../../../../packages/api/src/reads/dashboard-stats";
import { findOwnDonor } from "../../../../packages/api/src/shared/queries";
import {
  reconcileAgedClaimedContributionRefundAttempt,
  reconcileStripeRefundLifecycle,
} from "../../../../packages/api/src/stripe/refunds";
import { policies } from "../../packages/api/projection/fixtures";

import type { RequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

function paidTodayInNewYork() {
  const now = new Date();

  const earliestNewYorkToday = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    5,
    30,
  );

  return Math.floor(Math.max(now.getTime(), earliestNewYorkToday) / 1000);
}

function must<T>(value: T | null | undefined): T {
  if (value === undefined || value === null) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const url = process.env.WP8A_REST_IT_URL;
const database = process.env.WP8A_REST_IT_DATABASE_URL;
const service = process.env.WP8A_REST_IT_SERVICE_KEY;
const anon = process.env.WP8A_REST_IT_ANON_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";
const ready = [url, database, service, anon].every(Boolean);

vi.hoisted(() => {
  const stackUrl = process.env.WP8A_REST_IT_URL;
  const stackKey = process.env.WP8A_REST_IT_SERVICE_KEY;

  if (stackUrl && stackKey) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", stackUrl);
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", stackKey);
  }
});

afterAll(() => {
  vi.unstubAllEnvs();
});

test.runIf(required && !ready)(
  "local-supabase supplies the stack's URL, database, service key and anon key (fails, never skips)",
  () => expect(ready).toBe(true),
);

type Reader = "financeA" | "financeB" | "donorA" | "donorB" | "workerA";

function isUserId(id: string): id is UUID {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
    id,
  );
}

type Login = { id: UUID; email: string; token: string };

describe.skipIf(!ready)(
  "AL-2681 WP8b PR 2b R8: all six surface readers against real Postgres and PostgREST with legacy, in-review, posted fee-covered and posted anonymous gifts plus cross-organization isolation",
  () => {
    const db = new Client({ connectionString: database });

    const admin = () =>
      createClient<Database>(must(url), must(service), {
        auth: { persistSession: false, autoRefreshToken: false },
      });

    let fx: Fixture;
    const logins: Partial<Record<Reader, Login>> = {};

    function loginFor(who: Reader) {
      const login = logins[who];

      if (!login) {
        throw new TypeError(`Missing signed-in fixture for ${who}`);
      }

      return login;
    }

    let assignments: Record<Reader, string>;

    type ReaderIds = {
      workerA: string;
      namedDonor: string;
      anonDonor: string;
      donorB: string;
      feeFund: string;
      legacyGift: string;
      inReviewGift: GiftIntake["donationId"];
      postedNamedGift: GiftIntake["donationId"];
      postedAnonGift: GiftIntake["donationId"];
      anonEmail: string;
    };

    let ids: ReaderIds;

    const postedIds: Partial<Record<"named" | "anon", string>> = {};

    async function commit<T>(step: () => Promise<T>) {
      await db.query("BEGIN");

      try {
        const value = await step();
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        return value;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function signedIn(label: string): Promise<Login> {
      const credentials = {
        email: `wp8b-readers-${label}-${randomUUID().slice(0, 8)}@example.test`,
        password: randomUUID(),
      };

      const created = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: must(service),
          Authorization: `Bearer ${service}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...credentials, email_confirm: true }),
      });

      if (!created.ok) {
        throw new Error(`auth user ${label}: ${created.status}`);
      }

      const id = readRowId(await created.json());

      if (!isUserId(id)) {
        throw new TypeError("Expected a UUID for the created user");
      }

      const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: must(anon), "content-type": "application/json" },
        body: JSON.stringify(credentials),
      });

      if (!login.ok) {
        throw new Error(`sign-in ${label}: ${login.status}`);
      }

      const token = readText(readRow(await login.json()).access_token);

      return { id, email: credentials.email, token };
    }

    function asScopedSession(who: Reader): RequestSessionClient {
      const tenant = who.endsWith("A") ? fx.A.tenant : fx.B.tenant;

      return createClient<Database>(must(url), must(anon), {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${loginFor(who).token}`,
            "x-asym-tenant": tenant,
            "x-asym-assignment": assignments[who],
          },
        },
      });
    }

    async function approveFixtureGifts(namedId: string, anonId: string) {
      const financeCaller = {
        user: loginFor("financeA").id,
        tenant: fx.A.tenant,
        assignment: assignments.financeA,
      };

      const gifts: [keyof typeof postedIds, string][] = [
        ["named", namedId],
        ["anon", anonId],
      ];

      for (const [label, donationId] of gifts) {
        const sg = readStagedGift(await giftOf(db, donationId));

        const rev = readText(
          readRow(
            (
              await db.query(
                "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                [sg.id],
              )
            ).rows[0],
          ).updated_at,
        );

        const approved = await asCaller(
          db,
          financeCaller,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [fx.A.tenant, sg.id, rev, randomUUID(), `Approve R8 ${label} gift`],
        );

        expect(approved.ok).toBe(true);
        postedIds[label] = readText(
          readCommand(approved.rows[0]).posted_gift_id,
        );
      }
    }

    beforeAll(async () => {
      await db.connect();
      fx = await commit(() => seedTwoTenants(db));

      logins.financeA = await signedIn("finance-a");
      logins.financeB = await signedIn("finance-b");
      logins.workerA = await signedIn("worker-a");
      logins.donorA = await signedIn("donor-a");
      logins.donorB = await signedIn("donor-b");

      await commit(async () => {
        await role(db, null);
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = ANY($1::uuid[])",
          [[fx.A.entity, fx.B.entity]],
        );

        const feeId = await feeFund(db, fx.A);

        assignments = {
          financeA: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
             VALUES ($1, $2, 'staff', 'finance', true) RETURNING id`,
                [loginFor("financeA").id, fx.A.tenant],
              )
            ).rows[0],
          ),

          financeB: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
             VALUES ($1, $2, 'staff', 'finance', true) RETURNING id`,
                [loginFor("financeB").id, fx.B.tenant],
              )
            ).rows[0],
          ),

          workerA: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'missionary', true) RETURNING id`,
                [loginFor("workerA").id, fx.A.tenant],
              )
            ).rows[0],
          ),

          donorA: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'donor', true) RETURNING id`,
                [loginFor("donorA").id, fx.A.tenant],
              )
            ).rows[0],
          ),

          donorB: readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
             VALUES ($1, $2, 'donor', true) RETURNING id`,
                [loginFor("donorB").id, fx.B.tenant],
              )
            ).rows[0],
          ),
        };

        const workerPartyA = readRowId(
          (
            await db.query(
              "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Field Worker A') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'invitation')",
          [fx.A.tenant, loginFor("workerA").id, workerPartyA],
        );

        const workerA = readRowId(
          (
            await db.query(
              `INSERT INTO public.missionaries
               (tenant_id, legal_entity_id, profile_id, party_id)
             VALUES ($1, $2, $3, $4) RETURNING id`,
              [fx.A.tenant, fx.A.entity, loginFor("workerA").id, workerPartyA],
            )
          ).rows[0],
        );

        const donorPartyA = readRowId(
          (
            await db.query(
              "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Named Donor') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [fx.A.tenant, loginFor("donorA").id, donorPartyA],
        );

        const namedDonor = readRowId(
          (
            await db.query(
              `INSERT INTO public.donors
               (tenant_id, party_id, ministry_assignment_id, name, email, status,
                total_given, gift_count, last_gift_date, giving_preferences)
             VALUES ($1, $2, $4, 'Named Donor', $3, 'active', 2500, 1, now(),
                     '{"defaultAnonymousToRecipient": false}'::jsonb)
             RETURNING id`,
              [fx.A.tenant, donorPartyA, loginFor("donorA").email, workerA],
            )
          ).rows[0],
        );

        const anonEmail = uniqueEmail("r8-anon");

        const anonPartyA = readRowId(
          (
            await db.query(
              "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Anonymous Donor') RETURNING id",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        const anonDonor = readRowId(
          (
            await db.query(
              `INSERT INTO public.donors
               (tenant_id, party_id, ministry_assignment_id, name, email, status,
                total_given, gift_count, giving_preferences)
             VALUES ($1, $2, $4, 'Anonymous Donor', $3, 'active', 0, 0,
                     '{"defaultAnonymousToRecipient": false}'::jsonb)
             RETURNING id`,
              [fx.A.tenant, anonPartyA, anonEmail, workerA],
            )
          ).rows[0],
        );

        const donorPartyB = readRowId(
          (
            await db.query(
              "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Org B Donor') RETURNING id",
              [fx.B.tenant],
            )
          ).rows[0],
        );

        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [fx.B.tenant, loginFor("donorB").id, donorPartyB],
        );

        const donorB = readRowId(
          (
            await db.query(
              `INSERT INTO public.donors
               (tenant_id, party_id, name, email, status, total_given, gift_count)
             VALUES ($1, $2, 'Org B Donor', $3, 'active', 0, 0)
             RETURNING id`,
              [fx.B.tenant, donorPartyB, loginFor("donorB").email],
            )
          ).rows[0],
        );

        await role(db, "postgres");

        const legacyGift = readRowId(
          (
            await db.query(
              `INSERT INTO public.donations
               (tenant_id, donor_id, missionary_id, fund_id, amount, currency, status,
                intake_format, gift_date, created_at)
             VALUES ($1, $2, $3, $4, 2500, 'usd', 'completed', 'legacy_header', CURRENT_DATE, now())
             RETURNING id`,
              [fx.A.tenant, namedDonor, workerA, fx.A.fund],
            )
          ).rows[0],
        );

        await role(db, null);

        const inReview = await giftIntake(db, fx.A, {
          actor: {
            user: loginFor("donorA").id,
            email: loginFor("donorA").email,
            confirmed: true,
          },
          contact: {
            email: loginFor("donorA").email,
            first: "Named",
            last: "Donor",
          },
          lines: [
            { missionary: workerA, amount: 7000 },
            { fund: feeId, amount: 210, fee: true },
          ],
        });

        await pay(db, inReview, undefined, paidTodayInNewYork());
        const inReviewGift = inReview.donationId;

        const postedNamed = await giftIntake(db, fx.A, {
          actor: {
            user: loginFor("donorA").id,
            email: loginFor("donorA").email,
            confirmed: true,
          },
          contact: {
            email: loginFor("donorA").email,
            first: "Named",
            last: "Donor",
          },
          lines: [
            { missionary: workerA, amount: 10_000 },
            { fund: feeId, amount: 300, fee: true },
          ],
        });

        await pay(db, postedNamed, undefined, paidTodayInNewYork());
        const postedNamedGift = postedNamed.donationId;

        const postedAnon = await giftIntake(db, fx.A, {
          contact: {
            email: anonEmail,
            first: "Anonymous",
            last: "Donor",
          },
          anonymous: true,
          lines: [{ missionary: workerA, amount: 5000 }],
        });

        await pay(db, postedAnon, undefined, paidTodayInNewYork());
        const postedAnonGift = postedAnon.donationId;

        ids = {
          feeFund: feeId,
          workerA,
          namedDonor,
          anonDonor,
          anonEmail,
          donorB,
          legacyGift,
          inReviewGift,
          postedNamedGift,
          postedAnonGift,
        };

        await approveFixtureGifts(
          postedNamed.donationId,
          postedAnon.donationId,
        );
      });
    }, 60_000);

    afterAll(async () => {
      try {
        await role(db, null);

        if (fx !== undefined) {
          await db.query(
            "DELETE FROM public.account_links WHERE tenant_id = $1",
            [fx.B.tenant],
          );
          await removeTwoTenants(db, fx);
        }

        const removableUsers = [logins.financeB?.id, logins.donorB?.id].filter(
          (id): id is UUID => Boolean(id),
        );

        if (removableUsers.length > 0) {
          await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
            removableUsers,
          ]);
        }
      } finally {
        await db.end();
      }
    });

    it("resolves only the signed-in donor's account link through the session client", async () => {
      const client = asScopedSession("donorA");
      await expect(
        findOwnDonor(client, {
          userId: loginFor("donorA").id,
          tenantId: fx.A.tenant,
        }),
      ).resolves.toEqual({ status: "found", donor: { id: ids.namedDonor } });
      await expect(
        findOwnDonor(client, {
          userId: loginFor("donorB").id,
          tenantId: fx.B.tenant,
        }),
      ).resolves.toEqual({ status: "none" });
    });

    it("adopts more than one page of unconfirmed legacy claims and preserves their evidence across ticks", async () => {
      const key = randomUUID();

      const seeded = await db.query(
        `INSERT INTO public.contribution_refund_attempts
        (tenant_id,donation_id,idempotency_key,requested_amount,state,provider_outcome,provider_reference_id,finalized_at,updated_at)
        SELECT $1,$2,$3::text||n,100,CASE WHEN n=26 THEN 'finalized' ELSE 'claimed' END,
          CASE WHEN n=26 THEN '{"status":"unknown","provider":"stripe"}'::jsonb END,
          CASE WHEN n=26 THEN $3::text END,CASE WHEN n=26 THEN now() END, now()-interval '1 hour'
        FROM generate_series(1,26) n RETURNING id`,
        [fx.A.tenant, ids.inReviewGift, key],
      );

      const idsToCheck = seeded.rows.map(readRowId);

      try {
        const unknown = await loadContributionRefundAttemptByProviderReference({
          supabaseAdmin: admin(),
          tenantId: fx.A.tenant,
          providerReferenceId: key,
        });

        expect(unknown?.state).toBe("finalized");

        const sweep = () =>
          sweepAgedPendingContributionRefunds({
            supabaseAdmin: admin(),
          });

        expect((await sweep()).adopted).toBeGreaterThanOrEqual(26);

        const inspect = async () =>
          readRows(
            (
              await db.query(
                `SELECT state,provider_outcome,provider_reference_id,recovery_context->>'needsPerson' AS review,updated_at
             FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`,
                [fx.A.tenant, idsToCheck],
              )
            ).rows,
          );

        const after = await inspect();
        await expect(
          adoptLegacyRefundForReview({
            supabaseAdmin: admin(),
            attempt: must(unknown),
          }),
        ).resolves.toBe(false);
        expect(after).toHaveLength(26);
        expect(after.every((row) => row.review === "true")).toBe(true);
        expect(
          after.filter(
            (row) =>
              row.state === "claimed" &&
              row.provider_reference_id === null &&
              row.provider_outcome === null,
          ),
        ).toHaveLength(25);
        expect(after).toContainEqual(
          expect.objectContaining({
            state: "finalized",
            provider_reference_id: key,
            provider_outcome: { status: "unknown", provider: "stripe" },
          }),
        );
        await sweep();
        await expect(inspect()).resolves.toEqual(after);
      } finally {
        await db.query(
          "DELETE FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND id=ANY($2::uuid[])",
          [fx.A.tenant, idsToCheck],
        );
      }
    });

    it.each(["pending", "requires_action"] as const)(
      "a legacy %s refund hands its unresolved reference to staff exactly once",
      async (initialStatus) => {
        const { donationId } = await commit(async () => {
          const gift = await giftIntake(db, fx.A, {
            actor: {
              user: loginFor("donorA").id,
              email: loginFor("donorA").email,
              confirmed: true,
            },
            contact: {
              email: loginFor("donorA").email,
              first: "Named",
              last: "Donor",
            },
            lines: [{ fund: fx.A.fund, amount: 10_000 }],
          });

          await pay(db, gift);

          return { donationId: gift.donationId };
        });

        const key = randomUUID();
        const firstReference = `re_${randomUUID()}`;
        const supabaseAdmin = admin();

        await db.query(
          "SELECT id FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4,NULL,NULL,NULL)",
          [fx.A.tenant, donationId, 4000, key],
        );

        const claimed = must(
          await loadContributionRefundAttempt({
            supabaseAdmin,
            tenantId: fx.A.tenant,
            donationId,
            idempotencyKey: key,
            requestedAmount: 4000,
          }),
        );

        const finalized = await finalizeContributionRefundAttempt({
          supabaseAdmin,
          attempt: claimed,
          holderContext: {
            sourceSurface: "api",
            actorProfileId: null,
            reason: "Partial refund",
          },
          providerOutcome: {
            provider: "stripe",
            status: initialStatus,
            referenceId: firstReference,
          },
        });

        expect(finalized.applied).toBe(true);
        const correctionId = must(finalized.attempt.correctionId);

        const outcome = async () =>
          readRows(
            (
              await db.query(
                `SELECT a.provider_outcome->>'status' AS attempt, c.provider_outcome->>'status' AS correction,
                      a.provider_outcome = c.provider_outcome AS outcomes_match, c.provider_outcome->>'referenceId' AS reference,
                      c.id, c.status, c.audit_event_id AS audit, c.failed_at, c.applied_at,
                      (SELECT count(*)::int FROM public.contribution_corrections WHERE tenant_id=$1 AND donation_id=$2) AS corrections
                 FROM public.contribution_refund_attempts a JOIN public.contribution_corrections c ON c.id=a.correction_id
                WHERE a.tenant_id=$1 AND a.donation_id=$2 AND a.provider_reference_id=$3`,
                [fx.A.tenant, donationId, firstReference],
              )
            ).rows,
          )[0];

        await db.query(
          "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '16 minutes' WHERE tenant_id=$1 AND donation_id=$2 AND provider_reference_id=$3",
          [fx.A.tenant, donationId, firstReference],
        );
        const before = await outcome();

        const sweep = () =>
          sweepAgedPendingContributionRefunds({
            supabaseAdmin,
          });

        expect((await sweep()).adopted).toBeGreaterThan(0);
        expect(
          (
            await db.query(
              "SELECT recovery_context->>'needsPerson' AS review FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND donation_id=$2 AND provider_reference_id=$3",
              [fx.A.tenant, donationId, firstReference],
            )
          ).rows,
        ).toEqual([{ review: "true" }]);
        await expect(outcome()).resolves.toEqual(before);
        expect(before).toMatchObject({
          attempt: initialStatus,
          correction: initialStatus,
          id: correctionId,
          reference: firstReference,
        });
        expect((await sweep()).adopted).toBe(0);
      },
    );

    it("T2: a dead pre-dispatch holder releases its approval after an empty provider read", async () => {
      const requestId = randomUUID();
      const tenantId = fx.A.tenant;
      const donationId = ids.inReviewGift;

      const idempotencyKey = `correction-request-apply/${tenantId}/${requestId}`;
      const supabaseAdmin = admin();

      const refunds = {
        list: vi.fn().mockResolvedValue({ data: [], has_more: false }),
        retrieve: vi.fn(),
        create: vi.fn(),
      };

      const stripe = {
        refunds,
        charges: {
          retrieve: vi
            .fn()
            .mockResolvedValue({ amount: 7210, amount_refunded: 0 }),
        },
        paymentIntents: {
          retrieve: vi.fn().mockResolvedValue({
            latest_charge: { amount: 7210, amount_refunded: 0 },
          }),
        },
      };

      const holder = new Client({ connectionString: database });
      await holder.connect();

      try {
        await db.query(
          "INSERT INTO public.contribution_correction_requests(id,tenant_id,donation_id,action_type,payload,reason,source_surface) VALUES ($1,$2,$3,'refund','{}','refund fixture','contribution_hub')",
          [requestId, tenantId, donationId],
        );
        await db.query(
          "SELECT id FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4,$5,NULL,$6)",
          [
            tenantId,
            donationId,
            100,
            idempotencyKey,
            requestId,
            "Approved test refund",
          ],
        );

        const attempt = must(
          await loadContributionRefundAttempt({
            supabaseAdmin,
            tenantId,
            donationId,
            idempotencyKey,
            requestedAmount: 100,
          }),
        );

        const aged = await holder.query(
          "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '20 minutes',claimed_at=now()-interval '20 minutes' WHERE id=$1 RETURNING updated_at::text AS token,pg_backend_pid() AS pid",
          [attempt.id],
        );

        await holder.query("BEGIN");
        await holder.query(
          "SELECT id FROM public.contribution_refund_attempts WHERE id=$1 FOR UPDATE",
          [attempt.id],
        );

        const sweep = reconcileAgedClaimedContributionRefundAttempt({
          supabaseAdmin,
          attempt: {
            ...attempt,
            updatedAt: readText(readRow(aged.rows[0]).token),
          },
          stripe,
        });

        let blocked = false;
        const deadline = Date.now() + 5000;

        while (!blocked && Date.now() < deadline) {
          blocked = readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT EXISTS(SELECT FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))) AS blocked",
                  [readRow(aged.rows[0]).pid],
                )
              ).rows[0],
            ).blocked,
          );
        }

        await holder.query("COMMIT");
        await expect(sweep).resolves.toMatchObject({
          action: "refund_claim_expired_uncreated",
        });
        expect(blocked).toBe(true);
        expect(refunds.list).toHaveBeenCalledOnce();
        expect(
          readRow(
            (
              await db.query(
                "SELECT status FROM public.contribution_correction_requests WHERE id=$1",
                [requestId],
              )
            ).rows[0],
          ).status,
        ).toBe("pending");
      } finally {
        await holder.end();
        await db.query(
          "DELETE FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND idempotency_key=$2",
          [tenantId, idempotencyKey],
        );
        await db.query(
          "DELETE FROM public.contribution_correction_requests WHERE id=$1",
          [requestId],
        );
      }
    });

    it.each(["park", "refuse"] as const)(
      "F2–F4: a submitted approval recovers through PostgREST (%s)",
      async (mode) => {
        const tenantId = fx.A.tenant;
        const donationId = ids.inReviewGift;
        const requestId = randomUUID();

        const key = `correction-request-apply/${tenantId}/${requestId}`;
        const supabaseAdmin = admin();

        const charge = {
          id: "ch_fixture_a4",
          object: "charge",
          amount: 7210,
          amount_captured: 7210,
          amount_refunded: 0,
          application: null,
          application_fee: null,
          application_fee_amount: null,
          balance_transaction: null,
          billing_details: {
            address: null,
            email: null,
            name: null,
            phone: null,
            tax_id: null,
          },
          calculated_statement_descriptor: null,
          captured: true,
          created: 1_700_000_000,
          currency: "usd",
          customer: null,
          description: null,
          disputed: false,
          failure_balance_transaction: null,
          failure_code: null,
          failure_message: null,
          fraud_details: null,
          livemode: false,
          metadata: {},
          on_behalf_of: null,
          outcome: null,
          paid: true,
          payment_intent: null,
          payment_method: null,
          payment_method_details: null,
          receipt_email: null,
          receipt_number: null,
          receipt_url: null,
          refunded: false,
          review: null,
          shipping: null,
          source: null,
          source_transfer: null,
          statement_descriptor: null,
          statement_descriptor_suffix: null,
          status: "succeeded",
          transfer_data: null,
          transfer_group: null,
        } satisfies Parameters<
          typeof reconcileStripeRefundLifecycle
        >[0]["refund"]["charge"];

        const create = vi.fn().mockRejectedValue({
          type: "StripeInvalidRequestError",
          statusCode: 400,
          code: "charge_disputed",
        });

        const stripe = {
          charges: { retrieve: vi.fn(async () => ({ ...charge })) },
          paymentIntents: {
            retrieve: vi.fn(async () => ({ latest_charge: { ...charge } })),
          },
          refunds: {
            create,
            list: vi.fn().mockResolvedValue({ data: [], has_more: false }),
            retrieve: vi.fn(),
          },
        };

        const read = () =>
          loadContributionRefundAttempt({
            supabaseAdmin,
            tenantId,
            donationId,
            idempotencyKey: key,
            requestedAmount: 100,
          });

        let correctionId: string | null = null;

        try {
          await db.query(
            "INSERT INTO public.contribution_correction_requests(id,tenant_id,donation_id,action_type,payload,reason,source_surface) VALUES ($1,$2,$3,'refund',$4,'Refund request','contribution_hub')",
            [requestId, tenantId, donationId, { amount: 100 }],
          );
          await db.query(
            "SELECT id FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4,$5,NULL,$6)",
            [tenantId, donationId, 100, key, requestId, "Approved test refund"],
          );
          const claimed = must(await read());

          const advanced = await advanceContributionRefundAttempt({
            supabaseAdmin,
            attempt: claimed,
            parameters: {
              charge: charge.id,
              amount: 100,
              expand: ["charge"],
              metadata: {
                tenant_id: tenantId,
                donation_id: donationId,
                reason: "Refund request",
                refund_attempt_id: claimed.id,
                refund_idempotency_key: key,
              },
            },
            charge: { id: charge.id, amountRefunded: 0 },
          });

          expect(advanced).not.toBeNull();
          await db.query(
            "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '16 minutes' WHERE tenant_id=$1 AND idempotency_key=$2",
            [tenantId, key],
          );
          const attempt = must(await read());
          expect(attempt?.recoveryContext?.charge).toEqual({
            id: charge.id,
            amountRefunded: 0,
          });

          if (mode === "park") {
            charge.amount_refunded = 100;
          }

          const outcome = await reconcileAgedClaimedContributionRefundAttempt({
            supabaseAdmin,
            attempt,
            stripe,
          });

          const stored = await read();
          correctionId = stored?.correctionId ?? null;

          const verifyParkedClaim = async () => {
            expect(outcome.action).toBe("refund_claim_needs_review");
            await db.query(
              "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '2 days' WHERE id=$1",
              [attempt.id],
            );
            expect(
              (
                await listLegacyRefundsForReview({
                  afterId: null,
                  cutoff: new Date().toISOString(),
                  supabaseAdmin,
                })
              ).some((row) => row.id === attempt.id),
            ).toBe(false);
            expect(stored?.recoveryContext?.needsPerson).toBe(true);
            expect(stored?.recoveryContext?.reason).toMatch(/refunded amount/i);
            expect(create).not.toHaveBeenCalled();
          };

          const verifyRefusedClaim = async () => {
            expect(outcome.action).toBe("refund_failed");
            expect(stored?.providerOutcome).toMatchObject({
              status: "failed",
              errorCode: "charge_disputed",
            });
            expect(stored?.recoveryContext?.executionAuditId).toEqual(
              expect.any(String),
            );
            expect(
              readRow(
                (
                  await db.query(
                    "SELECT status FROM public.contribution_corrections WHERE id=$1",
                    [correctionId],
                  )
                ).rows[0],
              ).status,
            ).toBe("failed");
            expect(
              readInteger(
                readRow(
                  (
                    await db.query(
                      "SELECT count(*)::int AS n FROM public.contribution_operation_audit_events WHERE correction_id=$1",
                      [correctionId],
                    )
                  ).rows[0],
                ).n,
              ),
            ).toBe(1);
            expect(
              readRow(
                (
                  await db.query(
                    "SELECT status FROM public.contribution_correction_requests WHERE id=$1",
                    [requestId],
                  )
                ).rows[0],
              ).status,
            ).toBe("approved");
            expect(create).toHaveBeenCalledOnce();
          };

          await (mode === "park" ? verifyParkedClaim() : verifyRefusedClaim());
        } finally {
          await db.query(
            "DELETE FROM public.contribution_operation_audit_events WHERE tenant_id=$1 AND downstream_effects->>'refundAttemptId' IN (SELECT id::text FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND idempotency_key=$2)",
            [tenantId, key],
          );
          await db.query(
            "DELETE FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND idempotency_key=$2",
            [tenantId, key],
          );

          if (correctionId) {
            await db.query(
              "DELETE FROM public.contribution_corrections WHERE tenant_id=$1 AND id=$2",
              [tenantId, correctionId],
            );
          }

          await db.query(
            "DELETE FROM public.contribution_correction_requests WHERE tenant_id=$1 AND id=$2",
            [tenantId, requestId],
          );
        }
      },
    );

    it.each([
      "holder",
      "metadata",
      "replay",
      "legacy reference",
      "legacy event",
    ] as const)(
      "F3: a pending refund from %s is linked before settlement and its correction is updated once",
      async (path) => {
        const tenantId = fx.A.tenant;
        const donationId = ids.inReviewGift;
        const supabaseAdmin = admin();

        const key = randomUUID();
        const ref = `re_${randomUUID()}`;

        const charge = {
          id: `ch_${randomUUID()}`,
          amount: 7210,
          amount_refunded: 0,
        };

        const pending = {
          id: ref,
          object: "refund",
          status: "pending",
          metadata: {},
        };

        const create = vi.fn().mockResolvedValue(pending);
        const list = vi.fn().mockResolvedValue({ data: [], has_more: false });

        const stripe = {
          refunds: {
            list,
            retrieve: vi.fn().mockResolvedValue(pending),
            create,
          },
          events: {
            list: vi.fn().mockResolvedValue({
              data: [
                {
                  type: "refund.created",
                  request: { idempotency_key: `${key}:refund` },
                  data: { object: { id: ref } },
                },
              ],
              has_more: false,
            }),
          },
          charges: { retrieve: vi.fn().mockResolvedValue(charge) },
          paymentIntents: {
            retrieve: vi.fn().mockResolvedValue({ latest_charge: charge }),
          },
        };

        const read = () =>
          loadContributionRefundAttempt({
            supabaseAdmin,
            tenantId,
            donationId,
            idempotencyKey: key,
            requestedAmount: 100,
          });

        let correctionId: string | null = null;

        try {
          await db.query(
            "SELECT id FROM public.claim_contribution_refund_attempt_locked($1,$2,$3,$4,NULL,NULL,NULL)",
            [tenantId, donationId, 100, key],
          );
          const claimed = must(await read());

          const advanced = must(
            await advanceContributionRefundAttempt({
              supabaseAdmin,
              attempt: claimed,
              parameters: {
                charge: charge.id,
                amount: 100,
                expand: ["charge"],
                metadata: {
                  tenant_id: tenantId,
                  donation_id: donationId,
                  reason: "Pending fixture",
                  refund_attempt_id: claimed.id,
                  refund_idempotency_key: key,
                },
              },
              charge: { id: charge.id, amountRefunded: 0 },
            }),
          );

          const finalizeHolder = async () => {
            const finalized = await finalizeContributionRefundAttempt({
              supabaseAdmin,
              attempt: advanced,
              holderContext: {
                sourceSurface: "api",
                actorProfileId: null,
                reason: "Pending fixture",
              },
              providerOutcome: {
                provider: "stripe",
                status: "pending",
                referenceId: ref,
              },
            });

            expect(finalized.applied).toBe(true);
          };

          const recoverAgedClaim = async () => {
            await db.query(
              "UPDATE public.contribution_refund_attempts SET updated_at=now()-interval '16 minutes' WHERE id=$1",
              [claimed.id],
            );

            if (path.startsWith("legacy")) {
              await db.query(
                "UPDATE public.contribution_refund_attempts SET recovery_context=NULL,provider_reference_id=$2 WHERE id=$1",
                [claimed.id, path === "legacy reference" ? ref : null],
              );
            }

            if (path === "metadata" || path === "legacy event") {
              list.mockResolvedValueOnce({
                has_more: false,
                data: [
                  {
                    ...pending,
                    metadata:
                      path === "metadata"
                        ? { refund_attempt_id: claimed.id }
                        : {},
                  },
                ],
              });
            }

            await expect(
              reconcileAgedClaimedContributionRefundAttempt({
                supabaseAdmin,
                attempt: must(await read()),
                stripe,
              }),
            ).resolves.toMatchObject({ action: "refund_pending" });
          };

          await (path === "holder" ? finalizeHolder() : recoverAgedClaim());

          const recorded = must(await read());
          correctionId = recorded.correctionId;
          expect(correctionId).toEqual(expect.any(String));

          const status = async () =>
            readRows(
              (
                await db.query(
                  "SELECT c.status, c.audit_event_id, e.id FROM public.contribution_corrections c JOIN public.contribution_operation_audit_events e ON e.id=c.audit_event_id AND e.correction_id=c.id WHERE c.id=$1",
                  [correctionId],
                )
              ).rows,
            );

          const pendingEventId: unknown = expect.any(String);

          const pendingAuditId: unknown = expect.any(String);

          await expect(status()).resolves.toEqual([
            {
              status: "pending",
              audit_event_id: pendingAuditId,
              id: pendingEventId,
            },
          ]);

          const settle = () =>
            reconcileStripeRefundLifecycle({
              supabaseAdmin,
              tenantId,
              refund: {
                ...pending,
                object: "refund",
                status: "canceled",
                amount: 100,
                balance_transaction: null,
                charge: charge.id,
                created: 1_700_000_000,
                currency: "usd",
                payment_intent: null,
                reason: null,
                receipt_number: null,
                source_transfer_reversal: null,
                transfer_reversal: null,
              },
              stripe,
            });

          await expect(settle()).resolves.toMatchObject({
            action: "refund_canceled",
          });
          await expect(settle()).resolves.toMatchObject({
            action: "refund_already_reconciled",
          });
          const canceledEventId: unknown = expect.any(String);

          const canceledAuditId: unknown = expect.any(String);

          await expect(status()).resolves.toEqual([
            {
              status: "failed",
              audit_event_id: canceledAuditId,
              id: canceledEventId,
            },
          ]);
          expect(must(await read()).correctionId).toBe(correctionId);
        } finally {
          await db.query(
            "DELETE FROM public.contribution_operation_audit_events WHERE tenant_id=$1 AND correction_id=$2",
            [tenantId, correctionId],
          );
          await db.query(
            "DELETE FROM public.contribution_refund_attempts WHERE tenant_id=$1 AND idempotency_key=$2",
            [tenantId, key],
          );
          await db.query(
            "DELETE FROM public.contribution_corrections WHERE tenant_id=$1 AND id=$2",
            [tenantId, correctionId],
          );
        }
      },
    );

    it("1. donor portal snapshot counts legacy and posted fee-covered gift once at charged amount (10300), excludes in-review gift, and isolates Org B", async () => {
      const snapA = await getDonorPortalSnapshot({
        sessionClient: asScopedSession("donorA"),
        profileId: loginFor("donorA").id,
        tenantId: fx.A.tenant,
        loginEmail: null,
      });

      const byId = new Map(snapA.donations.map((gift) => [gift.id, gift]));
      expect(byId.get(ids.legacyGift)).toMatchObject({
        status: "Paid",
        amountCents: 2500,
      });
      expect(byId.get(ids.inReviewGift)).toMatchObject({
        status: "Received",
        amountCents: 7210,
      });
      expect(byId.get(ids.postedNamedGift)).toMatchObject({
        status: "Paid",
        amountCents: 10_300,
        refundedAmountCents: 0,
      });
      expect(snapA.summary.yearToDateCents).toBe(12_800);
      expect(snapA.summary.lifetimeGivenCents).toBe(12_800);
      expect(snapA.summary.giftCount).toBe(2);

      const snapB = await getDonorPortalSnapshot({
        sessionClient: asScopedSession("donorB"),
        profileId: loginFor("donorB").id,
        tenantId: fx.B.tenant,
        loginEmail: null,
      });

      expect(snapB.donations).toEqual([]);
      expect(snapB.summary.yearToDateCents).toBe(0);
      expect(snapB.summary.lifetimeGivenCents).toBe(0);
      expect(snapB.summary.giftCount).toBe(0);
    });

    it("2. Mission Control dashboard stats and trend count legacy plus posted designated lines once (17500 / 3), exclude in-review gift, and isolate Org B", async () => {
      const statsA = await getDashboardStats(
        asScopedSession("financeA"),
        fx.A.tenant,
      );

      expect(statsA.revenueThisMonthCents).toBe(17_500);
      expect(statsA.totalDonationsThisMonth).toBe(3);
      const currentMonth = statsA.givingTrend.months.find((m) => m.soFar);
      expect(currentMonth).toMatchObject({
        giftCount: 3,
        netCents: 17_500,
      });

      const statsB = await getDashboardStats(
        asScopedSession("financeB"),
        fx.B.tenant,
      );

      expect(statsB.revenueThisMonthCents).toBe(0);
      expect(statsB.totalDonationsThisMonth).toBe(0);
    });

    it("3. missionary portal snapshot counts legacy and both posted gifts at designated amounts only, redacts anonymous donor, excludes in-review gift, and updates donorRelationships", async () => {
      const portalA = await getMissionaryPortalSnapshot({
        sessionClient: asScopedSession("workerA"),
        profileId: loginFor("workerA").id,
        tenantId: fx.A.tenant,
        assignmentId: assignments.workerA,
        loginEmail: null,
      });

      expect(portalA.support.giftCount).toBe(3);

      const giftsById = new Map(
        portalA.recentGifts.map((gift) => [gift.id, gift]),
      );

      expect(giftsById.get(ids.legacyGift)).toMatchObject({
        amountCents: 2500,
        donorId: ids.namedDonor,
      });
      expect(giftsById.get(must(postedIds.named))).toMatchObject({
        amountCents: 10_000,
        donorId: ids.namedDonor,
      });
      expect(giftsById.get(must(postedIds.anon))).toMatchObject({
        amountCents: 5000,
        donorId: null,
      });
      expect(giftsById.has(ids.inReviewGift)).toBe(false);

      const namedRel = portalA.donorRelationships.find(
        (d) => d.id === ids.namedDonor,
      );

      const anonRel = portalA.donorRelationships.find(
        (d) => d.id === ids.anonDonor,
      );

      expect(namedRel?.giftCount).toBe(2);
      expect(anonRel?.giftCount).toBe(0);
    });

    it("4. missionary metrics history counts legacy plus posted designated lines once in service and staff modes, excludes in-review, and Org B staff reads none of Org A", async () => {
      const since = "2020-01-01T00:00:00.000Z";

      const serviceHistory = await readMissionaryGiftHistory(
        admin(),
        ids.workerA,
        since,
        { tenantId: fx.A.tenant },
      );

      expect(serviceHistory.error).toBeNull();
      expect(
        (serviceHistory.data ?? [])
          .map((row) => ({
            id: row.id,
            amount: row.amount,
            donor: row.donor_id,
          }))
          .sort((a, b) => b.amount - a.amount),
      ).toEqual([
        { id: postedIds.named, amount: 10_000, donor: ids.namedDonor },
        { id: postedIds.anon, amount: 5000, donor: null },
        { id: ids.legacyGift, amount: 2500, donor: ids.namedDonor },
      ]);

      const staffHistoryA = await readMissionaryGiftHistory(
        asScopedSession("financeA"),
        ids.workerA,
        since,
        { useStaffReader: true },
      );

      expect(staffHistoryA.error).toBeNull();
      expect(
        (staffHistoryA.data ?? []).reduce((sum, row) => sum + row.amount, 0),
      ).toBe(17_500);
      expect(staffHistoryA.data).toHaveLength(3);

      const staffHistoryB = await readMissionaryGiftHistory(
        asScopedSession("financeB"),
        ids.workerA,
        since,
        { useStaffReader: true },
      );

      expect(staffHistoryB.error).toBeNull();
      expect(staffHistoryB.data).toEqual([]);
    });

    it("5. CRM reports via real staff PostgREST session count legacy plus posted designated lines once (17500 / 3), exclude in-review, and Org B sees zero", async () => {
      const missionaryReportA = await buildAdminCrmReport({
        sessionClient: asScopedSession("financeA"),
        tenantId: fx.A.tenant,
        params: parseAdminCrmReportParams(
          new URLSearchParams({ slice: "missionaries" }),
        ),
      });

      expect(missionaryReportA.totals).toMatchObject({
        amountCents: 17_500,
        giftCount: 3,
      });
      expect(
        missionaryReportA.rows.find((row) => row.id === ids.workerA),
      ).toMatchObject({
        amountCents: 17_500,
        giftCount: 3,
      });

      const donorReportA = await buildAdminCrmReport({
        sessionClient: asScopedSession("financeA"),
        tenantId: fx.A.tenant,
        params: parseAdminCrmReportParams(
          new URLSearchParams({ slice: "donors" }),
        ),
      });

      expect(donorReportA.totals).toMatchObject({
        amountCents: 17_500,
        giftCount: 3,
      });
      expect(
        donorReportA.rows.find((row) => row.id === ids.namedDonor),
      ).toMatchObject({
        amountCents: 12_500,
        giftCount: 2,
      });
      expect(
        donorReportA.rows.find((row) => row.id === ids.anonDonor),
      ).toBeUndefined();

      const anonymous = donorReportA.rows.find(
        (row) => row.id === "unassigned",
      );

      expect(anonymous).toMatchObject({
        label: "Anonymous donor",
        amountCents: 5000,
        giftCount: 1,
        donorCount: 0,
        metadata: {},
      });

      const financeReport = await buildAdminCrmReport({
        sessionClient: asScopedSession("financeA"),
        tenantId: fx.A.tenant,
        viewerAudience: "finance",
        params: parseAdminCrmReportParams(
          new URLSearchParams({ slice: "donors" }),
        ),
      });

      expect(
        financeReport.rows.find((row) => row.id === ids.anonDonor),
      ).toMatchObject({ amountCents: 5000, giftCount: 1 });

      const reportB = await buildAdminCrmReport({
        sessionClient: asScopedSession("financeB"),
        tenantId: fx.B.tenant,
        params: parseAdminCrmReportParams(
          new URLSearchParams({ slice: "missionaries" }),
        ),
      });

      expect(reportB.rows).toEqual([]);
      expect(reportB.totals).toMatchObject({
        amountCents: 0,
        giftCount: 0,
      });
    });

    it("6. CRM donor detail and CRM donor list agree on lifetime giving (12500 / 5000), exclude in-review, and Org B staff cannot read Org A", async () => {
      const detailA = await getAdminCrmDonorDetail({
        sessionClient: asScopedSession("financeA"),
        tenantId: fx.A.tenant,
        donorId: ids.namedDonor,
        isTenantAdministrator: false,
      });

      expect(detailA.support.lifetimeGivingCents).toBe(12_500);
      expect(
        detailA.support.byMissionary.find(
          (row) => row.missionaryId === ids.workerA,
        ),
      ).toMatchObject({
        missionaryId: ids.workerA,
        amountCents: 12_500,
      });

      const listA = await listAdminCrmRecords(
        asScopedSession("financeA"),
        fx.A.tenant,
        parseAdminCrmParams(
          new URLSearchParams({ sort: "lifetimeGiving", dir: "desc" }),
        ),
      );

      expect(
        listA.rows.map((row) => ({
          id: row.id,
          lifetimeGiving: row.lifetimeGiving,
        })),
      ).toEqual([
        { id: ids.namedDonor, lifetimeGiving: 12_500 },
        { id: ids.anonDonor, lifetimeGiving: 5000 },
      ]);

      const listB = await listAdminCrmRecords(
        asScopedSession("financeB"),
        fx.B.tenant,
        parseAdminCrmParams(new URLSearchParams()),
      );

      expect(listB.rows.map((row) => row.id)).toEqual([ids.donorB]);

      await expect(
        getAdminCrmDonorDetail({
          sessionClient: asScopedSession("financeB"),
          tenantId: fx.B.tenant,
          donorId: ids.namedDonor,
          isTenantAdministrator: false,
        }),
      ).rejects.toMatchObject({ status: 404 });
    });

    it("7. A4 household attribution hold: guest gift sharing account holder email is hidden from both people until Finance settles ownership", async () => {
      const spouseLogin = await signedIn("spouse-a");
      let spouseAssignmentId = "";
      let spouseDonorId = "";
      let heldDonationId = "";
      let heldStagedGiftId = "";
      let holdId = "";

      try {
        await commit(async () => {
          await role(db, null);
          spouseAssignmentId = readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
               VALUES ($1, $2, 'donor', true) RETURNING id`,
                [spouseLogin.id, fx.A.tenant],
              )
            ).rows[0],
          );

          const spouseParty = readRowId(
            (
              await db.query(
                "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Pat Spouse') RETURNING id",
                [fx.A.tenant],
              )
            ).rows[0],
          );

          await db.query(
            "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
            [fx.A.tenant, spouseLogin.id, spouseParty],
          );
          spouseDonorId = readRowId(
            (
              await db.query(
                `INSERT INTO public.donors
                 (tenant_id, party_id, name, email, status, total_given, gift_count)
               VALUES ($1, $2, 'Pat Spouse', $3, 'active', 0, 0)
               RETURNING id`,
                [fx.A.tenant, spouseParty, spouseLogin.email],
              )
            ).rows[0],
          );

          const guestIntake = await giftIntake(db, fx.A, {
            contact: {
              email: loginFor("donorA").email,
              first: "Pat",
              last: "Spouse",
            },
            lines: [{ fund: fx.A.fund, amount: 6500 }],
          });

          await pay(db, guestIntake);
          heldDonationId = guestIntake.donationId;
          const sg = readStagedGift(await giftOf(db, heldDonationId));
          heldStagedGiftId = sg.id;

          await role(db, null);

          const holdRows = (
            await db.query<{
              id: string;
              reason: string;
              resolved_at: Date | null;
            }>(
              `SELECT id, reason, resolved_at
                 FROM public.staged_gift_holds
                WHERE tenant_id = $1 AND staged_gift_id = $2`,
              [fx.A.tenant, heldStagedGiftId],
            )
          ).rows;

          expect(holdRows.map((h) => h.reason)).toContain("name_mismatch");
          holdId = readRowId(
            holdRows.find((h) => h.reason === "name_mismatch"),
          );
        });

        const spouseClient = createClient<Database>(must(url), must(anon), {
          auth: { persistSession: false, autoRefreshToken: false },
          global: {
            headers: {
              Authorization: `Bearer ${spouseLogin.token}`,
              "x-asym-tenant": fx.A.tenant,
              "x-asym-assignment": spouseAssignmentId,
            },
          },
        });

        const holderBefore = await getDonorPortalSnapshot({
          sessionClient: asScopedSession("donorA"),
          profileId: loginFor("donorA").id,
          tenantId: fx.A.tenant,
          loginEmail: null,
        });

        const spouseBefore = await getDonorPortalSnapshot({
          sessionClient: spouseClient,
          profileId: spouseLogin.id,
          tenantId: fx.A.tenant,
          loginEmail: null,
        });

        expect(
          holderBefore.donations.some((d) => d.id === heldDonationId),
        ).toBe(false);
        expect(holderBefore.summary.lifetimeGivenCents).toBe(12_800);
        expect(spouseBefore.donations).toEqual([]);
        expect(spouseBefore.summary.lifetimeGivenCents).toBe(0);

        await commit(async () => {
          const financeCaller = {
            user: loginFor("financeA").id,
            tenant: fx.A.tenant,
            assignment: assignments.financeA,
          };

          await role(db, null);

          const rev = readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
                  [heldStagedGiftId],
                )
              ).rows[0],
            ).updated_at,
          );

          const relinked = await asCaller(
            db,
            financeCaller,
            "SELECT public.relink_staged_gift_donor($1, $2, $3, $4::timestamptz, $5) AS r",
            [
              fx.A.tenant,
              heldStagedGiftId,
              spouseDonorId,
              rev,
              "Confirmed gift belongs to Pat Spouse",
            ],
          );

          expect(relinked.ok).toBe(true);

          const resolved = await asCaller(
            db,
            financeCaller,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [fx.A.tenant, holdId, "Relinked to spouse donor"],
          );

          expect(resolved.ok).toBe(true);
        });

        const holderAfter = await getDonorPortalSnapshot({
          sessionClient: asScopedSession("donorA"),
          profileId: loginFor("donorA").id,
          tenantId: fx.A.tenant,
          loginEmail: null,
        });

        const spouseAfter = await getDonorPortalSnapshot({
          sessionClient: spouseClient,
          profileId: spouseLogin.id,
          tenantId: fx.A.tenant,
          loginEmail: null,
        });

        expect(holderAfter.donations.some((d) => d.id === heldDonationId)).toBe(
          false,
        );
        expect(holderAfter.summary.lifetimeGivenCents).toBe(12_800);
        expect(spouseAfter.donations.map((d) => d.id)).toEqual([
          heldDonationId,
        ]);
      } finally {
        await role(db, null);
        await db.query("DELETE FROM authz.memberships WHERE user_id = $1", [
          spouseLogin.id,
        ]);
        await db.query("DELETE FROM public.account_links WHERE user_id = $1", [
          spouseLogin.id,
        ]);
        await db.query("DELETE FROM auth.users WHERE id = $1", [
          spouseLogin.id,
        ]);
      }
    });

    it("8. A11 identity-restricted export: donor with named defaults whose posted gift was anonymous is redacted in restricted CSV and counted as anonymousGroups in audit", async () => {
      const groupsA = await buildAdminCrmExportGroups({
        sessionClient: asScopedSession("financeA"),
        tenantId: fx.A.tenant,
        params: parseAdminCrmReportParams(
          new URLSearchParams({ slice: "donors" }),
        ),
      });

      const anonRow = groupsA.rows.find((row) => row.row.id === ids.anonDonor);

      const namedRow = groupsA.rows.find(
        (row) => row.row.id === ids.namedDonor,
      );

      expect(anonRow?.anonymous).toBe(true);
      expect(namedRow?.anonymous).toBe(false);

      const exported = serializeAdminCrmReportCsv(
        groupsA,
        {
          assignmentId: assignments.financeA,
          userId: loginFor("financeA").id,
          tenantId: fx.A.tenant,
          revision: "v1",
          membershipRole: "staff",
          staffRole: "development",
          isTenantAdmin: false,
        },
        policies("mission_control", "crm_report_groups", [
          { fieldKey: "label" },
          { fieldKey: "net_amount_cents" },
          { fieldKey: "gift_count" },
        ]),
      );

      expect(exported.csv).not.toContain("Anonymous Donor");
      expect(exported.csv).not.toContain(ids.anonDonor);
      expect(exported.csv).toContain("Named Donor");
      expect(exported.groupIds).toEqual([`donors:${ids.namedDonor}`]);
      expect(exported.anonymousGroups).toBe(1);
    });

    it("keeps posted staff rows and detail current through approval, direct corrections and refund reinstatement", async () => {
      const tenantId = fx.A.tenant;

      const finance = {
        user: loginFor("financeA").id,
        tenant: tenantId,
        assignment: assignments.financeA,
      };

      const manager = await commit(() => staff(db, fx.A, "admin"));
      const owner = loginFor("donorA");

      const { donationId, pi, target, workerId } = await commit(async () => {
        const newWorkerId = await worker(db, fx.A, "standard");

        const newFundId = readRowId(
          (
            await db.query(
              `insert into public.funds(tenant_id,legal_entity_id,name,missionary_id,public_visibility)
           values($1,$2,'Row parity worker fund',$3,'direct_link_only') returning id`,
              [tenantId, fx.A.entity, newWorkerId],
            )
          ).rows[0],
        );

        const gift = await giftIntake(db, fx.A, {
          actor: { user: owner.id, email: owner.email, confirmed: true },
          contact: { email: owner.email, first: "Named", last: "Donor" },
          lines: [{ fund: fx.A.fund, amount: 10_000 }],
        });

        const payment = await pay(db, gift);

        return {
          donationId: gift.donationId,
          pi: payment.pi,
          target: newFundId,
          workerId: newWorkerId,
        };
      });

      const command = (sql: string, args: unknown[], actor = manager) =>
        commit(async () => {
          const result = await asCaller(db, actor, sql, args);
          expect(result.ok, result.message).toBe(true);

          return readCommand(result.rows[0]);
        });

      const policy = (mode: string) =>
        command(
          "select public.set_contribution_approval_policy($1,'{}','{}','Reviewed policy',true) r",
          [mode],
        );

      const read = async (
        amount: number,
        state: string,
        refunded = 0,
        id = donationId,
        original = 10_000,
      ) => {
        const detail = await loadContributionDetailFromSupabase({
          supabaseAdmin: admin(),
          tenantId,
          contributionId: id,
          postedClient: asScopedSession("financeA"),
        });

        const crm = await getAdminCrmDonorDetail({
          sessionClient: asScopedSession("financeA"),
          tenantId,
          donorId: ids.namedDonor,
          isTenantAdministrator: false,
        });

        const hub = await listAdminContributions(
          asScopedSession("financeA"),
          tenantId,
          parseAdminContributionsParams(new URLSearchParams("limit=100")),
        );

        const row = hub.rows.find((gift) => gift.id === id);
        const history = crm.giftHistory.find((gift) => gift.id === id);
        expect(detail.original.amountCents).toBe(original);
        expect(detail.effective.amountCents).toBe(amount);

        const expected = {
          amountCents: amount,
          correctionState: state,
          refundedAmountCents: refunded,
          refundState: refunded ? "partial_refund" : "none",
        };

        expect.soft(detail.shared, "Detail").toMatchObject(expected);

        if (!row) {
          throw new TypeError("Expected the Hub gift");
        }

        expect.soft(row.shared, "Hub").toMatchObject(expected);

        if (!history) {
          throw new TypeError("Expected the CRM history gift");
        }

        expect.soft(history.shared, "CRM").toMatchObject(expected);
        expect.soft(row.amountGross).toBe(original);
        expect.soft(row.amount).toBe(amount);
        expect.soft(history.amountCents).toBe(amount);
        expect
          .soft(crm.timeline.find((event) => event.id === `gift:${id}`))
          .toMatchObject({
            amountCents: amount,
            description: detail.shared.designationSummary.fundName,
          });
        const hubSummary = summarizeContributions([row]);
        expect
          .soft(hubSummary.received)
          .toEqual([{ currencyCode: "USD", cents: amount }]);
        expect
          .soft(hubSummary.average)
          .toEqual([{ currencyCode: "USD", cents: amount }]);
        expect
          .soft(hubSummary.refunded)
          .toEqual(refunded ? [{ currencyCode: "USD", cents: refunded }] : []);
        const year = Number(readText(history.giftDate).slice(0, 4));

        const chart = crmGivingByYear(
          { giftHistory: [history], giftHistoryTruncated: false },
          year + 1,
        );

        expect
          .soft(chart.kind === "chart" && chart.years[0]?.amountCents)
          .toBe(amount);

        return { row, history, detail, crm, hub };
      };

      const before = await read(10_000, "none");
      expect(before.row.stagedGiftStatus).not.toBe("posted");

      const post = async (id: string) => {
        const stage = readStagedGift(await giftOf(db, id));

        const revision = readText(
          readRow(
            (
              await db.query(
                "select updated_at::text rev from public.staged_gifts where id=$1",
                [stage.id],
              )
            ).rows[0],
          ).rev,
        );

        const posted = await command(
          "select public.approve_and_post_staged_gift($1,$2,$3,$4,'Post measured gift') r",
          [tenantId, stage.id, revision, randomUUID()],
        );

        return readText(posted.posted_gift_id);
      };

      const giftId = await post(donationId);
      const initial = await read(10_000, "none");
      expect(initial.row.stagedGiftStatus).toBe("posted");
      await policy("separation_of_duties");

      const change = (
        action: string,
        proposal:
          | { amountCents: number }
          | { fundId: string }
          | { designation: string },
        rev: number,
        id = giftId,
        actor = manager,
      ) =>
        command(
          "select public.apply_posted_gift_item($1,$2,$3,$4,$5,'Reviewed correction',true) r",
          [id, randomUUID(), action, proposal, rev],
          actor,
        );

      const pending = await change(
        "amount_correction",
        { amountCents: 8000 },
        0,
        giftId,
        finance,
      );

      expect(pending.status).toBe("pending");
      await read(10_000, "pending");
      await command(
        "select public.decide_contribution_change_request($1,'approve','Independent review',true) r",
        [pending.id],
        manager,
      );
      await read(8000, "applied");
      await policy("one_approver");
      await change("fund_correction", { fundId: target }, 1);
      const moved = await read(8000, "applied");

      for (const gift of [moved.row, moved.history, moved.detail]) {
        expect.soft(gift.shared.designationSummary).toMatchObject({
          fundId: target,
          fundName: "Row parity worker fund",
          missionaryId: workerId,
        });
      }

      expect
        .soft(matchesContributionSearch(moved.row, "Row parity worker fund"))
        .toBe(true);
      await change(
        "designation_correction",
        { designation: "Training grant" },
        2,
      );
      const labeled = await read(8000, "applied");
      expect(labeled.detail.shared.designationSummary.fundName).toBe(
        "Training grant",
      );
      expect
        .soft(labeled.history.shared.designationSummary)
        .toEqual(labeled.detail.shared.designationSummary);
      expect
        .soft(labeled.row.shared.designationSummary)
        .toEqual(labeled.detail.shared.designationSummary);
      expect
        .soft(matchesContributionSearch(labeled.row, "Training grant"))
        .toBe(true);
      expect
        .soft(matchesContributionSearch(labeled.row, "Row parity worker fund"))
        .toBe(false);
      await change("amount_correction", { amountCents: 10_000 }, 3);
      await read(10_000, "applied");
      await change("amount_correction", { amountCents: 8000 }, 4);
      await read(8000, "applied");
      const reference = `re_${randomUUID().replaceAll("-", "")}`;

      const refund = (status: "succeeded" | "failed") =>
        commit(async () => {
          const event = await storeEvent(db, fx.A, {
            type: status === "failed" ? "refund.failed" : "refund.updated",
            payload: (base) => ({
              ...base,
              data: {
                object: {
                  object: "refund",
                  id: reference,
                  status,
                  amount: 1500,
                  currency: "usd",
                  livemode: false,
                  payment_intent: pi,
                },
              },
            }),
          });

          const claim = await claimEvent(db, event.id);
          await role(db, null);
          await db.query("select set_config('app.current_tenant_id','',true)");
          await role(db, "service_role");
          await db.query("select public.defer_payment_event($1,$2)", [
            event.id,
            claim.attempt,
          ]);

          const job = await db.query(
            "select public.claim_deferred_refund($1) r",
            [event.id],
          );

          const reduced = await db.query(
            "select public.reduce_deferred_refund($1,$2) r",
            [event.id, readCommand(job.rows[0]).attempt],
          );

          expect(readCommand(reduced.rows[0]).outcome).toBe("applied");
        });

      await refund("succeeded");
      await read(6500, "applied", 1500);
      await refund("failed");
      await read(8000, "applied");

      const snapshot = (who: "donorA" | "donorB") =>
        getDonorPortalSnapshot({
          sessionClient: asScopedSession(who),
          profileId: loginFor(who).id,
          tenantId: who === "donorA" ? tenantId : fx.B.tenant,
          loginEmail: null,
        });

      expect(
        (await snapshot("donorA")).donations.find(
          (gift) => gift.id === donationId,
        )?.amountCents,
      ).toBe(8000);
      expect(
        (await snapshot("donorB")).donations.some(
          (gift) => gift.id === donationId,
        ),
      ).toBe(false);
      expect(
        labeled.crm.giftHistory.find((gift) => gift.id === ids.legacyGift)
          ?.amountCents,
      ).toBe(2500);
      expect(
        labeled.hub.rows.find((gift) => gift.id === ids.inReviewGift)?.amount,
      ).toBe(7210);

      const split = await commit(async () => {
        const gift = await giftIntake(db, fx.A, {
          actor: { user: owner.id, email: owner.email, confirmed: true },
          contact: { email: owner.email, first: "Named", last: "Donor" },
          lines: [
            { fund: fx.A.fund, amount: 6000 },
            { missionary: ids.workerA, amount: 4000 },
            { fund: ids.feeFund, amount: 300, fee: true },
          ],
        });

        await pay(db, gift);

        return gift.donationId;
      });

      const splitId = await post(split);
      await change("amount_correction", { amountCents: 8300 }, 0, splitId);
      const corrected = await read(8300, "applied", 0, split, 10_300);
      expect(
        corrected.detail.designations.lines.map((line) => line.amountCents),
      ).toEqual([4800, 3200, 300]);
      expect(corrected.row.shared.designationSummary.lineCount).toBe(3);
      expect(corrected.history.shared.designationSummary.lineCount).toBe(3);
      await expect(
        getAdminCrmDonorDetail({
          sessionClient: asScopedSession("financeB"),
          tenantId: fx.B.tenant,
          donorId: ids.namedDonor,
          isTenantAdministrator: false,
        }),
      ).rejects.toMatchObject({ status: 404 });
    }, 60_000);
  },
);
