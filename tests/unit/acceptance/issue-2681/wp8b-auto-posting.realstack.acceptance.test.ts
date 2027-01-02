import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import { lowerProtectionSql } from "../shared/lower-protection";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  giftIntake,
  giftOf,
  holdsOf,
  inTx,
  outcomeOf,
  pay,
  reasons,
  replica,
  role,
  seedTwoTenants,
  setThreshold,
  staff,
  stopAutoPostingElsewhere,
  storeEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest2a-harness";
import type { Attempt, GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readInteger,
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
const TWIN_ADDRESS = { street: "1 Main St", city: "Springfield", zip: "11111" };
const OWN_ADDRESS = { street: " 1 main st", city: "SPRINGFIELD", zip: "22222" };

type HeldKind =
  | "name_mismatch"
  | "possible_duplicate"
  | "restricted_worker"
  | "high_risk_worker"
  | "large_gift";

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 2a-worker: the money schedule posts an organization's clean gifts with no person and leaves every other gift to one (real stack, single session, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the auto-posting test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function world() {
      const fx = await seedTwoTenants(db);
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = ANY($1::uuid[])",
        [[fx.A.entity, fx.B.entity], TAX_ID],
      );
      const adminA = await staff(db, fx.A, "admin");
      const adminB = await staff(db, fx.B, "admin");
      const financeA = await staff(db, fx.A, "finance");

      return { fx, adminA, adminB, financeA };
    }

    async function setting(admin: Staff, enabled: boolean) {
      return readInteger(
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
            [
              admin.tenant,
              enabled,
              enabled
                ? "Clean online gifts post themselves"
                : "Every gift back to a person",
            ],
          ),
        ).auto_posting_version,
      );
    }

    async function paidGift(side: Side, options: GiftOptions = {}) {
      const intake = await giftIntake(db, side, options);
      const paid = await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));

      return { intake, paid, id: gift.id };
    }

    async function asService(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const answer = await attempt(db, sql, params);
      await role(db, null);

      return answer;
    }

    const autoPost = (giftId: string): Promise<Attempt> =>
      asService("SELECT public.auto_post_staged_gift($1::uuid) AS r", [giftId]);

    const outcome = async (giftId: string) => outcomeOf(await autoPost(giftId));

    async function due(limit: number | null = null) {
      const listed = await asService(
        "SELECT d.id FROM public.money_due_work($1) AS d WHERE d.kind = 'auto_post'",
        [limit],
      );

      if (!listed.ok) {
        throw new Error(
          `money_due_work refused: ${listed.code} ${listed.message}`,
        );
      }

      return listed.rows.map(readRowId);
    }

    async function postedOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT p.id, p.posted_by_mode, p.posted_by_user_id, p.posted_by_assignment_id,
                  p.auto_posting_policy_version, p.receipt_eligibility, p.amount::int AS amount
             FROM public.posted_gifts AS p
            WHERE p.staged_gift_id = $1`,
            [giftId],
          )
        ).rows,
      );
    }

    async function stateOf(giftId: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT status, review_reason, updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
            [giftId],
          )
        ).rows[0],
      );
    }

    async function approve(finance: Staff, giftId: string) {
      const rev = readText((await stateOf(giftId)).updated_at);

      return await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
        [finance.tenant, giftId, rev, randomUUID(), "Approved by a person"],
      );
    }

    async function resolveHolds(finance: Staff, giftId: string) {
      for (const hold of await holdsOf(db, giftId)) {
        if (hold.resolved_at === null) {
          outcomeOf(
            await asCaller(
              db,
              finance,
              "SELECT public.resolve_gift_hold($1, $2, $3) AS r",
              [finance.tenant, hold.id, "Checked by a person"],
            ),
          );
        }
      }
    }

    async function partyOf(missionaryId: string) {
      await role(db, null);

      return readText(
        readRow(
          (
            await db.query(
              "SELECT party_id FROM public.missionaries WHERE id = $1",
              [missionaryId],
            )
          ).rows[0],
        ).party_id,
      );
    }

    async function setLevel(
      admin: Staff,
      missionaryId: string,
      level: "standard" | "high_risk",
    ) {
      const party = await partyOf(missionaryId);
      outcomeOf(
        await asCaller(
          db,
          admin,
          level === "standard"
            ? lowerProtectionSql(party, "standard", false, "Back home")
            : "SELECT public.restrict_worker_publication($1, $2, 'high_risk', NULL, NULL, 'Field risk raised') AS r",
          level === "standard" ? [] : [admin.tenant, party],
        ),
      );
    }

    async function heldGift(side: Side, kind: HeldKind) {
      if (kind === "name_mismatch") {
        const email = uniqueEmail("mismatch");
        await existingDonor(db, side, { name: "Ann Lee", email });

        return await paidGift(side, {
          contact: { email, first: "Bob", last: "Lee" },
        });
      }

      if (kind === "possible_duplicate") {
        await existingDonor(db, side, {
          name: "Ann Lee",
          email: uniqueEmail("twin"),
          address: TWIN_ADDRESS,
        });

        return await paidGift(side, {
          contact: { first: "Ann", last: "Lee", address: OWN_ADDRESS },
        });
      }

      if (kind === "large_gift") {
        await setThreshold(db, side, 1000);

        return await paidGift(side, { lines: [{ amount: 5000 }] });
      }

      const w = await worker(
        db,
        side,
        kind === "high_risk_worker" ? "high_risk" : "restricted",
      );

      return await paidGift(side, { lines: [{ missionary: w, amount: 3000 }] });
    }

    async function orgFund(admin: Staff, side: Side, name: string) {
      return readRowId(
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', 'listed', NULL) AS r",
            [side.tenant, side.entity, name],
          ),
        ),
      );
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

    async function postedLinesOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            `SELECT l.fund_id, l.missionary_id, l.amount::int AS amount
             FROM public.posted_gift_lines AS l
             JOIN public.posted_gifts AS p ON p.id = l.posted_gift_id
            WHERE p.staged_gift_id = $1
            ORDER BY l.line_number`,
            [giftId],
          )
        ).rows,
      );
    }

    async function age(giftId: string, minutes: number) {
      await replica(
        db,
        "UPDATE public.staged_gifts SET created_at = '2000-01-01T00:00:00Z'::timestamptz + make_interval(mins => $2) WHERE id = $1",
        [giftId, minutes],
      );
    }

    async function factsOf(giftId: string) {
      await role(db, null);

      return (
        await db.query(
          `SELECT f.lines_snapshot
             FROM public.gift_receipt_facts AS f
             JOIN public.posted_gifts AS p ON p.id = f.posted_gift_id
            WHERE p.staged_gift_id = $1`,
          [giftId],
        )
      ).rows.map((r) => {
        const lines = readRow(r).lines_snapshot;

        if (!Array.isArray(lines)) {
          throw new TypeError("Expected a receipt line snapshot");
        }

        return readRows(lines);
      });
    }

    it("a clean paid gift of an organization whose setting is on posts with no person: mode auto, the setting's version, no user or assignment, its lines, its receipt fact and its audit in one transaction", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await expect(setting(adminA, true)).resolves.toBe(2);
        const w = await worker(db, fx.A, "standard");

        const { id } = await paidGift(fx.A, {
          lines: [{ amount: 4000 }, { missionary: w, amount: 2000 }],
        });

        await expect(outcome(id)).resolves.toMatchObject({
          outcome: "posted",
          staged_gift_id: id,
          tenant_id: fx.A.tenant,
          auto_posting_policy_version: 2,
          receipt_eligibility: "eligible",
          receipt_number: 1,
        });
        const [posted, ...more] = await postedOf(id);
        expect(more).toEqual([]);
        expect(posted).toMatchObject({
          posted_by_mode: "auto",
          posted_by_user_id: null,
          posted_by_assignment_id: null,
          auto_posting_policy_version: 2,
          receipt_eligibility: "eligible",
          amount: 6000,
        });
        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT line_number, fund_id, missionary_id, amount::int AS amount
                 FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number`,
              [readRow(posted).id],
            )
          ).rows,
        ).toEqual([
          {
            line_number: 1,
            fund_id: fx.A.fund,
            missionary_id: null,
            amount: 4000,
          },
          { line_number: 2, fund_id: null, missionary_id: w, amount: 2000 },
        ]);
        await expect(factsOf(id)).resolves.toHaveLength(1);
        await expect(stateOf(id)).resolves.toMatchObject({ status: "posted" });

        const postingDetails: unknown = expect.objectContaining({
          posted_by_mode: "auto",
          auto_posting_policy_version: 2,
          staged_gift_id: id,
        });

        expect(
          (
            await db.query(
              `SELECT user_id, details FROM public.audit_logs
                WHERE tenant_id = $1 AND action = 'staged_gift_posted' AND resource_id = $2`,
              [fx.A.tenant, readRow(posted).id],
            )
          ).rows,
        ).toEqual([
          {
            user_id: null,
            details: postingDetails,
          },
        ]);

        await expect(outcome(id)).resolves.toMatchObject({
          outcome: "already_posted",
        });
        await expect(postedOf(id)).resolves.toHaveLength(1);

        await setting(adminA, false);
        await expect(setting(adminA, true)).resolves.toBe(4);
        const later = await paidGift(fx.A, { lines: [{ amount: 1500 }] });
        await expect(outcome(later.id)).resolves.toMatchObject({
          outcome: "posted",
          auto_posting_policy_version: 4,
        });
        expect((await postedOf(later.id))[0]).toMatchObject({
          auto_posting_policy_version: 4,
        });
      }));

    it("off by default: with no setting, or once it is turned off, the worker answers auto_posting_off, writes nothing, and money_due_work does not list the gift", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        const { id } = await paidGift(fx.A);
        const before = await stateOf(id);

        await expect(outcome(id)).resolves.toMatchObject({
          outcome: "auto_posting_off",
          staged_gift_id: id,
        });
        await expect(due()).resolves.not.toContain(id);

        await setting(adminA, true);
        await setting(adminA, false);
        await expect(outcome(id)).resolves.toMatchObject({
          outcome: "auto_posting_off",
        });
        await expect(due()).resolves.not.toContain(id);
        await expect(postedOf(id)).resolves.toEqual([]);
        await expect(holdsOf(db, id)).resolves.toEqual([]);
        await expect(stateOf(id)).resolves.toEqual(before);
      }));

    it("organization B's setting never posts organization A's gift: with B on and A off, A's gift is not listed and does not post, B's does, and the guard refuses A's gift entered as B", () =>
      inTx(db, async () => {
        const { fx, adminB } = await world();
        await setting(adminB, true);
        const a = await paidGift(fx.A);
        const b = await paidGift(fx.B);

        const listed = await due();
        expect(listed).toContain(b.id);
        expect(listed).not.toContain(a.id);
        await expect(outcome(a.id)).resolves.toMatchObject({
          outcome: "auto_posting_off",
        });

        const crossed = await asService(
          "SELECT tenant_guard.auto_post_staged_gift($1::uuid, $2::uuid) AS r",
          [fx.B.tenant, a.id],
        );

        expect(crossed).toMatchObject({ ok: false, code: "42501" });
        await expect(postedOf(a.id)).resolves.toEqual([]);

        await expect(outcome(b.id)).resolves.toMatchObject({
          outcome: "posted",
          tenant_id: fx.B.tenant,
        });
        await expect(postedOf(a.id)).resolves.toEqual([]);
      }));

    it.each([
      "name_mismatch",
      "possible_duplicate",
      "restricted_worker",
      "high_risk_worker",
      "large_gift",
    ] as const)(
      "a gift held at intake (%s) never posts by the worker, while its hold is open or after a person resolves it, and money_due_work never lists it; a person can still approve it",
      (kind) =>
        inTx(db, async () => {
          const { fx, adminA, financeA } = await world();
          await setting(adminA, true);
          const { id } = await heldGift(fx.A, kind);
          expect(reasons(await holdsOf(db, id))).toEqual([
            kind === "high_risk_worker" ? "restricted_worker" : kind,
          ]);

          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          await expect(due()).resolves.not.toContain(id);

          await resolveHolds(financeA, id);
          expect(
            (await holdsOf(db, id)).every((h) => h.resolved_at !== null),
          ).toBe(true);
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          await expect(due()).resolves.not.toContain(id);
          await expect(postedOf(id)).resolves.toEqual([]);

          expect(outcomeOf(await approve(financeA, id))).toMatchObject({
            duplicate: false,
          });
          await expect(postedOf(id)).resolves.toEqual([
            expect.objectContaining({ posted_by_mode: "human" }),
          ]);
        }),
    );

    it("a gift held at intake stays with a person after its reason ceases: its worker made standard again, or the threshold raised above it", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);
        const w = await worker(db, fx.A, "restricted");

        const restricted = await paidGift(fx.A, {
          lines: [{ missionary: w, amount: 2700 }],
        });

        const large = await heldGift(fx.A, "large_gift");

        await setLevel(adminA, w, "standard");
        await setThreshold(db, fx.A, 1_000_000);

        for (const id of [restricted.id, large.id]) {
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          await expect(due()).resolves.not.toContain(id);
          await expect(postedOf(id)).resolves.toEqual([]);
        }
      }));

    it("a worker restricted after the gift was staged holds the gift immediately, a lowered threshold holds on auto-post, auto-post still records restricted_worker as a backstop, and held gifts stay with a person after the reason ceases", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);
        const w = await worker(db, fx.A, "standard");
        const wBackstop = await worker(db, fx.A, "standard");

        const restricted = await paidGift(fx.A, {
          lines: [{ amount: 1000 }, { missionary: w, amount: 2500 }],
        });

        const backstop = await paidGift(fx.A, {
          lines: [{ missionary: wBackstop, amount: 2100 }],
        });

        const large = await paidGift(fx.A, { lines: [{ amount: 9000 }] });
        await expect(holdsOf(db, restricted.id)).resolves.toEqual([]);
        await expect(holdsOf(db, backstop.id)).resolves.toEqual([]);
        await expect(holdsOf(db, large.id)).resolves.toEqual([]);

        await setLevel(adminA, w, "high_risk");
        await setThreshold(db, fx.A, 5000);

        const [immediateHold, ...immediateOthers] = await holdsOf(
          db,
          restricted.id,
        );

        expect(immediateOthers).toEqual([]);
        expect(immediateHold).toMatchObject({
          reason: "restricted_worker",
          details: { missionary_ids: [w] },
          resolved_at: null,
        });
        await expect(holdsOf(db, large.id)).resolves.toEqual([]);

        await role(db, null);
        await db.query(
          "UPDATE public.parties SET security_level = 'high_risk' WHERE id = (SELECT party_id FROM public.missionaries WHERE id = $1)",
          [wBackstop],
        );
        await expect(holdsOf(db, backstop.id)).resolves.toEqual([]);

        await expect(outcome(restricted.id)).resolves.toMatchObject({
          outcome: "held",
          recorded: [],
        });
        await expect(outcome(backstop.id)).resolves.toMatchObject({
          outcome: "held",
          recorded: ["restricted_worker"],
        });
        await expect(outcome(large.id)).resolves.toMatchObject({
          outcome: "held",
          recorded: ["large_gift"],
        });
        const [restrictedHold, ...others] = await holdsOf(db, restricted.id);
        expect(others).toEqual([]);
        expect(restrictedHold).toMatchObject({
          reason: "restricted_worker",
          details: { missionary_ids: [w] },
          resolved_at: null,
        });

        const [backstopHold, ...backstopOthers] = await holdsOf(
          db,
          backstop.id,
        );

        expect(backstopOthers).toEqual([]);
        expect(backstopHold).toMatchObject({
          reason: "restricted_worker",
          details: { missionary_ids: [wBackstop] },
          resolved_at: null,
        });
        expect(reasons(await holdsOf(db, large.id))).toEqual(["large_gift"]);
        expect(readRow((await holdsOf(db, large.id))[0]).details).toEqual({
          amount: 9000,
          currency: "usd",
          threshold_cents: 5000,
        });

        for (const id of [restricted.id, backstop.id, large.id]) {
          await expect(stateOf(id)).resolves.toMatchObject({
            status: "needs_review",
            review_reason: "held",
          });
        }

        await setLevel(adminA, w, "standard");
        await setLevel(adminA, wBackstop, "standard");
        await setThreshold(db, fx.A, 1_000_000);

        for (const id of [restricted.id, backstop.id, large.id]) {
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          await expect(holdsOf(db, id)).resolves.toHaveLength(1);
          await expect(postedOf(id)).resolves.toEqual([]);
          await expect(due()).resolves.not.toContain(id);
        }
      }));

    it("a gift to a worker's own fund is held immediately once that worker is restricted after staging: restriction finds the fund's worker, records restricted_worker naming them once, and auto-post keeps it held without posting", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);

        const w = await worker(db, fx.A, "standard", "Partners in the north");

        const fund = await workerFund(fx.A, w);

        const throughFund = await paidGift(fx.A, {
          lines: [{ amount: 1000 }, { fund, amount: 2600 }],
        });

        const bothForms = await paidGift(fx.A, {
          lines: [
            { fund, amount: 1500 },
            { missionary: w, amount: 900 },
          ],
        });

        for (const { id } of [throughFund, bothForms]) {
          await expect(holdsOf(db, id)).resolves.toEqual([]);
          await expect(due()).resolves.toContain(id);
        }

        await setLevel(adminA, w, "high_risk");

        for (const { id } of [throughFund, bothForms]) {
          const [immediateHold, ...immediateOthers] = await holdsOf(db, id);
          expect(immediateOthers).toEqual([]);
          expect(immediateHold).toMatchObject({
            reason: "restricted_worker",
            details: { missionary_ids: [w] },
            resolved_at: null,
          });
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "held",
            recorded: [],
          });
          const [hold, ...others] = await holdsOf(db, id);
          expect(others).toEqual([]);
          expect(hold).toMatchObject({
            reason: "restricted_worker",
            details: { missionary_ids: [w] },
            resolved_at: null,
          });
          await expect(stateOf(id)).resolves.toMatchObject({
            status: "needs_review",
            review_reason: "held",
          });
          await expect(postedOf(id)).resolves.toEqual([]);
          await expect(due()).resolves.not.toContain(id);
        }
      }));

    it("a fund line still posts when nobody is restricted: a standard worker's own fund, an organization fund with no worker, and an organization fund closed or hidden after staging, each keeping its allocation as approval does", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);
        const w = await worker(db, fx.A, "standard");
        const own = await workerFund(fx.A, w);
        const general = await orgFund(adminA, fx.A, "General Fund");
        const closing = await orgFund(adminA, fx.A, "Closing Fund");
        const hiding = await orgFund(adminA, fx.A, "Hiding Fund");

        const gifts = [
          { fund: own, amount: 2600 },
          { fund: general, amount: 2700 },
          { fund: closing, amount: 2800 },
          { fund: hiding, amount: 2900 },
        ];

        const staged = [];

        for (const line of gifts) {
          staged.push({ line, gift: await paidGift(fx.A, { lines: [line] }) });
        }

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed after the gift began') AS r",
            [fx.A.tenant, closing],
          ),
        );
        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', 'Hidden after the gift began') AS r",
            [fx.A.tenant, hiding],
          ),
        );

        for (const { line, gift } of staged) {
          await expect(outcome(gift.id)).resolves.toMatchObject({
            outcome: "posted",
          });
          await expect(holdsOf(db, gift.id)).resolves.toEqual([]);
          await expect(postedLinesOf(gift.id)).resolves.toEqual([
            { fund_id: line.fund, missionary_id: null, amount: line.amount },
          ]);
        }
      }));

    it("a gift that only waits gets no hold and is not listed: a payment not final, an open refund reservation, an open dispute, a deferred refund; each posts on a later run once clean", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);

        const notFinal = await paidGift(fx.A, { lines: [{ amount: 2100 }] });
        await replica(
          db,
          "UPDATE public.donations SET status = 'processing' WHERE id = $1",
          [notFinal.intake.donationId],
        );

        const reserved = await paidGift(fx.A, { lines: [{ amount: 2200 }] });
        await role(db, null);

        const reservation = readRowId(
          (
            await db.query(
              `INSERT INTO public.contribution_refund_attempts
               (tenant_id, donation_id, idempotency_key, requested_amount)
             VALUES ($1, $2, $3, 2200) RETURNING id`,
              [
                fx.A.tenant,
                reserved.intake.donationId,
                `refund:${randomUUID()}`,
              ],
            )
          ).rows[0],
        );

        const disputed = await paidGift(fx.A, { lines: [{ amount: 2300 }] });

        const dispute = await storeEvent(db, fx.A, {
          type: "charge.dispute.created",
          payload: (e) => ({
            ...e,
            data: {
              object: {
                id: `dp_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                object: "dispute",
                amount: 2300,
                currency: "usd",
                payment_intent: disputed.paid.pi,
                livemode: false,
              },
            },
          }),
        });

        const deferred = await paidGift(fx.A, { lines: [{ amount: 2400 }] });

        const refund = await storeEvent(db, fx.A, {
          type: "charge.refunded",
          payload: (e) => ({
            ...e,
            data: {
              object: {
                id: `ch_${randomUUID().replaceAll("-", "").slice(0, 18)}`,
                object: "charge",
                amount: 2400,
                amount_refunded: 2400,
                currency: "usd",
                payment_intent: deferred.paid.pi,
                livemode: false,
              },
            },
          }),
        });

        const claimed = await claimEvent(db, refund.id);
        expect(
          outcomeOf(
            await asService("SELECT public.defer_payment_event($1, $2) AS r", [
              refund.id,
              claimed.attempt,
            ]),
          ),
        ).toMatchObject({ outcome: "deferred" });

        const waiting = [
          [notFinal.id, "payment_not_final"],
          [reserved.id, "refund_reserved"],
          [disputed.id, "deferred_event"],
          [deferred.id, "deferred_event"],
        ] as const;

        const listed = await due();

        for (const [id, on] of waiting) {
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "waiting",
            waiting_on: on,
          });
          await expect(holdsOf(db, id)).resolves.toEqual([]);
          await expect(stateOf(id)).resolves.toMatchObject({
            status: "needs_review",
            review_reason: "awaiting_review",
          });
          expect(listed).not.toContain(id);
          await expect(postedOf(id)).resolves.toEqual([]);
        }

        await replica(
          db,
          "UPDATE public.donations SET status = 'completed' WHERE id = $1",
          [notFinal.intake.donationId],
        );
        await role(db, null);
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET state = 'finalized', provider_outcome = '{"status": "failed"}'::jsonb, finalized_at = now()
            WHERE id = $1`,
          [reservation],
        );
        await replica(
          db,
          "UPDATE public.stripe_connect_events SET processing_status = 'processed' WHERE id = ANY($1::uuid[])",
          [[dispute.id, refund.id]],
        );
        await replica(
          db,
          `UPDATE public.mission_control_tasks AS t SET status = 'completed'
            WHERE t.tenant_id = $1 AND t.issue_type = 'payment_event_deferred'`,
          [fx.A.tenant],
        );

        const relisted = await due();

        for (const [id] of waiting) {
          expect(relisted).toContain(id);
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "posted",
          });
          await expect(holdsOf(db, id)).resolves.toEqual([]);
        }
      }));

    it("a wait together with a reason ends with a person: a refund reservation stays open while the threshold is lowered under the gift, the reservation clears with the threshold still lowered, and the next run records large_gift and posts nothing", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);
        const reserved = await paidGift(fx.A, { lines: [{ amount: 6000 }] });
        await expect(holdsOf(db, reserved.id)).resolves.toEqual([]);
        await role(db, null);

        const reservation = readRowId(
          (
            await db.query(
              `INSERT INTO public.contribution_refund_attempts
               (tenant_id, donation_id, idempotency_key, requested_amount)
             VALUES ($1, $2, $3, 6000) RETURNING id`,
              [
                fx.A.tenant,
                reserved.intake.donationId,
                `refund:${randomUUID()}`,
              ],
            )
          ).rows[0],
        );

        await setThreshold(db, fx.A, 5000);

        await expect(outcome(reserved.id)).resolves.toMatchObject({
          outcome: "waiting",
          waiting_on: "refund_reserved",
        });
        await expect(holdsOf(db, reserved.id)).resolves.toEqual([]);
        await expect(due()).resolves.not.toContain(reserved.id);

        await role(db, null);
        await db.query(
          `UPDATE public.contribution_refund_attempts
              SET state = 'finalized', provider_outcome = '{"status": "failed"}'::jsonb, finalized_at = now()
            WHERE id = $1`,
          [reservation],
        );

        await expect(due()).resolves.toContain(reserved.id);
        await expect(outcome(reserved.id)).resolves.toMatchObject({
          outcome: "held",
          recorded: ["large_gift"],
        });
        expect(reasons(await holdsOf(db, reserved.id))).toEqual(["large_gift"]);
        await expect(stateOf(reserved.id)).resolves.toMatchObject({
          status: "needs_review",
          review_reason: "held",
        });
        await expect(postedOf(reserved.id)).resolves.toEqual([]);
        await expect(due()).resolves.not.toContain(reserved.id);
      }));

    it("money_due_work lists at most its limit of clean gifts, oldest first, and a second run takes the rest", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA, true);
        await stopAutoPostingElsewhere(db, fx.A.tenant);
        const gifts: string[] = [];

        for (const [i, amount] of [1100, 1200, 1300].entries()) {
          const g = await paidGift(fx.A, { lines: [{ amount }] });
          await age(g.id, i);
          gifts.push(g.id);
        }

        await expect(due(2)).resolves.toEqual([gifts[0], gifts[1]]);

        for (const id of [readText(gifts[0]), readText(gifts[1])]) {
          await expect(outcome(id)).resolves.toMatchObject({
            outcome: "posted",
          });
        }

        const second = await due(2);
        expect(second[0]).toBe(gifts[2]);
        expect(second).not.toContain(gifts[0]);
        expect(second).not.toContain(gifts[1]);
        await expect(outcome(readText(gifts[2]))).resolves.toMatchObject({
          outcome: "posted",
        });
        await expect(due(2)).resolves.not.toContain(gifts[2]);
      }));

    it("whatever approval refuses the worker refuses, and what approval posts the worker posts the same way, organization-fund lines included", () =>
      inTx(db, async () => {
        const { fx, adminA, financeA } = await world();
        await setting(adminA, true);
        const general = await orgFund(adminA, fx.A, "General Fund");
        const closing = await orgFund(adminA, fx.A, "Closing Fund");
        const fee = await feeFund(db, fx.A);

        const toGeneral = await paidGift(fx.A, {
          lines: [{ fund: general, amount: 3000 }],
        });

        const toClosed = await paidGift(fx.A, {
          lines: [{ fund: closing, amount: 3100 }],
        });

        outcomeOf(
          await asCaller(
            db,
            adminA,
            "SELECT public.close_organization_fund($1, $2, 'Closed after the gift began') AS r",
            [fx.A.tenant, closing],
          ),
        );

        const withFee = await paidGift(fx.A, {
          lines: [{ amount: 3000 }, { fund: fee, fee: true, amount: 120 }],
        });

        const partlyRefunded = await paidGift(fx.A, {
          lines: [{ amount: 3200 }],
        });

        await replica(
          db,
          "UPDATE public.donations SET refund_amount = 500 WHERE id = $1",
          [partlyRefunded.intake.donationId],
        );
        const refunded = await paidGift(fx.A, { lines: [{ amount: 3300 }] });
        await role(db, null);
        await db.query(
          `INSERT INTO public.contribution_refund_attempts
             (tenant_id, donation_id, idempotency_key, requested_amount, state, provider_outcome, finalized_at)
           VALUES ($1, $2, $3, 3300, 'finalized', '{"status": "succeeded"}'::jsonb, now())`,
          [fx.A.tenant, refunded.intake.donationId, `refund:${randomUUID()}`],
        );

        const cases = [
          {
            label: "a line to an open organization fund",
            id: toGeneral.id,
            posts: true,
          },
          {
            label: "a line to an organization fund closed after the gift began",
            id: toClosed.id,
            posts: true,
          },
          { label: "a fee-cover line", id: withFee.id, posts: true },
          {
            label: "a partly refunded gift",
            id: partlyRefunded.id,
            posts: false,
          },
          {
            label: "a gift with a finalized refund",
            id: refunded.id,
            posts: false,
          },
        ];

        async function inSavepoint<T>(fn: () => Promise<T>) {
          await role(db, null);
          await db.query("SAVEPOINT auto_posting_parity");

          try {
            return await fn();
          } finally {
            await role(db, null);
            await db.query("ROLLBACK TO SAVEPOINT auto_posting_parity");
          }
        }

        for (const c of cases) {
          const byPerson = await inSavepoint(async () => {
            const a = await approve(financeA, c.id);

            return { posted: a.ok, facts: await factsOf(c.id) };
          });

          const byWorker = await inSavepoint(async () => {
            const w = await autoPost(c.id);

            const answer = w.ok ? readCommand(w.rows[0]) : null;

            return {
              posted: answer?.outcome === "posted",
              answer,
              facts: await factsOf(c.id),
            };
          });

          expect({ case: c.label, person: byPerson.posted }).toEqual({
            case: c.label,
            person: c.posts,
          });
          expect({ case: c.label, worker: byWorker.posted }).toEqual({
            case: c.label,
            worker: c.posts,
          });
          expect({ case: c.label, facts: byWorker.facts }).toEqual({
            case: c.label,
            facts: byPerson.facts,
          });

          expect(byWorker.answer).toMatchObject(
            c.posts
              ? { outcome: "posted" }
              : {
                  outcome: "refused",
                  refusal: "staged_gift_refunded_or_closed",
                },
          );
        }

        const [generalLines] = await inSavepoint(async () => {
          await outcome(toGeneral.id);

          return await factsOf(toGeneral.id);
        });

        expect(generalLines?.[0]).toMatchObject({
          fund_id: general,
          restriction_class: "unrestricted",
          label: "General Fund",
        });

        const inactive = await paidGift(fx.A, { lines: [{ amount: 3400 }] });
        await replica(
          db,
          "UPDATE public.tenants SET status = 'suspended' WHERE id = $1",
          [fx.A.tenant],
        );
        expect((await approve(financeA, inactive.id)).ok).toBe(false);
        await expect(outcome(inactive.id)).resolves.toMatchObject({
          outcome: "refused",
          refusal: "organization_inactive",
        });
        await expect(postedOf(inactive.id)).resolves.toEqual([]);
      }));

    it("the worker is a worker: only service_role may execute its entry and wrapper, a person calling the wrapper is refused, and an unknown gift answers unknown_anchor and writes nothing", () =>
      inTx(db, async () => {
        await role(db, null);
        expect(
          (
            await db.query(
              `SELECT r.rolname,
                      has_function_privilege(r.rolname, 'public.auto_post_staged_gift(uuid)', 'EXECUTE') AS wrapper,
                      has_function_privilege(r.rolname, 'tenant_guard.auto_post_staged_gift(uuid,uuid)', 'EXECUTE') AS entry
                 FROM pg_roles AS r
                WHERE r.rolname IN ('anon', 'authenticated', 'service_role')
                ORDER BY r.rolname`,
            )
          ).rows,
        ).toEqual([
          { rolname: "anon", wrapper: false, entry: false },
          { rolname: "authenticated", wrapper: false, entry: false },
          { rolname: "service_role", wrapper: true, entry: true },
        ]);
        expect(
          (
            await db.query(
              `SELECT p.prosecdef, pg_get_userbyid(p.proowner) AS owner, p.proconfig
                 FROM pg_proc AS p
                WHERE p.oid IN ('tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure,
                                'public.auto_post_staged_gift(uuid)'::regprocedure)
                ORDER BY p.prosecdef DESC`,
            )
          ).rows,
        ).toEqual([
          {
            prosecdef: true,
            owner: "tenant_guard",
            proconfig: ['search_path=""'],
          },
          {
            prosecdef: false,
            owner: "postgres",
            proconfig: ['search_path=""'],
          },
        ]);

        const { fx, adminA, financeA } = await world();
        await setting(adminA, true);
        const { id } = await paidGift(fx.A);
        await expect(
          asCaller(
            db,
            financeA,
            "SELECT public.auto_post_staged_gift($1::uuid) AS r",
            [id],
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });
        const unknown = randomUUID();
        await expect(outcome(unknown)).resolves.toEqual({
          outcome: "unknown_anchor",
          staged_gift_id: unknown,
        });
        await expect(postedOf(id)).resolves.toEqual([]);
        await expect(stateOf(id)).resolves.toMatchObject({
          status: "needs_review",
        });
      }));
  },
);
