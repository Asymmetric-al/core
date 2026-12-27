import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  giftIntake,
  giftOf,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest2a-harness";
import type { Fixture, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const TAX_ID = "99-0011223";
const LEGAL = "Party legal display name";
const ALIAS = "Field partner";
const FREE_TEXT = "Free text fund name";

type Worker = { party: string; worker: string; gift: string; fund: string };

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 fix F1: approval by hand share-locks the Party of each line's worker before it writes receipt facts, as the worker does, so a restriction cannot commit between approval's read of the worker's name and approval's commit (real stack, two committed sessions)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture | undefined;
    let adminA: Staff;
    let financeA: Staff;
    let first: Worker;
    let second: Worker;
    let unreviewed: Worker;
    let otherGift: string;

    async function paidGift(side: Side, fund: string, amount: number) {
      const intake = await giftIntake(db, side, {
        lines: [{ fund, amount }],
      });

      await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId)).id;
      await role(db, null);

      return gift;
    }

    async function publishableWorker(side: Side, amount: number) {
      const party = randomUUID();
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
           VALUES ($1, $2, $3, NULL, 'standard', 'manual')`,
        [party, side.tenant, LEGAL],
      );

      const worker = readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
             VALUES ($1, $2, $3) RETURNING id`,
            [side.tenant, side.entity, party],
          )
        ).rows[0],
      );

      const fund = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
             VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, FREE_TEXT, worker],
          )
        ).rows[0],
      );

      const gift = await paidGift(side, fund, amount);

      return { party, worker, gift, fund };
    }

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the approval lock test");
      });
      await db.connect();

      if (!ADMIN_URL) {
        return;
      }

      fx = await seedTwoTenants(db);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
        [fx.A.entity, TAX_ID],
      );
      adminA = await staff(db, fx.A, "admin");
      financeA = await staff(db, fx.A, "finance");
      await db.query("BEGIN");
      first = await publishableWorker(fx.A, 2500);
      second = await publishableWorker(fx.A, 3500);
      unreviewed = await publishableWorker(fx.A, 4500);
      otherGift = await paidGift(fx.A, unreviewed.fund, 5500);
      await db.query(
        "UPDATE public.parties SET security_level_source = 'unreviewed_default' WHERE id = $1",
        [unreviewed.party],
      );
      await role(db, null);

      for (const statement of GUARD_TEST_REVOKES) {
        await db.query(statement);
      }

      await db.query("COMMIT");
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.query("ROLLBACK").catch(() => undefined);

      if (fx) {
        await removeTwoTenants(db, fx);
      }

      await db.end();
    });

    async function approveIn(client: Client, giftId: string) {
      const rev = readText(
        readRow(
          (
            await client.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );

      return await asCaller(
        client,
        financeA,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
        [financeA.tenant, giftId, rev, randomUUID(), "Approved by a person"],
      );
    }

    const restrictIn = (client: Client, party: string) =>
      asCaller(
        client,
        adminA,
        "SELECT public.restrict_worker_publication($1, $2, 'restricted', $3, NULL, $4) AS r",
        [adminA.tenant, party, ALIAS, "Safety review"],
      );

    async function labelsOf(giftId: string) {
      await role(db, null);

      const rows = readRows(
        (
          await db.query(
            `SELECT f.lines_snapshot
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gifts AS p ON p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1`,
            [giftId],
          )
        ).rows,
      );

      return rows.flatMap(({ lines_snapshot: lines }) => {
        if (!Array.isArray(lines)) {
          throw new TypeError("Expected receipt lines");
        }

        return readRows(lines).map((line) => ({
          missionary_id: line.missionary_id,
          label: line.label,
        }));
      });
    }

    async function twoSessions(fn: (a: Client, r: Client) => Promise<void>) {
      const a = new Client({ connectionString: ADMIN_URL });
      const r = new Client({ connectionString: ADMIN_URL });

      try {
        await Promise.all([a.connect(), r.connect()]);
        await fn(a, r);
      } finally {
        await Promise.allSettled([a.end(), r.end()]);
      }
    }

    it("a first restricted identity locks the open gifts before the worker and puts each gift on hold", () =>
      twoSessions(async (review, writer) => {
        const pid = await pidOf(writer);
        await review.query("BEGIN");
        await review.query(
          "SELECT id FROM public.staged_gifts WHERE id = $1 FOR UPDATE",
          [unreviewed.gift],
        );

        await writer.query("BEGIN");

        const setting = asCaller(
          writer,
          adminA,
          "SELECT public.set_worker_identity($1, $2, $3, NULL, NULL, NULL, 'restricted', $4, $5) AS r",
          [
            adminA.tenant,
            unreviewed.party,
            LEGAL,
            ALIAS,
            "First safety review",
          ],
        );

        const waiting = await blockedBy(db, pid);

        const available = await review.query(
          "SELECT id FROM public.parties WHERE id = $1 FOR UPDATE SKIP LOCKED",
          [unreviewed.party],
        );

        await review.query("ROLLBACK");
        expect((await setting).ok).toBe(true);
        await writer.query("COMMIT");

        expect(waiting).toBe(true);
        expect(available.rows).toEqual([{ id: unreviewed.party }]);

        const gifts = await db.query(
          `SELECT g.id, g.review_reason, h.reason
             FROM public.staged_gifts g
             LEFT JOIN public.staged_gift_holds h
               ON (h.tenant_id, h.staged_gift_id) = (g.tenant_id, g.id)
              AND h.resolved_at IS NULL
            WHERE g.tenant_id = $1 AND g.id = ANY($2::uuid[])
            ORDER BY g.id`,
          [adminA.tenant, [unreviewed.gift, otherGift]],
        );

        expect(gifts.rows).toEqual(
          [unreviewed.gift, otherGift].sort().map((id) => ({
            id,
            review_reason: "held",
            reason: "restricted_worker",
          })),
        );
      }));

    it("approval first: while approval's transaction is open with its facts written, a restriction of that line's worker waits for it, and the facts keep the name approval read", () =>
      twoSessions(async (a, r) => {
        await a.query("BEGIN");
        expect(outcomeOf(await approveIn(a, first.gift))).toMatchObject({
          duplicate: false,
          receipt_eligibility: "eligible",
        });

        const restrictor = await pidOf(r);
        await r.query("BEGIN");
        const restricted = restrictIn(r, first.party);
        await expect(blockedBy(db, restrictor)).resolves.toBe(true);
        await a.query("COMMIT");
        expect((await restricted).ok).toBe(true);
        await r.query("COMMIT");

        await expect(labelsOf(first.gift)).resolves.toEqual([
          { missionary_id: first.worker, label: LEGAL },
        ]);
      }));

    it("restriction first: approval waits for an open restriction of that line's worker, rejects the stale pre-restriction revision, and after clearing the restricted_worker hold labels the line with the alias the restriction set", () =>
      twoSessions(async (a, r) => {
        await r.query("BEGIN");
        expect((await restrictIn(r, second.party)).ok).toBe(true);

        const approver = await pidOf(a);
        await a.query("BEGIN");
        const approved = approveIn(a, second.gift);
        await expect(blockedBy(db, approver)).resolves.toBe(true);
        await r.query("COMMIT");
        const stale = await approved;
        expect(stale).toMatchObject({ ok: false, code: "40001" });
        expect(stale.message).toContain("staged_gift_stale_revision");
        await a.query("ROLLBACK");
        await expect(labelsOf(second.gift)).resolves.toEqual([]);

        await role(db, null);

        const holds = readRows(
          (
            await db.query(
              "SELECT id, reason, resolved_at FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND resolved_at IS NULL",
              [second.gift],
            )
          ).rows,
        );

        expect(holds).toHaveLength(1);
        expect(readRow(holds[0]).reason).toBe("restricted_worker");

        await a.query("BEGIN");
        outcomeOf(
          await asCaller(
            a,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              financeA.tenant,
              readRow(holds[0]).id,
              "Cleared restricted worker hold after review",
            ],
          ),
        );
        expect(outcomeOf(await approveIn(a, second.gift))).toMatchObject({
          duplicate: false,
        });
        await a.query("COMMIT");

        await expect(labelsOf(second.gift)).resolves.toEqual([
          { missionary_id: second.worker, label: ALIAS },
        ]);
      }));

    it("resolving a restricted_worker hold opens a covering hold when another worker on the gift was restricted while the first hold was open, and serializes with concurrent restriction", () =>
      twoSessions(async (a, r) => {
        if (!fx) {
          throw new TypeError("Expected the two-tenant fixture");
        }

        const { A } = fx;

        const makeWorker = async (name: string) => {
          const party = randomUUID();
          await db.query(
            `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source)
               VALUES ($1, $2, $3, NULL, 'standard', 'manual')`,
            [party, A.tenant, name],
          );

          const workerId = readRowId(
            (
              await db.query(
                `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
                 VALUES ($1, $2, $3) RETURNING id`,
                [A.tenant, A.entity, party],
              )
            ).rows[0],
          );

          const fund = readRowId(
            (
              await db.query(
                `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
                 VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
                [A.tenant, A.entity, FREE_TEXT, workerId],
              )
            ).rows[0],
          );

          return { party, worker: workerId, fund };
        };

        await db.query("BEGIN");
        const w1 = await makeWorker("First legal name");
        const w2 = await makeWorker("Second legal name");

        const intake = await giftIntake(db, A, {
          lines: [
            { fund: w1.fund, amount: 1500 },
            { fund: w2.fund, amount: 2000 },
          ],
        });

        await pay(db, intake);
        const giftId = readStagedGift(await giftOf(db, intake.donationId)).id;
        await role(db, null);
        await db.query("COMMIT");

        await r.query("BEGIN");
        expect((await restrictIn(r, w1.party)).ok).toBe(true);
        await r.query("COMMIT");

        await r.query("BEGIN");
        expect((await restrictIn(r, w2.party)).ok).toBe(true);
        await r.query("COMMIT");

        const openBefore = readRows(
          (
            await db.query(
              "SELECT id, details FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND reason = 'restricted_worker' AND resolved_at IS NULL",
              [giftId],
            )
          ).rows,
        );

        expect(openBefore).toHaveLength(1);
        expect(readRow(openBefore[0]).details).toEqual({
          missionary_ids: [w1.worker],
        });

        await a.query("BEGIN");

        const firstResolve = outcomeOf(
          await asCaller(
            a,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              financeA.tenant,
              readRow(openBefore[0]).id,
              "Reviewed first restricted worker",
            ],
          ),
        );

        await a.query("COMMIT");
        expect(firstResolve.open_holds).toBe(1);

        const openAfterFirst = readRows(
          (
            await db.query(
              "SELECT id, details FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND reason = 'restricted_worker' AND resolved_at IS NULL",
              [giftId],
            )
          ).rows,
        );

        expect(openAfterFirst).toHaveLength(1);
        expect(readRow(openAfterFirst[0]).id).not.toBe(
          readRow(openBefore[0]).id,
        );
        expect(readRow(openAfterFirst[0]).details).toEqual({
          missionary_ids: [w1.worker, w2.worker].sort(),
        });

        await a.query("BEGIN");
        const blockedApprove = await approveIn(a, giftId);
        expect(blockedApprove.ok).toBe(false);
        await a.query("ROLLBACK");

        await db.query("BEGIN");
        const w3 = await makeWorker("Third legal name");

        const raceIntake = await giftIntake(db, A, {
          lines: [
            { fund: w1.fund, amount: 1200 },
            { fund: w3.fund, amount: 1800 },
          ],
        });

        await pay(db, raceIntake);

        const raceGiftId = readStagedGift(
          await giftOf(db, raceIntake.donationId),
        ).id;

        await role(db, null);
        await db.query("COMMIT");

        const raceHold = readRows(
          (
            await db.query(
              "SELECT id FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND reason = 'restricted_worker' AND resolved_at IS NULL",
              [raceGiftId],
            )
          ).rows,
        );

        expect(raceHold).toHaveLength(1);

        await a.query("BEGIN");
        expect(
          outcomeOf(
            await asCaller(
              a,
              financeA,
              "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
              [
                financeA.tenant,
                readRow(raceHold[0]).id,
                "Reviewed w1 before w3",
              ],
            ),
          ).open_holds,
        ).toBe(0);
        const restrictPid = await pidOf(r);
        await r.query("BEGIN");
        const pendingRestrict = restrictIn(r, w3.party);
        await expect(blockedBy(db, restrictPid)).resolves.toBe(true);
        await a.query("COMMIT");
        expect((await pendingRestrict).ok).toBe(true);
        await r.query("COMMIT");

        const postRaceOpen = readRows(
          (
            await db.query(
              "SELECT id, details FROM public.staged_gift_holds WHERE staged_gift_id = $1 AND reason = 'restricted_worker' AND resolved_at IS NULL",
              [raceGiftId],
            )
          ).rows,
        );

        expect(postRaceOpen).toHaveLength(1);
        expect(readRow(postRaceOpen[0]).details).toEqual({
          missionary_ids: [w1.worker, w3.worker].sort(),
        });

        await a.query("BEGIN");

        const secondResolve = outcomeOf(
          await asCaller(
            a,
            financeA,
            "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
            [
              financeA.tenant,
              readRow(openAfterFirst[0]).id,
              "Reviewed both restricted workers",
            ],
          ),
        );

        expect(secondResolve.open_holds).toBe(0);
        expect(outcomeOf(await approveIn(a, giftId))).toMatchObject({
          duplicate: false,
        });
        await a.query("COMMIT");

        await expect(labelsOf(giftId)).resolves.toEqual([
          { missionary_id: w1.worker, label: ALIAS },
          { missionary_id: w2.worker, label: ALIAS },
        ]);
      }));
  },
);
