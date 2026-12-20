import { createProviderSession } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  BEGIN_SQL,
  IN_MIGRATE_JOB,
  asCaller,
  beginArgs,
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
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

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

const R1_MESSAGE =
  "This fund has received a gift. Close this fund and open another to use a different restriction class.";

const A4_NAME_LOCK_MESSAGE =
  "This fund has received a gift. Close this fund and open another to change what it is for.";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 1: two-session concurrency proofs for R1, R2, B1 seventh pin, and concurrent Legal Entity creation (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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

    async function setCallerSession(client: Client, who: Staff) {
      await client.query(
        `SELECT set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true),
                set_config('app.current_tenant_id', '', true)`,
        [
          JSON.stringify({
            sub: who.user,
            role: "authenticated",
            session_id: await createProviderSession(client, who.user),
          }),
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

        const fundA = readText(
          (
            await commitAsCaller(
              adminA,
              "SELECT public.create_organization_fund($1, $2, 'Race R1 Fund A', 'unrestricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity],
            )
          ).id,
        );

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

        await expect(blockedBy(db, pid2)).resolves.toBe(true);

        await s1.query("COMMIT");
        const editResult = await pendingEdit;
        await s2.query("ROLLBACK");

        expect(editResult.ok).toBe(false);

        expect(readRow(editResult).code).toBe("23514");
        expect(readRow(editResult).message).toBe(R1_MESSAGE);

        const fundB = readText(
          (
            await commitAsCaller(
              adminA,
              "SELECT public.create_organization_fund($1, $2, 'Race R1 Fund B', 'unrestricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity],
            )
          ).id,
        );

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

        await expect(blockedBy(db, pid1)).resolves.toBe(true);

        await s2.query("COMMIT");
        const giftResult = await pendingGift;
        await s1.query("COMMIT");

        expect(giftResult.ok).toBe(true);

        if (!giftResult.ok) {
          throw new Error(giftResult.message);
        }

        const begun = readCommand(giftResult.rows[0]);

        const intake = {
          donation_id: readText(begun.donation_id),
          operation_id: readText(begun.operation_id),
        };

        let postedFactId = "";
        await commitWork(async () => {
          const pi = paymentIntent();
          const cl = await claim(db, intake.operation_id);
          await report(db, intake.operation_id, readInteger(cl.attempt), {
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
          const staged = readStagedGift(await giftOf(db, intake.donation_id));
          await role(db, null);

          const upd = readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                  [staged.id],
                )
              ).rows[0],
            ).u,
          );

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

          postedFactId = readText(posted.receipt_fact_id);
        });
        await role(db, null);

        const snap = readRows(
          must(
            (
              await db.query<{ lines_snapshot: unknown[] }>(
                "SELECT lines_snapshot FROM public.gift_receipt_facts WHERE id = $1",
                [postedFactId],
              )
            ).rows[0],
          ).lines_snapshot,
        );

        expect(snap[0]).toMatchObject({
          fund_id: fundB,
          restriction_class: "purpose_restricted",
        });
      }));

    it("R2 race (R8b + R8c): gift vs close and gift vs hide in both orders (4 two-session sequences), with begun gifts posting strictly once", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await feeFund(db, fx.A);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");
        await db.query(
          "UPDATE public.legal_entities SET tax_id = '11-2233445' WHERE id = $1",
          [fx.A.entity],
        );

        const stageReviewAndPostOnce = async (
          intake: { donation_id: string; operation_id: string },
          fundId: string,
          amount: number,
          label: string,
        ) => {
          let stagedId = "";
          let postedGiftId = "";
          await commitWork(async () => {
            const pi = paymentIntent();
            const cl = await claim(db, intake.operation_id);
            await report(db, intake.operation_id, readInteger(cl.attempt), {
              result: "succeeded",
              provider_object_id: pi,
            });

            const ev = await storeEvent(db, fx.A, {
              pi,
              amount,
              metadata: {
                asym_operation: intake.operation_id,
                asym_intake: intake.donation_id,
              },
            });

            expect((await work(db, ev.id)).outcome).toBe("applied");

            const staged = readStagedGift(await giftOf(db, intake.donation_id));
            stagedId = staged.id;

            const readUpd = async () => {
              await role(db, null);

              return readText(
                readRow(
                  (
                    await db.query(
                      "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                      [staged.id],
                    )
                  ).rows[0],
                ).u,
              );
            };

            outcomeOf(
              await asCaller(
                db,
                financeA,
                "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
                [
                  fx.A.tenant,
                  staged.id,
                  JSON.stringify([{ fund_id: fundId, amount }]),
                  await readUpd(),
                  `Review keeping ${label} intake fund`,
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
                  `First post after ${label}`,
                ],
              ),
            );

            postedGiftId = readText(posted.posted_gift_id);

            const secondPost = await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                fx.A.tenant,
                staged.id,
                await readUpd(),
                randomUUID(),
                `Second post attempt after ${label}`,
              ],
            );

            expect(secondPost.ok, `${label} second post`).toBe(false);
            expect(secondPost.code, `${label} second post`).toBe("23514");
            expect(secondPost.message, `${label} second post`).toBe(
              "staged_gift_already_posted",
            );
          });

          await role(db, null);

          const postedCount = readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.posted_gifts WHERE staged_gift_id = $1",
                  [stagedId],
                )
              ).rows[0],
            ).n,
          );

          expect(postedCount, `${label} posted_gifts count`).toBe(1);

          const lines = (
            await db.query(
              "SELECT fund_id, amount::int FROM public.posted_gift_lines WHERE posted_gift_id = $1",
              [postedGiftId],
            )
          ).rows;

          expect(lines, `${label} posted lines`).toEqual([
            { fund_id: fundId, amount },
          ]);
        };

        for (const action of ["close", "hide"] as const) {
          const adminSql =
            action === "close"
              ? "SELECT public.close_organization_fund($1, $2, 'Closing while racing') AS r"
              : "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', 'Hiding while racing') AS r";

          const fundActionFirst = readText(
            (
              await commitAsCaller(
                adminA,
                "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
                [fx.A.tenant, fx.A.entity, `Race ${action} first fund`],
              )
            ).id,
          );

          const pid2 = await pidOf(s2);
          await s1.query("BEGIN");
          await setCallerSession(s1, adminA);
          await s1.query(adminSql, [fx.A.tenant, fundActionFirst]);

          await s2.query("BEGIN");
          await s2.query("SET LOCAL ROLE service_role");

          const racingGift = launch(
            s2,
            BEGIN_SQL,
            beginArgs({
              host: hosts.site,
              lines: [{ fund: fundActionFirst, amount: 1500 }],
            }),
          );

          await expect(
            blockedBy(db, pid2),
            `${action}-first blocks gift`,
          ).resolves.toBe(true);

          await s1.query("COMMIT");
          const racedGiftRes = await racingGift;
          await s2.query("ROLLBACK");

          expect(racedGiftRes.ok, `${action}-first refuses gift`).toBe(false);

          expect(readRow(racedGiftRes).code).toBe("22023");
          expect(readRow(racedGiftRes).message).toBe("target_not_found");

          const fundGiftFirst = readText(
            (
              await commitAsCaller(
                adminA,
                "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
                [fx.A.tenant, fx.A.entity, `Race gift before ${action} fund`],
              )
            ).id,
          );

          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");

          const begun = readCommand(
            (
              await s1.query(
                BEGIN_SQL,
                beginArgs({
                  host: hosts.site,
                  lines: [{ fund: fundGiftFirst, amount: 4000 }],
                  contact: {
                    email: uniqueEmail(`r2-${action}`),
                    first_name: "Katherine",
                    last_name: "Johnson",
                  },
                }),
              )
            ).rows[0],
          );

          const begunRow = {
            donation_id: readText(begun.donation_id),
            operation_id: readText(begun.operation_id),
          };

          await s2.query("BEGIN");
          await setCallerSession(s2, adminA);

          const pendingAdmin = launch(s2, adminSql, [
            fx.A.tenant,
            fundGiftFirst,
          ]);

          await expect(
            blockedBy(db, pid2),
            `gift-first blocks ${action}`,
          ).resolves.toBe(true);

          await s1.query("COMMIT");
          const adminRes = await pendingAdmin;
          expect(adminRes.ok, `gift-first ${action} succeeds`).toBe(true);
          await s2.query("COMMIT");

          await stageReviewAndPostOnce(
            begunRow,
            fundGiftFirst,
            4000,
            `gift-before-${action}`,
          );
        }
      }));

    it("B1 + R8a + B6 race: 5-pin pin_organization_fund records rank 6 on the pinned row, and 0-pin disjoint set_organization_fund_shortcuts([1..6]) vs pin_organization_fund(7) serializes cleanly in both orders", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const adminA = await staff(db, fx.A, "admin");
        const ids: string[] = [];

        for (let i = 1; i <= 7; i += 1) {
          const created = await commitAsCaller(
            adminA,
            "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
            [fx.A.tenant, fx.A.entity, `Pin Race Fund ${i}`],
          );

          ids.push(readText(created.id));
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

        expect(readCommand(r1.rows[0]).shortcut_rank).toBe(6);

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);

        const pendingPin7 = launch(
          s2,
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[6]],
        );

        await expect(blockedBy(db, pid2)).resolves.toBe(true);

        await s1.query("COMMIT");
        const res7 = await pendingPin7;
        await s2.query("ROLLBACK");

        expect(res7.ok).toBe(false);

        expect(readRow(res7).code).toBe("23514");
        expect(readRow(res7).message).toBe("fund_shortcut_cap_exceeded");

        const rank6Row = (
          await db.query(
            "SELECT id FROM public.funds WHERE tenant_id = $1 AND shortcut_rank = 6",
            [fx.A.tenant],
          )
        ).rows;

        expect(rank6Row).toEqual([{ id: ids[5] }]);

        const count = readInteger(
          readRow(
            (
              await db.query(
                "SELECT count(*)::int AS n FROM public.funds WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL",
                [fx.A.tenant],
              )
            ).rows[0],
          ).n,
        );

        expect(count).toBe(6);

        await commitAsCaller(
          adminA,
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, []],
        );

        await s1.query("BEGIN");
        await setCallerSession(s1, adminA);
        await s1.query(
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, ids.slice(0, 6)],
        );

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);

        const pendingDisjointPin7 = launch(
          s2,
          "SELECT public.pin_organization_fund($1, $2) AS r",
          [fx.A.tenant, ids[6]],
        );

        await expect(
          blockedBy(db, pid2),
          "advisory lock blocks disjoint pin(F7) behind set([F1..F6])",
        ).resolves.toBe(true);

        await s1.query("COMMIT");
        const disjointPinRes = await pendingDisjointPin7;
        await s2.query("ROLLBACK");
        expect(disjointPinRes.ok).toBe(false);

        expect(readRow(disjointPinRes).code).toBe("23514");
        expect(readRow(disjointPinRes).message).toBe(
          "fund_shortcut_cap_exceeded",
        );

        const pinnedAfterOrder1 = readRows(
          (
            await db.query(
              `SELECT id FROM public.funds
              WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL
              ORDER BY shortcut_rank ASC`,
              [fx.A.tenant],
            )
          ).rows,
        ).map((r) => r.id);

        expect(pinnedAfterOrder1).toEqual(ids.slice(0, 6));

        await commitAsCaller(
          adminA,
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, []],
        );

        await s1.query("BEGIN");
        await setCallerSession(s1, adminA);
        await s1.query("SELECT public.pin_organization_fund($1, $2) AS r", [
          fx.A.tenant,
          ids[6],
        ]);

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);

        const pendingDisjointSet6 = launch(
          s2,
          "SELECT public.set_organization_fund_shortcuts($1, $2::uuid[]) AS r",
          [fx.A.tenant, ids.slice(0, 6)],
        );

        await expect(
          blockedBy(db, pid2),
          "advisory lock blocks disjoint set([F1..F6]) behind pin(F7)",
        ).resolves.toBe(true);

        await s1.query("COMMIT");
        const disjointSetRes = await pendingDisjointSet6;
        expect(disjointSetRes.ok).toBe(true);
        await s2.query("COMMIT");

        const pinnedAfterOrder2 = readRows(
          (
            await db.query(
              `SELECT id FROM public.funds
              WHERE tenant_id = $1 AND shortcut_rank IS NOT NULL
              ORDER BY shortcut_rank ASC`,
              [fx.A.tenant],
            )
          ).rows,
        ).map((r) => r.id);

        expect(pinnedAfterOrder2).toEqual(ids.slice(0, 6));
      }));

    it("B2/T7: create_organization_fund locks and reads tenant legal entities in one statement without STRICT and answers legal_entity_required unless exactly one exists", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const fnDef = readText(
          readRow(
            (
              await db.query(
                "SELECT pg_get_functiondef('tenant_guard.create_organization_fund(uuid,uuid,text,text,text,text)'::regprocedure) AS def",
              )
            ).rows[0],
          ).def,
        );

        expect(fnDef).not.toMatch(/INTO\s+STRICT/i);
        expect(fnDef).not.toMatch(/\bEXCEPTION\s+WHEN\b/i);

        const adminA = await staff(db, fx.A, "admin");
        await role(db, null);
        await db.query("DELETE FROM public.legal_entities WHERE id = $1", [
          fx.A.otherEntity,
        ]);

        const singleEntityCreated = await commitAsCaller(
          adminA,
          "SELECT public.create_organization_fund($1, NULL, 'Single Entity Fund', 'unrestricted', 'hidden', NULL) AS r",
          [fx.A.tenant],
        );

        expect(singleEntityCreated.legal_entity_id).toBe(fx.A.entity);

        await s1.query("BEGIN");

        const secondEntity = readRow(
          (
            await s1.query(
              "SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Racing Second Entity', 'US', 'usd', 'Racing Second Entity Inc.')",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        await s1.query("COMMIT");
        expect(secondEntity.legal_entity_id).toBeTruthy();

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);

        const twoEntityRes = await launch(
          s2,
          "SELECT public.create_organization_fund($1, NULL, 'Ambiguous Entity Fund', 'unrestricted', 'hidden', NULL) AS r",
          [fx.A.tenant],
        );

        await s2.query("ROLLBACK");

        expect(twoEntityRes.ok).toBe(false);

        expect(readRow(twoEntityRes).code).toBe("22023");
        expect(readRow(twoEntityRes).message).toBe("legal_entity_required");
      }));

    it("A1 race: review_staged_gift_allocations locks hyphen-less destination fund_id before availability check so concurrent close refuses the allocation in close-first order and waits in review-first order, after which approval posts the reviewed line to the closed fund with that fund's class", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx, hosts) => {
        await feeFund(db, fx.A);
        const adminA = await staff(db, fx.A, "admin");
        const financeA = await staff(db, fx.A, "finance");

        const fundA = readText(
          (
            await commitAsCaller(
              adminA,
              "SELECT public.create_organization_fund($1, $2, 'A1 Intake Fund', 'unrestricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity],
            )
          ).id,
        );

        const fundB = readText(
          (
            await commitAsCaller(
              adminA,
              "SELECT public.create_organization_fund($1, $2, 'A1 Closing Dest', 'unrestricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity],
            )
          ).id,
        );

        const fundC = readText(
          (
            await commitAsCaller(
              adminA,
              "SELECT public.create_organization_fund($1, $2, 'A1 Review First Dest', 'unrestricted', 'listed', NULL) AS r",
              [fx.A.tenant, fx.A.entity],
            )
          ).id,
        );

        await s1.query("BEGIN");
        await s1.query("SET LOCAL ROLE service_role");

        const begun = readCommand(
          (
            await s1.query(
              BEGIN_SQL,
              beginArgs({
                host: hosts.site,
                lines: [{ fund: fundA, amount: 4000 }],
                contact: {
                  email: uniqueEmail("a1rev"),
                  first_name: "Ada",
                  last_name: "Lovelace",
                },
              }),
            )
          ).rows[0],
        );

        const intake = {
          donation_id: readText(begun.donation_id),
          operation_id: readText(begun.operation_id),
        };

        await s1.query("COMMIT");

        let stagedId = "";
        await commitWork(async () => {
          const pi = paymentIntent();
          const cl = await claim(db, intake.operation_id);
          await report(db, intake.operation_id, readInteger(cl.attempt), {
            result: "succeeded",
            provider_object_id: pi,
          });

          const ev = await storeEvent(db, fx.A, {
            pi,
            amount: 4000,
            metadata: {
              asym_operation: intake.operation_id,
              asym_intake: intake.donation_id,
            },
          });

          expect((await work(db, ev.id)).outcome).toBe("applied");
          stagedId = readStagedGift(await giftOf(db, intake.donation_id)).id;
        });

        const readUpd = async () => {
          await role(db, null);

          return readText(
            readRow(
              (
                await db.query(
                  "SELECT updated_at::text AS u FROM public.staged_gifts WHERE id = $1",
                  [stagedId],
                )
              ).rows[0],
            ).u,
          );
        };

        const pid2 = await pidOf(s2);
        const upd1 = await readUpd();
        await s1.query("BEGIN");
        await setCallerSession(s1, adminA);
        await s1.query(
          "SELECT public.close_organization_fund($1, $2, 'Close racing hyphen-less review') AS r",
          [fx.A.tenant, fundB],
        );

        await s2.query("BEGIN");
        await setCallerSession(s2, financeA);

        const pendingReview = launch(
          s2,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            fx.A.tenant,
            stagedId,
            JSON.stringify([
              { fund_id: fundB.replaceAll("-", ""), amount: 4000 },
            ]),
            upd1,
            "Review using hyphen-less fund UUID",
          ],
        );

        await expect(
          blockedBy(db, pid2),
          "hyphen-less fund_id must block behind close before availability check",
        ).resolves.toBe(true);

        await s1.query("COMMIT");
        const reviewAfterClose = await pendingReview;
        await s2.query("ROLLBACK");

        expect(reviewAfterClose.ok).toBe(false);

        expect(readRow(reviewAfterClose).code).toBe("23514");
        expect(readRow(reviewAfterClose).message).toBe(
          "staged_gift_allocation_fund_unavailable",
        );

        const upd2 = await readUpd();
        await s1.query("BEGIN");
        await setCallerSession(s1, financeA);
        await s1.query(
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            fx.A.tenant,
            stagedId,
            JSON.stringify([
              { fund_id: fundC.replaceAll("-", ""), amount: 4000 },
            ]),
            upd2,
            "Review holds lock on hyphen-less fund UUID",
          ],
        );

        await s2.query("BEGIN");
        await setCallerSession(s2, adminA);

        const pendingClose = launch(
          s2,
          "SELECT public.close_organization_fund($1, $2, 'Close waits behind hyphen-less review') AS r",
          [fx.A.tenant, fundC],
        );

        await expect(
          blockedBy(db, pid2),
          "close must wait behind review lock on hyphen-less fund_id",
        ).resolves.toBe(true);

        await s1.query("COMMIT");
        const closeRes = await pendingClose;
        expect(closeRes.ok).toBe(true);
        await s2.query("COMMIT");

        await role(db, null);

        const closedC = readBoolean(
          readRow(
            (
              await db.query(
                "SELECT is_active FROM public.funds WHERE id = $1",
                [fundC],
              )
            ).rows[0],
          ).is_active,
        );

        expect(closedC).toBe(false);

        await db.query(
          "UPDATE public.legal_entities SET tax_id = '11-2233445' WHERE id = $1",
          [fx.A.entity],
        );
        const upd3 = await readUpd();
        let postedFactId = "";
        await commitWork(async () => {
          const posted = outcomeOf(
            await asCaller(
              db,
              financeA,
              "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
              [
                fx.A.tenant,
                stagedId,
                upd3,
                randomUUID(),
                "Approve the line reviewed before its fund closed",
              ],
            ),
          );

          postedFactId = readText(posted.receipt_fact_id);
        });
        await role(db, null);

        const snap = readRows(
          must(
            (
              await db.query<{ lines_snapshot: unknown[] }>(
                "SELECT lines_snapshot FROM public.gift_receipt_facts WHERE id = $1",
                [postedFactId],
              )
            ).rows[0],
          ).lines_snapshot,
        );

        expect(snap).toHaveLength(1);
        expect(snap[0]).toMatchObject({
          fund_id: fundC,
          restriction_class: "unrestricted",
        });
      }));

    const FUND_CORRECTION_SQL = `INSERT INTO public.contribution_adjustments
         (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
       VALUES ($1, $2, 'fund_correction', 'applied',
               pg_catalog.jsonb_build_object('fundId', $3::TEXT),
               'Donor asked to move the gift', 'contribution_hub')`;

    const LINES_CORRECTION_SQL = `INSERT INTO public.contribution_adjustments
         (tenant_id, donation_id, adjustment_type, status, effective_values, reason, source_surface)
       VALUES ($1, $2, 'allocation_correction', 'applied',
               pg_catalog.jsonb_build_object('designationLines', pg_catalog.jsonb_build_array(
                 pg_catalog.jsonb_build_object('id', 'line-1', 'amountCents', 600, 'fundId', NULL, 'missionaryId', NULL, 'memo', NULL),
                 pg_catalog.jsonb_build_object('id', 'line-2', 'amountCents', 400, 'fundId', pg_catalog.upper($3::TEXT), 'missionaryId', NULL, 'memo', NULL))),
               'Donor split the gift', 'contribution_hub')`;

    async function legacyDonation(side: { tenant: string }) {
      let donationId = "";
      await commitWork(async () => {
        await role(db, null);

        const partyId = readText(
          readRow(
            (
              await db.query(
                "SELECT public.donor_party_for_insert($1, NULL, 'T10 Donor', NULL) AS p",
                [side.tenant],
              )
            ).rows[0],
          ).p,
        );

        const donorId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donors (tenant_id, party_id, name) VALUES ($1, $2, 'T10 Donor') RETURNING id",
              [side.tenant, partyId],
            )
          ).rows[0],
        );

        donationId = readRowId(
          (
            await db.query(
              "INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status) VALUES ($1, $2, 1000, 'usd', 'completed') RETURNING id",
              [side.tenant, donorId],
            )
          ).rows[0],
        );
      });

      return donationId;
    }

    async function dropAdjustments(tenants: string[]) {
      await role(db, null);
      await db.query(
        "DELETE FROM public.contribution_adjustments WHERE tenant_id = ANY($1::uuid[])",
        [tenants],
      );
    }

    async function storedFund(fundId: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT name, restriction_class FROM public.funds WHERE id = $1",
            [fundId],
          )
        ).rows[0],
      );
    }

    async function adjustmentsNaming(tenant: string, fundId: string) {
      await role(db, null);

      return readInteger(
        readRow(
          (
            await db.query(
              `SELECT pg_catalog.count(*)::int AS n
             FROM public.contribution_adjustments AS ca
            WHERE ca.tenant_id = $1
              AND (pg_catalog.lower(ca.effective_values ->> 'fundId') = $2::TEXT
                   OR ca.effective_values -> 'designationLines' @> pg_catalog.jsonb_build_array(
                        pg_catalog.jsonb_build_object('fundId', pg_catalog.upper($2::TEXT))))`,
              [tenant, fundId],
            )
          ).rows[0],
        ).n,
      );
    }

    it("T10 race (class, both orders): a class edit and a correction into the same fund serialize on the fund row, so the correction waits for the edit and lands after it, or the edit waits for the correction and is refused with the R1 text; a correction naming another organization's fund locks nothing of it", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const adminA = await staff(db, fx.A, "admin");
        const adminB = await staff(db, fx.B, "admin");
        const donation = await legacyDonation(fx.A);

        const createFund = async (
          who: Staff,
          side: typeof fx.A,
          name: string,
        ) =>
          readText(
            (
              await commitAsCaller(
                who,
                "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
                [side.tenant, side.entity, name],
              )
            ).id,
          );

        try {
          const editFirst = await createFund(
            adminA,
            fx.A,
            "T10 Class Edit First",
          );

          const pid1 = await pidOf(s1);
          await s2.query("BEGIN");
          await setCallerSession(s2, adminA);
          await s2.query(
            "SELECT public.update_organization_fund($1, $2, NULL, NULL, 'purpose_restricted', false) AS r",
            [fx.A.tenant, editFirst],
          );
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");

          const pendingCorrection = launch(s1, FUND_CORRECTION_SQL, [
            fx.A.tenant,
            donation,
            editFirst,
          ]);

          await expect(
            blockedBy(db, pid1),
            "the correction waits behind the class edit's lock on the fund",
          ).resolves.toBe(true);
          await s2.query("COMMIT");
          const correction = await pendingCorrection;
          expect(correction.ok).toBe(true);
          await s1.query("COMMIT");
          await expect(storedFund(editFirst)).resolves.toMatchObject({
            restriction_class: "purpose_restricted",
          });
          await expect(adjustmentsNaming(fx.A.tenant, editFirst)).resolves.toBe(
            1,
          );

          const correctionFirst = await createFund(
            adminA,
            fx.A,
            "T10 Class Correction First",
          );

          const pid2 = await pidOf(s2);
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");
          await s1.query(FUND_CORRECTION_SQL, [
            fx.A.tenant,
            donation,
            correctionFirst,
          ]);
          await s2.query("BEGIN");
          await setCallerSession(s2, adminA);

          const pendingEdit = launch(
            s2,
            "SELECT public.update_organization_fund($1, $2, NULL, NULL, 'purpose_restricted', false) AS r",
            [fx.A.tenant, correctionFirst],
          );

          await expect(
            blockedBy(db, pid2),
            "the class edit waits behind the correction's lock on the fund",
          ).resolves.toBe(true);
          await s1.query("COMMIT");
          const edit = await pendingEdit;
          await s2.query("ROLLBACK");
          expect(edit.ok).toBe(false);

          expect(readRow(edit).code).toBe("23514");
          expect(readRow(edit).message).toBe(R1_MESSAGE);

          await expect(storedFund(correctionFirst)).resolves.toMatchObject({
            restriction_class: "unrestricted",
          });

          const otherOrgFund = await createFund(adminB, fx.B, "T10 Other Org");
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");
          await s1.query(FUND_CORRECTION_SQL, [
            fx.A.tenant,
            donation,
            otherOrgFund,
          ]);
          await s2.query("BEGIN");
          await s2.query("SET LOCAL lock_timeout = '5s'");
          await setCallerSession(s2, adminB);

          const otherEdit = await launch(
            s2,
            "SELECT public.update_organization_fund($1, $2, NULL, NULL, 'purpose_restricted', false) AS r",
            [fx.B.tenant, otherOrgFund],
          );

          await s2.query(otherEdit.ok ? "COMMIT" : "ROLLBACK");
          await s1.query("ROLLBACK");
          expect(
            otherEdit.ok,
            "nothing of the other organization is locked",
          ).toBe(true);
        } finally {
          await s1.query("ROLLBACK").catch(() => undefined);
          await s2.query("ROLLBACK").catch(() => undefined);
          await dropAdjustments([fx.A.tenant, fx.B.tenant]);
        }
      }));

    it("T10 race (purpose name, both orders): a rename of a purpose-restricted fund and a correction whose designation line names it serialize on the fund row, so the correction waits for the rename and lands after it, or the rename waits for the correction and is refused with the name-lock text", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        const adminA = await staff(db, fx.A, "admin");
        const donation = await legacyDonation(fx.A);

        const createPurposeFund = async (name: string) =>
          readText(
            (
              await commitAsCaller(
                adminA,
                "SELECT public.create_organization_fund($1, $2, $3, 'purpose_restricted', 'listed', NULL) AS r",
                [fx.A.tenant, fx.A.entity, name],
              )
            ).id,
          );

        try {
          const renameFirst = await createPurposeFund("T10 Well repairs");
          const pid1 = await pidOf(s1);
          await s2.query("BEGIN");
          await setCallerSession(s2, adminA);
          await s2.query(
            "SELECT public.update_organization_fund($1, $2, 'T10 School fees', NULL, NULL, false) AS r",
            [fx.A.tenant, renameFirst],
          );
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");

          const pendingCorrection = launch(s1, LINES_CORRECTION_SQL, [
            fx.A.tenant,
            donation,
            renameFirst,
          ]);

          await expect(
            blockedBy(db, pid1),
            "the correction waits behind the rename's lock on the fund",
          ).resolves.toBe(true);
          await s2.query("COMMIT");
          const correction = await pendingCorrection;
          expect(correction.ok).toBe(true);
          await s1.query("COMMIT");
          await expect(storedFund(renameFirst)).resolves.toMatchObject({
            name: "T10 School fees",
          });
          await expect(
            adjustmentsNaming(fx.A.tenant, renameFirst),
          ).resolves.toBe(1);

          const correctionFirst = await createPurposeFund("T10 Clean water");
          const pid2 = await pidOf(s2);
          await s1.query("BEGIN");
          await s1.query("SET LOCAL ROLE service_role");
          await s1.query(LINES_CORRECTION_SQL, [
            fx.A.tenant,
            donation,
            correctionFirst,
          ]);
          await s2.query("BEGIN");
          await setCallerSession(s2, adminA);

          const pendingRename = launch(
            s2,
            "SELECT public.update_organization_fund($1, $2, 'T10 Clean wells', NULL, NULL, false) AS r",
            [fx.A.tenant, correctionFirst],
          );

          await expect(
            blockedBy(db, pid2),
            "the rename waits behind the correction's lock on the fund",
          ).resolves.toBe(true);
          await s1.query("COMMIT");
          const rename = await pendingRename;
          await s2.query("ROLLBACK");
          expect(rename.ok).toBe(false);

          expect(readRow(rename).code).toBe("23514");
          expect(readRow(rename).message).toBe(A4_NAME_LOCK_MESSAGE);

          await expect(storedFund(correctionFirst)).resolves.toMatchObject({
            name: "T10 Clean water",
          });
        } finally {
          await s1.query("ROLLBACK").catch(() => undefined);
          await s2.query("ROLLBACK").catch(() => undefined);
          await dropAdjustments([fx.A.tenant]);
        }
      }));

    it("B3 race: two concurrent Legal Entity creations for the same tenant each commit atomically with their own Fee cover and hidden starter org fund", () =>
      twoSessions(db, ADMIN_URL, async (s1, s2, fx) => {
        await s1.query("BEGIN");

        const e1 = readRow(
          (
            await s1.query(
              "SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Concurrent Entity One', 'US', 'usd', 'Concurrent Entity One Inc.')",
              [fx.A.tenant],
            )
          ).rows[0],
        );

        await s2.query("BEGIN");

        const e2 = readRow(
          (
            await s2.query(
              "SELECT * FROM private.create_legal_entity_with_starter_funds($1, 'Concurrent Entity Two', 'US', 'usd', 'Concurrent Entity Two Inc.')",
              [fx.A.tenant],
            )
          ).rows[0],
        );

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
