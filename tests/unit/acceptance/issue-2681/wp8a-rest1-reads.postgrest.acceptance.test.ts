import { withRequestStore } from "../../../../packages/api/tests/unit/next-request-store";
import { randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import {
  GUARD_TEST_REVOKES,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  pay,
  paymentIntent,
  recordReference,
  removeTwoTenants,
  role,
  seedTwoTenants,
  storeEvent,
  work,
  worker,
} from "./wp8a-rest1-harness";
import type { Fixture } from "./wp8a-rest1-harness";
import { loadContributionDetailFromSupabase } from "../../../../packages/api/src/admin/contribution-operations/operations";
import { reviewPOST } from "../../../../packages/api/src/admin/contributions/posting-commands";
import { parseAdminContributionsParams } from "../../../../packages/api/src/admin/contributions/query";
import {
  listAdminContributions,
  summarizeAdminContributions,
} from "../../../../packages/api/src/admin/contributions/service";
import { GET as getPortal } from "../../../../packages/api/src/donor-portal";
import { readMissionaryGiftHistory } from "../../../../packages/api/src/missionaries/metrics";
import { loadLineBasedGiftLines } from "../../../../packages/api/src/shared/line-based-gifts";
import { membershipsForRole } from "../../../fixtures/auth-memberships";

import { withGiftReadSession } from "./gift-read-session";
import type { AuthContext } from "../../../../packages/auth/context";
import {
  readRow,
  readRows,
  readText,
  readRowId,
  readStagedGift,
} from "./postgres-result";
import type { Database, Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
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

type Login = { id: string; email: string; token: string; cookie: string };

describe.skipIf(!ready)(
  "AL-2681 WP8a part 2 rest, PR 1: what a person reads of a line-based gift, through the routes, readers and Data API they use, beside a legacy gift whose reading does not change (closes :1161; :1162 in part; fix round F1, F2, F5, F7, F12; real stack and PostgREST; the fixture commits and is removed in afterAll)",
  () => {
    const db = new Client({ connectionString: database });

    const admin = () =>
      createClient<Database>(must(url), must(service), {
        auth: { persistSession: false, autoRefreshToken: false },
      });

    let fx: Fixture;
    const ids: Record<string, string> = {};
    const amounts: Record<string, number> = {};
    const logins: Record<string, Login> = {};
    const createdUsers: string[] = [];
    const assignments: Record<string, string> = {};
    const manyGifts: string[] = [];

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
        email: `rest1-reads-${label}-${randomUUID().slice(0, 8)}@example.test`,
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
      createdUsers.push(id);

      const login = await fetch(`${url}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: must(anon), "content-type": "application/json" },
        body: JSON.stringify(credentials),
      });

      if (!login.ok) {
        throw new Error(`sign-in ${label}: ${login.status}`);
      }

      const session = readRow(await login.json());
      const token = readText(session.access_token);
      const cookie = Buffer.from(JSON.stringify(session)).toString("base64url");

      return { id, email: credentials.email, token, cookie };
    }

    async function membership(
      user: string,
      roleName: string,
      staff?: string,
      tenant = fx.A.tenant,
    ) {
      return readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active)
           VALUES ($1, $2, $3, $4, true) RETURNING id`,
            [user, tenant, roleName, staff ?? null],
          )
        ).rows[0],
      );
    }

    async function linkedParty(user: string, name: string) {
      const party = readRowId(
        (
          await db.query(
            "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, $2) RETURNING id",
            [fx.A.tenant, name],
          )
        ).rows[0],
      );

      await db.query(
        "INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via) VALUES ($1, $2, $3, 'account_claim')",
        [fx.A.tenant, user, party],
      );

      return party;
    }

    async function declinedBy(actor: {
      user: string;
      email: string;
      confirmed: boolean;
    }) {
      const intake = await giftIntake(db, fx.A, { actor });
      const pi = paymentIntent();
      await recordReference(db, intake.donationId, pi);
      await work(
        db,
        (
          await storeEvent(db, fx.A, {
            type: "payment_intent.payment_failed",
            pi,
            amount: intake.amount,
          })
        ).id,
      );

      return intake;
    }

    async function relinkDonation(beeEmail: string) {
      const moved = await db.query(
        `UPDATE public.donations d SET donor_id = $2
             FROM public.donation_intake_contacts c
            WHERE d.id = $1 AND c.donation_id = d.id AND c.tenant_id = d.tenant_id
            RETURNING d.donor_id, c.actor_user_id, c.actor_email, c.actor_email_confirmed`,
        [ids.relinked, ids.donor],
      );

      expect(moved.rows).toEqual([
        {
          donor_id: ids.donor,
          actor_user_id: ids.bee,
          actor_email: beeEmail,
          actor_email_confirmed: true,
        },
      ]);
    }

    beforeAll(async () => {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", must(anon));
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", undefined);
      await db.connect();
      fx = await commit(() => seedTwoTenants(db));
      const aliceLogin = await signedIn("alice");
      const beeLogin = await signedIn("bee");
      const carolLogin = await signedIn("carol");
      const missionaryLogin = await signedIn("missionary");
      const stafferLogin = await signedIn("staffer");
      const financeLogin = await signedIn("finance");
      const financeBLogin = await signedIn("finance-b");
      logins.alice = aliceLogin;
      logins.bee = beeLogin;
      logins.carol = carolLogin;
      logins.missionary = missionaryLogin;
      logins.staffer = stafferLogin;
      logins.finance = financeLogin;
      logins.financeB = financeBLogin;
      await commit(async () => {
        ids.login = aliceLogin.id;
        ids.aliceEmail = `rest1-reads-donor-${randomUUID().slice(0, 8)}@example.test`;
        ids.party = await linkedParty(ids.login, "Pat Linked");
        assignments.alice = await membership(ids.login, "donor");
        ids.donor = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name, email) VALUES ($1, $2, 'Pat Linked', $3) RETURNING id",
              [fx.A.tenant, ids.party, ids.aliceEmail],
            )
          ).rows[0],
        );
        ids.legacy = readRowId(
          (
            await db.query(
              "INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status, gift_date) VALUES ($1, $2, $3, 2500, 'usd', 'completed', now()) RETURNING id",
              [fx.A.tenant, ids.donor, fx.A.fund],
            )
          ).rows[0],
        );
        ids.worker = await worker(db, fx.A, "standard");

        const actor = {
          user: ids.login,
          email: aliceLogin.email,
          confirmed: true,
        };

        const paid = await giftIntake(db, fx.A, {
          actor,
          anonymous: true,
          lines: [{ missionary: ids.worker, amount: 10_000 }],
        });

        ids.paid = paid.donationId;
        await pay(db, paid);
        ids.declined = (await declinedBy(actor)).donationId;
        const retried = await giftIntake(db, fx.A, { actor });
        ids.retried = retried.donationId;
        const retriedPi = paymentIntent();
        await recordReference(db, retried.donationId, retriedPi);
        await work(
          db,
          (
            await storeEvent(db, fx.A, {
              type: "payment_intent.payment_failed",
              pi: retriedPi,
              amount: retried.amount,
            })
          ).id,
        );
        await work(
          db,
          (
            await storeEvent(db, fx.A, {
              pi: retriedPi,
              amount: retried.amount,
            })
          ).id,
        );
        const pending = await giftIntake(db, fx.A, { actor });
        ids.pending = pending.donationId;
        const abandoned = await giftIntake(db, fx.A, { actor });
        ids.abandoned = abandoned.donationId;
        await role(db, null);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query(
          "UPDATE public.donations SET created_at = now() - interval '8 days' WHERE id = $1",
          [ids.abandoned],
        );
        await db.query("SET LOCAL session_replication_role = origin");
        await db.query("SET LOCAL ROLE service_role");
        await db.query("SELECT public.abandon_unpaid_intake($1)", [
          ids.abandoned,
        ]);
        await role(db, null);
        const restricted = await worker(db, fx.A, "restricted");

        const held = await giftIntake(db, fx.A, {
          lines: [{ missionary: restricted, amount: 4000 }],
        });

        ids.held = held.donationId;
        await pay(db, held);
        ids.otherDonor = await existingDonor(db, fx.B, {
          name: "Other Org",
          email: null,
        });

        const attributed = await giftIntake(db, fx.A, {
          contact: { email: ids.aliceEmail, first: "Pat", last: "Linked" },
        });

        ids.attributed = attributed.donationId;
        await pay(db, attributed);

        ids.bee = beeLogin.id;
        const beeEmail = beeLogin.email;
        const beeParty = await linkedParty(ids.bee, "Bee Giver");
        assignments.bee = await membership(ids.bee, "donor");
        ids.beeDonor = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Bee Giver') RETURNING id",
              [fx.A.tenant, beeParty],
            )
          ).rows[0],
        );
        const beeActor = { user: ids.bee, email: beeEmail, confirmed: true };
        const relinked = await giftIntake(db, fx.A, { actor: beeActor });
        ids.relinked = relinked.donationId;
        await pay(db, relinked);
        await role(db, null);

        await relinkDonation(beeEmail);

        ids.beeDeclined = (await declinedBy(beeActor)).donationId;
        const processing = await giftIntake(db, fx.A, { actor: beeActor });
        ids.beeProcessing = processing.donationId;
        const processingPi = paymentIntent();
        await recordReference(db, processing.donationId, processingPi);
        await work(
          db,
          (
            await storeEvent(db, fx.A, {
              type: "payment_intent.processing",
              pi: processingPi,
              amount: processing.amount,
            })
          ).id,
        );

        const missionaryParty = await linkedParty(
          missionaryLogin.id,
          "Missionary Login",
        );

        ids.missionaryRow = readRowId(
          (
            await db.query(
              "INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id, profile_id) VALUES ($1, $2, $3, $4) RETURNING id",
              [fx.A.tenant, fx.A.entity, missionaryParty, missionaryLogin.id],
            )
          ).rows[0],
        );
        assignments.missionary = await membership(
          missionaryLogin.id,
          "missionary",
        );
        ids.received = readRowId(
          (
            await db.query(
              "INSERT INTO public.donations (tenant_id, donor_id, missionary_id, amount, currency, status, gift_date) VALUES ($1, $2, $3, 1500, 'usd', 'completed', now()) RETURNING id",
              [fx.A.tenant, ids.donor, ids.missionaryRow],
            )
          ).rows[0],
        );
        assignments.staffer = await membership(
          stafferLogin.id,
          "staff",
          "development",
        );
        assignments.finance = await membership(
          financeLogin.id,
          "staff",
          "finance",
        );
        assignments.financeB = await membership(
          financeBLogin.id,
          "staff",
          "finance",
          fx.B.tenant,
        );

        ids.carol = carolLogin.id;
        const carolParty = await linkedParty(ids.carol, "Carol Many");
        assignments.carol = await membership(ids.carol, "donor");
        ids.carolDonor = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'Carol Many') RETURNING id",
              [fx.A.tenant, carolParty],
            )
          ).rows[0],
        );
        await db.query(
          `INSERT INTO public.donations (tenant_id, donor_id, fund_id, amount, currency, status, gift_date, created_at)
           SELECT $1, $2, $3, 1000, 'usd', 'completed',
                  timestamptz '2020-06-01' - make_interval(days => g),
                  timestamptz '2020-06-01' - make_interval(days => g)
             FROM generate_series(1, 251) AS g`,
          [fx.A.tenant, ids.carolDonor, fx.A.fund],
        );
        const carolEmail = carolLogin.email;

        const carolLine = await giftIntake(db, fx.A, {
          actor: { user: ids.carol, email: carolEmail, confirmed: true },
        });

        await pay(db, carolLine);
        ids.carolLine = carolLine.donationId;
        amounts.carolLine = carolLine.amount;

        ids.feeFund = await feeFund(db, fx.A);

        const feeCovered = await giftIntake(db, fx.A, {
          lines: [
            { amount: 10_000 },
            { fund: ids.feeFund, fee: true, amount: 300 },
          ],
        });

        await pay(db, feeCovered);
        ids.feeCovered = feeCovered.donationId;
        ids.feeGift = readStagedGift(
          await giftOf(db, feeCovered.donationId),
        ).id;
      });
      await commit(async () => {
        for (let n = 0; n < 250; n += 1) {
          manyGifts.push(
            (
              await giftIntake(db, fx.B, {
                contact: null,
                lines: Array.from({ length: 5 }, () => ({ amount: 100 })),
              })
            ).donationId,
          );
        }
      });
    }, 300_000);

    afterAll(async () => {
      try {
        if (fx !== undefined) {
          await removeTwoTenants(db, fx);
        }

        const users = [ids.bee, ids.carol, ...createdUsers].filter(Boolean);

        if (users.length) {
          await db.query("DELETE FROM auth.users WHERE id = ANY($1::uuid[])", [
            users,
          ]);
        }
      } finally {
        await db.end();
      }
    });

    const loginKeyFor = (user: string) => {
      if (user === ids.bee) {
        return "bee";
      }

      return user === ids.carol ? "carol" : "alice";
    };

    const authFor = (tenant: string, user = must(ids.login)): AuthContext => {
      const who = loginKeyFor(user);

      return {
        userId: user,
        email: null,
        tenantId: tenant,
        role: "donor",
        memberships: membershipsForRole("donor", tenant),
        profileId: user,
        isAuthenticated: true,
        assignment: {
          assignmentId: must(assignments[who]),
          userId: user,
          tenantId: tenant,
          revision: "1",
          membershipRole: "donor",
          staffRole: null,
          isTenantAdmin: false,
        },
      };
    };

    const financeFor = (tenant: string): AuthContext =>
      ({
        userId: must(logins.finance).id,
        email: null,
        tenantId: tenant,
        role: "staff",
        profileId: must(logins.finance).id,
        isAuthenticated: true,
        memberships: [
          {
            tenantId: tenant,
            role: "staff",
            staffRole: "finance",
            isActive: true,
            isTenantAdmin: false,
          },
        ],
        assignment: {
          assignmentId: must(assignments.finance),
          userId: must(logins.finance).id,
          tenantId: tenant,
          revision: "1",
          membershipRole: "staff",
          staffRole: "finance",
          isTenantAdmin: false,
        },
      }) satisfies AuthContext;

    async function portal(tenant: string, user = must(ids.login)) {
      const who = loginKeyFor(user);
      const token = must(logins[who]).token;

      const response = await withGiftReadSession(
        authFor(tenant, user),
        token,
        () =>
          getPortal(
            new NextRequest("http://localhost/api/donor/portal", {
              headers: {
                "x-asym-tenant": tenant,
                authorization: `Bearer ${token}`,
                "x-asym-role-class": "donor",
              },
            }),
          ),
      );

      return {
        status: response.status,
        body: readRow(await response.json()),
      };
    }

    const donationsOf = (body: ReturnType<typeof readRow>) => {
      const { donations } = readRow(body.portal);

      if (!Array.isArray(donations)) {
        throw new TypeError("Expected portal donations");
      }

      return readRows(donations);
    };

    const giftIdsOf = (body: ReturnType<typeof readRow>) =>
      donationsOf(body).map(readRowId).sort();

    const compareIds = (left: string | undefined, right: string | undefined) =>
      Number(String(left) > String(right)) -
      Number(String(left) < String(right));

    const asUser = (who: string, tenant = fx.A.tenant) =>
      createClient<Database>(must(url), must(anon), {
        auth: { persistSession: false, autoRefreshToken: false },
        global: {
          headers: {
            Authorization: `Bearer ${must(logins[who]).token}`,
            "x-asym-tenant": tenant,
            "x-asym-assignment": must(assignments[who]),
          },
        },
      });

    it("the donor portal (GET /api/donor/portal): a paid line-based gift awaiting review reads Received and is designated from its line by the worker's public name; a declined one reads Failed; a retry on another card is one gift; unpaid and abandoned intakes are absent; the legacy gift reads as before; the anonymous choice does not hide the giver from themself", async () => {
      const { status, body } = await portal(fx.A.tenant);
      expect(status).toBe(200);

      const gifts = donationsOf(body);
      const byId = Object.fromEntries(gifts.map((g) => [readRowId(g), g]));
      expect(Object.keys(byId).sort()).toEqual(
        [
          ids.declined,
          ids.legacy,
          ids.paid,
          ids.retried,
          ids.attributed,
          ids.relinked,
          ids.received,
        ].sort(compareIds),
      );
      expect(byId[must(ids.paid)]).toMatchObject({
        status: "Received",
        designation: { type: "missionary", name: "Field partner" },
      });
      expect(must(byId[must(ids.declined)]).status).toBe("Failed");
      expect(must(byId[must(ids.retried)]).status).toBe("Received");
      expect(byId[must(ids.legacy)]).toMatchObject({
        status: "Paid",
        designation: { type: "fund" },
      });
    });

    it("F2: a signed-in person sees their own donor's gifts and, of the gifts they made, only those with no donor yet: Alice sees the guest gift attributed by her email and Bee's gift moved to her by finance, while Bee sees only their declined and processing gifts", async () => {
      const alice = await portal(fx.A.tenant, ids.login);
      const bee = await portal(fx.A.tenant, ids.bee);
      expect([alice.status, bee.status]).toEqual([200, 200]);
      expect(giftIdsOf(alice.body)).toEqual(
        expect.arrayContaining([ids.attributed, ids.relinked]),
      );
      expect(giftIdsOf(alice.body)).not.toEqual(
        expect.arrayContaining([ids.beeDeclined]),
      );
      expect(giftIdsOf(alice.body)).not.toEqual(
        expect.arrayContaining([ids.beeProcessing]),
      );
      expect(giftIdsOf(bee.body)).toEqual(
        [ids.beeDeclined, ids.beeProcessing].sort(compareIds),
      );
    });

    it("organization B's portal for the same login shows none of A's gifts", async () => {
      const { status } = await portal(fx.B.tenant);
      expect(status).toBe(404);
    });

    it("F1: through the Data API no signed-in person reads which login made a gift or with which address: a staff member reads the row, the attributed donor and the receiving missionary read it through donor_own_donations and missionary_own_legacy_gifts and get no row from donations (AL-2671), asking for those columns is refused to each of them, and neither select=* nor either reader carries them", async () => {
      const contactColumns = [
        "actor_user_id",
        "actor_email",
        "actor_email_confirmed",
      ];

      for (const [who, rowId, direct] of [
        ["alice", ids.relinked, []],
        ["missionary", ids.received, []],
        ["staffer", ids.relinked, [{ id: ids.relinked }]],
      ] as const) {
        const client = asUser(who);

        const readable = await client
          .from("donations")
          .select("id")
          .eq("id", must(rowId));

        expect([who, readable.error, readable.data]).toEqual([
          who,
          null,
          direct,
        ]);

        const asked = await client
          .from("donations")
          .select("id, actor_user_id, actor_email, actor_email_confirmed")
          .eq("id", must(rowId));

        expect([who, asked.data, asked.error?.code]).toEqual([
          who,
          null,
          "42703",
        ]);

        const star = await client
          .from("donations")
          .select("*")
          .eq("id", must(rowId));

        expect([who, star.error, star.data?.length]).toEqual([
          who,
          null,
          direct.length,
        ]);

        for (const row of must(star.data)) {
          for (const key of contactColumns) {
            expect(row).not.toHaveProperty(key);
          }
        }

        const contacts = await client
          .from("donation_intake_contacts")
          .select("donation_id")
          .limit(1);

        expect([who, contacts.data, contacts.error?.code]).toEqual([
          who,
          null,
          "42501",
        ]);
      }

      for (const [who, reader, rowId] of [
        ["alice", "donor_own_donations", ids.relinked],
        ["missionary", "missionary_own_legacy_gifts", ids.received],
      ] as const) {
        const own = await asUser(who).rpc(reader);
        expect([who, own.error]).toEqual([who, null]);
        assert(Array.isArray(own.data));
        const gifts = readRows(own.data);
        expect(gifts.map(readRowId), reader).toContain(rowId);

        for (const gift of gifts) {
          for (const key of contactColumns) {
            expect(gift, reader).not.toHaveProperty(key);
          }
        }
      }
    });

    it("Mission Control's contribution detail shows a held gift's holds and names the anonymous giver to finance; an abandoned or unpaid intake is not found; organization B gets not found on A's line-based gift", async () => {
      const client = admin();

      const held = await loadContributionDetailFromSupabase({
        supabaseAdmin: client,
        tenantId: fx.A.tenant,
        contributionId: must(ids.held),
      });

      expect(must(held.stagedGift).holds).toEqual([
        expect.objectContaining({
          reason: "restricted_worker",
          resolvedAt: null,
        }),
      ]);

      const paid = await loadContributionDetailFromSupabase({
        supabaseAdmin: client,
        tenantId: fx.A.tenant,
        contributionId: must(ids.paid),
      });

      expect(JSON.stringify(paid)).toContain("Pat Linked");

      for (const [tenant, id] of [
        [fx.A.tenant, ids.abandoned],
        [fx.A.tenant, ids.pending],
        [fx.B.tenant, ids.paid],
      ] as const) {
        await expect(
          loadContributionDetailFromSupabase({
            supabaseAdmin: client,
            tenantId: tenant,
            contributionId: must(id),
          }),
        ).rejects.toMatchObject({ status: 404 });
      }
    });

    it("Mission Control's contribution list, read on finance's own session (AL-2681 P1-7), reads paid and declined line-based gifts and the legacy one, never an unpaid or abandoned intake, and organization B's own finance staff, on their own session, list none of them (a refusal fails the test)", async () => {
      const listed = await listAdminContributions(
        asUser("finance"),
        fx.A.tenant,
        parseAdminContributionsParams(new URLSearchParams("limit=100")),
      );

      const listedIds = listed.rows.map((c) => c.id);

      for (const id of [
        ids.paid,
        ids.declined,
        ids.retried,
        ids.held,
        ids.legacy,
      ]) {
        expect(listedIds).toContain(id);
      }

      for (const id of [ids.pending, ids.abandoned]) {
        expect(listedIds).not.toContain(id);
      }

      const other = await listAdminContributions(
        asUser("financeB", fx.B.tenant),
        fx.B.tenant,
        parseAdminContributionsParams(new URLSearchParams("limit=100")),
      );

      const otherIds = other.rows.map((c) => c.id);

      expect(otherIds.filter((id) => listedIds.includes(id))).toEqual([]);

      for (const id of [
        ids.paid,
        ids.declined,
        ids.retried,
        ids.held,
        ids.legacy,
        ids.attributed,
      ]) {
        expect(otherIds).not.toContain(id);
      }
    });

    it("F5 (restated under AL-2681 Q2, read on finance's own session): Mission Control's summary counts no unpaid or abandoned line-based intake; the pending figures are the processing gift plus each settled line-based gift that is not yet posted", async () => {
      const summary = await summarizeAdminContributions(asUser("finance"));

      await role(db, null);

      const awaitingIds = (
        await db.query(
          `SELECT d.id
             FROM public.donations AS d
             JOIN public.staged_gifts AS sg
               ON sg.tenant_id = d.tenant_id AND sg.donation_id = d.id
            WHERE d.tenant_id = $1
              AND d.intake_format = 'line_based'
              AND NOT EXISTS (
                SELECT 1 FROM public.posted_gifts AS p
                 WHERE p.tenant_id = d.tenant_id AND p.donation_id = d.id
              )`,
          [fx.A.tenant],
        )
      ).rows.map((row: { id: string }) => row.id);

      expect(
        awaitingIds.toSorted(),
        "the seven paid line-based gifts of organization A are staged and none is posted",
      ).toEqual(
        [
          ids.paid,
          ids.retried,
          ids.held,
          ids.attributed,
          ids.relinked,
          ids.carolLine,
          ids.feeCovered,
        ].toSorted(compareIds),
      );

      expect(
        summary,
        "pending is the processing gift (10,300) and the seven awaiting posting: 10,000 + 4,000 + five of 10,300",
      ).toMatchObject({ pendingCount: 8, pendingAmount: 75_800 });
    });

    it("F7: finance reviews a fee-covered line-based gift through POST /api/admin/contributions/review (D-18 WP8b 2b: legacy staged-gifts PATCH retired): keeping the fee-cover line as stored is admitted, its fund named in any letter case (issue 2857 item 10); changing it or leaving it out is refused 409 with no allocation, metadata or audit event written (item 12)", async () => {
      const allocationsOf = async () =>
        (
          await db.query<
            Pick<
              Tables<"staged_gift_allocations">,
              "fund_id" | "missionary_id" | "memo" | "is_fee_cover"
            > & { amount: number }
          >(
            `SELECT fund_id, amount::int AS amount, missionary_id, memo, is_fee_cover
               FROM public.staged_gift_allocations
              WHERE staged_gift_id = $1 ORDER BY is_fee_cover, line_number`,
            [ids.feeGift],
          )
        ).rows;

      const giftState = async () =>
        must(
          (
            await db.query<{
              status: string;
              review_reason: string | null;
              updated_at_text: string;
              commands: number;
              audits: number;
            }>(
              `SELECT g.status, g.review_reason, g.updated_at::text AS updated_at_text,
                    (SELECT count(*)::int FROM public.crm_command_logs AS c
                      WHERE c.resource_id = g.id::text) AS commands,
                    (SELECT count(*)::int FROM public.audit_logs AS a
                      WHERE a.resource_id = g.id::text) AS audits
               FROM public.staged_gifts AS g WHERE g.id = $1`,
              [ids.feeGift],
            )
          ).rows[0],
        );

      const before = await allocationsOf();
      const stateBefore = await giftState();

      const review = async (allocations: unknown[]) => {
        const { token, cookie } = must(logins.finance);

        const request = new NextRequest(
          "http://localhost/api/admin/contributions/review",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              host: "localhost",
              cookie: `sb-127-auth-token=base64-${cookie}`,
              "x-asym-role-class": "staff",
              "x-asym-tenant": fx.A.tenant,
            },
            body: JSON.stringify({
              stagedGiftId: ids.feeGift,
              expectedUpdatedAt: stateBefore.updated_at_text,
              reason: "review fee-covered gift allocations",
              allocations,
            }),
          },
        );

        const response = await withGiftReadSession(
          financeFor(fx.A.tenant),
          token,
          () => withRequestStore(request, () => reviewPOST(request)),
        );

        return {
          status: response.status,
          body: readRow(await response.json()),
        };
      };

      const fixedFeeError: unknown = expect.stringContaining(
        "staged_gift_fee_line_fixed",
      );

      await expect(
        review([
          { fund_id: fx.A.fund, amount: 10_100 },
          { fund_id: ids.feeFund, amount: 200 },
        ]),
      ).resolves.toMatchObject({
        status: 409,
        body: { error: fixedFeeError },
      });

      const fixedAllocationError: unknown = expect.stringContaining(
        "staged_gift_fee_line_fixed",
      );

      await expect(
        review([{ fund_id: fx.A.fund, amount: 10_300 }]),
      ).resolves.toMatchObject({
        status: 409,
        body: { error: fixedAllocationError },
      });
      await expect(allocationsOf()).resolves.toEqual(before);
      await expect(giftState()).resolves.toEqual(stateBefore);
      expect(
        (
          await review([
            { fund_id: fx.A.fund, amount: 10_000, memo: "reviewed" },
            { fund_id: must(ids.feeFund).toUpperCase(), amount: 300 },
          ])
        ).status,
      ).toBe(200);
      await expect(allocationsOf()).resolves.toEqual([
        {
          fund_id: fx.A.fund,
          amount: 10_000,
          missionary_id: null,
          memo: "reviewed",
          is_fee_cover: false,
        },
        expect.objectContaining({
          fund_id: ids.feeFund,
          amount: 300,
          missionary_id: null,
          is_fee_cover: true,
        }),
      ]);
      await db.query(
        "DELETE FROM public.crm_command_logs WHERE tenant_id = $1 AND resource_id = $2",
        [fx.A.tenant, ids.feeGift],
      );
      await db.query(
        "DELETE FROM public.audit_logs WHERE tenant_id = $1 AND resource_id = $2",
        [fx.A.tenant, ids.feeGift],
      );
    });

    it("issue 2857 item 8: lifetime given and the gift count cover every settled legacy gift past the 250-row cap while excluding unposted line-based gifts awaiting review (D-18 WP8b 2b never line 6)", async () => {
      const { status, body } = await portal(fx.A.tenant, ids.carol);
      expect(status).toBe(200);

      const portalBody = readRow(body.portal);

      expect(portalBody.donations).toHaveLength(250);
      expect(portalBody.summary).toMatchObject({
        lifetimeGivenCents: 251 * 1000,
        giftCount: 251,
      });
    });

    it("F12: the gift-lines read returns every line past the Data API's 1,000-row cap: 250 gifts of five lines are 1,250 lines", async () => {
      const lines = await loadLineBasedGiftLines(
        admin(),
        fx.B.tenant,
        manyGifts,
      );

      expect(lines.size).toBe(250);
      expect([...lines.values()].reduce((n, l) => n + l.length, 0)).toBe(1250);
    });

    it("the missionary's gift history and support total leave a line-based gift out until it posts, so neither the anonymous nor any other line-based giver reaches the worker", async () => {
      const history = await readMissionaryGiftHistory(
        asUser("finance"),
        must(ids.worker),
        "2000-01-01T00:00:00Z",
        { tenantId: fx.A.tenant, useStaffReader: true },
      );

      expect(history.error).toBeNull();
      expect(history.data).toEqual([]);
    });
  },
);
