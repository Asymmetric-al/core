import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { beforeAll, afterAll, describe, expect, it, test } from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  endClean,
  seedTwoTenants,
  staff,
  pay,
  giftIntake,
  giftOf,
  asCaller,
  inTx,
  blockedBy,
  pidOf,
} from "./wp8a-rest2a-harness";
import type { Staff } from "./wp8a-rest2a-harness";
import {
  readCommand,
  readRow,
  readStagedGift,
  readText,
} from "./postgres-result";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires a migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("reviewed posted gift revisions", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  beforeAll(() => db.connect());

  afterAll(() => endClean(db));

  async function fixture() {
    const { A } = await seedTwoTenants(db);
    const admin = await staff(db, A, "admin");
    const other = await staff(db, A, "admin");
    const intake = await giftIntake(db, A);
    await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId));

    const rev = readText(
      readRow(
        (
          await db.query(
            "select updated_at::text rev from public.staged_gifts where id=$1",
            [stage.id],
          )
        ).rows[0],
      ).rev,
    );

    const posted = await asCaller(
      db,
      admin,
      "select public.approve_and_post_staged_gift($1,$2,$3,$4,$5) r",
      [A.tenant, stage.id, rev, randomUUID(), "Post test gift"],
    );

    expect(posted.ok, posted.message).toBe(true);
    const gift = readText(readCommand(posted.rows[0]).posted_gift_id);

    return { A, admin, other, gift };
  }

  const setPolicy = (who: Staff, mode: string) =>
    asCaller(
      db,
      who,
      "select public.set_contribution_approval_policy($1,'{}','{}',$2,true) r",
      [mode, "Finance policy"],
    );

  const requestSql =
    "select public.request_contribution_change($1,'anonymity_correction',$2,'Reviewed visibility',true,$3,false) r";

  const itemSql =
    "select public.apply_posted_gift_item($1,$2,'anonymity_correction',$3,$4,'Reviewed visibility',true) r";

  it("requires the reviewed revision and keeps request replays bound to it", () =>
    inTx(db, async () => {
      const f = await fixture();
      const key = randomUUID();

      const request = (revision?: number) =>
        asCaller(db, f.admin, requestSql, [
          f.gift,
          revision === undefined
            ? { anonymous: false }
            : { anonymous: false, reviewedRevision: revision },
          key,
        ]);

      expect((await request()).code).toBe("22023");
      const saved = await request(0);
      expect(saved.ok, saved.message).toBe(true);
      expect((await setPolicy(f.admin, "one_approver")).ok).toBe(true);
      expect(
        readCommand(
          (
            await asCaller(db, f.other, itemSql, [
              f.gift,
              randomUUID(),
              { anonymous: true },
              0,
            ])
          ).rows[0],
        ).status,
      ).toBe("applied");
      expect((await request(0)).rows).toEqual(saved.rows);
      expect((await request(1)).code).toBe("23505");
      expect(
        (
          await asCaller(db, f.admin, itemSql, [
            f.gift,
            randomUUID(),
            { anonymous: false },
            null,
          ])
        ).code,
      ).toBe("22023");
      expect(
        (
          await asCaller(db, f.admin, itemSql, [
            f.gift,
            randomUUID(),
            { anonymous: false },
            0,
          ])
        ).code,
      ).toBe("40001");
      expect(
        (
          await db.query(
            "select revision,is_anonymous from private.posted_gift_revision_state where tenant_id=$1 and posted_gift_id=$2",
            [f.A.tenant, f.gift],
          )
        ).rows,
      ).toEqual([{ revision: 1, is_anonymous: true }]);
    }));

  it.each(["request", "batch"] as const)(
    "refuses stale Named %s after waiting for the intervening Anonymous change",
    async (kind) => {
      const right = new Client({ connectionString: ADMIN_URL });
      await right.connect();

      try {
        await db.query("begin");
        const f = await fixture();
        const strict = await setPolicy(f.admin, "separation_of_duties");
        expect(strict.ok, strict.message).toBe(true);

        const prepared = await asCaller(db, f.admin, itemSql, [
          f.gift,
          randomUUID(),
          { anonymous: true },
          0,
        ]);

        expect(prepared.ok, prepared.message).toBe(true);
        await db.query("commit");
        await db.query("begin");

        const approval = await asCaller(
          db,
          f.other,
          "select public.decide_contribution_change_request($1,'approve','Reviewed anonymity',true) r",
          [readText(readCommand(prepared.rows[0]).id)],
        );

        expect(approval.ok, approval.message).toBe(true);
        await right.query("begin");
        await right.query("set local statement_timeout='8s'");
        const key = randomUUID();
        const pid = await pidOf(right);

        const pending =
          kind === "request"
            ? asCaller(right, f.admin, requestSql, [
                f.gift,
                { anonymous: false, reviewedRevision: 0 },
                key,
              ])
            : asCaller(right, f.admin, itemSql, [
                f.gift,
                key,
                { anonymous: false },
                0,
              ]);

        const waited = await blockedBy(db, pid);
        await db.query("commit");
        const result = await pending;
        expect(result.code).toBe("40001");
        expect(waited).toBe(true);
        expect(
          (
            await db.query(
              "select count(*)::int n from public.contribution_correction_requests where tenant_id=$1 and request_command_id=$2",
              [f.A.tenant, key],
            )
          ).rows,
        ).toEqual([{ n: 0 }]);
      } finally {
        await db.query("rollback");
        await right.query("rollback");
        await right.end();
      }
    },
    20_000,
  );
});
