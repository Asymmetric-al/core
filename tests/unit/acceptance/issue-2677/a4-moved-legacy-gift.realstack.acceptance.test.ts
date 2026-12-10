import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { mapContributionAdjustmentRow } from "../../../../packages/api/src/admin/contribution-shared/effective-values";
import { toWorkerLegacyGift } from "../../../../packages/api/src/shared/effective-legacy-gifts";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };
type Outcome<T> =
  { ok: true; rows: T[] } | { ok: false; code?: string; message: string };

type GiftRow = {
  id: string;
  tenant_id: string;
  donor_id: string | null;
  amount: string;
  refund_amount: string;
  fund_id: string | null;
  missionary_id: string | null;
  currency: string;
  status: string;
  donation_type: string | null;
  is_recurring: boolean | null;
  gift_date: string;
  created_at: string;
};

type AdjustmentRow = {
  id: string;
  donation_id: string;
  status: string;
  effective_values: Record<string, unknown>;
  created_at: string;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (audit C1 N7): a legacy gift moved to another worker shows on the new worker and not on the old one (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let seq = 0;
    const id = {
      tenantA: randomUUID(),
      tenantB: randomUUID(),
      entityA: randomUUID(),
      entityB: randomUUID(),
      userA: randomUUID(),
      userB: randomUUID(),
      userDonor: randomUUID(),
      memA: randomUUID(),
      memB: randomUUID(),
      memDonor: randomUUID(),
      partyA: randomUUID(),
      partyB: randomUUID(),
      partyDonor: randomUUID(),
      partyDonorB: randomUUID(),
      workerA: randomUUID(),
      workerB: randomUUID(),
      donor: randomUUID(),
      donorTenantB: randomUUID(),
      fundA: randomUUID(),
      fundB: randomUUID(),
      fundTenantB: randomUUID(),
      moved: randomUUID(),
      movedPending: randomUUID(),
      split: randomUUID(),
      returned: randomUUID(),
      ownA: randomUUID(),
      ownB: randomUUID(),
      movedToA: randomUUID(),
      tenantBGift: randomUUID(),
      adjMoved: randomUUID(),
      adjPending: randomUUID(),
      adjSplit: randomUUID(),
      adjAway: randomUUID(),
      adjBack: randomUUID(),
      adjToA: randomUUID(),
      adjReversed: randomUUID(),
      adjTenantB: randomUUID(),
    };
    const ctxA: Ctx = {
      userId: id.userA,
      tenantId: id.tenantA,
      assignmentId: id.memA,
    };
    const ctxB: Ctx = {
      userId: id.userB,
      tenantId: id.tenantA,
      assignmentId: id.memB,
    };
    const ctxDonor: Ctx = {
      userId: id.userDonor,
      tenantId: id.tenantA,
      assignmentId: id.memDonor,
    };
    const allGifts = [
      id.moved,
      id.movedPending,
      id.split,
      id.returned,
      id.ownA,
      id.ownB,
      id.movedToA,
      id.tenantBGift,
    ];

    async function asCaller<T extends pg.QueryResultRow>(
      ctx: Ctx,
      sql: string,
      params: unknown[] = [],
    ): Promise<Outcome<T>> {
      const sp = `sp_a4_moved_${++seq}`;
      await db.query(`SAVEPOINT ${sp}`);
      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          ctx.userId,
        );
        await db.query("SET LOCAL ROLE authenticated");
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            ctx.userId,
            JSON.stringify({
              sub: ctx.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": ctx.tenantId,
              "x-asym-assignment": ctx.assignmentId,
            }),
          ],
        );
        const res = await db.query<T>(sql, params);
        await db.query("RESET ROLE");
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        return { ok: true, rows: res.rows };
      } catch (err) {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        const e = err as { code?: string; message?: string };
        return { ok: false, code: e.code, message: e.message ?? String(err) };
      }
    }

    function rowsOf<T>(outcome: Outcome<T>): T[] {
      expect(outcome.ok, outcome.ok ? "" : outcome.message).toBe(true);
      return outcome.ok ? outcome.rows : [];
    }

    async function adjustmentsFor(ctx: Ctx) {
      return rowsOf(
        await asCaller<AdjustmentRow>(
          ctx,
          "SELECT id, donation_id, status, effective_values, created_at::text AS created_at FROM public.missionary_own_legacy_adjustments($1::uuid[])",
          [allGifts],
        ),
      );
    }

    async function giftsFor(ctx: Ctx) {
      return rowsOf(
        await asCaller<GiftRow>(
          ctx,
          `SELECT id, tenant_id, donor_id, amount::text AS amount, refund_amount::text AS refund_amount,
                  fund_id, missionary_id, currency, status, donation_type, is_recurring,
                  gift_date::text AS gift_date, created_at::text AS created_at
             FROM public.missionary_own_legacy_gifts()
            ORDER BY gift_date, id`,
        ),
      );
    }

    function workerView(
      gifts: GiftRow[],
      adjustments: AdjustmentRow[],
      workerId: string,
    ) {
      return Object.fromEntries(
        gifts.map((gift) => {
          const own = adjustments
            .filter((row) => row.donation_id === gift.id)
            .map((row) => mapContributionAdjustmentRow(row));
          const worker = toWorkerLegacyGift(gift, own, workerId);
          return [
            gift.id,
            worker ? { amount: worker.amount, status: worker.status } : null,
          ];
        }),
      );
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'A4 Moved A', 'a4-moved-a-' || $1::text, 'active'),
                ($2::uuid, 'A4 Moved B', 'a4-moved-b-' || $2::text, 'active')`,
        [id.tenantA, id.tenantB],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $3, 'LE A', 'US', 'usd', 'LE A'),
                ($2, $4, 'LE B', 'US', 'usd', 'LE B')`,
        [id.entityA, id.entityB, id.tenantA, id.tenantB],
      );
      const users = [id.userA, id.userB, id.userDonor];
      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@a4-moved.test' FROM unnest($1::uuid[]) AS u",
        [users],
      );
      await db.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
         SELECT u, u, u::text || '@a4-moved.test', 'A4', 'Person', 'A4 Person', 'A4 Person'
           FROM unnest($1::uuid[]) AS u
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id`,
        [users],
      );
      await db.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
         VALUES ($1, $4, $7, 'missionary', true),
                ($2, $5, $7, 'missionary', true),
                ($3, $6, $7, 'donor', true)`,
        [
          id.memA,
          id.memB,
          id.memDonor,
          id.userA,
          id.userB,
          id.userDonor,
          id.tenantA,
        ],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         VALUES ($1, $5, 'Worker A'), ($2, $5, 'Worker B'),
                ($3, $5, 'Donor A'), ($4, $6, 'Donor in B')`,
        [
          id.partyA,
          id.partyB,
          id.partyDonor,
          id.partyDonorB,
          id.tenantA,
          id.tenantB,
        ],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $5, 'profile_backfill'),
                ($1, $3, $6, 'profile_backfill'),
                ($1, $4, $7, 'profile_backfill')`,
        [
          id.tenantA,
          id.userA,
          id.userB,
          id.userDonor,
          id.partyA,
          id.partyB,
          id.partyDonor,
        ],
      );
      await db.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, bio, location, health_status)
         VALUES ($1, $3, $4, $6, $8, 'Bio A', 'Lima', 'healthy'),
                ($2, $3, $5, $7, $8, 'Bio B', 'Quito', 'healthy')`,
        [
          id.workerA,
          id.workerB,
          id.tenantA,
          id.userA,
          id.userB,
          id.partyA,
          id.partyB,
          id.entityA,
        ],
      );
      await db.query(
        `INSERT INTO public.donors (id, tenant_id, profile_id, party_id, missionary_id, ministry_assignment_id, name, email, giving_preferences)
         VALUES ($1, $3, $5, $6, $8, $9, 'Moved Gift Donor', 'moved@a4.test', '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($2, $4, NULL, $7, NULL, NULL, 'Tenant B Donor', 'tb@a4.test', '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          id.donor,
          id.donorTenantB,
          id.tenantA,
          id.tenantB,
          id.userDonor,
          id.partyDonor,
          id.partyDonorB,
          id.userA,
          id.workerA,
        ],
      );
      await db.query(
        `INSERT INTO public.funds (id, tenant_id, name, missionary_id, legal_entity_id)
         VALUES ($1, $4, 'Fund A', $6, $8), ($2, $4, 'Fund B', $7, $8),
                ($3, $5, 'Fund Tenant B', NULL, $9)`,
        [
          id.fundA,
          id.fundB,
          id.fundTenantB,
          id.tenantA,
          id.tenantB,
          id.workerA,
          id.workerB,
          id.entityA,
          id.entityB,
        ],
      );
      await db.query(
        `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, currency, status, intake_format, gift_date)
         VALUES
           ($1, $9, $11, $13, $15, 7000, 'usd', 'completed', 'legacy_header', '2025-04-01'),
           ($2, $9, $11, $13, $15, 3000, 'usd', 'pending', 'legacy_header', '2025-04-02'),
           ($3, $9, $11, $13, $15, 10000, 'usd', 'completed', 'legacy_header', '2025-04-03'),
           ($4, $9, $11, $13, $15, 5000, 'usd', 'completed', 'legacy_header', '2025-04-04'),
           ($5, $9, $11, $13, $15, 2000, 'usd', 'completed', 'legacy_header', '2025-04-05'),
           ($6, $9, $11, $14, $16, 1500, 'usd', 'completed', 'legacy_header', '2025-04-06'),
           ($7, $9, $11, $14, $16, 2500, 'usd', 'completed', 'legacy_header', '2025-04-07'),
           ($8, $10, $12, NULL, $17, 9000, 'usd', 'completed', 'legacy_header', '2025-04-08')`,
        [
          id.moved,
          id.movedPending,
          id.split,
          id.returned,
          id.ownA,
          id.ownB,
          id.movedToA,
          id.tenantBGift,
          id.tenantA,
          id.tenantB,
          id.donor,
          id.donorTenantB,
          id.workerA,
          id.workerB,
          id.fundA,
          id.fundB,
          id.fundTenantB,
        ],
      );
      await db.query(
        `INSERT INTO public.contribution_adjustments (
           id, tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface, created_at
         )
         VALUES
           ($1, $9, $11, 'correction', 'applied',
            jsonb_build_object('missionaryId', $19::text, 'fundId', $21::text),
            'Moved to worker B', 'contribution_hub', '2025-05-01T00:00:00Z'),
           ($2, $9, $12, 'correction', 'applied',
            jsonb_build_object('missionaryId', $19::text),
            'Pending gift moved to worker B', 'contribution_hub', '2025-05-02T00:00:00Z'),
           ($3, $9, $13, 'allocation', 'applied',
            jsonb_build_object('designationLines', jsonb_build_array(
              jsonb_build_object('id', 'line-a', 'amountCents', 6000, 'fundId', $20::text, 'missionaryId', $18::text, 'memo', 'STAFF ONLY A4 MEMO'),
              jsonb_build_object('id', 'line-b', 'amountCents', 4000, 'fundId', $21::text, 'missionaryId', $19::text, 'memo', 'STAFF ONLY A4 MEMO'))),
            'Split between workers', 'contribution_hub', '2025-05-03T00:00:00Z'),
           ($4, $9, $14, 'correction', 'applied',
            jsonb_build_object('missionaryId', $19::text),
            'Moved away', 'contribution_hub', '2025-05-04T00:00:00Z'),
           ($5, $9, $14, 'correction', 'applied',
            jsonb_build_object('missionaryId', $18::text),
            'Moved back', 'contribution_hub', '2025-05-05T00:00:00Z'),
           ($6, $9, $16, 'correction', 'applied',
            jsonb_build_object('missionaryId', $18::text),
            'Moved to worker A', 'contribution_hub', '2025-05-06T00:00:00Z'),
           ($7, $9, $15, 'correction', 'reversed',
            jsonb_build_object('missionaryId', $19::text),
            'Reversed move', 'contribution_hub', '2025-05-07T00:00:00Z'),
           ($8, $10, $17, 'correction', 'applied',
            jsonb_build_object('missionaryId', $19::text),
            'Other tenant names worker B', 'contribution_hub', '2025-05-08T00:00:00Z')`,
        [
          id.adjMoved,
          id.adjPending,
          id.adjSplit,
          id.adjAway,
          id.adjBack,
          id.adjToA,
          id.adjReversed,
          id.adjTenantB,
          id.tenantA,
          id.tenantB,
          id.moved,
          id.movedPending,
          id.split,
          id.returned,
          id.ownA,
          id.movedToA,
          id.tenantBGift,
          id.workerA,
          id.workerB,
          id.fundA,
          id.fundB,
        ],
      );
    });

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it("gives the new worker the corrections of a legacy gift moved onto them, with no other worker's id", async () => {
      const toB = await adjustmentsFor(ctxB);
      expect(toB.map((row) => row.id).sort()).toEqual(
        [id.adjMoved, id.adjPending, id.adjSplit, id.adjToA].sort(),
      );
      expect(
        toB.find((row) => row.id === id.adjMoved)?.effective_values,
      ).toEqual({ missionaryId: id.workerB, fundId: id.fundB });
      expect(toB.find((row) => row.id === id.adjToA)?.effective_values).toEqual(
        { missionaryId: null },
      );
      expect(JSON.stringify(toB)).not.toContain(id.workerA);
      expect(JSON.stringify(toB)).not.toContain("STAFF ONLY A4 MEMO");

      const toA = await adjustmentsFor(ctxA);
      expect(toA.map((row) => row.id).sort()).toEqual(
        [
          id.adjMoved,
          id.adjPending,
          id.adjSplit,
          id.adjAway,
          id.adjBack,
          id.adjToA,
        ].sort(),
      );
      expect(JSON.stringify(toA)).not.toContain(id.workerB);
    });

    it("lists a legacy gift on the worker its corrections designate it to, and only there", async () => {
      const giftsB = await giftsFor(ctxB);
      expect(giftsB.map((gift) => gift.id)).toEqual([
        id.moved,
        id.movedPending,
        id.split,
        id.ownB,
      ]);
      expect(JSON.stringify(giftsB)).not.toContain(id.workerA);
      expect(
        giftsB.map((gift) => [gift.id, gift.missionary_id, gift.tenant_id]),
      ).toEqual([
        [id.moved, null, id.tenantA],
        [id.movedPending, null, id.tenantA],
        [id.split, null, id.tenantA],
        [id.ownB, id.workerB, id.tenantA],
      ]);
      expect(
        workerView(giftsB, await adjustmentsFor(ctxB), id.workerB),
      ).toEqual({
        [id.moved]: { amount: 7000, status: "completed" },
        [id.movedPending]: { amount: 3000, status: "pending" },
        [id.split]: { amount: 4000, status: "completed" },
        [id.ownB]: { amount: 1500, status: "completed" },
      });

      const giftsA = await giftsFor(ctxA);
      expect(giftsA.map((gift) => gift.id)).toEqual([
        id.split,
        id.returned,
        id.ownA,
        id.movedToA,
      ]);
      expect(JSON.stringify(giftsA)).not.toContain(id.workerB);
      expect(
        workerView(giftsA, await adjustmentsFor(ctxA), id.workerA),
      ).toEqual({
        [id.split]: { amount: 6000, status: "completed" },
        [id.returned]: { amount: 5000, status: "completed" },
        [id.ownA]: { amount: 2000, status: "completed" },
        [id.movedToA]: { amount: 2500, status: "completed" },
      });
    });

    it("refuses a caller that holds no missionary assignment", async () => {
      const refused = await asCaller(
        ctxDonor,
        "SELECT id FROM public.missionary_own_legacy_gifts()",
      );
      expect(refused.ok).toBe(false);
      if (!refused.ok) expect(refused.code).toBe("42501");
    });

    it("is a definer reader owned by postgres that only authenticated may execute", async () => {
      const marks = await db.query(
        `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
                p.provolatile AS volatility, p.proconfig AS config,
                (SELECT coalesce(array_agg(g.name ORDER BY g.name), '{}')
                   FROM (SELECT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS name
                           FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS a
                          WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner) AS g) AS execute
           FROM pg_proc AS p
          WHERE p.oid = to_regprocedure('public.missionary_own_legacy_gifts()')`,
      );
      expect(marks.rows).toEqual([
        {
          owner: "postgres",
          definer: true,
          volatility: "s",
          config: ['search_path=""'],
          execute: ["authenticated"],
        },
      ]);
    });
  },
);
