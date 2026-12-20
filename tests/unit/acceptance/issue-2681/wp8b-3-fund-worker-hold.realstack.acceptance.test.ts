import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  giftIntake,
  giftOf,
  holdsOf,
  inTx,
  outcomeOf,
  pay,
  reasons,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";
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

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 (a): intake finds the worker who owns a line's fund, so a gift to a restricted worker's own fund is held at staging and approval by hand sees the hold (real stack, single session, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error(
          "Unexpected external fetch in the fund-worker hold test",
        );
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
      const financeA = await staff(db, fx.A, "finance");

      return { fx, adminA, financeA };
    }

    async function workerFund(side: Side, missionaryId: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, 'Free text fund name', $3, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, missionaryId],
          )
        ).rows[0],
      );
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

    async function restrict(admin: Staff, missionaryId: string) {
      await role(db, null);

      const party = readText(
        readRow(
          (
            await db.query(
              "SELECT party_id FROM public.missionaries WHERE id = $1",
              [missionaryId],
            )
          ).rows[0],
        ).party_id,
      );

      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.restrict_worker_publication($1, $2, 'high_risk', NULL, NULL, 'Field risk raised') AS r",
          [admin.tenant, party],
        ),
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

    async function postedOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT posted_by_mode FROM public.posted_gifts WHERE staged_gift_id = $1",
            [giftId],
          )
        ).rows,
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

    async function staged(intake: Awaited<ReturnType<typeof giftIntake>>) {
      const paid = await pay(db, intake);
      const gift = readStagedGift(await giftOf(db, intake.donationId));

      return { paid, id: gift.id };
    }

    it("a gift to the own fund of a worker restricted after checkout but before payment is held restricted_worker at staging, naming that worker once, and approval by hand is refused staged_gift_held and posts nothing", () =>
      inTx(db, async () => {
        const { fx, adminA, financeA } = await world();
        const w = await worker(db, fx.A, "standard");
        const fund = await workerFund(fx.A, w);

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 1000 }, { fund, amount: 2600 }],
        });

        await restrict(adminA, w);

        const { paid, id } = await staged(intake);

        expect(paid.outcome).toMatchObject({
          outcome: "applied",
          holds: ["restricted_worker"],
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

        const heldMessage: unknown =
          expect.stringContaining("staged_gift_held");

        await expect(approve(financeA, id)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: heldMessage,
        });
        await expect(postedOf(id)).resolves.toEqual([]);
      }));

    it("a worker restricted from the start, given to through their own fund and by name on one gift, is named once in one restricted_worker hold", () =>
      inTx(db, async () => {
        const { fx } = await world();
        const w = await worker(db, fx.A, "restricted");
        const fund = await workerFund(fx.A, w);

        const { paid, id } = await staged(
          await giftIntake(db, fx.A, {
            lines: [
              { fund, amount: 1500 },
              { missionary: w, amount: 900 },
            ],
          }),
        );

        expect(paid.outcome).toMatchObject({ holds: ["restricted_worker"] });
        await expect(holdsOf(db, id)).resolves.toEqual([
          expect.objectContaining({
            reason: "restricted_worker",
            details: { missionary_ids: [w] },
          }),
        ]);
      }));

    it("records the hold when a worker is restricted after their fund gift was staged", () =>
      inTx(db, async () => {
        const { fx, adminA, financeA } = await world();
        const w = await worker(db, fx.A, "standard");
        const fund = await workerFund(fx.A, w);

        const { id } = await staged(
          await giftIntake(db, fx.A, { lines: [{ fund, amount: 2700 }] }),
        );

        expect(reasons(await holdsOf(db, id))).toEqual([]);
        await restrict(adminA, w);
        expect(reasons(await holdsOf(db, id))).toEqual(["restricted_worker"]);
        await expect(approve(financeA, id)).resolves.toMatchObject({
          ok: false,
          code: "23514",
        });
      }));

    it("controls: a standard worker's own fund and an organization fund get no hold at staging, and approval by hand posts each", () =>
      inTx(db, async () => {
        const { fx, adminA, financeA } = await world();
        const w = await worker(db, fx.A, "standard");
        const own = await workerFund(fx.A, w);
        const general = await orgFund(adminA, fx.A, "General Fund");

        for (const fund of [own, general]) {
          const { paid, id } = await staged(
            await giftIntake(db, fx.A, { lines: [{ fund, amount: 2700 }] }),
          );

          expect(paid.outcome).toMatchObject({ holds: [] });
          expect(reasons(await holdsOf(db, id))).toEqual([]);
          await expect(stateOf(id)).resolves.toMatchObject({
            review_reason: "awaiting_review",
          });
          expect(outcomeOf(await approve(financeA, id))).toMatchObject({
            duplicate: false,
          });
          await expect(postedOf(id)).resolves.toEqual([
            { posted_by_mode: "human" },
          ]);
        }
      }));

    it("one resolution: intake and the worker both find a line's worker through private.line_worker_id, which only tenant_guard may execute and which refuses another organization", () =>
      inTx(db, async () => {
        await role(db, null);

        const defs = readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def
               FROM pg_proc AS p
              WHERE p.oid IN ('tenant_guard.money_apply_payment_event(uuid)'::regprocedure,
                              'tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure)
              ORDER BY 1`,
            )
          ).rows,
        ).map(({ fn, def }) => ({ fn: readText(fn), def: readText(def) }));

        expect(defs.map((d) => d.fn)).toEqual([
          "tenant_guard.auto_post_staged_gift(uuid,uuid)",
          "tenant_guard.money_apply_payment_event(uuid)",
        ]);

        for (const { fn, def } of defs) {
          expect({
            fn,
            calls: def.includes("private.line_worker_id("),
          }).toEqual({ fn, calls: true });
          expect({ fn, inline: def.includes("f.missionary_id") }).toEqual({
            fn,
            inline: false,
          });
        }

        expect(
          (
            await db.query(
              `SELECT r.rolname,
                      has_function_privilege(r.rolname, 'private.line_worker_id(uuid,uuid,uuid)', 'EXECUTE') AS can
                 FROM pg_roles AS r
                WHERE r.rolname IN ('anon', 'authenticated', 'service_role', 'tenant_guard')
                ORDER BY r.rolname`,
            )
          ).rows,
        ).toEqual([
          { rolname: "anon", can: false },
          { rolname: "authenticated", can: false },
          { rolname: "service_role", can: false },
          { rolname: "tenant_guard", can: true },
        ]);

        const { fx } = await world();
        const w = await worker(db, fx.A, "standard");
        const fund = await workerFund(fx.A, w);
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          fx.A.tenant,
        ]);
        expect(
          (
            await db.query(
              `SELECT private.line_worker_id($1, NULL, $2) AS by_fund,
                      private.line_worker_id($1, $3, $2) AS by_name,
                      private.line_worker_id($1, NULL, $4) AS org_fund`,
              [fx.A.tenant, fund, w, fx.A.fund],
            )
          ).rows[0],
        ).toEqual({ by_fund: w, by_name: w, org_fund: null });
        await db.query("SAVEPOINT other_org");
        await expect(
          db.query("SELECT private.line_worker_id($1, NULL, $2)", [
            fx.B.tenant,
            fund,
          ]),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT other_org");
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      }));
  },
);
