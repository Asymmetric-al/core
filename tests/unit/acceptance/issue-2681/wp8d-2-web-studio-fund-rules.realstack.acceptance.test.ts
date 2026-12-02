import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  feeFund,
  inTx,
  outcomeOf,
  role,
  seedTwoTenants,
  staff,
  worker,
  type Staff,
} from "./wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Refusal = {
  ok: boolean;
  rows: Array<Record<string, unknown>>;
  code?: string;
  message?: string;
  hint?: string;
  detail?: string;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 2: Web Studio binds and publishes only open, shown funds, and shows an organization fund's public note (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());
    afterAll(() => db.end());

    async function asOwner(sql: string, params: unknown[]): Promise<Refusal> {
      await role(db, null);
      await db.query("SAVEPOINT wp8d_2_studio");
      try {
        const result = await db.query(sql, params);
        await db.query("RELEASE SAVEPOINT wp8d_2_studio");
        return {
          ok: true,
          rows: result.rows as Array<Record<string, unknown>>,
        };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp8d_2_studio");
        const e = error as Refusal;
        return {
          ok: false,
          rows: [],
          code: e.code,
          message: e.message,
          hint: e.hint,
          detail: e.detail,
        };
      }
    }

    async function createFund(
      admin: Staff,
      tenant: string,
      entity: string,
      name: string,
      visibility: "listed" | "direct_link_only" | "hidden",
      note: string | null,
    ) {
      return outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', $4, $5) AS r",
          [tenant, entity, name, visibility, note],
        ),
      ).id as string;
    }

    async function world() {
      const fx = await seedTwoTenants(db);
      const adminA = await staff(db, fx.A, "admin");
      const adminB = await staff(db, fx.B, "admin");
      const fee = await feeFund(db, fx.A);
      const listed = await createFund(
        adminA,
        fx.A.tenant,
        fx.A.entity,
        "General Fund",
        "listed",
        "Where help is needed most",
      );
      const direct = await createFund(
        adminA,
        fx.A.tenant,
        fx.A.entity,
        "Direct Fund",
        "direct_link_only",
        null,
      );
      const hidden = await createFund(
        adminA,
        fx.A.tenant,
        fx.A.entity,
        "Hidden Fund",
        "hidden",
        "Hidden note",
      );
      const closed = await createFund(
        adminA,
        fx.A.tenant,
        fx.A.entity,
        "Closed Fund",
        "listed",
        "Closed note",
      );
      outcomeOf(
        await asCaller(
          db,
          adminA,
          "SELECT public.close_organization_fund($1, $2, 'Closed for the Web Studio test') AS r",
          [fx.A.tenant, closed],
        ),
      );
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET description = 'Internal care notes' WHERE id = ANY($1::uuid[])",
        [[listed, direct]],
      );
      const workerA = await worker(db, fx.A, "standard");
      const missionFund = (
        await db.query(
          `INSERT INTO public.funds (tenant_id, legal_entity_id, name, description, missionary_id)
           VALUES ($1, $2, 'Field Project', 'Field project story', $3) RETURNING id`,
          [fx.A.tenant, fx.A.entity, workerA],
        )
      ).rows[0].id as string;
      return {
        fx,
        adminA,
        adminB,
        fee,
        listed,
        direct,
        hidden,
        closed,
        missionFund,
      };
    }

    async function subject(admin: Staff, tenant: string, fund: string) {
      const answer = await asCaller(
        db,
        admin,
        "SELECT * FROM public.web_studio_fund_subject($1, $2)",
        [tenant, fund],
      );
      if (!answer.ok)
        throw new Error(`refused: ${answer.code} ${answer.message}`);
      return answer.rows;
    }

    function publishCheck(tenant: string, funds: string[]) {
      return asOwner(
        "SELECT private.check_publish_worker_safety($1, '{}'::uuid[], $2::uuid[], 'listed') AS r",
        [tenant, funds],
      );
    }

    it("web_studio_fund_subject gives an open organization fund's public note, never its description", () =>
      inTx(db, async () => {
        const { fx, adminA, listed, direct } = await world();

        const [row] = await subject(adminA, fx.A.tenant, listed);
        expect(row).toMatchObject({
          id: listed,
          public_name: "General Fund",
          public_description: "Where help is needed most",
          is_active: true,
          missionary_id: null,
        });

        const [noNote] = await subject(adminA, fx.A.tenant, direct);
        expect(noNote).toMatchObject({
          id: direct,
          public_name: "Direct Fund",
        });
        expect(noNote!.public_description).toBeNull();
      }));

    it("web_studio_fund_subject finds no closed, hidden or fee-cover fund to bind, nor another organization's", () =>
      inTx(db, async () => {
        const { fx, adminA, adminB, fee, hidden, closed, listed } =
          await world();

        expect(await subject(adminA, fx.A.tenant, hidden)).toEqual([]);
        expect(await subject(adminA, fx.A.tenant, closed)).toEqual([]);
        expect(await subject(adminA, fx.A.tenant, fee)).toEqual([]);
        expect(await subject(adminB, fx.B.tenant, listed)).toEqual([]);
      }));

    it("web_studio_fund_subject leaves a missionary's fund as it was: its own description, whatever its visibility", () =>
      inTx(db, async () => {
        const { fx, adminA, missionFund } = await world();

        const [row] = await subject(adminA, fx.A.tenant, missionFund);
        expect(row).toMatchObject({
          id: missionFund,
          public_name: "Field Project",
          public_description: "Field project story",
        });
      }));

    it("publishing a page that gives to a closed or hidden organization fund is refused, naming the fund", () =>
      inTx(db, async () => {
        const { fx, hidden, closed, listed } = await world();

        for (const fund of [hidden, closed]) {
          const refused = await publishCheck(fx.A.tenant, [listed, fund]);
          expect(refused).toMatchObject({
            ok: false,
            code: "42501",
            hint: "fund_closed_or_hidden",
            detail: `fund_id=${fund}`,
          });
          expect(refused.message).toBe(
            "Cannot publish a page that gives to a closed or hidden organization fund",
          );
        }
      }));

    it("publishing a page that gives to the fee-cover fund stays refused", () =>
      inTx(db, async () => {
        const { fx, fee } = await world();

        expect(await publishCheck(fx.A.tenant, [fee])).toMatchObject({
          ok: false,
          code: "42501",
          hint: "fund_unavailable",
          detail: `fund_id=${fee}`,
        });
      }));

    it("publishing a page that gives to an open listed or direct-link organization fund, or a missionary's fund, passes", () =>
      inTx(db, async () => {
        const { fx, listed, direct, missionFund } = await world();

        const passed = await publishCheck(fx.A.tenant, [
          listed,
          direct,
          missionFund,
        ]);
        expect(passed.ok).toBe(true);
      }));
  },
);
