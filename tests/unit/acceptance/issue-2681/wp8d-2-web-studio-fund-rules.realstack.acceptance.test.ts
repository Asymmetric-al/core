import { isRecord } from "../../../../packages/api/src/shared/json-coerce";
import { createProviderSession } from "../shared/provider-session";
import { Client } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  blockedBy,
  feeFund,
  inTx,
  outcomeOf,
  pidOf,
  removeTwoTenants,
  role,
  seedTwoTenants,
  staff,
  worker,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

function refusal(error: unknown): Refusal {
  if (!isRecord(error)) {
    throw error;
  }

  return {
    ok: false,
    rows: [],
    code: error.code === undefined ? undefined : readText(error.code),
    message: error.message === undefined ? undefined : readText(error.message),
    hint: error.hint === undefined ? undefined : readText(error.hint),
    detail: error.detail === undefined ? undefined : readText(error.detail),
  };
}

type Refusal = {
  ok: boolean;
  rows: ReturnType<typeof readRows>;
  code?: string;
  message?: string;
  hint?: string;
  detail?: string;
};

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8d PR 2: Web Studio binds and publishes only open, shown funds, and shows an organization fund's public note (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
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
          rows: readRows(result.rows),
        };
      } catch (error) {
        await db.query("ROLLBACK TO SAVEPOINT wp8d_2_studio");

        return refusal(error);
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
      return readText(
        outcomeOf(
          await asCaller(
            db,
            admin,
            "SELECT public.create_organization_fund($1, $2, $3, 'unrestricted', $4, $5) AS r",
            [tenant, entity, name, visibility, note],
          ),
        ).id,
      );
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

      const missionFund = readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, description, missionary_id)
           VALUES ($1, $2, 'Field Project', 'Field project story', $3) RETURNING id`,
            [fx.A.tenant, fx.A.entity, workerA],
          )
        ).rows[0],
      );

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

      if (!answer.ok) {
        throw new Error(`refused: ${answer.code} ${answer.message}`);
      }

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
        assert.isDefined(noNote);
        expect(noNote).toMatchObject({
          id: direct,
          public_name: "Direct Fund",
        });
        expect(noNote.public_description).toBeNull();
      }));

    it("web_studio_fund_subject finds no closed, hidden or fee-cover fund to bind, nor another organization's", () =>
      inTx(db, async () => {
        const { fx, adminA, adminB, fee, hidden, closed, listed } =
          await world();

        await expect(subject(adminA, fx.A.tenant, hidden)).resolves.toEqual([]);
        await expect(subject(adminA, fx.A.tenant, closed)).resolves.toEqual([]);
        await expect(subject(adminA, fx.A.tenant, fee)).resolves.toEqual([]);
        await expect(subject(adminB, fx.B.tenant, listed)).resolves.toEqual([]);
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

        await expect(publishCheck(fx.A.tenant, [fee])).resolves.toMatchObject({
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

    const PUBLISH =
      "SELECT private.check_publish_worker_safety($1, '{}'::uuid[], $2::uuid[], 'listed') AS r";

    const CHANGES = {
      close:
        "SELECT public.close_organization_fund($1, $2, 'Closed while a page was being published') AS r",
      hide: "SELECT public.set_organization_fund_visibility($1, $2, 'hidden', 'Hidden while a page was being published') AS r",
    } as const;

    async function send(
      client: Client,
      sql: string,
      params: unknown[],
    ): Promise<Refusal> {
      try {
        const result = await client.query(sql, params);

        return { ok: true, rows: readRows(result.rows) };
      } catch (error) {
        return refusal(error);
      }
    }

    async function beginAs(client: Client, who: Staff | null) {
      await client.query("BEGIN");

      if (!who) {
        return;
      }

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

    async function committedOpenFund() {
      const fx = await seedTwoTenants(db);
      const adminA = await staff(db, fx.A, "admin");
      await db.query("BEGIN");

      try {
        const fund = await createFund(
          adminA,
          fx.A.tenant,
          fx.A.entity,
          "Race Fund",
          "listed",
          null,
        );

        await db.query("COMMIT");

        return { fx, adminA, fund };
      } catch (error) {
        await db.query("ROLLBACK").catch(() => undefined);
        await removeTwoTenants(db, fx);
        throw error;
      }
    }

    async function fundState(fund: string) {
      await role(db, null);

      return readRow(
        (
          await db.query(
            "SELECT is_active, public_visibility FROM public.funds WHERE id = $1",
            [fund],
          )
        ).rows[0],
      );
    }

    describe.each(["close", "hide"] as const)("%s", (change) => {
      it(`a ${change} that holds the fund first makes a publish wait, and once it commits the publish is refused with fund_closed_or_hidden (two sessions, committed)`, async () => {
        const { fx, adminA, fund } = await committedOpenFund();
        const blocker = new Client({ connectionString: ADMIN_URL });
        const waiter = new Client({ connectionString: ADMIN_URL });
        await Promise.all([blocker.connect(), waiter.connect()]);

        try {
          await beginAs(blocker, adminA);
          expect(
            (await send(blocker, CHANGES[change], [fx.A.tenant, fund])).ok,
          ).toBe(true);

          await beginAs(waiter, null);
          const waiterPid = await pidOf(waiter);
          const pending = send(waiter, PUBLISH, [fx.A.tenant, [fund]]);
          await expect(blockedBy(db, waiterPid)).resolves.toBe(true);

          await blocker.query("COMMIT");
          const published = await pending;
          await waiter.query("ROLLBACK");

          expect(published).toMatchObject({
            ok: false,
            code: "42501",
            hint: "fund_closed_or_hidden",
            detail: `fund_id=${fund}`,
          });
          await expect(fundState(fund)).resolves.toEqual(
            change === "close"
              ? { is_active: false, public_visibility: "listed" }
              : { is_active: true, public_visibility: "hidden" },
          );
        } finally {
          await blocker.end().catch(() => undefined);
          await waiter.end().catch(() => undefined);
          await removeTwoTenants(db, fx);
        }
      });

      it(`a publish that holds the fund first makes a ${change} wait until the publish commits, and the ${change} then commits (two sessions, committed)`, async () => {
        const { fx, adminA, fund } = await committedOpenFund();
        const blocker = new Client({ connectionString: ADMIN_URL });
        const waiter = new Client({ connectionString: ADMIN_URL });
        await Promise.all([blocker.connect(), waiter.connect()]);

        try {
          await beginAs(blocker, null);
          expect((await send(blocker, PUBLISH, [fx.A.tenant, [fund]])).ok).toBe(
            true,
          );

          await beginAs(waiter, adminA);
          const waiterPid = await pidOf(waiter);
          const pending = send(waiter, CHANGES[change], [fx.A.tenant, fund]);
          await expect(blockedBy(db, waiterPid)).resolves.toBe(true);
          await expect(fundState(fund)).resolves.toEqual({
            is_active: true,
            public_visibility: "listed",
          });

          await blocker.query("COMMIT");
          const changed = await pending;
          await waiter.query(changed.ok ? "COMMIT" : "ROLLBACK");

          expect(changed.ok).toBe(true);
          await expect(fundState(fund)).resolves.toEqual(
            change === "close"
              ? { is_active: false, public_visibility: "listed" }
              : { is_active: true, public_visibility: "hidden" },
          );
        } finally {
          await blocker.end().catch(() => undefined);
          await waiter.end().catch(() => undefined);
          await removeTwoTenants(db, fx);
        }
      });
    });
  },
);
