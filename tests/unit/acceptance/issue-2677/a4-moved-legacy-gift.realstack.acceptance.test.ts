import { entryAt } from "../../../../packages/api/tests/fixtures/defined";
import {
  callerTransport,
  postgrestResult,
} from "../issue-2678/worker-record.postgrest-fixture";
import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { readPgFailure } from "../issue-2678/harness";
import type { JsonObject, Tables } from "@asym/database/types";
import { z } from "zod";
import { readRequiredRow } from "../../../fixtures/pg-results";
import type { readRow } from "../../../fixtures/pg-results";
import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import type { QueryResultRow } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { mapContributionAdjustmentRow } from "../../../../packages/api/src/admin/contribution-shared/effective-values";
import {
  projectMetricsMoney,
  GET,
} from "../../../../packages/api/src/missionaries/metrics";
import {
  splitCents,
  toWorkerLegacyGift,
} from "../../../../packages/api/src/shared/effective-legacy-gifts";
import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };

type Outcome<T> =
  | { ok: true; rows: T[] }
  | { ok: false; code?: string; message: string };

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
  effective_values: JsonObject;
  created_at: string;
};

type PartnerRow = {
  id: string;
  named_to_worker?: boolean | null;
  giving_preferences?: unknown;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4 (audit C1 N7, fix round): each worker's raw legacy readers return that worker's own share of a moved or split gift, name a donor only for a gift given to that worker, and nothing to a former worker (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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
      partyDonorAnon: randomUUID(),
      partyDonorB: randomUUID(),
      workerA: randomUUID(),
      workerB: randomUUID(),
      donor: randomUUID(),
      donorAnon: randomUUID(),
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
      anonGift: randomUUID(),
      staffUser: randomUUID(),
      staffMembership: randomUUID(),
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

    const staffCtx = {
      userId: id.staffUser,
      tenantId: id.tenantA,
      assignmentId: id.staffMembership,
    };

    const allGifts = [
      id.moved,
      id.movedPending,
      id.split,
      id.returned,
      id.ownA,
      id.ownB,
      id.movedToA,
      id.anonGift,
      id.tenantBGift,
    ];

    async function asCaller<T extends QueryResultRow>(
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
          ctx === staffCtx ? ctx.tenantId : undefined,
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
      } catch (error) {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        const e = readPgFailure(error);
        const message = e.message ?? String(error);

        if (error === null || error === undefined) {
          throw new TypeError("Expected a PostgreSQL failure", {
            cause: error,
          });
        }

        return { ok: false, code: e.code, message };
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

    async function partnersFor(ctx: Ctx, donorIds: string[]) {
      return rowsOf(
        await asCaller<PartnerRow>(
          ctx,
          "SELECT * FROM public.missionary_own_partners($1::uuid[]) ORDER BY id",
          [donorIds],
        ),
      );
    }

    const projected = (gifts: GiftRow[]) =>
      gifts.map((gift) => [
        gift.id,
        Number(gift.amount),
        Number(gift.refund_amount),
        gift.fund_id,
        gift.donor_id,
        gift.missionary_id,
        gift.status,
      ]);

    async function staffRuleNetShares(workerId: string, giftIds: string[]) {
      const gifts = await db.query<
        Pick<
          Tables<"donations">,
          "id" | "currency" | "status" | "fund_id" | "missionary_id"
        > & { amount: string; refund_amount: string }
      >(
        `SELECT id, amount, refund_amount, currency, status, fund_id, missionary_id
           FROM public.donations WHERE id = ANY ($1::uuid[])`,
        [giftIds],
      );

      const adjustments = await db.query<AdjustmentRow>(
        `SELECT id, donation_id, status, effective_values, created_at::text AS created_at
           FROM public.contribution_adjustments
          WHERE donation_id = ANY ($1::uuid[]) AND status = 'applied'
          ORDER BY created_at, id`,
        [giftIds],
      );

      return Object.fromEntries(
        giftIds.map((giftId) => {
          const gift = readRequiredRow(
            gifts.rows.find((row) => row.id === giftId),
          );

          const worker = toWorkerLegacyGift(
            gift,
            adjustments.rows
              .filter((row) => row.donation_id === giftId)
              .map((row) => mapContributionAdjustmentRow(row)),
            workerId,
          );

          return [
            giftId,
            worker === null
              ? null
              : { net: worker.amount, status: worker.status },
          ];
        }),
      );
    }

    type StaffRow = ReturnType<typeof readRow>;

    function isText(value: unknown): value is string {
      return typeof value === "string";
    }

    function isJsonContainer(value: unknown): value is StaffRow | unknown[] {
      return isRecord(value) || Array.isArray(value);
    }

    function jsonField(value: StaffRow | unknown[], key: string) {
      if (isRecord(value)) {
        return value[key];
      }

      if (key === "length") {
        return value.length;
      }

      const index = Number(key);

      return String(index) === key && Number.isInteger(index)
        ? value[index]
        : undefined;
    }

    function jsonAt(row: StaffRow, column: string) {
      const path = column.split(/->>?/);
      let value: unknown = row;

      for (const key of path) {
        value = isJsonContainer(value) ? jsonField(value, key) : undefined;
      }

      return value;
    }

    function containsAll(haystack: unknown, needle: unknown): boolean {
      if (Array.isArray(needle)) {
        return (
          Array.isArray(haystack) &&
          needle.every((want) =>
            haystack.some((have) => containsAll(have, want)),
          )
        );
      }

      if (isRecord(needle)) {
        return (
          isJsonContainer(haystack) &&
          Object.entries(needle).every(([key, want]) =>
            containsAll(jsonField(haystack, key), want),
          )
        );
      }

      return haystack === needle;
    }

    function staffReaderOver(tables: Record<string, StaffRow[]>) {
      const builder = (source: StaffRow[]) => {
        const filters: ((row: StaffRow) => boolean)[] = [];
        const orders: string[] = [];
        let window: [number, number] | null = null;
        let selection = "";
        let donorWorker: unknown;

        const query = {
          select(columns: string) {
            selection = columns;

            return query;
          },
          eq(column: string, value: unknown) {
            if (column === "naming_donor.ministry_assignment_id") {
              donorWorker = value;

              return query;
            }

            filters.push(
              (row) => String(jsonAt(row, column)) === String(value),
            );

            return query;
          },
          neq(column: string, value: unknown) {
            filters.push(
              (row) => String(jsonAt(row, column)) !== String(value),
            );

            return query;
          },
          gte(column: string, value: string) {
            filters.push((row) => String(jsonAt(row, column)) >= value);

            return query;
          },
          in(column: string, values: unknown[]) {
            filters.push((row) =>
              values.map(String).includes(String(row[column])),
            );

            return query;
          },
          contains(column: string, value: unknown) {
            const needle: unknown = isText(value) ? JSON.parse(value) : value;

            filters.push((row) => containsAll(jsonAt(row, column), needle));

            return query;
          },
          filter(column: string, operator: string, value: string) {
            expect(operator).toBe("cs");

            return query.contains(column, value);
          },
          order(column: string) {
            orders.push(column);

            return query;
          },
          range(from: number, to: number) {
            window = [from, to];

            return query;
          },
          async maybeSingle() {
            const rows = source.filter((row) =>
              filters.every((filter) => filter(row)),
            );

            expect(rows.length).toBeLessThanOrEqual(1);

            return { data: rows[0] ?? null, error: null };
          },
          execute() {
            let rows = source.filter((row) => filters.every((f) => f(row)));
            rows = [...rows].sort((left, right) => {
              for (const column of orders) {
                const compared = String(left[column]).localeCompare(
                  String(right[column]),
                );

                if (compared !== 0) {
                  return compared;
                }
              }

              return 0;
            });

            if (window) {
              rows = rows.slice(window[0], window[1] + 1);
            }

            if (source === tables.donations) {
              rows = rows.map(({ is_anonymous, donor_worker_id, ...gift }) => ({
                ...gift,
                ...(selection.includes("is_anonymous") && { is_anonymous }),
                ...(selection.includes(
                  "naming_donor:donors!donations_donor_same_tenant_fk(id)",
                ) && {
                  naming_donor:
                    donor_worker_id === donorWorker
                      ? { id: gift.donor_id }
                      : null,
                }),
              }));
            }

            return { data: rows, error: null };
          },
        };

        return query;
      };

      return {
        from: (table: string) => builder(tables[table] ?? []),
        rpc: (name: string, args: { p_donor_ids?: string[] }) => {
          if (name === "staff_donor_recipient_anonymity") {
            return asCaller(
              staffCtx,
              "SELECT * FROM public.staff_donor_recipient_anonymity($1::uuid[])",
              [args.p_donor_ids],
            ).then((outcome) => ({ data: rowsOf(outcome), error: null }));
          }

          expect(name).toBe("posted_gift_effective_lines_for_staff");

          return builder([]);
        },
      };
    }

    async function staffTenantTables() {
      const donations = await asCaller<
        Pick<
          Tables<"donations">,
          | "id"
          | "tenant_id"
          | "donor_id"
          | "is_anonymous"
          | "missionary_id"
          | "fund_id"
          | "currency"
          | "status"
          | "donation_type"
          | "intake_format"
          | "gift_date"
          | "created_at"
          | "amount"
          | "refund_amount"
        > & { donor_worker_id: string | null }
      >(
        staffCtx,
        `SELECT gift.id::text AS id, gift.tenant_id::text AS tenant_id, gift.donor_id::text AS donor_id,
                gift.is_anonymous, donor.ministry_assignment_id AS donor_worker_id,
                gift.missionary_id::text AS missionary_id, fund_id::text AS fund_id,
                amount::int AS amount, refund_amount::int AS refund_amount, currency, gift.status,
                donation_type, intake_format, gift_date::text AS gift_date,
                to_char(gift.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM public.donations gift
           LEFT JOIN public.donors donor ON (donor.tenant_id, donor.id) = (gift.tenant_id, gift.donor_id)
          WHERE gift.tenant_id = $1`,
        [id.tenantA],
      );

      const adjustments = await asCaller<AdjustmentRow & { tenant_id: string }>(
        staffCtx,
        `SELECT id::text AS id, tenant_id::text AS tenant_id, donation_id::text AS donation_id,
                status, effective_values,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM public.contribution_adjustments WHERE tenant_id = $1`,
        [id.tenantA],
      );

      return {
        missionaries: [id.workerA, id.workerB].map((workerId) => ({
          id: workerId,
          tenant_id: id.tenantA,
        })),
        donations: rowsOf(donations),
        contribution_adjustments: rowsOf(adjustments),
      };
    }

    const rawNetShares = (gifts: GiftRow[]) =>
      Object.fromEntries(
        gifts.map((gift) => [
          gift.id,
          {
            net: Math.max(
              0,
              Number(gift.amount) - Math.max(0, Number(gift.refund_amount)),
            ),
            status: gift.status,
          },
        ]),
      );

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
      const users = [id.userA, id.userB, id.userDonor, id.staffUser];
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
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, staff_role)
         VALUES ($1, $2, $3, 'staff', 'development')`,
        [id.staffMembership, id.staffUser, id.tenantA],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name)
         VALUES ($1, $6, 'Worker A'), ($2, $6, 'Worker B'),
                ($3, $6, 'Donor A'), ($4, $6, 'Anonymous Donor A'),
                ($5, $7, 'Donor in B')`,
        [
          id.partyA,
          id.partyB,
          id.partyDonor,
          id.partyDonorAnon,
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
        `INSERT INTO public.donors (id, tenant_id, profile_id, party_id, ministry_assignment_id, name, email, giving_preferences)
         VALUES ($1, $4, $6, $7, $10, 'Moved Gift Donor', 'moved@a4.test', '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($2, $4, NULL, $8, $10, 'Anonymous Gift Donor', 'anon@a4.test', '{"defaultAnonymousToRecipient": true}'::jsonb),
                ($3, $5, NULL, $9, NULL, 'Tenant B Donor', 'tb@a4.test', '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          id.donor,
          id.donorAnon,
          id.donorTenantB,
          id.tenantA,
          id.tenantB,
          id.userDonor,
          id.partyDonor,
          id.partyDonorAnon,
          id.partyDonorB,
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
        `INSERT INTO public.donations (id, tenant_id, donor_id, missionary_id, fund_id, amount, refund_amount, currency, status, intake_format, gift_date)
         VALUES
           ($1, $10, $12, $15, $17, 7000, 0, 'usd', 'completed', 'legacy_header', '2025-04-01'),
           ($2, $10, $12, $15, $17, 3000, 0, 'usd', 'pending', 'legacy_header', '2025-04-02'),
           ($3, $10, $12, $15, $17, 10000, 333, 'usd', 'completed', 'legacy_header', '2025-04-03'),
           ($4, $10, $12, $15, $17, 5000, 0, 'usd', 'completed', 'legacy_header', '2025-04-04'),
           ($5, $10, $12, $15, $17, 2000, 0, 'usd', 'completed', 'legacy_header', '2025-04-05'),
           ($6, $10, $12, $16, $18, 1500, 0, 'usd', 'completed', 'legacy_header', '2025-04-06'),
           ($7, $10, $12, $16, $18, 2500, 0, 'usd', 'completed', 'legacy_header', '2025-04-07'),
           ($8, $10, $13, $15, $17, 1200, 0, 'usd', 'completed', 'legacy_header', '2025-04-08'),
           ($9, $11, $14, NULL, $19, 9000, 0, 'usd', 'completed', 'legacy_header', '2025-04-09')`,
        [
          id.moved,
          id.movedPending,
          id.split,
          id.returned,
          id.ownA,
          id.ownB,
          id.movedToA,
          id.anonGift,
          id.tenantBGift,
          id.tenantA,
          id.tenantB,
          id.donor,
          id.donorAnon,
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

    it("B1: the split gift's raw row carries each worker's own share, its refund split by the line weights with the existing rounding, and that worker's fund only", async () => {
      const giftsA = await giftsFor(ctxA);
      const giftsB = await giftsFor(ctxB);
      expect(
        projected(giftsA.filter((gift) => gift.id === id.split)),
        "worker A: net 9,667 split 6,000:4,000 is 5,801 (the remainder cent goes to the heavier line), refund 333 split is 200",
      ).toEqual([
        [id.split, 6001, 200, id.fundA, id.donor, id.workerA, "completed"],
      ]);
      expect(
        projected(giftsB.filter((gift) => gift.id === id.split)),
        "worker B: net 3,866 and refund 133, on B's fund, with no donor named for a gift corrected onto B",
      ).toEqual([[id.split, 3999, 133, id.fundB, null, null, "completed"]]);
      expect(
        Number(
          readRequiredRow(giftsA.find((gift) => gift.id === id.split))
            .refund_amount,
        ) +
          Number(
            readRequiredRow(giftsB.find((gift) => gift.id === id.split))
              .refund_amount,
          ),
      ).toBe(333);
      expect(JSON.stringify(giftsB)).not.toContain(id.fundA);
      expect(JSON.stringify(giftsB)).not.toContain(id.workerA);
      expect(JSON.stringify(giftsA)).not.toContain(id.fundB);
      expect(JSON.stringify(giftsA)).not.toContain(id.workerB);
    });

    it("B1: the SQL split share is the app's splitCents share, line by line and for several lines together, over seeded totals and weights with zeros and ties", async () => {
      let seed = 2671;

      const draw = (bound: number) => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;

        return seed % bound;
      };

      const mismatches: unknown[] = [];

      for (let round = 0; round < 300; round += 1) {
        const lines = 1 + draw(5);

        const weights = Array.from({ length: lines }, () => {
          const pick = draw(6);

          if (pick === 0) {
            return 0;
          }

          if (pick === 1) {
            return 2500;
          }

          return draw(20_000);
        });

        const total = draw(4) === 0 ? draw(10) : draw(1_000_000);
        const expected = splitCents(total, weights);

        const masks = weights.map((_, index) =>
          weights.map((__, other) => other === index),
        );

        masks.push(weights.map((_, index) => index % 2 === 0));

        const shares = await db.query<{ share: string }>(
          `SELECT private.legacy_split_share($1::bigint, $2::numeric[], m.mask) AS share
             FROM pg_catalog.jsonb_array_elements($3::jsonb) WITH ORDINALITY AS e(value, ord)
             CROSS JOIN LATERAL (
               SELECT ARRAY(SELECT (x #>> '{}')::boolean
                              FROM pg_catalog.jsonb_array_elements(e.value) WITH ORDINALITY AS b(x, i)
                             ORDER BY b.i) AS mask
             ) AS m
            ORDER BY e.ord`,
          [total, weights, JSON.stringify(masks)],
        );

        const want = masks.map((mask) =>
          mask.reduce(
            (sum, mine, index) => sum + (mine ? entryAt(expected, index) : 0),
            0,
          ),
        );

        const got = shares.rows.map((row) => Number(row.share));

        if (JSON.stringify(got) !== JSON.stringify(want)) {
          mismatches.push({ total, weights, want, got });
        }
      }

      expect(mismatches).toEqual([]);
    });

    it("B1: the adjustment reader returns only the caller's own designation line, never the other line's id, amount or fund", async () => {
      const splitFor = async (ctx: Ctx) =>
        (await adjustmentsFor(ctx)).find((row) => row.id === id.adjSplit)
          ?.effective_values;

      await expect(splitFor(ctxB)).resolves.toEqual({
        designationLines: [
          {
            id: "line-b",
            amountCents: 4000,
            fundId: id.fundB,
            missionaryId: id.workerB,
          },
        ],
      });
      await expect(splitFor(ctxA)).resolves.toEqual({
        designationLines: [
          {
            id: "line-a",
            amountCents: 6000,
            fundId: id.fundA,
            missionaryId: id.workerA,
          },
        ],
      });
      const rawB = JSON.stringify(await adjustmentsFor(ctxB));
      expect(rawB).not.toContain("line-a");
      expect(rawB).not.toContain(id.fundA);
      expect(rawB).not.toContain(id.workerA);
      expect(rawB).not.toContain("STAFF ONLY A4 MEMO");
      const rawA = JSON.stringify(await adjustmentsFor(ctxA));
      expect(rawA).not.toContain("line-b");
      expect(rawA).not.toContain(id.fundB);
      expect(rawA).not.toContain(id.workerB);
    });

    it("B1: SQL owns the split; each worker's raw net equals the staff rule (toWorkerLegacyGift over the whole gift and every applied correction) after the moves", async () => {
      for (const [ctx, workerId] of [
        [ctxA, id.workerA],
        [ctxB, id.workerB],
      ] as const) {
        const gifts = await giftsFor(ctx);
        expect(rawNetShares(gifts), workerId).toEqual(
          await staffRuleNetShares(
            workerId,
            gifts.map((gift) => gift.id),
          ),
        );
      }
    });

    it("N3: staff metrics match each worker's Home amounts and donor visibility for every gift", async () => {
      const tables = await staffTenantTables();
      const reader = staffReaderOver(tables);
      callerTransport(staffCtx, "staff", async (address, request) => {
        const resource = address.pathname.replace("/rest/v1/", "");

        if (resource === "rpc/staff_donor_recipient_anonymity") {
          const args = z
            .object({ p_donor_ids: z.array(z.string()) })
            .parse(await request.json());

          const result = await reader.rpc(
            "staff_donor_recipient_anonymity",
            args,
          );

          if (!("data" in result)) {
            throw new Error("Expected anonymity rows");
          }

          return postgrestResult(result);
        }

        if (resource === "rpc/posted_gift_effective_lines_for_staff") {
          const empty = reader.rpc("posted_gift_effective_lines_for_staff", {});

          if (!("execute" in empty)) {
            throw new Error("Expected posted lines");
          }

          return postgrestResult(empty.execute());
        }

        if (!Object.hasOwn(tables, resource) && resource !== "posted_gifts") {
          throw new Error(`Unexpected staff read ${resource}`);
        }

        expect(request.method).toBe("GET");
        const query = reader.from(resource);
        const params = address.searchParams;
        const offset = Number(params.get("offset") ?? 0);

        for (const [column, value] of params) {
          if (column === "select") {
            query.select(value);
          } else if (column === "order") {
            for (const item of value.split(",")) {
              query.order(item.replace(/[.]asc$/, ""));
            }
          } else if (column === "limit") {
            query.range(offset, offset + Number(value) - 1);
          } else if (column === "offset") {
            continue;
          } else if (value.startsWith("eq.")) {
            query.eq(column, value.slice(3));
          } else if (value.startsWith("neq.")) {
            query.neq(column, value.slice(4));
          } else if (value.startsWith("gte.")) {
            query.gte(column, value.slice(4));
          } else if (value.startsWith("in.(")) {
            query.in(column, value.slice(4, -1).split(","));
          } else if (value.startsWith("cs.")) {
            query.filter(column, "cs", value.slice(3));
          } else {
            throw new Error(`Unexpected staff filter ${column}`);
          }
        }

        if (resource === "missionaries") {
          const result = await query.maybeSingle();

          return Response.json(result.data === null ? [] : [result.data]);
        }

        return postgrestResult(query.execute());
      });

      for (const [ctx, workerId] of [
        [ctxB, id.workerB],
        [ctxA, id.workerA],
      ] as const) {
        const response = await GET(
          new NextRequest(
            `http://localhost/api/missionaries/${workerId}/metrics`,
            {
              headers: {
                authorization: "Bearer fixture",
                "x-asym-role-class": "staff",
              },
            },
          ),
          { params: Promise.resolve({ id: workerId }) },
        );

        expect(response.status).toBe(200);

        const staff = z
          .object({
            donations: z.array(
              z.looseObject({
                id: z.string(),
                amount: z.number(),
                status: z.string(),
                donor_id: z.string().nullable(),
              }),
            ),
          })
          .parse(await response.json());

        const home = projectMetricsMoney(
          (await giftsFor(ctx)).map((gift) => ({
            ...gift,
            amount: Number(gift.amount),
            refund_amount: Number(gift.refund_amount),
          })),
        ).donations;

        expect(staff.donations.map((gift) => gift.id).sort()).toEqual(
          home.map((gift) => gift.id).sort(),
        );

        for (const row of staff.donations) {
          expect(row).not.toHaveProperty("is_anonymous");
          expect(row).not.toHaveProperty("naming_donor");
        }

        for (const gift of home) {
          const { id: giftId, amount, status, donor_id } = gift;

          const fixture = Object.entries(id).find(
            ([, value]) => value === giftId,
          )?.[0];

          expect
            .soft(
              staff.donations.find((row) => row.id === giftId),
              fixture,
            )
            .toMatchObject({ amount, status, donor_id });
        }
      }
    });

    it("B2: an ordinary gift and a moved gift from the same donor to the same worker: the ordinary one names the donor, the moved one does not, and an anonymous donor's gift carries no donor id", async () => {
      const giftsA = await giftsFor(ctxA);
      expect(
        giftsA.map((gift) => [gift.id, gift.donor_id]),
        "worker A knows the donor through ownA, which does not name the giver of movedToA",
      ).toEqual([
        [id.split, id.donor],
        [id.returned, id.donor],
        [id.ownA, id.donor],
        [id.movedToA, null],
        [id.anonGift, null],
      ]);
      expect(JSON.stringify(giftsA)).not.toContain(id.donorAnon);
      const giftsB = await giftsFor(ctxB);
      expect(giftsB.map((gift) => gift.donor_id)).toEqual([
        null,
        null,
        null,
        null,
      ]);
    });

    it("B3: after a full move the former worker sees neither the gift nor any correction for it", async () => {
      const toB = await adjustmentsFor(ctxB);
      expect(toB.map((row) => row.id).sort()).toEqual(
        [id.adjMoved, id.adjPending, id.adjSplit].sort(),
      );
      expect(
        toB.find((row) => row.id === id.adjMoved)?.effective_values,
      ).toEqual({ missionaryId: id.workerB, fundId: id.fundB });

      const toA = await adjustmentsFor(ctxA);
      expect(
        toA.map((row) => row.id).sort(),
        "worker A no longer holds the moved or moved-pending gift, so none of their corrections reach A",
      ).toEqual([id.adjSplit, id.adjAway, id.adjBack, id.adjToA].sort());
      expect(
        toA.find((row) => row.id === id.adjAway)?.effective_values,
      ).toEqual({ missionaryId: null });

      expect((await giftsFor(ctxA)).map((gift) => gift.id)).not.toContain(
        id.moved,
      );
      expect((await giftsFor(ctxB)).map((gift) => gift.id)).not.toContain(
        id.movedToA,
      );
    });

    it("lists a legacy gift on the worker its corrections designate it to, and only there, with no other worker's fund", async () => {
      const giftsB = await giftsFor(ctxB);
      expect(projected(giftsB)).toEqual([
        [id.moved, 7000, 0, id.fundB, null, null, "completed"],
        [id.movedPending, 3000, 0, null, null, null, "pending"],
        [id.split, 3999, 133, id.fundB, null, null, "completed"],
        [id.ownB, 1500, 0, id.fundB, null, id.workerB, "completed"],
      ]);
      expect(giftsB.every((gift) => gift.tenant_id === id.tenantA)).toBe(true);

      const giftsA = await giftsFor(ctxA);
      expect(projected(giftsA)).toEqual([
        [id.split, 6001, 200, id.fundA, id.donor, id.workerA, "completed"],
        [id.returned, 5000, 0, id.fundA, id.donor, id.workerA, "completed"],
        [id.ownA, 2000, 0, id.fundA, id.donor, id.workerA, "completed"],
        [id.movedToA, 2500, 0, null, null, null, "completed"],
        [id.anonGift, 1200, 0, id.fundA, null, id.workerA, "completed"],
      ]);
      expect(JSON.stringify([...giftsA, ...giftsB])).not.toContain(
        id.tenantBGift,
      );
      expect(JSON.stringify(await adjustmentsFor(ctxB))).not.toContain(
        id.adjTenantB,
      );
    });

    it("N2: the partner reader returns the derived naming flag and no preferences object, with the same rule as the gift reader", async () => {
      const compareProjection = (left: unknown[], right: unknown[]) => {
        const a = String(left);
        const b = String(right);

        if (a === b) {
          return 0;
        }

        return a < b ? -1 : 1;
      };

      const toA = await partnersFor(ctxA, [id.donor, id.donorAnon]);
      expect(
        toA
          .map((row) => [row.id, row.named_to_worker, row.giving_preferences])
          .sort(compareProjection),
      ).toEqual(
        [
          [id.donor, true, null],
          [id.donorAnon, false, null],
        ].sort(compareProjection),
      );
      const toB = await partnersFor(ctxB, [id.donor]);
      expect(
        toB.map((row) => [row.id, row.named_to_worker, row.giving_preferences]),
        "worker B knows the donor only through gifts; the donor is A's partner and is not named to B",
      ).toEqual([[id.donor, false, null]]);
    });

    it("refuses a caller that holds no missionary assignment", async () => {
      const refused = await asCaller(
        ctxDonor,
        "SELECT id FROM public.missionary_own_legacy_gifts()",
      );

      assert.isFalse(refused.ok);
      expect(refused.code).toBe("42501");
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
