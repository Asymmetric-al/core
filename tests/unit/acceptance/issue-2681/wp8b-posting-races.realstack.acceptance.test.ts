import { fixtureSessionId } from "../shared/provider-session";
import { createHash, randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  claimEvent,
  existingDonor,
  giftIntake,
  giftOf,
  holdsOf,
  missionary,
  pay,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
} from "./wp8a-rest1-harness";
import type { Fixture, Staff } from "./wp8a-rest1-harness";
import { blockedBy, launch, pidOf } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
  readRow,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 2a: non-worker two-session concurrency races in both orders (real stack, fresh tenants)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in realstack race test");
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
      await Promise.all([s1.connect(), s2.connect()]);

      try {
        return await fn(s1, s2, fx);
      } finally {
        await Promise.allSettled([s1.end(), s2.end()]);
        await removeTwoTenants(db, fx);
      }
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

    async function stagedUpdatedAt(giftId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );
    }

    async function committedPaidGift(
      side: Fixture["A"],
      options: Parameters<typeof giftIntake>[2],
    ) {
      await role(db, null);
      await db.query("BEGIN");

      try {
        const intake = await giftIntake(db, side, options);
        const paid = await pay(db, intake);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");

        const leakedGrant = readRow(
          (
            await db.query(
              "SELECT has_column_privilege('tenant_guard', 'public.donations', 'status', 'INSERT') AS leaked",
            )
          ).rows[0],
        ).leaked;

        expect(leakedGrant).toBe(false);
        const gift = readStagedGift(await giftOf(db, intake.donationId));
        const rev = await stagedUpdatedAt(gift.id);

        return { intake, paid, gift, rev };
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        throw error;
      }
    }

    it.each(["first_wins", "second_wins"] as const)(
      "two concurrent approvals (%s): one posts, other refuses 23514, never two posts",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");

          const { gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 5000 }],
          });

          const [leader, follower] =
            order === "first_wins" ? [s1, s2] : [s2, s1];

          const followerPid = await pidOf(follower);

          await prepareCallerTx(leader, financeA);

          const leadRes = await leader.query(
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [fx.A.tenant, gift.id, rev, randomUUID(), "Leader approve"],
          );

          expect(readCommand(leadRes.rows[0]).receipt_number).toBe(1);

          await prepareCallerTx(follower, financeA);

          const pending = launch(
            follower,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [fx.A.tenant, gift.id, rev, randomUUID(), "Follower approve"],
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const followRes = await pending;
          await follower.query("ROLLBACK");

          expect(waited).toBe(true);
          expect(followRes.ok).toBe(false);
          expect(followRes.ok ? undefined : followRes.code).toBe("23514");

          const counts = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE tenant_id = $1 AND staged_gift_id = $2",
                  [fx.A.tenant, gift.id],
                )
              ).rows[0],
            ).n,
          );

          expect(counts).toBe(1);
        }),
    );

    it.each(["approve_first", "relink_first"] as const)(
      "approval vs. relink (%s): winner commits, loser refused cleanly",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");

          const donor2 = await existingDonor(db, fx.A, {
            name: "Relink Target",
            email: uniqueEmail("relink"),
          });

          const { gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 4200 }],
          });

          const pid2 = await pidOf(s2);

          await prepareCallerTx(s1, financeA);

          let pending: ReturnType<typeof launch>;

          if (order === "approve_first") {
            await s1.query(
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [fx.A.tenant, gift.id, rev, randomUUID(), "Approve wins"],
            );
            await prepareCallerTx(s2, financeA);

            pending = launch(
              s2,
              "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
              [
                fx.A.tenant,
                gift.id,
                donor2,
                rev,
                "Relink loses",
                "contribution_hub",
              ],
            );
          } else {
            await s1.query(
              "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r",
              [
                fx.A.tenant,
                gift.id,
                donor2,
                rev,
                "Relink wins",
                "contribution_hub",
              ],
            );
            await prepareCallerTx(s2, financeA);

            pending = launch(
              s2,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [fx.A.tenant, gift.id, rev, randomUUID(), "Approve stale"],
            );
          }

          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const res2 = await pending;
          await s2.query("ROLLBACK");
          expect(waited).toBe(true);
          expect(res2).toMatchObject({
            ok: false,
            code: order === "approve_first" ? "23514" : "40001",
          });
        }),
    );

    it.each(["approve_first", "review_first"] as const)(
      "approval vs. review/re-split (%s): winner commits, loser refused cleanly",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");
          const workerA = await missionary(db, fx.A);

          const { gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 6000 }],
          });

          const pid2 = await pidOf(s2);

          const newSplit = JSON.stringify([
            { fund_id: fx.A.fund, amount: 3500 },
            { missionary_id: workerA, amount: 2500 },
          ]);

          await prepareCallerTx(s1, financeA);

          let pending: ReturnType<typeof launch>;

          if (order === "approve_first") {
            await s1.query(
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve wins over review",
              ],
            );
            await prepareCallerTx(s2, financeA);

            pending = launch(
              s2,
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
              [fx.A.tenant, gift.id, newSplit, rev, "Review loses"],
            );
          } else {
            await s1.query(
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r",
              [fx.A.tenant, gift.id, newSplit, rev, "Review wins over approve"],
            );
            await prepareCallerTx(s2, financeA);

            pending = launch(
              s2,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [fx.A.tenant, gift.id, rev, randomUUID(), "Approve stale"],
            );
          }

          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const res2 = await pending;
          await s2.query("ROLLBACK");
          expect(waited).toBe(true);
          expect(res2).toMatchObject({
            ok: false,
            code: order === "approve_first" ? "23514" : "40001",
          });
        }),
    );

    it.each([
      "hold_blocks_then_resolve",
      "resolve_locks_while_approve_waits",
    ] as const)(
      "hold resolution vs. approval (%s): resolving never posts; approval only succeeds once hold resolves",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");
          const email = uniqueEmail("holdrace");
          await existingDonor(db, fx.A, { name: "Ann Lee", email });

          const { gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 3000 }],
            contact: { email, first: "Bob", last: "Lee" },
          });

          const holds = await holdsOf(db, readStagedGift(gift).id);

          const resolveAfterRefusal = async () => {
            await prepareCallerTx(s1, financeA);

            const blocked = await launch(
              s1,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve while hold open",
              ],
            );

            await s1.query("ROLLBACK");
            expect(blocked.ok).toBe(false);
            expect(blocked.ok ? undefined : blocked.code).toBe("23514");

            await prepareCallerTx(s2, financeA);
            await s2.query("SELECT public.resolve_gift_hold($1, $2, $3) AS r", [
              fx.A.tenant,
              readRow(holds[0]).id,
              "Verified donor nickname",
            ]);
            await s2.query("COMMIT");

            const postedAfterResolve = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                    [gift.id],
                  )
                ).rows[0],
              ).n,
            );

            expect(postedAfterResolve).toBe(0);

            await prepareCallerTx(s1, financeA);

            const approved = await launch(
              s1,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                await stagedUpdatedAt(readStagedGift(gift).id),
                randomUUID(),
                "Approve after hold resolved",
              ],
            );

            await s1.query("COMMIT");
            expect(approved.ok).toBe(true);
          };

          const approveWhileResolving = async () => {
            const pid2 = await pidOf(s2);
            await prepareCallerTx(s1, financeA);
            await s1.query("SELECT public.resolve_gift_hold($1, $2, $3) AS r", [
              fx.A.tenant,
              readRow(holds[0]).id,
              "Verified donor nickname in flight",
            ]);
            await prepareCallerTx(s2, financeA);

            const pending = launch(
              s2,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve waiting behind resolve",
              ],
            );

            const waited = await blockedBy(db, pid2);
            await s1.query("COMMIT");
            const approved = await pending;
            await s2.query(approved.ok ? "COMMIT" : "ROLLBACK");
            expect(waited).toBe(true);
            expect(approved.ok).toBe(true);
          };

          await (order === "hold_blocks_then_resolve"
            ? resolveAfterRefusal()
            : approveWhileResolving());
        }),
    );

    it.each(["defer_first", "approve_first"] as const)(
      "posting vs. deferred refund/dispute (%s): first commit wins, zero deadlock",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");

          const { paid, gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 5500 }],
          });

          const storeAndClaimRefund = async () => {
            const refundEv = await storeEvent(db, fx.A, {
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
                    payment_intent: paid.pi,
                    livemode: false,
                  },
                },
              }),
            });

            await db.query("BEGIN");

            try {
              const claimed = await claimEvent(db, refundEv.id);
              await db.query("COMMIT");

              return { refundEv, claimed };
            } catch (error) {
              await db.query("ROLLBACK").catch(() => undefined);
              throw error;
            }
          };

          const pid2 = await pidOf(s2);

          const deferFirst = async () => {
            const { refundEv, claimed } = await storeAndClaimRefund();
            await s1.query("BEGIN");
            await s1.query("SET LOCAL ROLE service_role");
            await s1.query("SELECT public.defer_payment_event($1, $2) AS r", [
              refundEv.id,
              claimed.attempt,
            ]);
            await prepareCallerTx(s2, financeA);

            const pending = launch(
              s2,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [fx.A.tenant, gift.id, rev, randomUUID(), "Approve after defer"],
            );

            const waited = await blockedBy(db, pid2);
            await s1.query("COMMIT");
            const res2 = await pending;
            await s2.query("ROLLBACK");
            expect(waited).toBe(true);
            expect(res2.ok).toBe(false);
            expect(res2.ok ? undefined : res2.code).toBe("23514");

            const deferredStatus = readRow(
              (
                await db.query(
                  "SELECT processing_status FROM public.stripe_connect_events WHERE id = $1",
                  [refundEv.id],
                )
              ).rows[0],
            ).processing_status;

            expect(deferredStatus).toBe("deferred");

            const postedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                    [gift.id],
                  )
                ).rows[0],
              ).n,
            );

            expect(postedCount).toBe(0);
          };

          const approveFirst = async () => {
            await prepareCallerTx(s1, financeA);
            await s1.query(
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [fx.A.tenant, gift.id, rev, randomUUID(), "Approve before defer"],
            );
            const { refundEv, claimed } = await storeAndClaimRefund();
            await s2.query("BEGIN");
            await s2.query("SET LOCAL ROLE service_role");

            const pending = launch(
              s2,
              "SELECT public.defer_payment_event($1, $2) AS r",
              [refundEv.id, claimed.attempt],
            );

            const waited = await blockedBy(db, pid2);
            await s1.query("COMMIT");
            const res2 = await pending;
            await s2.query("COMMIT");
            expect(waited).toBe(true);
            expect(res2.ok).toBe(true);
            expect(
              readCommand(res2.ok ? res2.rows[0] : undefined).outcome,
            ).toBe("deferred");
          };

          await (order === "defer_first" ? deferFirst() : approveFirst());
        }),
    );

    it.each(["s1_first", "s2_first"] as const)(
      "two concurrent postings of one legal entity (%s) allocate distinct sequential receipt numbers 1 and 2 without collision or reuse",
      (order) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");

          const first = await committedPaidGift(fx.A, {
            lines: [{ amount: 1500 }],
          });

          const second = await committedPaidGift(fx.A, {
            lines: [{ amount: 2500 }],
          });

          const g1 = first.gift;
          const g2 = second.gift;
          const rev1 = first.rev;
          const rev2 = second.rev;

          const [leader, follower, lg, lr, fg, fr] =
            order === "s1_first"
              ? [s1, s2, g1, rev1, g2, rev2]
              : [s2, s1, g2, rev2, g1, rev1];

          const followerPid = await pidOf(follower);

          await prepareCallerTx(leader, financeA);

          const r1 = readCommand(
            (
              await leader.query(
                "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
                [fx.A.tenant, lg.id, lr, randomUUID(), "First gift of entity"],
              )
            ).rows[0],
          );

          await prepareCallerTx(follower, financeA);

          const pending = launch(
            follower,
            "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
            [fx.A.tenant, fg.id, fr, randomUUID(), "Second gift of entity"],
          );

          const waited = await blockedBy(db, followerPid);
          await leader.query("COMMIT");
          const r2 = await pending;
          await follower.query("COMMIT");

          expect(waited).toBe(true);
          expect(r2.ok).toBe(true);
          expect([
            r1.receipt_number,
            readCommand(r2.ok ? r2.rows[0] : undefined).receipt_number,
          ]).toEqual([1, 2]);
        }),
    );

    it.each([
      "set_legal_entity_tax_id",
      "set_auto_posting_enabled",
      "review_staged_gift_allocations",
      "relink_staged_gift_donor",
      "approve_and_post_staged_gift",
    ] as const)(
      "revoking capability in session 2 while %s waits on membership lock raises 42501 and writes nothing",
      (cmd) =>
        withTwoSessions(async (s1, s2, fx) => {
          const adminA = await staff(db, fx.A, "admin");

          const donor2 = await existingDonor(db, fx.A, {
            name: "Revoke Test Donor",
            email: uniqueEmail("revoke"),
          });

          const { gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 3100 }],
          });

          const pid2 = await pidOf(s2);

          await s1.query("BEGIN");
          await s1.query(
            "UPDATE authz.memberships SET is_active = false, revoked_at = now() WHERE id = $1",
            [adminA.assignment],
          );

          await prepareCallerTx(s2, adminA);
          let sql = "";
          let args: unknown[] = [];

          if (cmd === "set_legal_entity_tax_id") {
            sql = "SELECT public.set_legal_entity_tax_id($1, $2, $3, $4) AS r";
            args = [
              fx.A.tenant,
              fx.A.entity,
              "77-7777777",
              "Revoked mid-flight",
            ];
          } else if (cmd === "set_auto_posting_enabled") {
            sql = "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r";
            args = [fx.A.tenant, true, "Revoked mid-flight"];
          } else if (cmd === "review_staged_gift_allocations") {
            sql =
              "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4, $5) AS r";
            args = [
              fx.A.tenant,
              gift.id,
              JSON.stringify([{ fund_id: fx.A.fund, amount: 3100 }]),
              rev,
              "Revoked mid-flight",
            ];
          } else if (cmd === "relink_staged_gift_donor") {
            sql =
              "SELECT public.relink_staged_gift_donor($1, $2, $3, $4, $5, $6, true) AS r";
            args = [
              fx.A.tenant,
              gift.id,
              donor2,
              rev,
              "Revoked mid-flight",
              "contribution_hub",
            ];
          } else {
            sql =
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r";
            args = [
              fx.A.tenant,
              gift.id,
              rev,
              randomUUID(),
              "Revoked mid-flight",
            ];
          }

          const pending = launch(s2, sql, args);
          const waited = await blockedBy(db, pid2);
          await s1.query("COMMIT");
          const res = await pending;
          await s2.query("ROLLBACK");

          expect(waited).toBe(true);
          expect(res.ok).toBe(false);
          expect(res.ok ? undefined : res.code).toBe("42501");
        }),
    );

    it.each([
      [
        "store_commits_first",
        "reversing event commits before approval reads -> approval refused 23514 staged_gift_deferred_event",
      ],
      [
        "approve_commits_first",
        "approval commits before reversing event is stored -> posting stands and event stays received for post-posting handling",
      ],
      [
        "approve_reads_before_store",
        "approval reads before reversing event commits (event commits first, approval commits second) -> approval's pre-commit read wins and event stays received",
      ],
    ] as const)(
      "R8/A4: storing a reversing provider event vs. approval (%s): %s",
      (order, _label) =>
        withTwoSessions(async (s1, s2, fx) => {
          const financeA = await staff(db, fx.A, "finance");

          const { paid, gift, rev } = await committedPaidGift(fx.A, {
            lines: [{ amount: 4400 }],
          });

          const eventId = `evt_${randomUUID().replaceAll("-", "")}`;

          const rawPayload = JSON.stringify({
            id: eventId,
            object: "event",
            type: "charge.refunded",
            livemode: false,
            data: {
              object: {
                id: `ch_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                object: "charge",
                amount: 4400,
                amount_refunded: 4400,
                currency: "usd",
                payment_intent: paid.pi,
                livemode: false,
              },
            },
          });

          const payloadSha = createHash("sha256")
            .update(rawPayload)
            .digest("hex");

          const insertReceivedEvent = async (client: Client) => {
            await client.query("BEGIN");
            await client.query("SET LOCAL ROLE service_role");
            await client.query(
              `INSERT INTO public.stripe_connect_events
                 (tenant_id, stripe_event_id, event_type, livemode, provider_account_id, event_created_at, payload_sha256, raw_payload, processing_status)
               VALUES ($1, $2, 'charge.refunded', false, $3, now(), $4, $5::jsonb, 'received')`,
              [fx.A.tenant, eventId, fx.A.account, payloadSha, rawPayload],
            );
            await client.query("COMMIT");
          };

          const storeCommitsFirst = async () => {
            await insertReceivedEvent(s1);
            await prepareCallerTx(s2, financeA);

            const res2 = await launch(
              s2,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve after stored received refund",
              ],
            );

            await s2.query("ROLLBACK");
            expect(res2.ok).toBe(false);
            expect(res2.ok ? undefined : res2.code).toBe("23514");
            expect(res2.ok ? undefined : res2.message).toBe(
              "staged_gift_deferred_event",
            );

            const postedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                    [gift.id],
                  )
                ).rows[0],
              ).n,
            );

            expect(postedCount).toBe(0);
          };

          const approveCommitsFirst = async () => {
            await prepareCallerTx(s1, financeA);

            const leadRes = await s1.query(
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve and commit before reversing event stored",
              ],
            );

            expect(readCommand(leadRes.rows[0]).posted_gift_id).toBeTruthy();
            await s1.query("COMMIT");
            await insertReceivedEvent(s2);

            const postedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                    [gift.id],
                  )
                ).rows[0],
              ).n,
            );

            const storedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.stripe_connect_events WHERE stripe_event_id = $1 AND processing_status = 'received'",
                    [eventId],
                  )
                ).rows[0],
              ).n,
            );

            expect(postedCount).toBe(1);
            expect(storedCount).toBe(1);
          };

          const approveBeforeStoreCommits = async () => {
            await prepareCallerTx(s1, financeA);

            const leadRes = await s1.query(
              "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
              [
                fx.A.tenant,
                gift.id,
                rev,
                randomUUID(),
                "Approve reads before reversing event commits",
              ],
            );

            expect(readCommand(leadRes.rows[0]).posted_gift_id).toBeTruthy();
            await insertReceivedEvent(s2);
            await s1.query("COMMIT");

            const postedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                    [gift.id],
                  )
                ).rows[0],
              ).n,
            );

            const storedCount = readInteger(
              readRow(
                (
                  await db.query(
                    "SELECT count(*)::int AS n FROM public.stripe_connect_events WHERE stripe_event_id = $1 AND processing_status = 'received'",
                    [eventId],
                  )
                ).rows[0],
              ).n,
            );

            expect(postedCount).toBe(1);
            expect(storedCount).toBe(1);
          };

          const scenarios = {
            store_commits_first: storeCommitsFirst,
            approve_commits_first: approveCommitsFirst,
            approve_reads_before_store: approveBeforeStoreCommits,
          };

          await scenarios[order]();
        }),
    );
  },
);
