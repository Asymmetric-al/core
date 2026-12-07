import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  claimEvent,
  existingDonor,
  giftIntake,
  giftOf,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
  type Fixture,
  type GiftOptions,
  type Row,
  type Side,
  type Staff,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const AUTO_POST = "SELECT public.auto_post_staged_gift($1::uuid) AS r";
const APPROVE =
  "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 2a-worker: the auto-posting worker against every other writer of the gift, in both orders, two sessions, one post whoever wins (real stack, fresh tenants, committed)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the auto-posting races");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function withTwoSessions<T>(
      fn: (s1: pg.Client, s2: pg.Client, fx: Fixture) => Promise<T>,
    ): Promise<T> {
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [fx.A.entity],
      );
      const s1 = new pg.Client({ connectionString: ADMIN_URL });
      const s2 = new pg.Client({ connectionString: ADMIN_URL });
      try {
        await Promise.all([s1.connect(), s2.connect()]);
        return await fn(s1, s2, fx);
      } finally {
        await Promise.allSettled([s1.end(), s2.end()]);
        await db.query(
          "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE tenant_id = ANY($1::uuid[])",
          [[fx.A.tenant, fx.B.tenant]],
        );
        await removeTwoTenants(db, fx);
      }
    }

    async function committed<T>(fn: () => Promise<T>): Promise<T> {
      await db.query("BEGIN");
      try {
        const result = await fn();
        await db.query("COMMIT");
        return result;
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    async function settingOn(admin: Staff) {
      return committed(async () =>
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
            [admin.tenant, "Clean online gifts post themselves"],
          ),
        ),
      );
    }

    async function committedPaidGift(side: Side, options: GiftOptions) {
      const gift = await committed(async () => {
        const intake = await giftIntake(db, side, options);
        const paid = await pay(db, intake);
        await role(db, null);
        for (const statement of GUARD_TEST_REVOKES) await db.query(statement);
        return { intake, paid };
      });
      const row = (await giftOf(db, gift.intake.donationId))!;
      const rev = (
        await db.query(
          "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
          [row.id],
        )
      ).rows[0]!.updated_at as string;
      return { ...gift, id: row.id as string, rev };
    }

    async function prepareCallerTx(client: pg.Client, who: Staff) {
      await client.query("BEGIN");
      const sessionId = await fixtureSessionId(
        client,
        "authenticated",
        who.user,
        who.tenant,
      );
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            session_id: sessionId,
            sub: who.user,
            role: "authenticated",
          }),
          JSON.stringify({
            "x-asym-tenant": who.tenant,
            "x-asym-assignment": who.assignment,
          }),
        ],
      );
      await client.query("SET LOCAL ROLE authenticated");
    }

    async function prepareServiceTx(client: pg.Client) {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.current_tenant_id', '', true)",
      );
      await client.query("SET LOCAL ROLE service_role");
    }

    async function postedOf(giftId: string) {
      await role(db, null);
      return (
        await db.query(
          `SELECT posted_by_mode, donor_id, auto_posting_policy_version
             FROM public.posted_gifts WHERE staged_gift_id = $1`,
          [giftId],
        )
      ).rows as Row[];
    }

    async function holdReasons(giftId: string) {
      await role(db, null);
      return (
        await db.query(
          "SELECT reason FROM public.staged_gift_holds WHERE staged_gift_id = $1 ORDER BY reason",
          [giftId],
        )
      ).rows.map((r) => r.reason as string);
    }

    const answerOf = (a: Awaited<ReturnType<typeof launch>>) =>
      a.ok ? (a.rows[0]!.r as Record<string, unknown>) : null;

    async function race(
      leader: pg.Client,
      follower: pg.Client,
      lead: () => Promise<unknown>,
      follow: () => Promise<Awaited<ReturnType<typeof launch>>>,
      between: () => Promise<unknown> = async () => undefined,
    ) {
      const followerPid = await pidOf(follower);
      await lead();
      await between();
      const pending = follow();
      const waited = await blockedBy(db, followerPid);
      await leader.query("COMMIT");
      const followed = await pending;
      await follower.query(followed.ok ? "COMMIT" : "ROLLBACK");
      return { waited, followed };
    }

    for (const order of ["worker_first", "approval_first"] as const) {
      it(`worker vs. a person's approval (${order}): one post, the other answers already posted or is refused 23514`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const financeA = await staff(db, fx.A, "finance");
          await settingOn(adminA);
          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 5000 }],
          });

          if (order === "worker_first") {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  (await s1.query(AUTO_POST, [gift.id])).rows[0]!.r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareCallerTx(s2, financeA);
                return launch(s2, APPROVE, [
                  fx.A.tenant,
                  gift.id,
                  gift.rev,
                  randomUUID(),
                  "Approve after the worker",
                ]);
              },
            );
            expect(waited).toBe(true);
            expect(followed).toMatchObject({ ok: false, code: "23514" });
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
          } else {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, financeA);
                await s1.query(APPROVE, [
                  fx.A.tenant,
                  gift.id,
                  gift.rev,
                  randomUUID(),
                  "Approve before the worker",
                ]);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "already_posted",
            });
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({ posted_by_mode: "human" }),
            ]);
          }
        }));
    }

    for (const order of ["worker_first", "relink_first"] as const) {
      it(`worker vs. relink (${order}): one post; a relink committed first is what the worker posts, a relink after the post is refused 23514`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const financeA = await staff(db, fx.A, "finance");
          await settingOn(adminA);
          const target = await existingDonor(db, fx.A, {
            name: "Relink Target",
            email: uniqueEmail("relink"),
          });
          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 4200 }],
          });
          const relink = (client: pg.Client) =>
            launch(
              client,
              "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                target,
                gift.rev,
                "Relinked to the right giver",
              ],
            );

          if (order === "worker_first") {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                await s1.query(AUTO_POST, [gift.id]);
              },
              async () => {
                await prepareCallerTx(s2, financeA);
                return relink(s2);
              },
            );
            expect(waited).toBe(true);
            expect(followed).toMatchObject({ ok: false, code: "23514" });
            const [posted, ...more] = await postedOf(gift.id);
            expect(more).toEqual([]);
            expect(posted).toMatchObject({ posted_by_mode: "auto" });
            expect(posted!.donor_id).not.toBe(target);
          } else {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, financeA);
                expect((await relink(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "posted" });
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({
                posted_by_mode: "auto",
                donor_id: target,
              }),
            ]);
          }
        }));
    }

    for (const form of ["direct_line", "fund_line"] as const) {
      for (const first of ["restriction", "split"] as const) {
        it(`a ${form} re-split racing restriction records one current hold when ${first} commits first`, () =>
          withTwoSessions(async (a, b, fx) => {
            const admin = await staff(db, fx.A, "admin");
            const manager = await staff(db, fx.A, "finance");
            const w = await worker(db, fx.A, "standard");
            const party = (
              await db.query(
                "SELECT party_id FROM public.missionaries WHERE id=$1",
                [w],
              )
            ).rows[0].party_id;
            const target =
              form === "fund_line"
                ? { fund_id: await workerFund(fx.A, w) }
                : { missionary_id: w };
            const gift = await committedPaidGift(fx.A, {
              lines: [{ amount: 6000 }],
            });
            const split = async (c: pg.Client) => {
              await prepareCallerTx(c, manager);
              return launch(
                c,
                "SELECT public.review_staged_gift_allocations($1,$2,$3::jsonb,$4,$5) AS r",
                [
                  fx.A.tenant,
                  gift.id,
                  JSON.stringify([{ ...target, amount: 6000 }]),
                  gift.rev,
                  "Reviewed allocation",
                ],
              );
            };
            const restrict = async (c: pg.Client) => {
              await prepareCallerTx(c, admin);
              return launch(
                c,
                "SELECT public.restrict_worker_publication($1,$2,'high_risk',NULL,NULL,'Risk changed') AS r",
                [fx.A.tenant, party],
              );
            };
            const lead = first === "restriction" ? restrict : split;
            const follow = first === "restriction" ? split : restrict;
            const result = await race(
              a,
              b,
              async () => {
                const done = await lead(a);
                expect(done.ok, done.message).toBe(true);
              },
              () => follow(b),
            );
            expect(result.waited).toBe(true);
            expect(result.followed.ok, result.followed.message).toBe(true);
            expect(await holdReasons(gift.id)).toEqual(["restricted_worker"]);
            expect(await postedOf(gift.id)).toEqual([]);
          }));
      }
    }

    for (const form of ["direct", "fund"] as const)
      for (const first of ["approve", "restrict"] as const) {
        it(`manual approval racing ${form} restriction holds or reissues when ${first} commits first`, () =>
          withTwoSessions(async (a, b, fx) => {
            const admin = await staff(db, fx.A, "admin"),
              manager = await staff(db, fx.A, "finance");
            const w = await worker(db, fx.A, "standard");
            const party = (
              await db.query(
                "SELECT party_id FROM public.missionaries WHERE tenant_id=$1 AND id=$2",
                [fx.A.tenant, w],
              )
            ).rows[0].party_id;
            const line =
              form === "fund"
                ? { fund: await workerFund(fx.A, w) }
                : { missionary: w };
            const gift = await committedPaidGift(fx.A, {
              lines: [{ ...line, amount: 4500 }],
            });
            const approve = async (c: pg.Client) => {
              await prepareCallerTx(c, manager);
              return launch(c, APPROVE, [
                fx.A.tenant,
                gift.id,
                gift.rev,
                randomUUID(),
                "Approved by finance",
              ]);
            };
            const restrict = async (c: pg.Client) => {
              await prepareCallerTx(c, admin);
              return launch(
                c,
                "SELECT public.restrict_worker_publication($1,$2,'high_risk',NULL,true,'Field restriction') AS r",
                [fx.A.tenant, party],
              );
            };
            const lead = first === "approve" ? approve : restrict,
              follow = first === "approve" ? restrict : approve;
            const result = await race(
              a,
              b,
              async () => {
                const done = await lead(a);
                expect(done.ok, done.message).toBe(true);
              },
              () => follow(b),
            );
            expect(result.waited).toBe(true);
            if (first === "restrict") {
              expect(result.followed.ok).toBe(false);
              expect(await holdReasons(gift.id)).toEqual(["restricted_worker"]);
              expect(await postedOf(gift.id)).toEqual([]);
            } else {
              expect(result.followed.ok, result.followed.message).toBe(true);
              expect(await postedOf(gift.id)).toHaveLength(1);
              expect(
                (
                  await db.query(
                    "SELECT q.previous_facts_id FROM private.receipt_reissues q JOIN public.posted_gifts g ON g.id=q.posted_gift_id WHERE q.tenant_id=$1 AND g.staged_gift_id=$2",
                    [fx.A.tenant, gift.id],
                  )
                ).rowCount,
              ).toBe(1);
            }
          }));
      }

    for (const order of ["worker_first", "review_first"] as const) {
      it(`worker vs. review and re-split (${order}): one post; a review committed first is what the worker posts, a review after the post is refused 23514`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const financeA = await staff(db, fx.A, "finance");
          await settingOn(adminA);
          const workerA = await worker(db, fx.A, "standard");
          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 6000 }],
          });
          const split = JSON.stringify([
            { fund_id: fx.A.fund, amount: 3500 },
            { missionary_id: workerA, amount: 2500 },
          ]);
          const review = (client: pg.Client) =>
            launch(
              client,
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                split,
                gift.rev,
                "Split as the giver asked",
              ],
            );
          const postedLines = async () => {
            await role(db, null);
            return (
              await db.query(
                `SELECT l.amount::int AS amount, l.missionary_id
                   FROM public.posted_gift_lines AS l
                   JOIN public.posted_gifts AS p ON p.id = l.posted_gift_id
                  WHERE p.staged_gift_id = $1
                  ORDER BY l.line_number`,
                [gift.id],
              )
            ).rows;
          };

          if (order === "worker_first") {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                await s1.query(AUTO_POST, [gift.id]);
              },
              async () => {
                await prepareCallerTx(s2, financeA);
                return review(s2);
              },
            );
            expect(waited).toBe(true);
            expect(followed).toMatchObject({ ok: false, code: "23514" });
            expect(await postedLines()).toEqual([
              { amount: 6000, missionary_id: null },
            ]);
          } else {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, financeA);
                expect((await review(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "posted" });
            expect(await postedLines()).toEqual([
              { amount: 3500, missionary_id: null },
              { amount: 2500, missionary_id: workerA },
            ]);
          }
          expect(await postedOf(gift.id)).toHaveLength(1);
        }));
    }

    async function workerFund(side: Side, missionaryId: string) {
      await role(db, null);
      return (
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, 'Field partner fund', $3, 'direct_link_only') RETURNING id`,
          [side.tenant, side.entity, missionaryId],
        )
      ).rows[0].id as string;
    }

    for (const [form, order] of [
      ["worker_line", "worker_first"],
      ["worker_line", "restriction_first"],
      ["fund_line", "worker_first"],
      ["fund_line", "restriction_first"],
    ] as const) {
      it(`worker vs. restrict_worker_publication, a gift to the worker ${form === "fund_line" ? "through their own fund" : "by name"} (${order}): a restriction committed first keeps the gift with a person (hold recorded, no post); a post committed first stands and the restriction then commits`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          await settingOn(adminA);
          const workerA = await worker(db, fx.A, "standard");
          const party = (
            await db.query(
              "SELECT party_id FROM public.missionaries WHERE id = $1",
              [workerA],
            )
          ).rows[0]!.party_id as string;
          const gift = await committedPaidGift(fx.A, {
            lines: [
              form === "fund_line"
                ? { fund: await workerFund(fx.A, workerA), amount: 3600 }
                : { missionary: workerA, amount: 3600 },
            ],
          });
          const restrict = (client: pg.Client) =>
            launch(
              client,
              "SELECT public.restrict_worker_publication($1, $2, 'high_risk', NULL, NULL, 'Field risk raised') AS r",
              [fx.A.tenant, party],
            );

          if (order === "restriction_first") {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, adminA);
                expect((await restrict(s1)).ok).toBe(true);
                await s1.query("RESET ROLE");
                expect(
                  (
                    await s1.query(
                      "SELECT reason FROM public.staged_gift_holds WHERE tenant_id=$1 AND staged_gift_id=$2 AND resolved_at IS NULL",
                      [fx.A.tenant, gift.id],
                    )
                  ).rows,
                ).toEqual([{ reason: "restricted_worker" }]);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "held",
              recorded: [],
            });
            expect(await postedOf(gift.id)).toEqual([]);
            expect(await holdReasons(gift.id)).toEqual(["restricted_worker"]);
          } else {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  (await s1.query(AUTO_POST, [gift.id])).rows[0]!.r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareCallerTx(s2, adminA);
                return restrict(s2);
              },
            );
            expect(waited).toBe(true);
            expect(followed.ok).toBe(true);
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
            expect(await holdReasons(gift.id)).toEqual([]);
          }
        }));
    }

    for (const order of ["worker_first", "defer_first"] as const) {
      it(`worker vs. a deferred refund (${order}): first commit wins; a deferral first leaves the gift waiting with no hold, a post first stands and the deferral then commits`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          await settingOn(adminA);
          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 5500 }],
          });
          const storeAndClaimRefund = () =>
            committed(async () => {
              const refund = await storeEvent(db, fx.A, {
                type: "charge.refunded",
                payload: (e) => ({
                  ...e,
                  data: {
                    object: {
                      id: `ch_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                      object: "charge",
                      amount: 5500,
                      amount_refunded: 5500,
                      currency: "usd",
                      payment_intent: gift.paid.pi,
                      livemode: false,
                    },
                  },
                }),
              });
              const claimed = await claimEvent(db, refund.id);
              return { refund, claimed };
            });
          const defer = (
            client: pg.Client,
            claim: Awaited<ReturnType<typeof storeAndClaimRefund>>,
          ) =>
            launch(client, "SELECT public.defer_payment_event($1, $2) AS r", [
              claim.refund.id,
              claim.claimed.attempt,
            ]);

          if (order === "defer_first") {
            const claim = await storeAndClaimRefund();
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect((await defer(s1, claim)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "waiting",
              waiting_on: "deferred_event",
            });
            expect(await postedOf(gift.id)).toEqual([]);
            expect(await holdReasons(gift.id)).toEqual([]);
          } else {
            let claim: Awaited<ReturnType<typeof storeAndClaimRefund>>;
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  (await s1.query(AUTO_POST, [gift.id])).rows[0]!.r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareServiceTx(s2);
                return defer(s2, claim);
              },
              async () => {
                claim = await storeAndClaimRefund();
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "deferred" });
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
          }
        }));
    }

    for (const order of ["worker_first", "off_first"] as const) {
      it(`worker vs. the setting turned off (${order}): turned off first means no post; a post first stands under the version it read, and the setting then goes off`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const on = await settingOn(adminA);
          expect(on.auto_posting_version).toBe(2);
          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 4700 }],
          });
          const off = (client: pg.Client) =>
            launch(
              client,
              "SELECT public.set_auto_posting_enabled($1, false, $2) AS r",
              [fx.A.tenant, "Every gift back to a person"],
            );

          if (order === "off_first") {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, adminA);
                expect((await off(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);
                return launch(s2, AUTO_POST, [gift.id]);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "auto_posting_off",
            });
            expect(await postedOf(gift.id)).toEqual([]);
          } else {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  (await s1.query(AUTO_POST, [gift.id])).rows[0]!.r,
                ).toMatchObject({
                  outcome: "posted",
                  auto_posting_policy_version: 2,
                });
              },
              async () => {
                await prepareCallerTx(s2, adminA);
                return off(s2);
              },
            );
            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              auto_posting_enabled: false,
              auto_posting_version: 3,
            });
            expect(await postedOf(gift.id)).toEqual([
              expect.objectContaining({
                posted_by_mode: "auto",
                auto_posting_policy_version: 2,
              }),
            ]);
          }
        }));
    }
  },
);
