import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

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
} from "./wp8a-rest2a-harness";
import type { Fixture, GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readCommand,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";
import type { Tables } from "@asym/database/types";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const OWN_FUND_ALIAS = "Partners in the north";
const AUTO_POST = "SELECT public.auto_post_staged_gift($1::uuid) AS r";

const APPROVE =
  "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 2a-worker: the auto-posting worker against every other writer of the gift, in both orders, two sessions, one post whoever wins (real stack, fresh tenants, committed)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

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
      fn: (s1: Client, s2: Client, fx: Fixture) => Promise<T>,
    ): Promise<T> {
      const fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [fx.A.entity],
      );
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });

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
      return await committed(async () =>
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

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        return { intake, paid };
      });

      const row = readStagedGift(await giftOf(db, gift.intake.donationId));

      const rev = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [row.id],
            )
          ).rows[0],
        ).updated_at,
      );

      return { ...gift, id: row.id, rev };
    }

    async function prepareCallerTx(client: Client, who: Staff) {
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

    async function prepareServiceTx(client: Client) {
      await client.query("BEGIN");
      await client.query(
        "SELECT set_config('app.current_tenant_id', '', true)",
      );
      await client.query("SET LOCAL ROLE service_role");
    }

    async function postedOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT posted_by_mode, donor_id, auto_posting_policy_version
             FROM public.posted_gifts WHERE staged_gift_id = $1`,
            [giftId],
          )
        ).rows,
      );
    }

    async function holdReasons(giftId: string) {
      await role(db, null);

      return (
        await db.query(
          "SELECT reason FROM public.staged_gift_holds WHERE staged_gift_id = $1 ORDER BY reason",
          [giftId],
        )
      ).rows.map((r) => readText(readRow(r).reason));
    }

    const answerOf = (a: Awaited<ReturnType<typeof launch>>) =>
      a.ok ? readCommand(a.rows[0]) : null;

    async function race(
      leader: Client,
      follower: Client,
      lead: () => Promise<void>,
      follow: () => Promise<Awaited<ReturnType<typeof launch>>>,
      between: () => Promise<void> = async () => undefined,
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

    async function workerFund(side: Side, missionaryId: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, 'Field partner fund', $3, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, missionaryId],
          )
        ).rows[0],
      );
    }

    it.each(["worker_first", "approval_first"] as const)(
      "worker vs. a person's approval (%s): one post, the other answers already posted or is refused 23514",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const financeA = await staff(db, fx.A, "finance");
          await settingOn(adminA);

          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 5000 }],
          });

          const workerThenApproval = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  readRow((await s1.query(AUTO_POST, [gift.id])).rows[0]).r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareCallerTx(s2, financeA);

                return await launch(s2, APPROVE, [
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
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
          };

          const approvalThenWorker = async () => {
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

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "already_posted",
            });
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({ posted_by_mode: "human" }),
            ]);
          };

          await (order === "worker_first"
            ? workerThenApproval()
            : approvalThenWorker());
        }),
    );

    it.each(["worker_first", "relink_first"] as const)(
      "worker vs. relink (%s): one post; a relink committed first is what the worker posts, a relink after the post is refused 23514",
      (order) =>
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

          const relink = (client: Client) =>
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

          const workerThenRelink = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                await s1.query(AUTO_POST, [gift.id]);
              },
              async () => {
                await prepareCallerTx(s2, financeA);

                return await relink(s2);
              },
            );

            expect(waited).toBe(true);
            expect(followed).toMatchObject({ ok: false, code: "23514" });
            const [posted, ...more] = await postedOf(gift.id);
            expect(more).toEqual([]);
            expect(posted).toMatchObject({ posted_by_mode: "auto" });
            expect(must(posted).donor_id).not.toBe(target);
          };

          const relinkThenWorker = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, financeA);
                expect((await relink(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "posted" });
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({
                posted_by_mode: "auto",
                donor_id: target,
              }),
            ]);
          };

          await (order === "worker_first"
            ? workerThenRelink()
            : relinkThenWorker());
        }),
    );

    describe.each(["direct_line", "fund_line"] as const)("%s", (form) => {
      describe.each(["restriction", "split"] as const)("%s", (first) => {
        it(`a ${form} re-split racing restriction records one current hold when ${first} commits first`, () =>
          withTwoSessions(async (a, b, fx) => {
            const admin = await staff(db, fx.A, "admin");
            const manager = await staff(db, fx.A, "finance");
            const w = await worker(db, fx.A, "standard", OWN_FUND_ALIAS);

            const party = readRow(
              (
                await db.query(
                  "SELECT party_id FROM public.missionaries WHERE id=$1",
                  [w],
                )
              ).rows[0],
            ).party_id;

            const target =
              form === "fund_line"
                ? { fund_id: await workerFund(fx.A, w) }
                : { missionary_id: w };

            const gift = await committedPaidGift(fx.A, {
              lines: [{ amount: 6000 }],
            });

            const split = async (c: Client) => {
              await prepareCallerTx(c, manager);

              return await launch(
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

            const restrict = async (c: Client) => {
              await prepareCallerTx(c, admin);

              return await launch(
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
                expect(done.ok, done.ok ? undefined : done.message).toBe(true);
              },
              () => follow(b),
            );

            expect(result.waited).toBe(true);
            expect(
              result.followed.ok,
              result.followed.ok ? undefined : result.followed.message,
            ).toBe(true);
            await expect(holdReasons(gift.id)).resolves.toEqual([
              "restricted_worker",
            ]);
            await expect(postedOf(gift.id)).resolves.toEqual([]);
          }));
      });
    });

    describe.each(["direct", "fund"] as const)("%s", (form) => {
      describe.each(["approve", "restrict"] as const)("%s", (first) => {
        it(`manual approval racing ${form} restriction holds or reissues when ${first} commits first (D-18, AL-2681 RC1-9: the first target is released, not held)`, () =>
          withTwoSessions(async (a, b, fx) => {
            const admin = await staff(db, fx.A, "admin");
            const manager = await staff(db, fx.A, "finance");

            const w = await worker(db, fx.A, "standard", OWN_FUND_ALIAS);

            const party = readRow(
              (
                await db.query(
                  "SELECT party_id FROM public.missionaries WHERE tenant_id=$1 AND id=$2",
                  [fx.A.tenant, w],
                )
              ).rows[0],
            ).party_id;

            const line =
              form === "fund"
                ? { fund: await workerFund(fx.A, w) }
                : { missionary: w };

            const gift = await committedPaidGift(fx.A, {
              lines: [{ ...line, amount: 4500 }],
            });

            const approve = async (c: Client) => {
              await prepareCallerTx(c, manager);

              return await launch(c, APPROVE, [
                fx.A.tenant,
                gift.id,
                gift.rev,
                randomUUID(),
                "Approved by finance",
              ]);
            };

            const restrict = async (c: Client) => {
              await prepareCallerTx(c, admin);

              return await launch(
                c,
                "SELECT public.restrict_worker_publication($1,$2,'high_risk',NULL,true,'Field restriction') AS r",
                [fx.A.tenant, party],
              );
            };

            const lead = first === "approve" ? approve : restrict;
            const follow = first === "approve" ? restrict : approve;

            const result = await race(
              a,
              b,
              async () => {
                const done = await lead(a);
                expect(done.ok, done.ok ? undefined : done.message).toBe(true);
              },
              () => follow(b),
            );

            expect(result.waited).toBe(true);

            const expectRestrictedGift = async () => {
              expect(result.followed.ok).toBe(false);
              await expect(holdReasons(gift.id)).resolves.toEqual([
                "restricted_worker",
              ]);
              await expect(postedOf(gift.id)).resolves.toEqual([]);
            };

            const expectReissuedReceipt = async () => {
              expect(
                result.followed.ok,
                result.followed.ok ? undefined : result.followed.message,
              ).toBe(true);
              await expect(postedOf(gift.id)).resolves.toHaveLength(1);
              expect(
                (
                  await db.query(
                    "SELECT count(*) FILTER (WHERE q.previous_facts_id IS NOT NULL)::int AS label, count(*) FILTER (WHERE q.previous_facts_id IS NULL AND q.mail_reason='first' AND q.mail_disposition IS NULL)::int AS first, count(*)::int AS total FROM private.receipt_reissues q JOIN public.posted_gifts g ON g.id=q.posted_gift_id WHERE q.tenant_id=$1 AND g.staged_gift_id=$2",
                    [fx.A.tenant, gift.id],
                  )
                ).rows[0],
              ).toEqual({ label: 1, first: 1, total: 2 });
            };

            await (first === "restrict"
              ? expectRestrictedGift()
              : expectReissuedReceipt());
          }));
      });
    });

    it.each(["worker_first", "review_first"] as const)(
      "worker vs. review and re-split (%s): one post; a review committed first is what the worker posts, a review after the post is refused 23514",
      (order) =>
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

          const review = (client: Client) =>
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
              await db.query<
                Pick<Tables<"posted_gift_lines">, "missionary_id"> & {
                  amount: number;
                }
              >(
                `SELECT l.amount::int AS amount, l.missionary_id
                   FROM public.posted_gift_lines AS l
                   JOIN public.posted_gifts AS p ON p.id = l.posted_gift_id
                  WHERE p.staged_gift_id = $1
                  ORDER BY l.line_number`,
                [gift.id],
              )
            ).rows;
          };

          const workerThenReview = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                await s1.query(AUTO_POST, [gift.id]);
              },
              async () => {
                await prepareCallerTx(s2, financeA);

                return await review(s2);
              },
            );

            expect(waited).toBe(true);
            expect(followed).toMatchObject({ ok: false, code: "23514" });
            await expect(postedLines()).resolves.toEqual([
              { amount: 6000, missionary_id: null },
            ]);
          };

          const reviewThenWorker = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, financeA);
                expect((await review(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "posted" });
            await expect(postedLines()).resolves.toEqual([
              { amount: 3500, missionary_id: null },
              { amount: 2500, missionary_id: workerA },
            ]);
          };

          await (order === "worker_first"
            ? workerThenReview()
            : reviewThenWorker());

          await expect(postedOf(gift.id)).resolves.toHaveLength(1);
        }),
    );

    describe.each([
      ["worker_line", "worker_first"],
      ["worker_line", "restriction_first"],
      ["fund_line", "worker_first"],
      ["fund_line", "restriction_first"],
    ] as const)("%s", (form, order) => {
      it(`worker vs. restrict_worker_publication, a gift to the worker ${form === "fund_line" ? "through their own fund" : "by name"} (${order}): a restriction committed first keeps the gift with a person (hold recorded, no post); a post committed first stands and the restriction then commits`, () =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          await settingOn(adminA);

          const workerA = await worker(db, fx.A, "standard", OWN_FUND_ALIAS);

          const party = readText(
            readRow(
              (
                await db.query(
                  "SELECT party_id FROM public.missionaries WHERE id = $1",
                  [workerA],
                )
              ).rows[0],
            ).party_id,
          );

          const gift = await committedPaidGift(fx.A, {
            lines: [
              form === "fund_line"
                ? { fund: await workerFund(fx.A, workerA), amount: 3600 }
                : { missionary: workerA, amount: 3600 },
            ],
          });

          const restrict = (client: Client) =>
            launch(
              client,
              "SELECT public.restrict_worker_publication($1, $2, 'high_risk', NULL, NULL, 'Field risk raised') AS r",
              [fx.A.tenant, party],
            );

          const restrictThenPost = async () => {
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

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "held",
              recorded: [],
            });
            await expect(postedOf(gift.id)).resolves.toEqual([]);
            await expect(holdReasons(gift.id)).resolves.toEqual([
              "restricted_worker",
            ]);
          };

          const postThenRestrict = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  readRow((await s1.query(AUTO_POST, [gift.id])).rows[0]).r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareCallerTx(s2, adminA);

                return await restrict(s2);
              },
            );

            expect(waited).toBe(true);
            expect(followed.ok).toBe(true);
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
            await expect(holdReasons(gift.id)).resolves.toEqual([]);
          };

          await (order === "restriction_first"
            ? restrictThenPost()
            : postThenRestrict());
        }));
    });

    it.each(["worker_first", "defer_first"] as const)(
      "worker vs. a deferred refund (%s): first commit wins; a deferral first leaves the gift waiting with no hold, a post first stands and the deferral then commits",
      (order) =>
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
            client: Client,
            claim: Awaited<ReturnType<typeof storeAndClaimRefund>>,
          ) =>
            launch(client, "SELECT public.defer_payment_event($1, $2) AS r", [
              claim.refund.id,
              claim.claimed.attempt,
            ]);

          const deferThenPost = async () => {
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

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "waiting",
              waiting_on: "deferred_event",
            });
            await expect(postedOf(gift.id)).resolves.toEqual([]);
            await expect(holdReasons(gift.id)).resolves.toEqual([]);
          };

          const postThenDefer = async () => {
            let claim: Awaited<ReturnType<typeof storeAndClaimRefund>>;

            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  readRow((await s1.query(AUTO_POST, [gift.id])).rows[0]).r,
                ).toMatchObject({ outcome: "posted" });
              },
              async () => {
                await prepareServiceTx(s2);

                return await defer(s2, claim);
              },
              async () => {
                claim = await storeAndClaimRefund();
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({ outcome: "deferred" });
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({ posted_by_mode: "auto" }),
            ]);
          };

          await (order === "defer_first" ? deferThenPost() : postThenDefer());
        }),
    );

    async function postedWorkerReceipt(side: Side) {
      const admin = await staff(db, side, "admin");
      await settingOn(admin);
      const workerId = await worker(db, side, "standard");

      const gift = await committedPaidGift(side, {
        lines: [{ missionary: workerId, amount: 2500 }],
      });

      await committed(async () => {
        await db.query("SET LOCAL ROLE service_role");
        expect(
          readCommand((await db.query(AUTO_POST, [gift.id])).rows[0]).outcome,
        ).toBe("posted");
      });

      const receipt = readRow(
        (
          await db.query(
            `SELECT f.id AS facts,f.posted_gift_id AS posted,r.id AS file,m.party_id AS party
           FROM public.posted_gifts g JOIN public.gift_receipt_facts f ON (f.tenant_id,f.posted_gift_id)=(g.tenant_id,g.id)
           JOIN public.gift_receipt_files r ON (r.tenant_id,r.facts_id)=(f.tenant_id,f.id)
           JOIN public.missionaries m ON m.tenant_id=g.tenant_id AND m.id=$2 WHERE g.staged_gift_id=$1`,
            [gift.id, workerId],
          )
        ).rows[0],
      );

      const restrict = async (client: Client) => {
        await prepareCallerTx(client, admin);

        return await launch(
          client,
          "SELECT public.restrict_worker_publication($1,$2,'high_risk',NULL,true,'Safety review') AS r",
          [side.tenant, receipt.party],
        );
      };

      return {
        facts: readText(receipt.facts),
        posted: readText(receipt.posted),
        file: readText(receipt.file),
        restrict,
      };
    }

    it.each([true, false])(
      "serializes restriction and render completion, restriction first %s",
      (restrictionFirst) =>
        withTwoSessions(async (s1, s2, fx) => {
          const receipt = await postedWorkerReceipt(fx.A);
          await db.query(
            "UPDATE public.gift_receipt_files SET created_at='1900-01-01' WHERE id=$1",
            [receipt.file],
          );

          const claim = readCommand(
            (await db.query("SELECT public.gift_receipt_file_claim(1, 4) AS r"))
              .rows[0],
          );

          if (!Array.isArray(claim.rows)) {
            throw new TypeError("Expected receipt file claims");
          }

          const file = readRow(claim.rows[0]);

          expect(file.id).toBe(receipt.file);
          await db.query(
            "INSERT INTO storage.objects(bucket_id,name,metadata) VALUES ('gift-files',$1,'{\"size\":50}')",
            [file.storage_key],
          );

          const finish = async (client: Client) => {
            await prepareServiceTx(client);

            return await launch(
              client,
              "SELECT public.gift_receipt_file_finish($1,$2,$3,50) AS r",
              [file.id, file.claim_token, "b".repeat(64)],
            );
          };

          const expectFileOutcome = (
            attempt: Awaited<ReturnType<typeof launch>>,
            outcome: "ready" | "stale_claim",
          ) => {
            expect(answerOf(attempt)).toEqual({ outcome });
          };

          const first = restrictionFirst ? receipt.restrict : finish;
          const second = restrictionFirst ? finish : receipt.restrict;

          const result = await race(
            s1,
            s2,
            async () => {
              const a = await first(s1);
              expect(a.ok, a.ok ? undefined : a.message).toBe(true);

              if (!restrictionFirst) {
                expectFileOutcome(a, "ready");
              }
            },
            () => second(s2),
          );

          expect(result.waited).toBe(true);
          expect(
            result.followed.ok,
            result.followed.ok ? undefined : result.followed.message,
          ).toBe(true);

          if (restrictionFirst) {
            expectFileOutcome(result.followed, "stale_claim");
          }

          expect(
            (
              await db.query(
                "SELECT public.receipt_file_reissue_pending(r) AS held FROM public.gift_receipt_files r WHERE id=$1",
                [file.id],
              )
            ).rows,
          ).toEqual([{ held: true }]);
          expect(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM private.receipt_reissues WHERE previous_facts_id=$1",
                [receipt.facts],
              )
            ).rows,
          ).toEqual([{ n: 1 }]);
        }),
    );

    it.each([true, false])(
      "financial succession and the file worker keep the latest money and permitted name, financial first %s",
      (financialFirst) =>
        withTwoSessions(async (s1, s2, fx) => {
          const receipt = await postedWorkerReceipt(fx.A);
          expect((await receipt.restrict(s1)).ok).toBe(true);
          await s1.query("COMMIT");

          const financial = async (client: Client) => {
            await client.query("BEGIN");
            await client.query(
              "SELECT pg_advisory_xact_lock(hashtextextended($1::text,2681))",
              [receipt.posted],
            );

            return await launch(
              client,
              `INSERT INTO public.gift_receipt_facts(tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,
              facts_version,fact_reason,donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,
              currency,gift_date,total_amount_cents,tax_deductible_amount_cents,issued_at,lines_snapshot)
              SELECT tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version+1,'correction',donor_legal_name,
              donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,1700,1700,issued_at,
              jsonb_set(jsonb_set(lines_snapshot,'{0,amount_cents}','1700'),'{0,label}',to_jsonb('Former name'::text))
              FROM public.gift_receipt_facts WHERE tenant_id=$1 AND posted_gift_id=$2
              ORDER BY facts_version DESC LIMIT 1 RETURNING id`,
              [fx.A.tenant, receipt.posted],
            );
          };

          const process = async (client: Client) => {
            await client.query("BEGIN");

            return await launch(
              client,
              "SELECT private.process_receipt_reissues(25)",
            );
          };

          const first = financialFirst ? financial : process;
          const second = financialFirst ? process : financial;

          const result = await race(
            s1,
            s2,
            async () => {
              const a = await first(s1);
              expect(a.ok, a.ok ? undefined : a.message).toBe(true);
            },
            () => second(s2),
          );

          expect(result.waited).toBe(true);
          expect(
            result.followed.ok,
            result.followed.ok ? undefined : result.followed.message,
          ).toBe(true);
          await db.query("SELECT private.process_receipt_reissues(25)");

          const rows = readRows(
            (
              await db.query(
                "SELECT fact_reason, total_amount_cents::int AS cents,lines_snapshot->0->>'label' AS label FROM public.gift_receipt_facts WHERE tenant_id=$1 AND posted_gift_id=$2 ORDER BY facts_version",
                [fx.A.tenant, receipt.posted],
              )
            ).rows,
          );

          expect(rows.at(-1)).toEqual({
            fact_reason: "worker_restricted",
            cents: 1700,
            label: "Project",
          });
          expect(
            rows.filter(
              (r) => r.cents === 1700 && r.fact_reason === "worker_restricted",
            ),
          ).toHaveLength(1);

          const installed = readBoolean(
            readRow(
              (
                await db.query(
                  "SELECT to_regprocedure('private.posted_receipt_claim_current(uuid,uuid)') IS NOT NULL AS installed",
                )
              ).rows[0],
            ).installed,
          );

          const verifyClaimPermissions = async () => {
            const proof = await db.query(
              `SELECT f.fact_reason,private.posted_receipt_claim_current($1,f.id) AS allowed,
              private.posted_receipt_claim_current($3,f.id) AS foreign_allowed
              FROM public.gift_receipt_facts f WHERE f.tenant_id=$1 AND f.posted_gift_id=$2 ORDER BY f.facts_version`,
              [fx.A.tenant, receipt.posted, fx.B.tenant],
            );

            const permissions = readRows(proof.rows);
            expect(
              permissions.slice(0, -1).every((f) => !readBoolean(f.allowed)),
            ).toBe(true);
            expect(permissions.at(-1)).toEqual({
              fact_reason: "worker_restricted",
              allowed: true,
              foreign_allowed: false,
            });
            expect(
              permissions.every((f) => !readBoolean(f.foreign_allowed)),
            ).toBe(true);
          };

          if (installed) {
            await verifyClaimPermissions();
          }
        }),
    );

    it.each(["worker_first", "off_first"] as const)(
      "worker vs. the setting turned off (%s): turned off first means no post; a post first stands under the version it read, and the setting then goes off",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");
          const on = await settingOn(adminA);
          expect(on.auto_posting_version).toBe(2);

          const gift = await committedPaidGift(fx.A, {
            lines: [{ amount: 4700 }],
          });

          const off = (client: Client) =>
            launch(
              client,
              "SELECT public.set_auto_posting_enabled($1, false, $2) AS r",
              [fx.A.tenant, "Every gift back to a person"],
            );

          const disableThenPost = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareCallerTx(s1, adminA);
                expect((await off(s1)).ok).toBe(true);
              },
              async () => {
                await prepareServiceTx(s2);

                return await launch(s2, AUTO_POST, [gift.id]);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              outcome: "auto_posting_off",
            });
            await expect(postedOf(gift.id)).resolves.toEqual([]);
          };

          const postThenDisable = async () => {
            const { waited, followed } = await race(
              s1,
              s2,
              async () => {
                await prepareServiceTx(s1);
                expect(
                  readRow((await s1.query(AUTO_POST, [gift.id])).rows[0]).r,
                ).toMatchObject({
                  outcome: "posted",
                  auto_posting_policy_version: 2,
                });
              },
              async () => {
                await prepareCallerTx(s2, adminA);

                return await off(s2);
              },
            );

            expect(waited).toBe(true);
            expect(answerOf(followed)).toMatchObject({
              auto_posting_enabled: false,
              auto_posting_version: 3,
            });
            await expect(postedOf(gift.id)).resolves.toEqual([
              expect.objectContaining({
                posted_by_mode: "auto",
                auto_posting_policy_version: 2,
              }),
            ]);
          };

          await (order === "off_first" ? disableThenPost() : postThenDisable());
        }),
    );
  },
);
