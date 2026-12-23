import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  giftIntake,
  giftOf,
  inTx,
  outcomeOf,
  pay,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Attempt, GiftOptions, Side, Staff } from "./wp8a-rest2a-harness";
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
const FREE_TEXT = "Free text fund name";
const ALIAS = "Field partner";

const NOBODY_ANSWERED: unknown = expect.objectContaining({
  source: "built_in",
  answer: { deductibility_policy: "fully_deductible" },
  is_confirmed: false,
});

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 (b): a facts line for a worker's own fund is labelled by the worker's name projection and keeps its Fund ID, by approval and by the worker alike, from one helper (real stack, single session, rolled back)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the fact-label test");
      });
      await db.connect();
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db.end();
    });

    async function workerFund(side: Side, missionaryId: string) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, 'direct_link_only') RETURNING id`,
            [side.tenant, side.entity, FREE_TEXT, missionaryId],
          )
        ).rows[0],
      );
    }

    async function unnamedWorker(side: Side) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, public_alias, security_level, security_level_source, do_not_publish)
           VALUES ($1, $2, 'Unpublished worker', NULL, 'standard', 'manual', true)`,
        [party, side.tenant],
      );

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.missionaries (tenant_id, legal_entity_id, party_id)
             VALUES ($1, $2, $3) RETURNING id`,
            [side.tenant, side.entity, party],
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

    async function world() {
      const fx = await seedTwoTenants(db);
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = $2 WHERE id = ANY($1::uuid[])",
        [[fx.A.entity, fx.B.entity], TAX_ID],
      );
      const adminA = await staff(db, fx.A, "admin");
      const financeA = await staff(db, fx.A, "finance");
      const w = await worker(db, fx.A, "standard");
      const own = await workerFund(fx.A, w);
      const general = await orgFund(adminA, fx.A, "General Fund");

      return { fx, adminA, financeA, w, own, general };
    }

    async function setting(admin: Staff, enabled: boolean) {
      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, $2, $3) AS r",
          [admin.tenant, enabled, "Clean online gifts post themselves"],
        ),
      );
    }

    async function paidGift(side: Side, options: GiftOptions) {
      const intake = await giftIntake(db, side, options);
      await pay(db, intake);

      return readStagedGift(await giftOf(db, intake.donationId)).id;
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

    async function approve(finance: Staff, giftId: string) {
      await role(db, null);

      const rev = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS updated_at FROM public.staged_gifts WHERE id = $1",
              [giftId],
            )
          ).rows[0],
        ).updated_at,
      );

      return await asCaller(
        db,
        finance,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3::timestamptz, $4, $5) AS r",
        [finance.tenant, giftId, rev, randomUUID(), "Approved by a person"],
      );
    }

    async function factLines(giftId: string) {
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

      expect(rows).toHaveLength(1);

      const snapshot = readRow(rows[0]).lines_snapshot;

      if (!Array.isArray(snapshot)) {
        throw new TypeError("Expected receipt snapshot lines");
      }

      return readRows(snapshot);
    }

    function expected(w: string, own: string, general: string) {
      return [
        {
          line_number: 1,
          amount_cents: 2500,
          is_fee_cover: false,
          fund_id: own,
          missionary_id: w,
          label: ALIAS,
          deductibility: NOBODY_ANSWERED,
        },
        {
          line_number: 2,
          amount_cents: 1500,
          is_fee_cover: false,
          fund_id: null,
          missionary_id: w,
          label: ALIAS,
          deductibility: NOBODY_ANSWERED,
        },
        {
          line_number: 3,
          amount_cents: 1000,
          is_fee_cover: false,
          fund_id: general,
          missionary_id: null,
          label: "General Fund",
          restriction_class: "unrestricted",
          deductibility: NOBODY_ANSWERED,
        },
      ];
    }

    const lines = (w: string, own: string, general: string) => ({
      lines: [
        { fund: own, amount: 2500 },
        { missionary: w, amount: 1500 },
        { fund: general, amount: 1000 },
      ],
    });

    it("posted by approval by hand: the worker's own fund line carries the worker's alias and names the worker, keeps its Fund ID, and the fund's free-text name is on no line; the organization fund line keeps its name and class", () =>
      inTx(db, async () => {
        const { fx, financeA, w, own, general } = await world();
        const id = await paidGift(fx.A, lines(w, own, general));

        expect(outcomeOf(await approve(financeA, id))).toMatchObject({
          duplicate: false,
        });
        const facts = await factLines(id);
        expect(facts).toEqual(expected(w, own, general));
        expect(JSON.stringify(facts)).not.toContain(FREE_TEXT);
      }));

    it("posted by the worker: the same lines, labelled the same way", () =>
      inTx(db, async () => {
        const { fx, adminA, w, own, general } = await world();
        await setting(adminA, true);
        const id = await paidGift(fx.A, lines(w, own, general));

        expect(outcomeOf(await autoPost(id))).toMatchObject({
          outcome: "posted",
          receipt_eligibility: "eligible",
        });
        const facts = await factLines(id);
        expect(facts).toEqual(expected(w, own, general));
        expect(JSON.stringify(facts)).not.toContain(FREE_TEXT);
      }));

    it("a worker with no public name (do-not-publish, no alias): the facts line still names the worker and keeps its Fund ID, and its label is JSON null, never the fund's free-text name or the worker's legal name", () =>
      inTx(db, async () => {
        const { fx, financeA } = await world();
        const unnamed = await unnamedWorker(fx.A);
        const fund = await workerFund(fx.A, unnamed);
        const id = await paidGift(fx.A, { lines: [{ fund, amount: 2500 }] });

        expect(outcomeOf(await approve(financeA, id))).toMatchObject({
          duplicate: false,
          receipt_eligibility: "eligible",
        });
        const facts = await factLines(id);
        expect(facts).toEqual([
          {
            line_number: 1,
            amount_cents: 2500,
            is_fee_cover: false,
            fund_id: fund,
            missionary_id: unnamed,
            label: null,
            deductibility: NOBODY_ANSWERED,
          },
        ]);
        expect(JSON.stringify(facts)).not.toContain(FREE_TEXT);
        expect(JSON.stringify(facts)).not.toContain("Unpublished worker");
      }));

    it("one helper: approval and the worker both build their facts lines with private.receipt_fact_lines, which only tenant_guard may execute and which refuses another organization", () =>
      inTx(db, async () => {
        await role(db, null);

        const defs = readRows(
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS fn, pg_get_functiondef(p.oid) AS def
               FROM pg_proc AS p
              WHERE p.oid IN ('tenant_guard.approve_and_post_staged_gift(uuid,uuid,timestamptz,uuid,text)'::regprocedure,
                              'tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure)
              ORDER BY 1`,
            )
          ).rows,
        ).map(({ fn, def }) => ({ fn: readText(fn), def: readText(def) }));

        expect(defs).toHaveLength(2);

        for (const { fn, def } of defs) {
          expect({
            fn,
            calls: def.includes("private.receipt_fact_lines("),
            inline: def.includes("'label'"),
          }).toEqual({ fn, calls: true, inline: false });
        }

        expect(
          (
            await db.query(
              `SELECT r.rolname,
                      has_function_privilege(r.rolname, 'private.receipt_fact_lines(uuid,uuid)', 'EXECUTE') AS can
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

        const { fx, w, own, general } = await world();
        const id = await paidGift(fx.A, lines(w, own, general));
        await role(db, null);
        await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
          fx.A.tenant,
        ]);
        expect(
          readRow(
            (
              await db.query(
                "SELECT private.receipt_fact_lines($1, $2) AS lines",
                [fx.A.tenant, id],
              )
            ).rows[0],
          ).lines,
        ).toEqual(expected(w, own, general));
        await db.query("SAVEPOINT other_org");
        await expect(
          db.query("SELECT private.receipt_fact_lines($1, $2)", [
            fx.B.tenant,
            id,
          ]),
        ).rejects.toMatchObject({ code: "42501" });
        await db.query("ROLLBACK TO SAVEPOINT other_org");
        await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      }));
  },
);
