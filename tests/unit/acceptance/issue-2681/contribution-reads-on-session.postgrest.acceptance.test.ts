import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  GUARD_TEST_REVOKES,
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
import { loadSharedContributionRowInputs } from "../../../../packages/api/src/admin/contribution-shared/row-inputs";
import { GET as listGET } from "../../../../packages/api/src/admin/contributions";
import { parseAdminContributionsParams } from "../../../../packages/api/src/admin/contributions/query";
import { listAdminContributions } from "../../../../packages/api/src/admin/contributions/service";
import { GET as summaryGET } from "../../../../packages/api/src/admin/contributions/summary";

import type * as RequestSessionModule from "../../../../packages/api/src/shared/request-session-client";
import type { AuthContext } from "../../../../packages/auth/context";
import type * as AuthModule from "../../../../packages/auth/context";

const url = process.env.WP8A_REST_IT_URL;
const database = process.env.WP8A_REST_IT_DATABASE_URL;
const service = process.env.WP8A_REST_IT_SERVICE_KEY;
const anon = process.env.WP8A_REST_IT_ANON_KEY;
const required = process.env.GITHUB_JOB === "local-supabase";
const ready = [url, database, service, anon].every(Boolean);

const s = vi.hoisted(() => ({
  auth: null as unknown,
  session: null as unknown,
  adminClients: 0,
}));

vi.mock("@asym/auth/context", async (orig) => ({
  ...(await orig<typeof AuthModule>()),
  getAuthContext: async () => s.auth,
}));

vi.mock(
  "../../../../packages/api/src/shared/request-session-client",
  async (orig) => ({
    ...(await orig<typeof RequestSessionModule>()),
    createRequestSessionClient: async () => s.session,
  }),
);

vi.mock("@asym/database/supabase/admin", () => ({
  getAdminClient: () => {
    s.adminClients += 1;

    return { client: null, error: "the reads on the session use no admin" };
  },
}));

vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  cacheLife: vi.fn(),
  cacheTag: vi.fn(),
}));

it.runIf(required && !ready)(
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
};

describe.skipIf(!ready)(
  "AL-2681 P1-7: the staff contribution list and summary read through the caller's session under row security, two organizations, the real loaders and PostgREST (the fixture commits and is removed in afterAll); the gift detail stays on the service role (Q1, second ruling)",
  () => {
    const db = new pg.Client({ connectionString: database });

    let fx: Fixture;
    const createdUsers: string[] = [];
    const ids: Record<string, string> = {};
    const callers: Record<string, Caller> = {};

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
          apikey: service!,
          Authorization: `Bearer ${service}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...credentials, email_confirm: true }),
      });

      if (!created.ok) {
        throw new Error(`auth user ${label}: ${created.status}`);
      }

      const id = ((await created.json()) as { id: string }).id;
      createdUsers.push(id);

      const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: anon!, "content-type": "application/json" },
        body: JSON.stringify(credentials),
      });

      if (!login.ok) {
        throw new Error(`sign-in ${label}: ${login.status}`);
      }

      const token = ((await login.json()) as { access_token: string })
        .access_token;

      return { id, email: credentials.email, token };
    }

    async function membership(
      user: string,
      tenant: string,
      roleName: MembershipRole,
    ) {
      return (
        await db.query(
          `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
           VALUES ($1, $2, $3, $4, true) RETURNING id`,
          [user, tenant, roleName, roleName === "staff" ? "finance" : null],
        )
      ).rows[0].id as string;
    }

    async function linkedDonor(
      side: Side,
      record: { name: string; email: string },
      login: Login | null,
    ) {
      const party = (
        await db.query(
          "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
          [side.tenant, record.name],
        )
      ).rows[0].id as string;

      if (login) {
        await db.query(
          "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
          [side.tenant, login.id, party],
        );
      }

      const donor = (
        await db.query(
          "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, $3, $4) RETURNING id",
          [side.tenant, party, record.name, record.email],
        )
      ).rows[0].id as string;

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
      await db.connect();
      fx = await commit(() => seedTwoTenants(db));

      const financeA = await signedIn("finance-a");
      const financeB = await signedIn("finance-b");
      const donorA = await signedIn("donor-a");
      const workerA = await signedIn("worker-a");
      const shown = await signedIn("shown");
      const hidden = await signedIn("hidden");
      const left = await signedIn("left");
      const foreign = await signedIn("foreign");

      await commit(async () => {
        callers.financeA = {
          login: financeA,
          tenant: fx.A.tenant,
          assignment: await membership(financeA.id, fx.A.tenant, "staff"),
          membershipRole: "staff",
        };
        callers.financeB = {
          login: financeB,
          tenant: fx.B.tenant,
          assignment: await membership(financeB.id, fx.B.tenant, "staff"),
          membershipRole: "staff",
        };
        callers.donorA = {
          login: donorA,
          tenant: fx.A.tenant,
          assignment: await membership(donorA.id, fx.A.tenant, "donor"),
          membershipRole: "donor",
        };
        callers.workerA = {
          login: workerA,
          tenant: fx.A.tenant,
          assignment: await membership(workerA.id, fx.A.tenant, "missionary"),
          membershipRole: "missionary",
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

        ids.shownDonor = await linkedDonor(
          fx.A,
          { name: "", email: `record-shown-${randomUUID()}@example.test` },
          shown,
        );
        ids.hiddenDonor = await linkedDonor(
          fx.A,
          { name: "Record Hidden", email: "" },
          hidden,
        );
        ids.leftDonor = await linkedDonor(
          fx.A,
          { name: "Record Left", email: "" },
          left,
        );
        ids.recordDonor = await linkedDonor(
          fx.A,
          { name: "Zephyrine Record", email: "" },
          null,
        );
        ids.foreignDonor = await linkedDonor(
          fx.B,
          { name: "", email: "" },
          foreign,
        );
        ids.shownEmail = shown.email;

        const lineBased = await giftIntake(db, fx.A, {
          lines: [{ amount: 3000 }, { amount: 1200 }],
        });

        await pay(db, lineBased);
        ids.lineGift = lineBased.donationId;

        await db.query(
          `INSERT INTO public.contribution_adjustments (
             tenant_id, donation_id, adjustment_type, status, effective_values,
             reason, actor_profile_id, source_surface
           )
           VALUES ($1, $2, 'amount_correction', 'applied', '{"amountCents": 4200}'::jsonb,
                   'Bank statement differs', NULL, 'contribution_hub')`,
          [fx.A.tenant, ids.lineGift],
        );

        ids.feeFund = await feeFund(db, fx.A);

        const heldEmail = uniqueEmail("held");

        await existingDonor(db, fx.A, { name: "Ann Lee", email: heldEmail });

        const held = await giftIntake(db, fx.A, {
          contact: { email: heldEmail, first: "Bob", last: "Lee" },
          lines: [
            { amount: 5000 },
            { fund: ids.feeFund, amount: 175, fee: true },
          ],
        });

        await pay(db, held);
        ids.heldGift = held.donationId;
      });
    }, 300_000);

    afterAll(async () => {
      try {
        if (fx) {
          await removeTwoTenants(db, fx);
        }

        if (createdUsers.length) {
          await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
            createdUsers,
          ]);
        }
      } finally {
        await db.end();
      }
    });

    const sessionOf = (caller: Caller, tenant = caller.tenant) =>
      createClient(url!, anon!, {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${caller.login.token}`,
            "x-asym-tenant": tenant,
            "x-asym-assignment": caller.assignment,
          },
        },
      });

    const authOf = (caller: Caller): AuthContext =>
      ({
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
            isTenantAdmin: false,
          },
        ],
        assignment: {
          assignmentId: caller.assignment,
          userId: caller.login.id,
          tenantId: caller.tenant,
          revision: "1",
          membershipRole: caller.membershipRole,
          staffRole: caller.membershipRole === "staff" ? "finance" : null,
          isTenantAdmin: false,
        },
      }) as AuthContext;

    async function as<T>(caller: Caller, run: () => Promise<T>) {
      s.auth = authOf(caller);
      s.session = sessionOf(caller);
      s.adminClients = 0;
      const value = await run();
      expect(s.adminClients).toBe(0);

      return value;
    }

    const bearer = (caller: Caller) => ({
      authorization: `Bearer ${caller.login.token}`,
      "x-asym-tenant": caller.tenant,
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
          body: (await response.json()) as {
            rows: { id: string; donorId: string | null; donorName: string }[];
          },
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
          body: (await response.json()) as Record<string, number>,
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
        .map((row) => row.id as string)
        .toSorted();
    }

    const donorIdsOf = (rows: { donorId: string | null }[]) =>
      [...new Set(rows.map((row) => row.donorId).filter(Boolean))].toSorted();

    it("staff of organization A read A's list and summary on their session: A's rows and figures only, a corrected line-based gift at its effective amount, and never a service-role client", async () => {
      const listed = await list(callers.financeA!);

      expect(listed.status).toBe(200);

      const row = listed.body.rows.find((gift) => gift.id === ids.lineGift) as
        | { id: string; amount: number }
        | undefined;

      expect(row?.amount).toBe(4200);
      expect(donorIdsOf(listed.body.rows)).not.toContain(ids.foreignDonor);

      const figures = await summary(callers.financeA!);
      expect(figures.status).toBe(200);
      expect(figures.body.totalReceived).toBeGreaterThanOrEqual(4000);
    });

    it("a second organization's staff see nothing of A: A's ids never appear in B's list and B's summary does not move when A gains a gift", async () => {
      const listedB = await list(callers.financeB!);
      expect(listedB.status).toBe(200);

      const text = JSON.stringify(listedB.body);

      for (const id of [ids.lineGift, ids.shownDonor, ids.recordDonor]) {
        expect(text).not.toContain(id);
      }

      const before = await summary(callers.financeB!);

      await commit(async () => {
        await db.query(
          `INSERT INTO public.donations (tenant_id, fund_id, amount, currency, status, gift_date)
           VALUES ($1, $2, 77700, 'usd', 'completed', now())`,
          [fx.A.tenant, fx.A.fund],
        );
      });

      expect((await summary(callers.financeB!)).body).toEqual(before.body);
    });

    it("a header naming organization B with A's assignment is refused 42501 by the database, and a donor membership in A gets 42501 from the summary and an empty list", async () => {
      const forged = sessionOf(callers.financeA!, fx.B.tenant);
      const refused = await forged.rpc("staff_contributions_summary");

      expect(refused.error?.code).toBe("42501");

      const donor = sessionOf(callers.donorA!);
      const donorSummary = await donor.rpc("staff_contributions_summary");

      expect(donorSummary.error?.code).toBe("42501");

      const donorList = await listAdminContributions(
        donor as never,
        fx.A.tenant,
        parseAdminContributionsParams(new URLSearchParams("limit=100")),
      );

      expect(donorList.rows).toEqual([]);
    });

    it("a held gift with a covered fee, read by A's staff session through the real loader: the fee line reads Fee cover with its own fund id, the row carries no designation issue and the lines reconcile to the gift; B's staff see nothing of it", async () => {
      const session = sessionOf(callers.financeA!);

      const donations = await session
        .from("donations")
        .select(
          "id, amount, currency, fund_id, missionary_id, status, intake_format",
        )
        .eq("tenant_id", fx.A.tenant)
        .eq("id", ids.heldGift!);

      const staged = await session
        .from("staged_gifts")
        .select(
          "id, donation_id, fund_id, missionary_id, status, review_reason",
        )
        .eq("tenant_id", fx.A.tenant)
        .eq("donation_id", ids.heldGift!);

      expect(donations.error).toBeNull();
      expect(staged.error).toBeNull();
      expect(staged.data).toHaveLength(1);
      expect(staged.data![0]!.review_reason).toBe("held");
      expect(staged.data![0]!.status).not.toBe("posted");

      const loaded = await loadSharedContributionRowInputs(session as never, {
        tenantId: fx.A.tenant,
        donations: donations.data!,
        stagedGifts: staged.data!,
      });

      const set = loaded.designationSetByDonationId.get(ids.heldGift!)!;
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

      const listed = await list(callers.financeA!);

      const row = listed.body.rows.find((gift) => gift.id === ids.heldGift) as
        | { amount: number; fundName: string }
        | undefined;

      expect(row).toMatchObject({ amount: 5175, fundName: "2 designations" });

      const listedB = await list(callers.financeB!);

      expect(listedB.status).toBe(200);
      expect(JSON.stringify(listedB.body)).not.toContain(ids.heldGift);

      const allocationsB = await sessionOf(callers.financeB!)
        .from("staged_gift_allocations")
        .select("id, is_fee_cover")
        .eq("staged_gift_id", staged.data![0]!.id);

      expect(allocationsB.error).toBeNull();
      expect(allocationsB.data).toEqual([]);
    });

    it("a worker membership in A reads nothing of the list on its session and is refused the summary 42501", async () => {
      const workerSession = sessionOf(callers.workerA!);

      const workerSummary = await workerSession.rpc(
        "staff_contributions_summary",
      );

      expect(workerSummary.error?.code).toBe("42501");

      const workerList = await listAdminContributions(
        workerSession as never,
        fx.A.tenant,
        parseAdminContributionsParams(new URLSearchParams("limit=100")),
      );

      expect(workerList.rows).toEqual([]);
    });

    it("a header naming organization B with A's assignment reads nothing on the list, under either organization's id, as the summary is refused", async () => {
      const forged = sessionOf(callers.financeA!, fx.B.tenant);

      for (const tenant of [fx.B.tenant, fx.A.tenant]) {
        const forgedList = await listAdminContributions(
          forged as never,
          tenant,
          parseAdminContributionsParams(new URLSearchParams("limit=100")),
        );

        expect(forgedList.rows).toEqual([]);
      }

      expect(
        (await forged.rpc("staff_contributions_summary")).error?.code,
      ).toBe("42501");
    });

    it("(Q3) a search by a linked login's directory name or email finds the same donors as the service-role search did, nothing of organization B; (a) a name the display name hides and (b) a login with no live membership no longer match, and each such donor is still found by its own record", async () => {
      const search = async (term: string) =>
        donorIdsOf(
          (
            await list(
              callers.financeA!,
              `limit=100&q=${encodeURIComponent(term)}`,
            )
          ).body.rows,
        );

      const byEmail = ids.shownEmail!.slice(0, 12);

      await expect(search(byEmail)).resolves.toEqual(
        await todaySearch(fx.A.tenant, byEmail),
      );
      await expect(search(byEmail)).resolves.toEqual([ids.shownDonor]);

      const today = await todaySearch(fx.A.tenant, "zephyrine");
      expect(today).toEqual(
        [ids.shownDonor!, ids.leftDonor!, ids.recordDonor!].toSorted(),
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
      const listed = await list(callers.financeA!);

      const shownRow = listed.body.rows.find(
        (row) => row.donorId === ids.shownDonor,
      ) as { donorName: string; donorAvatar: string | null } | undefined;

      expect(shownRow?.donorName).toBe("Zephyrine Shown");
      expect(
        listed.body.rows.every(
          (row) => (row as { donorAvatar?: unknown }).donorAvatar === null,
        ),
      ).toBe(true);
    });
  },
);
