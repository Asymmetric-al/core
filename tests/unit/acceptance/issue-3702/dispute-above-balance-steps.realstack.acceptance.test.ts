import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  attempt,
  endClean,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import { disputeKit } from "./dispute-steps-harness";
import { reference } from "./settle-message-harness";
import type { MessageGift } from "./settle-message-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires migrated PostgreSQL", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("the life of a dispute above its gift", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const kit = disputeKit(db);

  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  describe("the steps", () => {
    async function openStep(f: MessageGift, id: string) {
      return readRow(
        (
          await db.query(
            `select d.id, s.event_id, s.line_shares from private.gift_dispute_steps s
               join public.gift_disputes d on d.id=s.gift_dispute_id
              where d.tenant_id=$1 and d.dispute_id=$2 order by s.step desc limit 1`,
            [f.A.tenant, id],
          )
        ).rows[0],
      );
    }

    const insert = async (
      f: MessageGift,
      id: string,
      values: { kind: string; gift: number; shares: unknown; amount?: number },
    ) => {
      const last = await openStep(f, id);

      await db.query(
        `insert into private.gift_dispute_steps(tenant_id,gift_dispute_id,step,kind,amount_cents,gift_cents,line_shares,event_id,happened_at)
         select $1,$2,max(step)+1,$3,$4,$5,$6::jsonb,$7,now() from private.gift_dispute_steps where gift_dispute_id=$2`,
        [
          f.A.tenant,
          last.id,
          values.kind,
          values.amount ?? 15_000,
          values.gift,
          JSON.stringify(values.shares),
          last.event_id,
        ],
      );

      return await attempt(
        db,
        "set constraints private.gift_dispute_steps_complete immediate",
        [],
      );
    };

    it("are refused at commit when they differ from the dispute or from the gift", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true, lines: [6000, 4000] });
        const id = reference("dp");
        await kit.tell(f, id, "lost", 15_000);
        const { line_shares } = await openStep(f, id);
        const line = Object.keys(readRow(line_shares))[0] ?? "";

        for (const [values, message] of [
          [
            { kind: "opened", gift: 10_000, shares: line_shares },
            "gift_dispute_step_differs",
          ],
          [
            { kind: "lost", gift: 9000, shares: line_shares },
            "gift_dispute_step_differs",
          ],
          [
            { kind: "lost", gift: 10_000, shares: { [line]: 10_000 } },
            "gift_dispute_step_shares",
          ],
          [
            { kind: "lost", gift: 10_000, shares: {} },
            "gift_dispute_step_shares",
          ],
          [
            { kind: "lost", gift: 10_000, shares: { [randomUUID()]: 10_000 } },
            "gift_dispute_step_shares",
          ],
        ] as const) {
          await db.query("savepoint tampered");
          await expect(insert(f, id, values)).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message,
          });
          await db.query("rollback to savepoint tampered");
        }

        await expect(
          insert(f, id, { kind: "lost", gift: 10_000, shares: line_shares }),
        ).resolves.toMatchObject({ ok: true });
      }));

    it("lets the guard only add a dispute of the organization it entered to those with dates to check", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 5000);

        const enter = (tenant: string) =>
          db.query("select set_config('app.current_tenant_id',$1,true)", [
            tenant,
          ]);

        const { rows } = await db.query(
          "select id from public.gift_disputes where tenant_id=$1 and dispute_id=$2",
          [f.A.tenant, id],
        );

        const dispute = readRowId(rows[0]);

        const add = () =>
          attempt(
            db,
            "insert into private.gift_dispute_date_checks(tenant_id,gift_dispute_id) values($1,$2) on conflict do nothing",
            [f.A.tenant, dispute],
          );

        await role(db, "tenant_guard");

        for (const tenant of ["", f.B.tenant]) {
          await enter(tenant);
          await expect(add()).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await enter(f.A.tenant);
        await expect(add()).resolves.toMatchObject({ ok: true });
        await expect(add()).resolves.toMatchObject({ ok: true });

        for (const reader of [
          "tenant_guard",
          "service_role",
          "authenticated",
          "anon",
        ]) {
          await role(db, reader);

          for (const sql of [
            "select * from private.gift_dispute_date_checks",
            "update private.gift_dispute_date_checks set tenant_id=tenant_id",
            "delete from private.gift_dispute_date_checks",
          ]) {
            await expect(attempt(db, sql, [])).resolves.toMatchObject({
              ok: false,
              code: "42501",
            });
          }
        }

        await role(db, null);
        await expect(
          db.query(
            "select gift_dispute_id from private.gift_dispute_date_checks where tenant_id=$1",
            [f.A.tenant],
          ),
        ).resolves.toMatchObject({ rows: [{ gift_dispute_id: dispute }] });
      }));

    it("tells the first day of a dispute only to the organization that was entered", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        const told = 1_790_000_000;
        await kit.tell(f, id, "needs_response", 5000, told);

        const ask = async (tenant: string) => {
          await role(db, null);
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            f.A.tenant,
          ]);

          const { rows } = await db.query(
            "select d::text as dispute from public.gift_disputes d where tenant_id=$1 and dispute_id=$2",
            [f.A.tenant, id],
          );

          await role(db, "tenant_guard");
          await db.query("select set_config('app.current_tenant_id',$1,true)", [
            tenant,
          ]);

          return await attempt(
            db,
            "select extract(epoch from private.gift_dispute_first_day($1::public.gift_disputes))::int as at",
            [readText(readRow(rows[0]).dispute)],
          );
        };

        for (const tenant of ["", f.B.tenant]) {
          await expect(ask(tenant)).resolves.toMatchObject({
            ok: false,
            code: "42501",
          });
        }

        await expect(ask(f.A.tenant)).resolves.toMatchObject({
          ok: true,
          rows: [{ at: told }],
        });
        await role(db, null);
      }));

    it("can't be changed, removed or read by anyone but the guard", () =>
      inTx(db, async () => {
        const f = await kit.gift({ post: true });
        const id = reference("dp");
        await kit.tell(f, id, "needs_response", 15_000);

        for (const sql of [
          "update private.gift_dispute_steps set gift_cents=1",
          "delete from private.gift_dispute_steps",
          "truncate private.gift_dispute_steps cascade",
        ]) {
          await expect(attempt(db, sql, [])).resolves.toMatchObject({
            ok: false,
            code: "23514",
            message: "posted_fact_immutable",
          });
        }

        for (const reader of ["service_role", "authenticated", "anon"]) {
          await role(db, reader);
          await expect(
            attempt(db, "select * from private.gift_dispute_steps", []),
          ).resolves.toMatchObject({ ok: false, code: "42501" });
          await role(db, null);
        }

        await role(db, "tenant_guard");
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.B.tenant,
        ]);
        await expect(
          db.query("select * from private.gift_dispute_steps"),
        ).resolves.toMatchObject({ rowCount: 0 });
        await db.query("select set_config('app.current_tenant_id',$1,true)", [
          f.A.tenant,
        ]);
        await expect(
          db.query("select * from private.gift_dispute_steps"),
        ).resolves.toMatchObject({ rowCount: 1 });
        await role(db, null);
      }));
  });
});
