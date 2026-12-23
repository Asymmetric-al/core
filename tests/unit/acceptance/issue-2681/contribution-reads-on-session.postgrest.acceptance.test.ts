import { expectUnusedAdminClient } from "../../../fixtures/expect-unused-admin-client";
import { viewerProjectedContributionDetailSchema } from "../../../../packages/api/src/admin/contribution-operations/answers";
import { z } from "zod";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import type { Database } from "@asym/database/types";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  GUARD_TEST_REVOKES,
  compareText,
  requiredFixture,
  existingDonor,
  feeFund,
  giftIntake,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "./wp8a-rest1-harness";
import type { Fixture, Side } from "./wp8a-rest1-harness";
import { GET as detailGET } from "../../../../packages/api/src/admin/contribution-operations/route";
import { loadSharedContributionRowInputs } from "../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { GET as listGET } from "../../../../packages/api/src/admin/contributions";
import { parseAdminContributionsParams } from "../../../../packages/api/src/admin/contributions/query";
import { listAdminContributions } from "../../../../packages/api/src/admin/contributions/service";
import { GET as summaryGET } from "../../../../packages/api/src/admin/contributions/summary";

import { withGiftReadSession } from "./gift-read-session";
import type { AuthContext } from "../../../../packages/auth/context";
import {
  readBoolean,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const url = process.env.WP8A_REST_IT_URL;
const database = process.env.WP8A_REST_IT_DATABASE_URL;
const service = process.env.WP8A_REST_IT_SERVICE_KEY;
const anon = process.env.WP8A_REST_IT_ANON_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";
const ready = [url, database, service, anon].every(Boolean);

test.runIf(required && !ready)(
  "local-supabase supplies the stack's URL, database, service key and anon key (fails, never skips)",
  () => expect(ready).toBe(true),
);

type Login = { id: string; email: string; token: string };

type MembershipRole = "staff" | "donor" | "missionary";

type Caller = {
  login: Login;
  tenant: string;
  assignment: string;
  membershipRole: MembershipRole;
  isTenantAdmin?: boolean;
};

describe.skipIf(!ready)(
  "AL-2681: the staff contribution list, summary and gift detail read through the caller's session under row security, two organizations, the real loaders and PostgREST (the fixture commits and is removed in afterAll)",
  () => {
    const db = new Client({ connectionString: database });

    let fx: Fixture;
    const createdUsers: string[] = [];

    let ids: {
      shownDonor: string;
      hiddenDonor: string;
      leftDonor: string;
      recordDonor: string;
      foreignDonor: string;
      shownEmail: string;
      lineGift: string;
      feeFund: string;
      heldGift: string;
      postedGift: string;
    };

    let heldStaged: string;

    let callers: Record<
      "financeA" | "financeB" | "adminA" | "donorA" | "workerA",
      Caller
    >;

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
        email: `p17-${label}-${randomUUID().slice(0, 8)}@example.test`,
        password: randomUUID(),
      };

      const created = await fetch(`${url}/auth/v1/admin/users`, {
        method: "POST",
        headers: {
          apikey: requiredFixture(service),
          Authorization: `Bearer ${service}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...credentials, email_confirm: true }),
      });

      if (!created.ok) {
        throw new Error(`auth user ${label}: ${created.status}`);
      }

      const id = readRowId(await created.json());
      createdUsers.push(id);

      const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: {
          apikey: requiredFixture(anon),
          "content-type": "application/json",
        },
        body: JSON.stringify(credentials),
      });

      if (!login.ok) {
        throw new Error(`sign-in ${label}: ${login.status}`);
      }

      const token = readText(readRow(await login.json()).access_token);

      return { id, email: credentials.email, token };
    }

    async function membership(
      user: string,
      tenant: string,
      roleName: MembershipRole,
      isTenantAdmin = false,
    ) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, $3, $4, true, $5) RETURNING id`,
            [
              user,
              tenant,
              roleName,
              roleName === "staff" ? "finance" : null,
              isTenantAdmin,
            ],
          )
        ).rows[0],
      );
    }

    async function linkedDonor(
      side: Side,
      record: { name: string; email: string },
      login: Login | null,
    ) {
      const party = readRowId(
        (
          await db.query(
            "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
            [side.tenant, record.name],
          )
        ).rows[0],
      );

      if (login) {
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [side.tenant, login.id, party],
        );
      }

      const donor = readRowId(
        (
          await db.query(
            "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, $3, $4) RETURNING id",
            [side.tenant, party, record.name, record.email],
          )
        ).rows[0],
      );

      await db.query(
        `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status, gift_date)
         VALUES ($1, $2, $3, 1000, 'usd', 'completed', now())`,
        [side.tenant, donor, side.fund],
      );

      return donor;
    }

    async function nameLogin(
      login: Login,
      names: {
        display_name: string | null;
        first_name?: string | null;
        last_name?: string | null;
        full_name?: string | null;
      },
    ) {
      await db.query(
        `UPDATE public.profiles
            SET display_name = $2, first_name = $3, last_name = $4, full_name = $5
          WHERE id = $1`,
        [
          login.id,
          names.display_name,
          names.first_name ?? null,
          names.last_name ?? null,
          names.full_name ?? null,
        ],
      );
    }

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", requiredFixture(url));
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", requiredFixture(anon));
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
      await db.connect();
      fx = await commit(() => seedTwoTenants(db));

      const financeA = await signedIn("finance-a");
      const financeB = await signedIn("finance-b");
      const adminA = await signedIn("admin-a");
      const donorA = await signedIn("donor-a");
      const workerA = await signedIn("worker-a");
      const shown = await signedIn("shown");
      const hidden = await signedIn("hidden");
      const left = await signedIn("left");
      const foreign = await signedIn("foreign");

      ids = await commit(async () => {
        callers = {
          financeA: {
            login: financeA,
            tenant: fx.A.tenant,
            assignment: await membership(financeA.id, fx.A.tenant, "staff"),
            membershipRole: "staff",
          },
          financeB: {
            login: financeB,
            tenant: fx.B.tenant,
            assignment: await membership(financeB.id, fx.B.tenant, "staff"),
            membershipRole: "staff",
          },
          adminA: {
            login: adminA,
            tenant: fx.A.tenant,
            assignment: await membership(adminA.id, fx.A.tenant, "staff", true),
            membershipRole: "staff",
            isTenantAdmin: true,
          },
          donorA: {
            login: donorA,
            tenant: fx.A.tenant,
            assignment: await membership(donorA.id, fx.A.tenant, "donor"),
            membershipRole: "donor",
          },
          workerA: {
            login: workerA,
            tenant: fx.A.tenant,
            assignment: await membership(workerA.id, fx.A.tenant, "missionary"),
            membershipRole: "missionary",
          },
        };

        await membership(shown.id, fx.A.tenant, "donor");
        await membership(hidden.id, fx.A.tenant, "donor");
        await membership(foreign.id, fx.B.tenant, "donor");
        await nameLogin(shown, { display_name: "Zephyrine Shown" });
        await nameLogin(hidden, {
          display_name: "Bobby Hidden",
          first_name: "Quillon",
          last_name: "Hidden",
          full_name: "Quillon Hidden",
        });
        await nameLogin(left, { display_name: "Zephyrine Left" });
        await nameLogin(foreign, { display_name: "Zephyrine Foreign" });

        const shownDonor = await linkedDonor(
          fx.A,
          { name: "", email: `record-shown-${randomUUID()}@example.test` },
          shown,
        );

        const hiddenDonor = await linkedDonor(
          fx.A,
          { name: "Record Hidden", email: "" },
          hidden,
        );

        const leftDonor = await linkedDonor(
          fx.A,
          { name: "Record Left", email: "" },
          left,
        );

        const recordDonor = await linkedDonor(
          fx.A,
          { name: "Zephyrine Record", email: "" },
          null,
        );

        const foreignDonor = await linkedDonor(
          fx.B,
          { name: "", email: "" },
          foreign,
        );

        const shownEmail = shown.email;

        const lineBased = await giftIntake(db, fx.A, {
          lines: [{ amount: 3000 }, { amount: 1200 }],
        });

        await pay(db, lineBased);
        const lineGift = lineBased.donationId;

        await db.query(
          `INSERT INTO public.contribution_adjustments (
             tenant_id, donation_id, adjustment_type, status, effective_values,
             reason, actor_profile_id, source_surface
           )
           VALUES ($1, $2, 'amount_correction', 'applied', '{"amountCents": 4650}'::jsonb,
                   'Bank statement differs', NULL, 'contribution_hub')`,
          [fx.A.tenant, lineGift],
        );

        const feeFundId = await feeFund(db, fx.A);

        const heldEmail = uniqueEmail("held");

        await existingDonor(db, fx.A, { name: "Ann Lee", email: heldEmail });

        const held = await giftIntake(db, fx.A, {
          contact: { email: heldEmail, first: "Bob", last: "Lee" },
          lines: [
            { amount: 5000 },
            { fund: feeFundId, amount: 175, fee: true },
          ],
        });

        await pay(db, held);
        const heldGift = held.donationId;

        await db.query(
          "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
          [fx.A.entity],
        );

        const toPost = await giftIntake(db, fx.A, {
          lines: [
            { fund: fx.A.fund, amount: 4000 },
            { fund: feeFundId, amount: 120, fee: true },
          ],
        });

        await pay(db, toPost);
        const postedGift = toPost.donationId;

        return {
          shownDonor,
          hiddenDonor,
          leftDonor,
          recordDonor,
          foreignDonor,
          shownEmail,
          lineGift,
          feeFund: feeFundId,
          heldGift,
          postedGift,
        };
      });

      const stagedOf = async (donationId: string) => {
        const row = readRow(
          (
            await db.query(
              "SELECT id, updated_at::text AS updated_at FROM public.staged_gifts WHERE donation_id = $1",
              [donationId],
            )
          ).rows[0],
        );

        return { id: readText(row.id), updated_at: readText(row.updated_at) };
      };

      heldStaged = (await stagedOf(ids.heldGift)).id;

      const unposted = await stagedOf(ids.postedGift);

      const approved = await sessionOf(callers.financeA).rpc(
        "approve_and_post_staged_gift",
        {
          p_tenant_id: fx.A.tenant,
          p_staged_gift_id: unposted.id,
          p_expected_updated_at: unposted.updated_at,
          p_idempotency_key: randomUUID(),
          p_reason: "Posted for the session detail read",
        },
      );

      if (approved.error) {
        throw new Error(
          `approve_and_post_staged_gift: ${approved.error.code} ${approved.error.message}`,
        );
      }
    }, 300_000);

    afterAll(async () => {
      vi.unstubAllEnvs();

      try {
        if (fx !== undefined) {
          await removeTwoTenants(db, fx);
        }

        if (createdUsers.length) {
          await db.query(
            `DELETE FROM auth.users AS created_login
              WHERE created_login.id = ANY($1::uuid[])
                AND NOT EXISTS (
                  SELECT 1 FROM public.account_links AS kept_link
                   WHERE kept_link.user_id = created_login.id
                )
                AND NOT EXISTS (
                  SELECT 1 FROM authz.memberships AS kept_membership
                   WHERE kept_membership.user_id = created_login.id
                )`,
            [createdUsers],
          );
        }
      } finally {
        await db.end();
      }

      expectUnusedAdminClient();
    });

    const sessionOf = (caller: Caller, tenant = caller.tenant) =>
      createClient<Database>(requiredFixture(url), requiredFixture(anon), {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${caller.login.token}`,
            "x-asym-tenant": tenant,
            "x-asym-assignment": caller.assignment,
          },
        },
      });

    const authOf = (caller: Caller): AuthContext => ({
      userId: caller.login.id,
      email: null,
      tenantId: caller.tenant,
      role: caller.membershipRole,
      profileId: caller.login.id,
      isAuthenticated: true,
      memberships: [
        {
          tenantId: caller.tenant,
          role: caller.membershipRole,
          staffRole: caller.membershipRole === "staff" ? "finance" : null,
          isActive: true,
          isTenantAdmin: caller.isTenantAdmin ?? false,
        },
      ],
      assignment: {
        assignmentId: caller.assignment,
        userId: caller.login.id,
        tenantId: caller.tenant,
        revision: "1",
        membershipRole: caller.membershipRole,
        staffRole: caller.membershipRole === "staff" ? "finance" : null,
        isTenantAdmin: caller.isTenantAdmin ?? false,
      },
    });

    async function as<T>(
      caller: Caller,
      run: () => Promise<T>,
      sessionTenant = caller.tenant,
    ) {
      const s = { adminClients: 0 };

      const resources = {
        createAuditLogger,
        getAdminClient: () => {
          s.adminClients += 1;

          return {
            client: null,
            error: "the reads on the session use no admin",
          };
        },
      };

      const value = await withGiftReadSession(
        authOf(caller),
        caller.login.token,
        () => runWithOperationResources(resources, run),
        sessionTenant,
      );

      expect(s.adminClients).toBe(0);

      return value;
    }

    const bearer = (caller: Caller) => ({
      authorization: `Bearer ${caller.login.token}`,
      "x-asym-tenant": caller.tenant,
      "x-asym-role-class": caller.membershipRole,
    });

    async function list(caller: Caller, query = "limit=100") {
      return await as(caller, async () => {
        const response = await listGET(
          new NextRequest(`http://localhost/api/admin/contributions?${query}`, {
            headers: bearer(caller),
          }),
        );

        return {
          status: response.status,
          body: readRow(await response.json()),
        };
      });
    }

    async function summary(caller: Caller) {
      return await as(caller, async () => {
        const response = await summaryGET(
          new NextRequest("http://localhost/api/admin/contributions/summary", {
            headers: bearer(caller),
          }),
        );

        return {
          status: response.status,
          body: readRow(await response.json()),
        };
      });
    }

    async function todaySearch(tenant: string, term: string) {
      await role(db, null);

      return (
        await db.query(
          `SELECT DISTINCT d.id
             FROM public.donors AS d
            WHERE d.tenant_id = $1
              AND (
                d.name ILIKE '%' || $2 || '%'
                OR d.email ILIKE '%' || $2 || '%'
                OR d.organization ILIKE '%' || $2 || '%'
                OR d.party_id IN (
                  SELECT l.party_id
                    FROM public.account_links AS l
                    JOIN public.profiles AS p ON p.id = l.user_id
                   WHERE l.tenant_id = $1
                     AND (
                       p.display_name ILIKE '%' || $2 || '%'
                       OR p.first_name ILIKE '%' || $2 || '%'
                       OR p.last_name ILIKE '%' || $2 || '%'
                       OR p.full_name ILIKE '%' || $2 || '%'
                       OR p.email ILIKE '%' || $2 || '%'
                     )
                )
              )
              AND EXISTS (SELECT 1 FROM public.donations AS g WHERE g.donor_id = d.id)`,
          [tenant, term],
        )
      ).rows
        .map((row) => readRowId(row))
        .toSorted();
    }

    const detailBody = z.looseObject({
      error: z.string().optional(),
      contribution: viewerProjectedContributionDetailSchema.optional(),
    });

    type DetailBody = z.infer<typeof detailBody>;

    async function detail(
      caller: Caller,
      id: string,
      sessionTenant = caller.tenant,
    ) {
      return await as(
        caller,
        async () => {
          const response = await detailGET(
            new NextRequest(
              `http://localhost/api/admin/contribution-operations/${id}`,
              { headers: bearer(caller) },
            ),
            { params: Promise.resolve({ contributionId: id }) },
          );

          return {
            status: response.status,
            body: detailBody.parse(await response.json()),
          };
        },
        sessionTenant,
      );
    }

    const feeLineOf = (body: DetailBody) =>
      body.contribution?.designations.lines.find(
        (line) => line.fundId === ids.feeFund,
      );

    function contributionRows(value: unknown) {
      if (!Array.isArray(value)) {
        throw new TypeError("Expected contribution rows");
      }

      return readRows(value);
    }

    const donorIdsOf = (rows: ReturnType<typeof contributionRows>) =>
      [
        ...new Set(
          rows
            .map((row) => row.donorId)
            .filter(Boolean)
            .map(readText),
        ),
      ].toSorted(compareText);

    it("staff of organization A read A's list and summary on their session: A's rows and figures only, a corrected line-based gift at its effective amount, and never a service-role client", async () => {
      const listed = await list(callers.financeA);

      expect(listed.status).toBe(200);

      const row = contributionRows(listed.body.rows).find(
        (gift) => gift.id === ids.lineGift,
      );

      expect(
        row?.amount,
        "the applied amount correction (4,650), not the lines' total (4,200), so the case fails when adjustments are not applied",
      ).toBe(4650);
      expect(donorIdsOf(contributionRows(listed.body.rows))).not.toContain(
        ids.foreignDonor,
      );

      const figures = await summary(callers.financeA);
      expect(figures.status).toBe(200);
      expect(figures.body.totalReceived).toBeGreaterThanOrEqual(4000);
    });

    it("a second organization's staff see nothing of A: A's ids never appear in B's list and B's summary does not move when A gains a gift", async () => {
      const listedB = await list(callers.financeB);
      expect(listedB.status).toBe(200);

      const text = JSON.stringify(listedB.body);

      for (const id of [ids.lineGift, ids.shownDonor, ids.recordDonor]) {
        expect(text).not.toContain(id);
      }

      const before = await summary(callers.financeB);

      await commit(async () => {
        await db.query(
          `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, gift_date)
           VALUES ($1, $2, 77700, 'usd', 'completed', now())`,
          [fx.A.tenant, fx.A.fund],
        );
      });

      expect((await summary(callers.financeB)).body).toEqual(before.body);
    });

    it("a header naming organization B with A's assignment is refused 42501 by the database, and a donor membership in A gets 42501 from the summary and 403 from the list (D-18, AL-2671 FR-101: staff_contribution_list enforces the staff-and-capability gate directly on the session so a donor is refused 42501/403 rather than reading an empty table)", async () => {
      const forged = sessionOf(callers.financeA, fx.B.tenant);
      const refused = await forged.rpc("staff_contributions_summary");

      expect(refused.error?.code).toBe("42501");

      const donor = sessionOf(callers.donorA);
      const donorSummary = await donor.rpc("staff_contributions_summary");

      expect(donorSummary.error?.code).toBe("42501");

      await expect(
        listAdminContributions(
          donor,
          fx.A.tenant,
          parseAdminContributionsParams(new URLSearchParams("limit=100")),
        ),
      ).rejects.toMatchObject({ status: 403 });
    });

    it("a held gift with a covered fee, read by A's staff session through the real loader: the fee line reads Fee cover with its own fund id, the row carries no designation issue and the lines reconcile to the gift; B's staff see nothing of it", async () => {
      const session = sessionOf(callers.financeA);

      const donations = await session
        .from("donations")
        .select(
          "id, amount, currency, fund_id, missionary_id, status, intake_format",
        )
        .eq("tenant_id", fx.A.tenant)
        .eq("id", ids.heldGift);

      const staged = await session
        .from("staged_gifts")
        .select(
          "id, donation_id, fund_id, missionary_id, status, review_reason",
        )
        .eq("tenant_id", fx.A.tenant)
        .eq("donation_id", ids.heldGift);

      expect(donations.error).toBeNull();
      expect(staged.error).toBeNull();
      expect(staged.data).toHaveLength(1);
      const stagedGift = requiredFixture(requiredFixture(staged.data)[0]);

      expect(stagedGift.review_reason).toBe("held");
      expect(stagedGift.status).not.toBe("posted");

      const loaded = await loadSharedContributionRowInputs(session, {
        tenantId: fx.A.tenant,
        donations: requiredFixture(donations.data),
        stagedGifts: requiredFixture(staged.data),
      });

      const set = requiredFixture(
        loaded.designationSetByDonationId.get(ids.heldGift),
      );

      const feeLine = set.lines.find((line) => line.fundId === ids.feeFund);

      expect(set.lines).toHaveLength(2);
      expect(feeLine).toMatchObject({
        fundName: "Fee cover",
        fundType: "general",
        amountCents: 175,
        missionaryId: null,
      });
      expect(set.issues).toEqual([]);
      expect(set.reconcilesToGiftAmount).toBe(true);
      expect(set.totalAmountCents).toBe(5175);

      const listed = await list(callers.financeA);

      const row = contributionRows(listed.body.rows).find(
        (gift) => gift.id === ids.heldGift,
      );

      expect(row).toMatchObject({ amount: 5175, fundName: "2 designations" });

      const listedB = await list(callers.financeB);

      expect(listedB.status).toBe(200);
      expect(JSON.stringify(listedB.body)).not.toContain(ids.heldGift);

      const allocationsB = await sessionOf(callers.financeB)
        .from("staged_gift_allocations")
        .select("id, is_fee_cover")
        .eq("staged_gift_id", stagedGift.id);

      expect(allocationsB.error).toBeNull();
      expect(allocationsB.data).toEqual([]);
    });

    it("a worker membership in A is refused 403 on the list on its session and 42501 on the summary (D-18, AL-2671 FR-101: staff_contribution_list enforces the staff-and-capability gate directly on the session)", async () => {
      const workerSession = sessionOf(callers.workerA);

      const workerSummary = await workerSession.rpc(
        "staff_contributions_summary",
      );

      expect(workerSummary.error?.code).toBe("42501");

      await expect(
        listAdminContributions(
          workerSession,
          fx.A.tenant,
          parseAdminContributionsParams(new URLSearchParams("limit=100")),
        ),
      ).rejects.toMatchObject({ status: 403 });
    });

    it("a header naming organization B with A's assignment is refused 403 on the list, under either organization's id, as the summary is refused 42501 (D-18, AL-2671 FR-101: staff_contribution_list refuses a forged tenant header with 42501/403)", async () => {
      const forged = sessionOf(callers.financeA, fx.B.tenant);

      for (const tenant of [fx.B.tenant, fx.A.tenant]) {
        await expect(
          listAdminContributions(
            forged,
            tenant,
            parseAdminContributionsParams(new URLSearchParams("limit=100")),
          ),
        ).rejects.toMatchObject({ status: 403 });
      }

      expect(
        (await forged.rpc("staff_contributions_summary")).error?.code,
      ).toBe("42501");
    });

    it("(Q3) a search by a linked login's directory name or email finds the same donors as the service-role search did, nothing of organization B; (a) a name the display name hides and (b) a login with no live membership no longer match, and each such donor is still found by its own record", async () => {
      const search = async (term: string) =>
        donorIdsOf(
          contributionRows(
            (
              await list(
                callers.financeA,
                `limit=100&q=${encodeURIComponent(term)}`,
              )
            ).body.rows,
          ),
        );

      const byEmail = ids.shownEmail.slice(0, 12);

      const matchedDonors = await search(byEmail);
      expect(matchedDonors).toEqual(await todaySearch(fx.A.tenant, byEmail));
      await expect(search(byEmail)).resolves.toEqual([ids.shownDonor]);

      const today = await todaySearch(fx.A.tenant, "zephyrine");
      expect(today).toEqual(
        [ids.shownDonor, ids.leftDonor, ids.recordDonor].toSorted(),
      );
      await expect(search("zephyrine")).resolves.toEqual(
        today.filter((id) => id !== ids.leftDonor),
      );
      await expect(search("Record Left")).resolves.toEqual([ids.leftDonor]);

      await expect(todaySearch(fx.A.tenant, "quillon")).resolves.toEqual([
        ids.hiddenDonor,
      ]);
      await expect(search("quillon")).resolves.toEqual([]);
      await expect(search("bobby")).resolves.toEqual([ids.hiddenDonor]);
      await expect(search("Record Hidden")).resolves.toEqual([ids.hiddenDonor]);
    });

    it("donor login labels come from the member directory and every avatar is null", async () => {
      const listed = await list(callers.financeA);

      const shownRow = contributionRows(listed.body.rows).find(
        (row) => row.donorId === ids.shownDonor,
      );

      expect(shownRow?.donorName).toBe("Zephyrine Shown");
      expect(
        contributionRows(listed.body.rows).every(
          (row) => row.donorAvatar === null,
        ),
      ).toBe(true);
    });

    it("staff of A load a held gift's detail on their session with no service-role client: its holds come from the caller-checked reader, its fee-cover line reads Fee cover with zero designation issues, and the session reads the fee-cover flag", async () => {
      const held = await detail(callers.financeA, ids.heldGift);

      expect(held.status).toBe(200);
      expect(held.body.contribution?.stagedGift?.holds?.length).toBeGreaterThan(
        0,
      );
      expect(feeLineOf(held.body)).toMatchObject({ fundName: "Fee cover" });
      expect(held.body.contribution?.designations.issues).toEqual([]);
      expect(held.body.contribution?.designations.reconcilesToGiftAmount).toBe(
        true,
      );

      const flag = await db.query(
        `SELECT privilege_type FROM information_schema.column_privileges
          WHERE table_schema = 'public' AND table_name = 'staged_gift_allocations'
            AND column_name = 'is_fee_cover' AND grantee = 'authenticated'`,
      );

      expect(flag.rows).toEqual([{ privilege_type: "SELECT" }]);
    });

    it("staff of A load a posted gift's detail on their session: its posted lines, the fee-cover line Fee cover with zero designation issues", async () => {
      const posted = await detail(callers.financeA, ids.postedGift);

      expect(posted.status).toBe(200);
      expect(posted.body.contribution?.isPostedLineBasedGift).toBe(true);
      expect(feeLineOf(posted.body)).toMatchObject({ fundName: "Fee cover" });
      expect(posted.body.contribution?.designations.issues).toEqual([]);
    });

    it("staff of B get for A's held and posted gifts the exact 404 a random id gets, 404 Contribution not found. with only error and requestId in the body, and read no rows of A's holds", async () => {
      const random = await detail(callers.financeB, randomUUID());

      expect(random.status).toBe(404);
      expect(random.body.error).toBe("Contribution not found.");
      expect(Object.keys(random.body).sort()).toEqual(["error", "requestId"]);

      for (const id of [ids.heldGift, ids.postedGift]) {
        const foreign = await detail(callers.financeB, id);

        expect(foreign.status).toBe(404);
        expect(foreign.body.error).toBe("Contribution not found.");
        expect(Object.keys(foreign.body).sort()).toEqual(
          Object.keys(random.body).sort(),
        );
      }

      const holds = await sessionOf(callers.financeB).rpc(
        "staff_staged_gift_holds",
        { p_staged_gift_id: heldStaged },
      );

      expect(holds.error).toBeNull();
      expect(holds.data).toEqual([]);
    });

    it("a donor or worker membership of A is refused A's gift detail 403 and the holds reader 42501, and A's staff assignment under a header naming B is refused the holds reader 42501", async () => {
      for (const caller of [callers.donorA, callers.workerA]) {
        const refused = await detail(caller, ids.heldGift);

        expect(refused.status).toBe(403);

        const holds = await sessionOf(caller).rpc("staff_staged_gift_holds", {
          p_staged_gift_id: heldStaged,
        });

        expect(holds.error?.code).toBe("42501");
      }

      const forged = await sessionOf(callers.financeA, fx.B.tenant).rpc(
        "staff_staged_gift_holds",
        { p_staged_gift_id: heldStaged },
      );

      expect(forged.error?.code).toBe("42501");
    });

    it("A's staff whose session names organization B get A's gift detail as 404 Contribution not found. with only error and requestId, because row security resolves no organization for the mismatched header", async () => {
      const forged = await detail(callers.financeA, ids.heldGift, fx.B.tenant);

      expect(forged.status).toBe(404);
      expect(forged.body.error).toBe("Contribution not found.");
      expect(Object.keys(forged.body).sort()).toEqual(["error", "requestId"]);
    });

    describe("AL-2681: the list takes a search term and a cursor as data, never as filter text", () => {
      const tag = `p17c-${randomUUID().slice(0, 8)}`;

      const PAGING_ROWS: [
        number,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
      ][] = [
        [1000, "card", "completed", "direct", "1 day", "Xlit"],
        [2500, "ach", "completed", "campaign", "2 days", "_lit"],
        [2500, null, null, null, null, null],
        [50, "card", "failed", "api", "2 days", "%pct"],
        [75, "Credit Card", null, "campaign", null, null],
        [75, "Credit Card", "refunded", null, "1 day", "Xpct"],
      ];

      const named = {
        underscore: `${tag} a_b`,
        percent: `${tag} a%b`,
        backslash: `${tag} a\\b`,
        quote: `${tag} a"b`,
        comma: `${tag} a,b`,
        parenthesis: `${tag} a(b`,
        closing: `${tag} a)b`,
      };

      const wildcardOnly = `${tag} aXb`;
      const donorByName: Record<string, string> = {};
      const intent = tag.replaceAll("-", "");
      const giftByIntent: Record<string, string> = {};
      const pagingGifts: string[] = [];
      const spacedMethodGifts: string[] = [];

      async function listBody(caller: Caller, query: string) {
        const listed = await list(caller, query);

        const { hasMore, nextCursor, rows } = listed.body;

        return {
          status: listed.status,
          body: {
            ...listed.body,
            rows: contributionRows(rows),
            hasMore:
              hasMore === undefined || hasMore === null
                ? hasMore
                : readBoolean(hasMore),
            nextCursor:
              nextCursor === undefined || nextCursor === null
                ? nextCursor
                : readText(nextCursor),
          },
        };
      }

      const listOfB = async () =>
        (await listBody(callers.financeB, "limit=100")).body.rows.map((row) =>
          readRowId(row),
        );

      beforeAll(async () => {
        await commit(async () => {
          for (const name of [...Object.values(named), wildcardOnly]) {
            donorByName[name] = await linkedDonor(
              fx.A,
              { name, email: "" },
              null,
            );
          }

          for (const [amount, method, status, source, age, pi] of PAGING_ROWS) {
            const gift = readRowId(
              (
                await db.query(
                  `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, payment_method, source, created_at, stripe_payment_intent_id, gift_date)
                 VALUES ($1, $2, $3, 'usd', $4, $5, $6, now() - $7::interval, $8, now() - interval '3 days')
                 RETURNING id`,
                  [
                    fx.A.tenant,
                    fx.A.fund,
                    amount,
                    status,
                    method,
                    source,
                    age,
                    pi === null ? null : `pi_${intent}${pi}`,
                  ],
                )
              ).rows[0],
            );

            pagingGifts.push(gift);

            if (pi !== null) {
              giftByIntent[pi] = gift;
            }

            if (method === "Credit Card") {
              spacedMethodGifts.push(gift);
            }
          }
        });
      }, 120_000);

      it.each([
        ["_", "_lit", "Xlit"],
        ["%", "%pct", "Xpct"],
      ])(
        "an administrator's search for a payment intent holding a literal %s returns exactly that gift, never the gift that matches only if it were a wildcard, and finance, without contributions.use_provider_actions, finds no gift by it; B's list is unchanged",
        async (_character, literal, wildcardOnlyIntent) => {
          const before = await listOfB();

          const query = `limit=100&q=${encodeURIComponent(`pi_${intent}${literal}`)}`;
          const found = await listBody(callers.adminA, query);
          const withoutTheCapability = await listBody(callers.financeA, query);

          expect(withoutTheCapability.status).toBe(200);
          expect(withoutTheCapability.body.rows).toEqual([]);
          expect(found.status).toBe(200);
          expect(found.body.rows.map((row) => readRowId(row))).toEqual([
            giftByIntent[literal],
          ]);
          expect(
            found.body.rows.map((row) => readRowId(row)),
            "the wildcard-only gift is not found",
          ).not.toContain(giftByIntent[wildcardOnlyIntent]);
          await expect(listOfB()).resolves.toEqual(before);
        },
      );

      it.each(Object.entries(named))(
        "a search for the donor whose name holds a literal %s returns exactly that donor's gift with 200, and never the donor that would match only if _ or % were a wildcard; B's list is unchanged",
        async (_key, name) => {
          const before = await listOfB();

          const found = await listBody(
            callers.financeA,
            `limit=100&q=${encodeURIComponent(name)}`,
          );

          expect(found.status).toBe(200);
          expect(donorIdsOf(found.body.rows)).toEqual([donorByName[name]]);
          await expect(listOfB()).resolves.toEqual(before);
        },
      );

      it("PostgREST reads * in a search as %: the running version gives no escape for a literal *, so a term with * also finds the names it stands in for; B's list is unchanged", async () => {
        const before = await listOfB();

        const found = await listBody(
          callers.financeA,
          `limit=100&q=${encodeURIComponent(`${tag} a*b`)}`,
        );

        expect(found.status).toBe(200);
        expect(donorIdsOf(found.body.rows)).toEqual(
          [...Object.values(named), wildcardOnly]
            .map((name) => requiredFixture(donorByName[name]))
            .toSorted(compareText),
        );
        await expect(listOfB()).resolves.toEqual(before);
      });

      it("a search for a lone double quote answers 200 (it was a 5xx); B's list is unchanged", async () => {
        const before = await listOfB();

        const found = await listBody(
          callers.financeA,
          `limit=100&q=${encodeURIComponent('"')}`,
        );

        expect(found.status).toBe(200);
        expect(donorIdsOf(found.body.rows)).toEqual([donorByName[named.quote]]);
        await expect(listOfB()).resolves.toEqual(before);
      });

      async function pageThrough(sort: string) {
        const whole = await listBody(callers.financeA, `limit=100&${sort}`);

        expect(whole.status).toBe(200);
        expect(whole.body.hasMore).toBe(false);

        const visited: string[] = [];
        let after: string | null | undefined = null;

        for (let page = 0; page < 100; page += 1) {
          const query: string = after
            ? `limit=3&${sort}&after=${encodeURIComponent(after)}`
            : `limit=3&${sort}`;

          const next = await listBody(callers.financeA, query);

          expect(next.status, `page ${page} of ${sort}`).toBe(200);
          visited.push(...next.body.rows.map((row) => readRowId(row)));

          if (!next.body.hasMore) {
            break;
          }

          after = next.body.nextCursor;
        }

        return { visited, whole: whole.body.rows.map((row) => readRowId(row)) };
      }

      it.each(
        [
          "giftDate",
          "createdAt",
          "amount",
          "status",
          "paymentMethod",
          "source",
        ].flatMap((field) => [
          `sort=${field}&dir=asc`,
          `sort=${field}&dir=desc`,
        ]),
      )(
        "paging all of A's list with limit=3 in %s (rows with no value, distinct values and ties in created_at, status, payment_method and source) visits every row exactly once, in the order of one large page; B's list is unchanged",
        async (sort) => {
          const before = await listOfB();
          const { visited, whole } = await pageThrough(sort);

          expect(whole.length).toBeGreaterThan(6);
          expect(visited).toEqual(whole);
          expect(new Set(visited).size).toBe(visited.length);
          expect(pagingGifts).toHaveLength(PAGING_ROWS.length);

          for (const gift of pagingGifts) {
            expect(
              visited.filter((id) => id === gift),
              `paging row ${gift} visited exactly once in ${sort}`,
            ).toEqual([gift]);
          }

          await expect(listOfB()).resolves.toEqual(before);
        },
      );

      it.each(["asc", "desc"])(
        "paging by payment method %s passes the stored values that hold a space (Credit Card) exactly once each",
        async (direction) => {
          const { visited, whole } = await pageThrough(
            `sort=paymentMethod&dir=${direction}`,
          );

          expect(visited).toEqual(whole);

          for (const gift of spacedMethodGifts) {
            expect(visited.filter((id) => id === gift)).toEqual([gift]);
          }
        },
      );

      it('a forged status cursor whose value is "),or(tenant_id.neq.… answers 200 as one quoted value, and returns only rows of A and none of B', async () => {
        const rowsOfB = await listOfB();
        const { whole } = await pageThrough("sort=status&dir=asc");

        const after = Buffer.from(
          JSON.stringify({
            id: randomUUID(),
            field: "status",
            direction: "asc",
            value: `"),or(tenant_id.neq.${randomUUID()}`,
          }),
        ).toString("base64url");

        const forged = await listBody(
          callers.financeA,
          `limit=100&sort=status&dir=asc&after=${after}`,
        );

        expect(forged.status).toBe(200);

        const returned = forged.body.rows.map((row) => readRowId(row));

        expect(returned.length).toBeGreaterThan(0);
        expect(
          returned.filter((id) => rowsOfB.includes(id)),
          "no row of organization B",
        ).toEqual([]);
        expect(
          returned.filter((id) => !whole.includes(id)),
          "every row is one of A's own",
        ).toEqual([]);
        await expect(listOfB()).resolves.toEqual(rowsOfB);
      });

      it.each([
        [
          "an id carrying ),or(tenant_id.neq.…)",
          {
            id: `${randomUUID()}),or(tenant_id.neq.${randomUUID()})`,
            field: "giftDate",
            direction: "desc",
            value: "2026-10-02",
          },
        ],
        [
          "a value carrying a comma and a parenthesis",
          {
            id: randomUUID(),
            field: "giftDate",
            direction: "desc",
            value: "2026-10-02),or(id.neq.x,",
          },
        ],
      ])(
        "a forged after with %s answers 400 INVALID_CURSOR; B's list is unchanged",
        async (_title, cursor) => {
          const before = await listOfB();

          const after = Buffer.from(JSON.stringify(cursor)).toString(
            "base64url",
          );

          const refused = await list(
            callers.financeA,
            `limit=3&sort=giftDate&dir=desc&after=${after}`,
          );

          expect(refused.status).toBe(400);
          expect(refused.body).toMatchObject({ code: "INVALID_CURSOR" });
          await expect(listOfB()).resolves.toEqual(before);
        },
      );
    });

    describe("filtering by fundId, missionaryId and receiptStatus on line-based gifts and posted adjustments (AL-2681)", () => {
      let fundOld = "";
      let fundNew = "";
      let workerNew = "";
      let adjustedGift = "";
      let sentGift = "";
      let foreignSentGift = "";

      beforeAll(async () => {
        await commit(async () => {
          fundOld = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility)
               VALUES ($1, $2, 'Filter Old Fund', 'direct_link_only') RETURNING id`,
                [fx.A.tenant, fx.A.entity],
              )
            ).rows[0],
          );

          const workerParty = readRowId(
            (
              await db.query(
                `INSERT INTO public.parties (tenant_id, display_name, public_alias, security_level, security_level_source)
               VALUES ($1, 'Filter Worker', 'Filter Worker', 'standard', 'manual') RETURNING id`,
                [fx.A.tenant],
              )
            ).rows[0],
          );

          workerNew = readRowId(
            (
              await db.query(
                `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
               VALUES ($1, $2, $3) RETURNING id`,
                [fx.A.tenant, fx.A.entity, workerParty],
              )
            ).rows[0],
          );

          fundNew = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
               VALUES ($1, $2, 'Filter Worker Fund', $3, 'direct_link_only') RETURNING id`,
                [fx.A.tenant, fx.A.entity, workerNew],
              )
            ).rows[0],
          );

          const sentIntake = await giftIntake(db, fx.A, {
            lines: [{ fund: fundOld, amount: 2350 }],
          });

          await pay(db, sentIntake);
          sentGift = sentIntake.donationId;

          await db.query(
            "UPDATE public.staged_gifts SET receipt_status = 'sent' WHERE tenant_id = $1 AND donation_id = $2",
            [fx.A.tenant, sentGift],
          );

          const adjGift = randomUUID();
          await db.query(
            `INSERT INTO public.donations (id, tenant_id, fund_id, amount, currency, status, gift_date)
             VALUES ($1, $2, $3, 3450, 'usd', 'completed', current_date)`,
            [adjGift, fx.A.tenant, fundOld],
          );
          await db.query(
            `INSERT INTO public.contribution_adjustments (
               tenant_id, donation_id, adjustment_type, status, effective_values,
               reason, source_surface
             )
             VALUES ($1, $2, 'fund_reclassification', 'applied', $3::jsonb,
                     'Reclassified for filter proof', 'contribution_hub')`,
            [fx.A.tenant, adjGift, JSON.stringify({ fundId: fundNew })],
          );
          await db.query(
            `INSERT INTO public.staged_gifts (
               tenant_id, donation_id, intake_format, amount, currency,
               status, donor_match_status, allocation_status, receipt_status
             )
             VALUES ($1, $2, 'legacy_header', 3450, 'usd', 'posted', 'matched', 'single_allocation', 'failed')`,
            [fx.A.tenant, adjGift],
          );
          adjustedGift = adjGift;

          const foreignIntake = await giftIntake(db, fx.B, {
            lines: [{ fund: fx.B.fund, amount: 4150 }],
          });

          await pay(db, foreignIntake);
          foreignSentGift = foreignIntake.donationId;
          await db.query(
            "UPDATE public.staged_gifts SET receipt_status = 'sent' WHERE tenant_id = $1 AND donation_id = $2",
            [fx.B.tenant, foreignSentGift],
          );
        });
      });

      it("returns line-based gifts and posted fund_correction targets over real PostgREST without leaking organization B", async () => {
        const oldFundRes = await list(
          callers.financeA,
          `limit=100&fundId=${fundOld}`,
        );

        expect(oldFundRes.status).toBe(200);
        expect(
          contributionRows(oldFundRes.body.rows).map((row) => readRowId(row)),
        ).toEqual([sentGift]);

        const newFundRes = await list(
          callers.financeA,
          `limit=100&fundId=${fundNew}`,
        );

        expect(newFundRes.status).toBe(200);
        expect(
          contributionRows(newFundRes.body.rows).map((row) => readRowId(row)),
        ).toEqual([adjustedGift]);

        const workerRes = await list(
          callers.financeA,
          `limit=100&missionaryId=${workerNew}`,
        );

        expect(workerRes.status).toBe(200);
        expect(
          contributionRows(workerRes.body.rows).map((row) => readRowId(row)),
        ).toEqual([adjustedGift]);

        const sentRes = await list(
          callers.financeA,
          "limit=100&receiptStatus=sent",
        );

        expect(sentRes.status).toBe(200);
        expect(
          contributionRows(sentRes.body.rows).map((row) => readRowId(row)),
        ).toContain(sentGift);
        expect(
          contributionRows(sentRes.body.rows).map((row) => readRowId(row)),
        ).not.toContain(foreignSentGift);

        const failedRes = await list(
          callers.financeA,
          "limit=100&receiptStatus=failed",
        );

        expect(failedRes.status).toBe(200);
        expect(
          contributionRows(failedRes.body.rows).map((row) => readRowId(row)),
        ).toContain(adjustedGift);

        const foreignRes = await list(
          callers.financeA,
          `limit=100&fundId=${fx.B.fund}`,
        );

        expect(foreignRes.status).toBe(200);
        expect(foreignRes.body.rows).toEqual([]);
      });
    });
  },
);
