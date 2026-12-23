import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  GUARD_TEST_REVOKES,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  blockedBy,
  giftIntake,
  giftOf,
  holdsOf,
  inTx,
  launch,
  outcomeOf,
  pay,
  pidOf,
  removeTwoTenants,
  replica,
  role,
  seedTwoTenants,
  staff,
  stopAutoPostingElsewhere,
} from "./wp8a-rest2a-harness";
import type {
  Attempt,
  Fixture,
  GiftOptions,
  Side,
  Staff,
} from "./wp8a-rest2a-harness";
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
const AUTO_POST = "SELECT public.auto_post_staged_gift($1::uuid) AS r";
const TRANSIENT = ["40001", "40P01", "55P03", "57014"] as const;

const FAULT = [
  "DROP SCHEMA IF EXISTS p1_fault CASCADE",
  "CREATE SCHEMA p1_fault",
  `CREATE FUNCTION p1_fault.fail_receipt_fact()
   RETURNS trigger
   LANGUAGE plpgsql
   SECURITY DEFINER
   SET search_path = ''
   AS $$
   BEGIN
     IF EXISTS (
       SELECT 1
         FROM public.posted_gifts AS p
        WHERE p.id = NEW.posted_gift_id
          AND p.staged_gift_id::TEXT = ANY (
            pg_catalog.string_to_array(pg_catalog.current_setting('p1_fault.gifts', true), ',')
          )
     ) THEN
       RAISE EXCEPTION 'injected posting failure'
         USING ERRCODE = pg_catalog.current_setting('p1_fault.sqlstate', true);
     END IF;
     RETURN NEW;
   END;
   $$`,
  `CREATE TRIGGER p1_fault_fail_receipt_fact
     BEFORE INSERT ON public.gift_receipt_facts
     FOR EACH ROW EXECUTE FUNCTION p1_fault.fail_receipt_fact()`,
];

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b PR 3, P1 (c): a post that keeps failing goes to a person: held at once when the failure is not transient, after three runs when it is, with a count of failed runs that survives the failed post's rollback (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        throw new Error("Unexpected external fetch in the failing-post test");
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

    async function setting(admin: Staff) {
      outcomeOf(
        await asCaller(
          db,
          admin,
          "SELECT public.set_auto_posting_enabled($1, true, $2) AS r",
          [admin.tenant, "Clean online gifts post themselves"],
        ),
      );
    }

    async function paidGift(side: Side, options: GiftOptions, minutes: number) {
      const intake = await giftIntake(db, side, options);
      await pay(db, intake);
      const id = readStagedGift(await giftOf(db, intake.donationId)).id;
      await replica(
        db,
        "UPDATE public.staged_gifts SET created_at = '2000-01-01T00:00:00Z'::timestamptz + make_interval(mins => $2) WHERE id = $1",
        [id, minutes],
      );

      return id;
    }

    async function installFault() {
      await role(db, null);

      for (const statement of FAULT) {
        await db.query(statement);
      }
    }

    async function failWith(
      client: Client,
      giftIds: string[],
      sqlstate: string,
    ) {
      await client.query(
        "SELECT set_config('p1_fault.gifts', $1, true), set_config('p1_fault.sqlstate', $2, true)",
        [giftIds.join(","), sqlstate],
      );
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
      asService(AUTO_POST, [giftId]);

    async function due(limit: number | null) {
      const listed = await asService(
        "SELECT d.id FROM public.money_due_work($1) AS d WHERE d.kind = 'auto_post'",
        [limit],
      );

      expect(listed.ok).toBe(true);

      return listed.rows.map(readRowId);
    }

    async function dueOf(ours: string[]) {
      return (await due(null)).filter((id) => ours.includes(id));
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

    async function sequenceOf(side: Side) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT next_number::int AS next_number FROM public.legal_entity_receipt_sequences WHERE tenant_id = $1 AND legal_entity_id = $2",
            [side.tenant, side.entity],
          )
        ).rows,
      );
    }

    async function failuresOf(giftId: string) {
      await role(db, null);

      return readRows(
        (
          await db.query(
            "SELECT failed_runs, last_sqlstate FROM private.staged_gift_auto_post_failures WHERE staged_gift_id = $1",
            [giftId],
          )
        ).rows,
      );
    }

    async function heldAuditOf(giftId: string) {
      await role(db, null);

      return (
        await db.query(
          "SELECT details FROM public.audit_logs WHERE action = 'staged_gift_held' AND resource_id = $1",
          [giftId],
        )
      ).rows.map((r) => readRow(readRow(r).details));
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

    it("a failure that is not transient holds the gift at once with auto_post_failed: nothing is posted, the gift is not due on the next run, and approval by hand meets the hold", () =>
      inTx(db, async () => {
        const { fx, adminA, financeA } = await world();
        await setting(adminA);
        const id = await paidGift(fx.A, { lines: [{ amount: 3000 }] }, 1);
        await installFault();
        const sequence = await sequenceOf(fx.A);

        await failWith(db, [id], "P0001");
        await expect(autoPost(id)).resolves.toMatchObject({
          ok: true,
          rows: [
            {
              r: {
                outcome: "held",
                recorded: ["auto_post_failed"],
                failed_sqlstate: "P0001",
                failed_runs: 1,
                staged_gift_id: id,
              },
            },
          ],
        });

        await expect(holdsOf(db, id)).resolves.toEqual([
          expect.objectContaining({
            reason: "auto_post_failed",
            details: { sqlstate: "P0001", failed_runs: 1 },
            resolved_at: null,
          }),
        ]);
        await expect(stateOf(id)).resolves.toMatchObject({
          review_reason: "held",
        });
        expect((await stateOf(id)).status).not.toBe("posted");
        await expect(postedOf(id)).resolves.toEqual([]);
        await expect(sequenceOf(fx.A)).resolves.toEqual(sequence);
        await expect(heldAuditOf(id)).resolves.toEqual([
          expect.objectContaining({
            held_by_mode: "auto",
            reasons: ["auto_post_failed"],
            failed_sqlstate: "P0001",
            failed_runs: 1,
          }),
        ]);
        await expect(dueOf([id])).resolves.toEqual([]);

        const heldMessage: unknown =
          expect.stringContaining("staged_gift_held");

        await expect(approve(financeA, id)).resolves.toMatchObject({
          ok: false,
          code: "23514",
          message: heldMessage,
        });
      }));

    it("a transient failure (40001, 40P01, 55P03, 57014) leaves the gift due for three runs, each counted, with nothing of the failed post kept, then holds it", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA);
        const gifts: { id: string; sqlstate: string }[] = [];

        for (const [index, sqlstate] of TRANSIENT.entries()) {
          gifts.push({
            id: await paidGift(
              fx.A,
              { lines: [{ amount: 2000 + index }] },
              index,
            ),
            sqlstate,
          });
        }

        await installFault();
        const sequence = await sequenceOf(fx.A);

        for (const run of [1, 2]) {
          for (const { id, sqlstate } of gifts) {
            await failWith(db, [id], sqlstate);
            expect({ sqlstate, run, answer: await autoPost(id) }).toMatchObject(
              {
                sqlstate,
                run,
                answer: {
                  ok: true,
                  rows: [
                    {
                      r: {
                        outcome: "failed",
                        failed_sqlstate: sqlstate,
                        failed_runs: run,
                      },
                    },
                  ],
                },
              },
            );
            await expect(failuresOf(id)).resolves.toEqual([
              { failed_runs: run, last_sqlstate: sqlstate },
            ]);
            await expect(holdsOf(db, id)).resolves.toEqual([]);
            await expect(postedOf(id)).resolves.toEqual([]);
          }

          await expect(sequenceOf(fx.A)).resolves.toEqual(sequence);
          await expect(dueOf(gifts.map((g) => g.id))).resolves.toEqual(
            gifts.map((g) => g.id),
          );
        }

        for (const { id, sqlstate } of gifts) {
          await failWith(db, [id], sqlstate);
          expect(outcomeOf(await autoPost(id))).toMatchObject({
            outcome: "held",
            recorded: ["auto_post_failed"],
            failed_sqlstate: sqlstate,
            failed_runs: 3,
          });
          await expect(holdsOf(db, id)).resolves.toEqual([
            expect.objectContaining({
              reason: "auto_post_failed",
              details: { sqlstate, failed_runs: 3 },
            }),
          ]);
        }

        await expect(dueOf(gifts.map((g) => g.id))).resolves.toEqual([]);
      }));

    it("twenty-five gifts that fail no longer keep a twenty-sixth clean gift from posting", () =>
      inTx(db, async () => {
        const { fx, adminA } = await world();
        await setting(adminA);
        await stopAutoPostingElsewhere(db, fx.A.tenant);
        const failing: string[] = [];

        for (let index = 0; index < 25; index += 1) {
          failing.push(
            await paidGift(fx.A, { lines: [{ amount: 1000 + index }] }, index),
          );
        }

        const clean = await paidGift(fx.A, { lines: [{ amount: 1500 }] }, 30);
        await installFault();
        await failWith(db, failing, "P0001");

        const first = await due(25);
        expect(first).toEqual(failing);

        for (const id of first) {
          await autoPost(id);
        }

        await expect(dueOf([...failing, clean])).resolves.toEqual([clean]);
        expect(outcomeOf(await autoPost(clean))).toMatchObject({
          outcome: "posted",
        });
        await expect(postedOf(clean)).resolves.toEqual([
          { posted_by_mode: "auto" },
        ]);
      }));

    it("two runs on one gift at once count once (two sessions, committed)", async () => {
      const fx: Fixture = await seedTwoTenants(db);
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });

      try {
        await db.query(
          "UPDATE public.legal_entities SET tax_id = $2 WHERE id = $1",
          [fx.A.entity, TAX_ID],
        );
        const adminA = await staff(db, fx.A, "admin");
        await db.query("BEGIN");
        await setting(adminA);

        const intake = await giftIntake(db, fx.A, {
          lines: [{ amount: 4100 }],
        });

        await pay(db, intake);
        await role(db, null);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");
        const id = readStagedGift(await giftOf(db, intake.donationId)).id;

        for (const statement of FAULT) {
          await db.query(statement);
        }

        await Promise.all([s1.connect(), s2.connect()]);

        const prepare = async (client: Client) => {
          await client.query("BEGIN");
          await failWith(client, [id], "40001");
          await client.query(
            "SELECT set_config('app.current_tenant_id', '', true)",
          );
          await client.query("SET LOCAL ROLE service_role");
        };

        await prepare(s1);
        expect(
          readRow((await s1.query(AUTO_POST, [id])).rows[0]).r,
        ).toMatchObject({
          outcome: "failed",
          failed_runs: 1,
        });
        const follower = await pidOf(s2);
        await prepare(s2);
        const pending = launch(s2, AUTO_POST, [id]);
        await expect(blockedBy(db, follower)).resolves.toBe(true);
        await s1.query("COMMIT");
        const followed = await pending;
        await s2.query(followed.ok ? "COMMIT" : "ROLLBACK");

        expect(followed).toMatchObject({
          ok: true,
          rows: [
            {
              r: {
                outcome: "failed",
                failed_sqlstate: "40001",
                failed_runs: 1,
              },
            },
          ],
        });
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 1, last_sqlstate: "40001" },
        ]);

        await prepare(s1);
        expect(
          readRow((await s1.query(AUTO_POST, [id])).rows[0]).r,
        ).toMatchObject({
          outcome: "failed",
          failed_runs: 2,
        });
        await s1.query("COMMIT");
        await expect(failuresOf(id)).resolves.toEqual([
          { failed_runs: 2, last_sqlstate: "40001" },
        ]);
        await expect(holdsOf(db, id)).resolves.toEqual([]);
        await expect(postedOf(id)).resolves.toEqual([]);
      } finally {
        await Promise.allSettled([s1.end(), s2.end()]);
        await db.query("ROLLBACK").catch(() => undefined);
        await role(db, null);
        await db.query("DROP SCHEMA IF EXISTS p1_fault CASCADE");
        await db.query(
          "UPDATE public.contribution_approval_policies SET auto_posting_enabled = false WHERE tenant_id = ANY($1::uuid[])",
          [[fx.A.tenant, fx.B.tenant]],
        );
        await db
          .query(
            "DELETE FROM private.staged_gift_auto_post_failures WHERE tenant_id = ANY($1::uuid[])",
            [[fx.A.tenant, fx.B.tenant]],
          )
          .catch(() => undefined);
        await removeTwoTenants(db, fx);
      }
    });
  },
);
