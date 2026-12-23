import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";
import { z } from "zod";

import { postgrestOverPg, staffOverPg } from "./postgrest-over-pg";
import type { StaffOverPg } from "./postgrest-over-pg";
import { GET } from "../../../../packages/api/src/admin/funds/summary";
import {
  readRow,
  readRowId,
  readRows,
  readText,
} from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  person,
  role,
  seedTwoTenants,
  uniqueEmail,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Side } from "../issue-2681/wp8a-rest2a-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const STAFF = [
  { label: "finance", staffRole: "finance", isTenantAdmin: false },
  { label: "a mobilizer", staffRole: "mobilizer", isTenantAdmin: false },
  { label: "member care", staffRole: "member_care", isTenantAdmin: false },
  { label: "development", staffRole: "development", isTenantAdmin: false },
  { label: "HR", staffRole: "hr", isTenantAdmin: false },
  { label: "an administrator", staffRole: "finance", isTenantAdmin: true },
];

const MAX_ROWS = 1000;

const readArray = (value: unknown) => z.array(z.unknown()).parse(value);

const summarySchema = z.object({
  funds: z.array(
    z.object({
      id: z.string(),
      awaitingReview: z
        .object({
          giftCount: z.number(),
          amountCents: z.number().nullable(),
          currencies: z.array(z.string()),
        })
        .strict()
        .nullable(),
      netGivingCents: z.number().nullable(),
      giftCount: z.number(),
      shortcutRank: z.number().nullable(),
    }),
  ),
});

const cards = (body: unknown) => summarySchema.parse(body).funds;

const AWAITING =
  "SELECT public.staff_organization_funds_awaiting_review() AS body";

describe.skipIf(!ADMIN_URL)(
  "the organization funds summary answers every staff member on their own session (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await db.connect();
    });

    afterAll(async () => {
      await db.end();
    });

    async function staffIn(
      side: Side,
      staffRole: string,
      isTenantAdmin = false,
    ): Promise<StaffOverPg> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("funds")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships
               (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
             VALUES ($1, $2, 'staff', $3, true, $4) RETURNING id`,
            [user, side.tenant, staffRole, isTenantAdmin],
          )
        ).rows[0],
      );

      return {
        user,
        assignment,
        tenant: side.tenant,
        staffRole,
        isTenantAdmin,
      };
    }

    async function organizationFund(
      side: Side,
      name: string,
      options: { rank?: number; active?: boolean; kind?: string } = {},
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds
               (tenant_id, legal_entity_id, name, fund_kind, shortcut_rank, is_active)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [
              side.tenant,
              side.entity,
              name,
              options.kind ?? "organization",
              options.rank ?? null,
              options.active ?? true,
            ],
          )
        ).rows[0],
      );
    }

    async function rewriteGift(
      gift: string,
      column: "status" | "currency",
      value: string,
    ) {
      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        `UPDATE public.staged_gifts SET ${column} = $2 WHERE id = $1`,
        [gift, value],
      );
      await db.query("SET LOCAL session_replication_role = origin");
    }

    async function awaitingGift(
      side: Side,
      lines: Line[],
      status: "received" | "needs_review" = "needs_review",
    ) {
      const intake = await giftIntake(db, side, { lines });
      await pay(db, intake);
      const gift = readRowId(await giftOf(db, intake.donationId));
      await rewriteGift(gift, "status", status);

      return { gift, donationId: intake.donationId };
    }

    async function postedGift(side: Side, finance: StaffOverPg, lines: Line[]) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );

      const intake = await giftIntake(db, side, { lines });
      await pay(db, intake);
      const gift = readRowId(await giftOf(db, intake.donationId));

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [gift],
            )
          ).rows[0],
        ).updated_at,
      );

      outcomeOf(
        await asCaller(
          db,
          finance,
          "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
          [side.tenant, gift, revision, randomUUID(), "Posted for the summary"],
        ),
      );
    }

    async function summaryAs(caller: StaffOverPg, query = "") {
      const seen: URL[] = [];
      const refusals: string[] = [];
      staffOverPg(
        caller,
        postgrestOverPg({ db, caller, maxRows: MAX_ROWS, seen, refusals }),
        "caller-token",
      );

      const response = await GET(
        new NextRequest(
          `https://admin.test/api/admin/organization-funds/summary${query}`,
          {
            headers: {
              authorization: "Bearer caller-token",
              "x-asym-role-class": "staff",
            },
          },
        ),
      );

      const body: unknown = await response.json();

      return {
        status: response.status,
        body,
        seen,
        refusals,
      };
    }

    async function world() {
      const { A, B } = await seedTwoTenants(db);
      const financeA = await staffIn(A, "finance");
      const financeB = await staffIn(B, "finance");
      const feeA = await feeFund(db, A);

      const field = await organizationFund(A, "Field", { rank: 1 });
      const relief = await organizationFund(A, "Relief");
      const quiet = await organizationFund(A, "Quiet", { rank: 2 });
      const closed = await organizationFund(A, "Closed");
      const project = await organizationFund(A, "Project", { kind: "project" });
      const theirs = await organizationFund(B, "Their field", { rank: 1 });

      await awaitingGift(A, [
        { fund: field, amount: 10_000 },
        { fund: relief, amount: 2500 },
      ]);
      await awaitingGift(A, [{ fund: field, amount: 5000 }], "received");
      await awaitingGift(A, [
        { fund: field, amount: 1000 },
        { fund: field, amount: 500 },
        { fund: feeA, amount: 300, fee: true },
      ]);
      await awaitingGift(A, [
        { fund: closed, amount: 7700 },
        { fund: project, amount: 8800 },
      ]);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [closed],
      );

      const voided = await awaitingGift(A, [{ fund: field, amount: 66_000 }]);
      await rewriteGift(voided.gift, "status", "voided");

      await postedGift(A, financeA, [{ fund: field, amount: 4000 }]);
      await postedGift(B, financeB, [{ fund: theirs, amount: 20_000 }]);
      await awaitingGift(B, [{ fund: theirs, amount: 90_000 }]);

      return { A, B, financeB, field, relief, quiet, theirs };
    }

    it.each(STAFF)(
      "answers $label with each fund's exact gifts awaiting review and posted giving, and nothing of another organization's",
      ({ staffRole, isTenantAdmin }) =>
        inTx(db, async () => {
          const w = await world();

          const mine = await summaryAs(
            await staffIn(w.A, staffRole, isTenantAdmin),
          );

          expect({ status: mine.status, refusals: mine.refusals }).toEqual({
            status: 200,
            refusals: [],
          });
          expect(cards(mine.body)).toEqual([
            {
              id: w.field,
              awaitingReview: {
                giftCount: 3,
                amountCents: 16_500,
                currencies: ["usd"],
              },
              netGivingCents: 4000,
              giftCount: 1,
              shortcutRank: 1,
            },
            {
              id: w.quiet,
              awaitingReview: { giftCount: 0, amountCents: 0, currencies: [] },
              netGivingCents: 0,
              giftCount: 0,
              shortcutRank: 2,
            },
            {
              id: w.relief,
              awaitingReview: {
                giftCount: 1,
                amountCents: 2500,
                currencies: ["usd"],
              },
              netGivingCents: 0,
              giftCount: 0,
              shortcutRank: null,
            },
          ]);

          const other = await summaryAs(
            await staffIn(w.B, staffRole, isTenantAdmin),
          );

          expect({ status: other.status, refusals: other.refusals }).toEqual({
            status: 200,
            refusals: [],
          });
          expect(cards(other.body)).toEqual([
            {
              id: w.theirs,
              awaitingReview: {
                giftCount: 1,
                amountCents: 90_000,
                currencies: ["usd"],
              },
              netGivingCents: 20_000,
              giftCount: 1,
              shortcutRank: 1,
            },
          ]);
        }),
    );

    it("reads the figures in one call and never pages the gifts, with or without a period", () =>
      inTx(db, async () => {
        const w = await world();
        const mobilizer = await staffIn(w.A, "mobilizer");

        for (const period of ["", "?dateFrom=2020-01-01&dateTo=2099-12-31"]) {
          const { status, refusals, body, seen } = await summaryAs(
            mobilizer,
            period,
          );

          expect({ status, refusals }).toEqual({ status: 200, refusals: [] });
          expect(cards(body)[0]).toMatchObject({
            id: w.field,
            awaitingReview: { giftCount: 3, amountCents: 16_500 },
            netGivingCents: 4000,
          });

          const paths = seen.map(({ pathname }) => pathname);
          expect(
            paths.filter((path) =>
              path.endsWith("/rpc/staff_organization_funds_awaiting_review"),
            ),
          ).toHaveLength(1);
          expect(
            paths.filter((path) => /\/staged_gift(s|_allocations)$/.test(path)),
          ).toEqual([]);
        }
      }));

    it("answers the reader's own caller with that organization's open funds only", () =>
      inTx(db, async () => {
        const w = await world();

        const expected = {
          A: [
            {
              fund_id: w.field,
              gift_count: 3,
              amount_cents: 16_500,
              currencies: ["usd"],
            },
            {
              fund_id: w.relief,
              gift_count: 1,
              amount_cents: 2500,
              currencies: ["usd"],
            },
          ],
          B: [
            {
              fund_id: w.theirs,
              gift_count: 1,
              amount_cents: 90_000,
              currencies: ["usd"],
            },
          ],
        };

        for (const side of ["A", "B"] as const) {
          for (const staffRole of ["finance", "mobilizer"]) {
            const answer = await asCaller(
              db,
              await staffIn(w[side], staffRole),
              AWAITING,
            );

            expect(answer.ok, answer.message).toBe(true);
            const rows = readRows(readArray(answer.rows[0]?.body));
            expect(rows).toHaveLength(expected[side].length);
            expect(rows).toEqual(expect.arrayContaining(expected[side]));
          }
        }
      }));

    it("counts gifts in two currencies and gives no sum for them", () =>
      inTx(db, async () => {
        const w = await world();

        const euros = await awaitingGift(w.A, [
          { fund: w.relief, amount: 1100 },
        ]);

        await rewriteGift(euros.gift, "currency", "eur");

        const { body } = await summaryAs(await staffIn(w.A, "mobilizer"));

        expect(cards(body).find((card) => card.id === w.relief)).toMatchObject({
          awaitingReview: {
            giftCount: 2,
            amountCents: null,
            currencies: ["eur", "usd"],
          },
        });
      }));

    it("refuses a donor, a missionary, a signed-out request, the service role and staff of another organization", () =>
      inTx(db, async () => {
        const w = await world();
        const mobilizer = await staffIn(w.A, "mobilizer");
        const refused = { ok: false, code: "42501" };

        for (const membership of ["donor", "missionary"]) {
          const member = await person(db, w.A, { link: true });
          await role(db, null);

          const assignment = readRowId(
            (
              await db.query(
                `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active)
                 VALUES ($1, $2, $3::text::authz.membership_role, true) RETURNING id`,
                [member.user, w.A.tenant, membership],
              )
            ).rows[0],
          );

          await expect(
            asCaller(
              db,
              { user: member.user, tenant: w.A.tenant, assignment },
              AWAITING,
            ),
            membership,
          ).resolves.toMatchObject(refused);
        }

        await expect(
          asCaller(db, { ...mobilizer, tenant: w.B.tenant }, AWAITING),
          "a mobilizer of one organization naming the other",
        ).resolves.toMatchObject(refused);
        await expect(
          asCaller(db, mobilizer, AWAITING, [], null),
          "a request that names no organization",
        ).resolves.toMatchObject(refused);

        for (const name of ["anon", "service_role"]) {
          await role(db, name);
          await expect(attempt(db, AWAITING), name).resolves.toMatchObject(
            refused,
          );
          await role(db, null);
        }
      }));

    it("leaves the gift columns the reader sums closed to signed-in users", () =>
      inTx(db, async () => {
        const finance = await staffIn((await seedTwoTenants(db)).A, "finance");

        for (const column of ["currency", "intake_format", "amount"]) {
          await expect(
            asCaller(db, finance, `SELECT ${column} FROM public.staged_gifts`),
            column,
          ).resolves.toMatchObject({ ok: false, code: "42501" });
        }
      }));

    it("still answers every fund with its giving when only the awaiting read is refused, and says those figures are missing rather than zero", () =>
      inTx(db, async () => {
        const w = await world();
        const mobilizer = await staffIn(w.A, "mobilizer");
        const logged = vi.spyOn(console, "error").mockImplementation(() => {});
        await db.query(
          "REVOKE EXECUTE ON FUNCTION public.staff_organization_funds_awaiting_review() FROM authenticated",
        );

        const { status, body, refusals } = await summaryAs(mobilizer);

        expect(status).toBe(200);
        expect(refusals).toEqual([
          "rpc/staff_organization_funds_awaiting_review: 42501 permission denied for function staff_organization_funds_awaiting_review",
        ]);
        expect(cards(body)).toEqual([
          {
            id: w.field,
            awaitingReview: null,
            netGivingCents: 4000,
            giftCount: 1,
            shortcutRank: 1,
          },
          {
            id: w.quiet,
            awaitingReview: null,
            netGivingCents: 0,
            giftCount: 0,
            shortcutRank: 2,
          },
          {
            id: w.relief,
            awaitingReview: null,
            netGivingCents: 0,
            giftCount: 0,
            shortcutRank: null,
          },
        ]);
        expect(logged).toHaveBeenCalledWith(
          "[admin.organization_funds.awaiting_review] Request failed",
          expect.objectContaining({ code: "42501" }),
        );
        logged.mockRestore();
      }));
  },
);
