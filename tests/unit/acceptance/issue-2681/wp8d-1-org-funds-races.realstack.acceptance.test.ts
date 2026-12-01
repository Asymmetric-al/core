import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  asCaller,
  begin,
  beginArgs,
  begun,
  blockedBy,
  claim,
  feeFund,
  giftOf,
  launch,
  outcomeOf,
  paymentIntent,
  pidOf,
  report,
  role,
  staff,
  storeEvent,
  twoSessions,
  uniqueEmail,
  work,
  type Staff,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const R1_MESSAGE =
  "This fund has received a gift. Close this fund and open another to use a different restriction class.";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: two-session concurrency proofs for R1, R2, B1 seventh pin, and concurrent Legal Entity creation (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    async function commitAsCaller(
      who: Staff,
      sql: string,
      params: unknown[] = [],
    ) {
      await db.query("BEGIN");
      try {
        const res = outcomeOf(await asCaller(db, who, sql, params));
        await db.query("COMMIT");
        return res;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function commitBegin(args: Parameters<typeof begin>[1]) {
      await db.query("BEGIN");
      try {
        const res = begun(await begin(db, args));
        await db.query("COMMIT");
        return res;
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function commitWork(fn: () => Promise<void>) {
      await db.query("BEGIN");
      try {
        await fn();
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function setCallerSession(client: pg.Client, who: Staff) {
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({ sub: who.user, role: "authenticated" }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    it("R1 race (both orders): class edit waits behind first gift and refuses with R1 text; when class edit commits first, posted receipt records new class", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await feeFund(db, fx.A);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '11-2233445' WHERE id = $1",
          [fx.A.entity],
        );

        const fundA = (
          await commitAsCaller(
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Race R1 Fund A', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          )
        ).id as string;

        const pid2 = await pidOf(s2);
        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");
        await s1.query(
          BEGIN_SQL,
          beginArgs({
            host: hosts.site,
            lines: [{ fund: fundA, amount: 2500 }],
          }),
        );

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);
        const pendingEdit = launch(
          s2,
          "SELECT public.update_organization_fund($1, $2, 'Race R1 Fund A', NULL, 'purpose_restricted') AS r",
          [fx.A.tenant, fundA],
        );
        expect(await blockedBy(db, pid2)).toBe(true);

        await s1.query("COMMIT");
        const editResult = await pendingEdit;
        await s2.query("ROLLBACK");

        expect(editResult.ok).toBe(false);
        if (!editResult.ok) {
          expect(editResult.code).toBe("23514");
          expect(editResult.message).toBe(R1_MESSAGE);
        }

        const fundB = (
          await commitAsCaller(
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Race R1 Fund B', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          )
        ).id as string;

        const pid1 = await pidOf(s1);
        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);
        await s2.query(
          "SELECT public.update_organization_fund($1, $2, 'Race R1 Fund B', NULL, 'purpose_restricted') AS r",
          [fx.A.tenant, fundB],
        );

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");
        const pendingGift = launch(
          s1,
          BEGIN_SQL,
          beginArgs({
            host: hosts.site,
            lines: [{ fund: fundB, amount: 3500 }],
            contact: {
              email: uniqueEmail("r1rev"),
              first_name: "Ada",
              last_name: "Byron",
            },
          }),
        );
        expect(await blockedBy(db, pid1)).toBe(true);

        await s2.query("COMMIT");
        const giftResult = await pendingGift;
        await s1.query("COMMIT");

        expect(giftResult.ok).toBe(true);
        if (giftResult.ok) {
          const intake = giftResult.rows[0]!.r as {
            donation_id: string;
            operation_id: string;
          };
          let postedFactId = "";
          await commitWork(async () => {
            const pi = paymentIntent();
            const cl = await claim(db, intake.operation_id);
            await report(db, intake.operation_id, cl.attempt as number, {
              result: "succeeded",
              provider_object_id: pi,
            });
            const ev = await storeEvent(db, fx.A, {
              pi,
              amount: 3500,
              metadata: {
                asym_operation: intake.operation_id,
                asym_intake: intake.donation_id,
              },
            });
            expect((await work(db, ev.id)).outcome).toBe("applied");
            const staged = (await giftOf(db, intake.donation_id))!;
            await role(db, null);
            const upd = (
              await db.query(
                "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                [staged.id],
              )
            ).rows[0].u as string;
            const posted = outcomeOf(
              await asCaller(
                db,
                financeA,
                "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
                [
                  fx.A.tenant,
                  staged.id,
                  upd,
                  randomUUID(),
                  "Post after R1 class edit committed first",
                ],
              ),
            );
            postedFactId = posted.receipt_fact_id as string;
          });
          await role(db, null);
          const snap = (
            await db.query(
              "SELECT lines_snapshot FROM public.gift_receipt_facts WHERE id = $1",
              [postedFactId],
            )
          ).rows[0].lines_snapshot as Array<Record<string, unknown>>;
          expect(snap[0]).toMatchObject({
            fund_id: fundB,
            restriction_class: "purpose_restricted",
          });
        }
      }));

    it("R2 race: begun gift stages, reviews (keeping intake fund), and posts once after close; concurrent intake waiting on close fails target_not_found", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await feeFund(db, fx.A);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '11-2233445' WHERE id = $1",
          [fx.A.entity],
        );

        const orgFund = (
          await commitAsCaller(
            adminA,
            "SELECT public.create_organization_fund($1, $2, 'Race R2 Fund', 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity],
          )
        ).id as string;

        const begunGift = await commitBegin({
          host: hosts.site,
          lines: [{ fund: orgFund, amount: 4000 }],
          contact: {
            email: uniqueEmail("r2donor"),
            first_name: "Katherine",
            last_name: "Johnson",
          },
        });

        const pid2 = await pidOf(s2);
        await s1.query("BEGIN");
        await setCallerSession(s1, adminA);
        await s1.query(
          "SELECT public.close_organization_fund($1, $2, 'Closing while new gift races') AS r",
          [fx.A.tenant, orgFund],
        );

        await s2.query("BEGIN");
        await s2.query("SET LOCAL ROLE service_role");
        const racingNewGift = launch(
          s2,
          BEGIN_SQL,
          beginArgs({
            host: hosts.site,
            lines: [{ fund: orgFund, amount: 1500 }],
          }),
        );
        expect(await blockedBy(db, pid2)).toBe(true);

        await s1.query("COMMIT");
        const racedResult = await racingNewGift;
        await s2.query("ROLLBACK");

        expect(racedResult.ok).toBe(false);
        if (!racedResult.ok) {
          expect(racedResult.code).toBe("22023");
          expect(racedResult.message).toBe("target_not_found");
        }

        let postedGiftId = "";
        await commitWork(async () => {
          const pi = paymentIntent();
          const cl = await claim(db, begunGift.operation_id);
          await report(db, begunGift.operation_id, cl.attempt as number, {
            result: "succeeded",
            provider_object_id: pi,
          });
          const ev = await storeEvent(db, fx.A, {
            pi,
            amount: 4000,
            metadata: {
              asym_operation: begunGift.operation_id,
              asym_intake: begunGift.donation_id,
            },
          });
          expect((await work(db, ev.id)).outcome).toBe("applied");

          const staged = (await giftOf(db, begunGift.donation_id))!;
          const readUpd = async () => {
            await role(db, null);
            return (
              await db.query(
                "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                [staged.id],
              )
            ).rows[0].u as string;
          };

          outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                JSON.stringify([{ fund_id: orgFund, amount: 4000 }]),
                await readUpd(),
                "Review keeping closed intake fund",
              ],
            ),
          );

          const posted = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                await readUpd(),
                randomUUID(),
                "Post begun gift after close",
              ],
            ),
          );
          postedGiftId = posted.posted_gift_id as string;
        });
        expect(postedGiftId).toBeTruthy();

        const lines = (
          await db.query(
            "SELECT fund_id, amount::int FROM public.posted_gift_lines WHERE posted_gift_id = $1",
            [postedGiftId],
          )
        ).rows;
        expect(lines).toEqual([{ fund_id: orgFund, amount: 4000 }]);
      }));

    it("B1 race: at 5 pins, two concurrent pin_organization_fund calls serialize on org_fund_pins; 6th commits and 7th is refused (never 7 rows)", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const adminA = await staff(db, fx.A, "admin");
        const ids: string[] = [];
        for (let i = 1; i <= 7; i += 1) {
          const created = await commitAsCaller(
            adminA,
            "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity, `Pin Race Fund ${i}`],
          );
          ids.push(created.id as string);
        }
        await commitAsCaller(
          adminA,
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, ids.slice(0, 5)],
        );

        const pid2 = await pidOf(s2);
        await s1.query("BEGIN");
        await setCallerSession(s1, adminA);
        const r1 = await s1.query(
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[5]],
        );
        expect(r1.rows[0].r.shortcut_rank).toBe(6);

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);
        const pendingPin7 = launch(
          s2,
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[6]],
        );
        expect(await blockedBy(db, pid2)).toBe(true);

        await s1.query("COMMIT");
        const res7 = await pendingPin7;
        await s2.query("ROLLBACK");

        expect(res7.ok).toBe(false);
        if (!res7.ok) {
          expect(res7.code).toBe("23514");
          expect(res7.message).toBe("fund_shortcut_cap_exceeded");
        }

        const count = (
          await db.query(
            "SELECT count(*)::int AS n FROM public.funds WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL",
            [fx.A.tenant],
          )
        ).rows[0].n as number;
        expect(count).toBe(6);
      }));

    it("B3 race: two concurrent Legal Entity creations for the same tenant each commit atomically with their own Fee cover and hidden starter org fund", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        await s1.query("BEGIN");
        const e1 = (
          await s1.query(
            "SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Concurrent Entity One', 'US', 'usd', 'Concurrent Entity One Inc.')",
            [fx.A.tenant],
          )
        ).rows[0] as {
          legal_entity_id: string;
          fee_cover_fund_id: string;
          starter_fund_id: string;
        };

        await s2.query("BEGIN");
        const e2 = (
          await s2.query(
            "SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Concurrent Entity Two', 'US', 'usd', 'Concurrent Entity Two Inc.')",
            [fx.A.tenant],
          )
        ).rows[0] as {
          legal_entity_id: string;
          fee_cover_fund_id: string;
          starter_fund_id: string;
        };

        await s1.query("COMMIT");
        await s2.query("COMMIT");

        expect(e1.legal_entity_id).not.toBe(e2.legal_entity_id);
        expect(e1.fee_cover_fund_id).not.toBe(e2.fee_cover_fund_id);
        expect(e1.starter_fund_id).not.toBe(e2.starter_fund_id);

        const starters = (
          await db.query(
            `SELECT id, legal_entity_id, fund_kind, public_visibility, restriction_class
               FROM public.funds
              WHERE id = ANY($1::uuid[])
              ORDER BY id`,
            [[e1.starter_fund_id, e2.starter_fund_id]],
          )
        ).rows;
        expect(starters).toHaveLength(2);
        for (const row of starters) {
          expect(row).toMatchObject({
            fund_kind: "organization",
            public_visibility: "hidden",
            restriction_class: "unrestricted",
          });
        }
      }));
  },
);
