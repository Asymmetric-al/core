import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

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

import { filesFrom, undoing } from "../issue-1133/field-files";
import { migration } from "../issue-2675/harness";
import { SECOND_APPROVER_CASES } from "../../../fixtures/second-approver-cases";
import type { SecondApproverCase } from "../../../fixtures/second-approver-cases";
import { leftovers, removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readStagedGift,
  readText,
} from "./postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  enterAs,
  giftIntake,
  giftOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
} from "./wp8a-rest1-harness";
import type { Attempt, Fixture, Staff } from "./wp8a-rest1-harness";
import { blockedBy, pidOf } from "./wp8a-rest2a-harness";

const READ_POLICY =
  "SELECT public.read_contribution_approval_policy() AS answer";

const SAVE_POLICY =
  "SELECT public.set_contribution_approval_policy($1,'{}','{}','Reviewed the policy',true,$2,$3) AS answer";

const SAVE_AS_THE_RUNNING_RELEASE =
  "SELECT public.set_contribution_approval_policy($1,'{}','{}','Reviewed the policy',true) AS answer";

const REFUND =
  "SELECT public.request_gift_refund($1,$2,NULL,$3,'Donor asked for a refund',true) AS answer";

const APPLY =
  "SELECT public.apply_posted_gift_item($1,$2,$3,$4,$5,'Checked with the donor',true) AS answer";

const REFUSE =
  "SELECT public.decide_contribution_change_request($1,'reject','The donor changed their mind',true) AS answer";

const CORRECT =
  "SELECT public.correct_posted_gift($1,$2,$3,'amount_correction',$4,'The bank slip says otherwise',true) AS answer";

const VIEW =
  "SELECT public.read_contribution_change_approvals($1,false) AS answer";

const DECIDE =
  "SELECT public.decide_contribution_change_request($1,'approve','Checked the gift',true) AS answer";

const MIGRATION = "20270356710000_al2896_second_approver_amount.sql";
const CORRECTION = "20270357260000_al2896_waiting_refund_revision.sql";

const FUNCTIONS = `SELECT p.oid::regprocedure::text AS routine,pg_catalog.pg_get_functiondef(p.oid) AS definition,
    p.proowner::regrole::text AS owner,
    ARRAY(SELECT a.item::text FROM unnest(p.proacl) AS a(item) ORDER BY a.item::text COLLATE "C") AS grants
  FROM pg_catalog.pg_proc p
  WHERE p.prokind IN ('f','p') AND p.pronamespace IN ('public'::regnamespace,'private'::regnamespace,'tenant_guard'::regnamespace)
  ORDER BY p.oid::regprocedure::text COLLATE "C"`;

function insideTransaction(file: string) {
  return readFileSync(`supabase/migrations/${file}`, "utf-8")
    .replace(/^BEGIN;$/m, "")
    .replace(/^COMMIT;$/m, "");
}

type CommittedFixtures = Parameters<typeof removeTenantsAndLogins>[1];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the real approval database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("an amount that needs a second approver", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const committed: CommittedFixtures = { tenants: [], users: [] };

  beforeAll(() => db.connect());

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, committed);
      assert.deepEqual(await leftovers(db, committed), {});
    } finally {
      await db.end();
    }
  });

  function answer(result: Attempt) {
    expect(result.ok, result.message).toBe(true);

    return readRow(readRow(result.rows[0]).answer);
  }

  async function postedGift(side: Fixture["A"], poster: Staff, amount: number) {
    const intake = await giftIntake(db, side, { lines: [{ amount }] });
    await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId));

    const revision = await db.query(
      "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
      [stage.id],
    );

    const posted = await asCaller(
      db,
      poster,
      "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS answer",
      [
        side.tenant,
        stage.id,
        readRow(revision.rows[0]).updated_at,
        randomUUID(),
        "Post fixture gift",
      ],
    );

    return {
      id: readText(answer(posted).posted_gift_id),
      donation: intake.donationId,
    };
  }

  async function savePolicy(
    tenant: string,
    mode: string,
    limit: number | null,
    suppressed: string[] = [],
  ) {
    await role(db, null);
    await db.query(
      `INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,second_approver_amount_cents,suppressed_gates)
       VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id) DO UPDATE SET ownership_mode=EXCLUDED.ownership_mode,
         second_approver_amount_cents=EXCLUDED.second_approver_amount_cents,suppressed_gates=EXCLUDED.suppressed_gates`,
      [tenant, mode, limit, suppressed],
    );
  }

  async function fixture(amount = 100_000) {
    const { A, B } = await seedTwoTenants(db);
    const approver = await staff(db, A, "admin");
    const other = await staff(db, A, "admin");
    const preparer = await staff(db, A, "development");
    const stranger = await staff(db, B, "admin");
    const gift = await postedGift(A, approver, amount);
    await role(db, null);
    await db.query(
      "INSERT INTO private.staff_refund_activation(tenant_id) VALUES ($1)",
      [A.tenant],
    );

    return { A, B, approver, other, preparer, stranger, gift };
  }

  type Posted = Awaited<ReturnType<typeof fixture>>;

  function refund(who: Staff, gift: string, cents: number, key = randomUUID()) {
    return asCaller(db, who, REFUND, [gift, cents, key]);
  }

  function apply(
    who: Staff,
    gift: string,
    action: string,
    amountCents: number,
    revision = 0,
  ) {
    return asCaller(db, who, APPLY, [
      gift,
      randomUUID(),
      action,
      { amountCents },
      revision,
    ]);
  }

  async function writes(f: Posted) {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT
         (SELECT count(*)::int FROM public.posted_gift_successors WHERE posted_gift_id=$1) AS applied,
         (SELECT count(*)::int FROM private.posted_refund_reservations WHERE posted_gift_id=$1) AS refunds,
         (SELECT count(*)::int FROM public.contribution_correction_requests WHERE posted_gift_id=$1 AND status='decision_pending') AS waiting`,
      [f.gift.id],
    );

    const row = readRow(rows[0]);

    return {
      applied: readInteger(row.applied),
      refunds: readInteger(row.refunds),
      waiting: readInteger(row.waiting),
    };
  }

  async function readPolicy(who: Staff) {
    return answer(await asCaller(db, who, READ_POLICY, []));
  }

  async function databaseAsks(
    who: Staff,
    gift: string,
    example: Pick<SecondApproverCase, "proposedCents"> & { action: string },
  ) {
    await role(db, null);
    await db.query("SELECT set_config('request.headers',$1,true)", [
      JSON.stringify({
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": who.assignment,
      }),
    ]);
    await enterAs(db, "tenant_guard", who.tenant);

    const { rows } = await db.query(
      "SELECT private.posted_change_needs_approval($1,$2,$3,$4,NULL) AS asks",
      [who.tenant, example.action, gift, example.proposedCents],
    );

    await role(db, null);
    await db.query(
      "SELECT set_config('request.headers','',true),set_config('app.current_tenant_id','',true)",
    );

    return readRow(rows[0]).asks;
  }

  async function reportedByStripe(f: Posted, cents: number) {
    await db.query(
      `INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state)
       SELECT d.tenant_id,d.id,d.provider_account_ref,d.livemode,$2,$3,d.currency,'confirmed'
         FROM public.donations d WHERE d.id=$1`,
      [f.gift.donation, `re_${randomUUID().replaceAll("-", "")}`, cents],
    );
  }

  async function inAnotherCurrency(gift: string, currency: string) {
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await db.query(
      "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
    );
    await db.query("SET LOCAL session_replication_role=replica");
    await db.query("UPDATE public.posted_gifts SET currency=$2 WHERE id=$1", [
      gift,
      currency,
    ]);
    await db.query("SET LOCAL session_replication_role=origin");
  }

  it.each([
    ["migration", ""],
    ["rollback", "rollback_"],
  ])("stops the Finance %s if another capability was added", (_name, prefix) =>
    inTx(db, async () => {
      const file = path.basename(migration("_al2983_finance_approvals"));

      const expenseProgram = path.basename(
        migration("_al1184_expense_program"),
      );

      for (const later of undoing(
        filesFrom("20270357366789_al1153_support_publication.sql"),
      )) {
        await db.query(insideTransaction(later));
      }

      await db.query(insideTransaction(`rollback_${expenseProgram}`));

      const definition = async () => {
        const { rows } = await db.query(
          "SELECT pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS source",
        );

        return readText(readRow(rows[0]).source);
      };

      const anchor = "('staff_finance', 'contributions.manage_receipts'),";

      const changed = (await definition()).replace(
        anchor,
        `${anchor} ('staff_finance', 'test.extra_capability'),`,
      );

      expect(changed).toContain("test.extra_capability");
      await db.query(changed);
      await db.query("SAVEPOINT before_migration");
      await expect(
        db.query(insideTransaction(`${prefix}${file}`)),
      ).rejects.toThrow("authz.assignment_capabilities(uuid)");
      await db.query("ROLLBACK TO SAVEPOINT before_migration");
      await expect(definition()).resolves.toBe(changed);
    }),
  );

  it("leaves a Finance request pending when the starter role gains approval", () =>
    inTx(db, async () => {
      const file = path.basename(migration("_al2983_finance_approvals"));

      const expenseProgram = path.basename(
        migration("_al1184_expense_program"),
      );

      const f = await fixture();
      const finance = await staff(db, f.A, "finance");

      for (const later of undoing(
        filesFrom("20270357366789_al1153_support_publication.sql"),
      )) {
        await db.query(insideTransaction(later));
      }

      await db.query(insideTransaction(`rollback_${expenseProgram}`));
      await db.query(insideTransaction(`rollback_${file}`));

      const request = answer(
        await apply(finance, f.gift.id, "amount_correction", 60_000),
      );

      expect(request.status).toBe("pending");
      await db.query(insideTransaction(file));
      await db.query(insideTransaction(expenseProgram));

      for (const later of filesFrom(
        "20270357366789_al1153_support_publication.sql",
      )) {
        await db.query(insideTransaction(later));
      }

      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        refunds: 0,
        waiting: 1,
      });
      expect(
        answer(await asCaller(db, finance, VIEW, [f.gift.id])).requests,
      ).toMatchObject([
        { id: request.id, canDecide: false, status: "pending" },
      ]);
      expect((await asCaller(db, finance, DECIDE, [request.id])).code).toBe(
        "42501",
      );
    }));

  it("requires activation, a reason and confirmation from Finance", () =>
    inTx(db, async () => {
      const f = await fixture();
      const finance = await staff(db, f.A, "finance");

      for (const [reason, confirmed] of [
        ["", true],
        ["Reviewed gift", false],
      ] as const) {
        const refused = await asCaller(
          db,
          finance,
          "SELECT public.apply_posted_gift_item($1,$2,'refund',$3,0,$4,$5)",
          [f.gift.id, randomUUID(), { amountCents: 100 }, reason, confirmed],
        );

        expect(refused.code).toBe("22023");
      }

      await db.query(
        "DELETE FROM private.staff_refund_activation WHERE tenant_id=$1",
        [f.A.tenant],
      );
      expect(
        answer(await asCaller(db, finance, VIEW, [f.gift.id])).canRefund,
      ).toBe(false);
      await expect(
        apply(finance, f.gift.id, "refund", 100),
      ).resolves.toMatchObject({ code: "55000" });
      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        refunds: 0,
        waiting: 0,
      });
    }));

  describe.each(["refund", "amount_correction"])("Finance %s", (action) => {
    const refunding = action === "refund";

    it("acts directly under the default and records an audit entry", () =>
      inTx(db, async () => {
        const f = await fixture();
        const finance = await staff(db, f.A, "finance");
        const view = answer(await asCaller(db, finance, VIEW, [f.gift.id]));

        expect(view).toMatchObject({
          canRefund: true,
          approval: { ownershipMode: "one_approver", canChange: false },
        });
        expect(view.directActions).toContain("refund");
        expect(view.directActions).toContain("amount_correction");
        expect(
          answer(await apply(finance, f.gift.id, action, 60_000)).status,
        ).toBe(refunding ? "queued" : "applied");
        await expect(writes(f)).resolves.toEqual({
          applied: refunding ? 0 : 1,
          refunds: refunding ? 1 : 0,
          waiting: 0,
        });

        const audit = await db.query(
          "SELECT action FROM public.audit_logs WHERE tenant_id=$1 AND resource_id=$2 AND action=$3",
          [
            f.A.tenant,
            f.gift.id,
            refunding ? "posted_refund_requested" : "posted_gift_corrected",
          ],
        );

        expect(audit.rowCount).toBe(1);
      }));

    it.each([
      ["approve", DECIDE],
      ["reject", REFUSE],
    ] as const)(
      "does not let the requester %s through a second assignment as administrator",
      (_decision, command) =>
        inTx(db, async () => {
          const f = await fixture();
          const finance = await staff(db, f.A, "finance");

          const membership = await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin)
             VALUES ($1, $2, 'staff', 'development', true) RETURNING id`,
            [finance.user, finance.tenant],
          );

          const admin = {
            ...finance,
            assignment: readRowId(membership.rows[0]),
          };

          await savePolicy(f.A.tenant, "separation_of_duties", null);

          const request = answer(
            await apply(finance, f.gift.id, action, 60_000),
          );

          expect(request.status).toBe("pending");
          expect((await asCaller(db, admin, command, [request.id])).code).toBe(
            "42501",
          );
          await expect(writes(f)).resolves.toEqual({
            applied: 0,
            refunds: 0,
            waiting: 1,
          });
          expect(
            answer(await asCaller(db, f.other, DECIDE, [request.id])).status,
          ).toBe("approved");
          await expect(writes(f)).resolves.toEqual({
            applied: refunding ? 0 : 1,
            refunds: refunding ? 1 : 0,
            waiting: 0,
          });
        }),
    );

    it.each([
      ["separation_of_duties", null],
      ["one_approver", 50_000],
    ] as const)(
      "needs another Finance member under %s with limit %s",
      (mode, limit) =>
        inTx(db, async () => {
          const f = await fixture();
          const first = await staff(db, f.A, "finance");
          const second = await staff(db, f.A, "finance");
          await savePolicy(f.A.tenant, mode, limit);
          const request = answer(await apply(first, f.gift.id, action, 60_000));

          expect(request.status).toBe("pending");
          expect((await asCaller(db, first, DECIDE, [request.id])).code).toBe(
            "42501",
          );
          await expect(writes(f)).resolves.toEqual({
            applied: 0,
            refunds: 0,
            waiting: 1,
          });
          expect(
            answer(await asCaller(db, second, VIEW, [f.gift.id])).requests,
          ).toMatchObject([{ id: request.id, canDecide: true }]);
          expect(
            answer(await asCaller(db, second, DECIDE, [request.id])).status,
          ).toBe("approved");
          await expect(writes(f)).resolves.toEqual({
            applied: refunding ? 0 : 1,
            refunds: refunding ? 1 : 0,
            waiting: 0,
          });
        }),
    );
  });

  it.each(["is_active=false", "revoked_at=now()"])(
    "counts only live Finance assignments in this organization (%s)",
    (end) =>
      inTx(db, async () => {
        const f = await fixture();
        const finance = await staff(db, f.A, "finance");

        const other = await db.query(
          "INSERT INTO authz.memberships (user_id,tenant_id,role,staff_role) VALUES ($1,$2,'staff','development') RETURNING id",
          [finance.user, f.B.tenant],
        );

        const otherId = readText(readRow(other.rows[0]).id);

        await expect(readPolicy(f.approver)).resolves.toMatchObject({
          approvers: 3,
        });
        await expect(readPolicy(f.stranger)).resolves.toMatchObject({
          approvers: 1,
        });

        const caps = async (id: string) =>
          readRow(
            (
              await db.query(
                "SELECT authz.assignment_capabilities($1) AS held",
                [id],
              )
            ).rows[0],
          ).held;

        await expect(caps(otherId)).resolves.not.toContain(
          "contributions.run_refunds",
        );
        await expect(caps(otherId)).resolves.not.toContain(
          "contributions.approve_corrections",
        );
        await expect(caps(finance.assignment)).resolves.not.toContain(
          "contributions.use_provider_actions",
        );
        await db.query(`UPDATE authz.memberships SET ${end} WHERE id=$1`, [
          finance.assignment,
        ]);
        await expect(caps(finance.assignment)).resolves.toEqual([]);
        await expect(readPolicy(f.approver)).resolves.toMatchObject({
          approvers: 2,
        });
        await expect(
          apply(finance, f.gift.id, "refund", 100),
        ).resolves.toMatchObject({ code: "42501" });
      }),
  );

  it.each(SECOND_APPROVER_CASES)(
    "the database answers as TypeScript does, $name",
    (example) =>
      inTx(db, async () => {
        const f = await fixture(example.giftCents);
        await savePolicy(
          f.A.tenant,
          example.mode,
          example.limit,
          example.suppressed,
        );

        if (example.refundedCents > 0) {
          await reportedByStripe(f, example.refundedCents);
        }

        if (example.currency !== "usd") {
          await inAnotherCurrency(f.gift.id, example.currency);
        }

        await expect(
          databaseAsks(f.approver, f.gift.id, example),
        ).resolves.toBe(example.approverAsks);
        await expect(
          databaseAsks(f.preparer, f.gift.id, example),
        ).resolves.toBe(example.preparerAsks);
      }),
  );

  it.each([
    { size: "exactly the amount", giftCents: 50_000, asks: false },
    { size: "one cent above the amount", giftCents: 50_001, asks: true },
  ])(
    "judges the void of an imported gift by the gift: $size",
    ({ asks, giftCents }) =>
      inTx(db, async () => {
        const f = await fixture(giftCents);
        await savePolicy(f.A.tenant, "one_approver", 50_000);

        await expect(
          databaseAsks(f.approver, f.gift.id, {
            action: "imported_void",
            proposedCents: null,
          }),
        ).resolves.toBe(asks);
      }),
  );

  it.each(["one_approver", "no_approval_required"])(
    "under %s, small refunds add up, and the one that passes the amount waits for another person",
    (mode) =>
      inTx(db, async () => {
        const f = await fixture();
        await savePolicy(f.A.tenant, mode, 50_000);

        for (const cents of [30_000, 20_000]) {
          expect(
            answer(await refund(f.approver, f.gift.id, cents)).status,
          ).toBe("queued");
        }

        expect(answer(await refund(f.approver, f.gift.id, 1)).status).toBe(
          "approval_required",
        );

        const request = answer(await apply(f.approver, f.gift.id, "refund", 1));
        expect(request.status).toBe("pending");
        await expect(writes(f)).resolves.toEqual({
          applied: 0,
          refunds: 2,
          waiting: 1,
        });

        expect(
          (await asCaller(db, f.approver, DECIDE, [request.id])).code,
        ).toBe("42501");
        expect(
          answer(await asCaller(db, f.other, DECIDE, [request.id])).status,
        ).toBe("approved");
        await expect(writes(f)).resolves.toEqual({
          applied: 0,
          refunds: 3,
          waiting: 0,
        });
      }),
  );

  it("counts a refund request that waits, and a released refund no longer", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      expect(answer(await refund(f.approver, f.gift.id, 40_000)).status).toBe(
        "queued",
      );
      expect(answer(await refund(f.approver, f.gift.id, 10_001)).status).toBe(
        "approval_required",
      );
      await role(db, null);
      await db.query(
        "UPDATE private.posted_refund_reservations SET state='released' WHERE posted_gift_id=$1",
        [f.gift.id],
      );
      expect(
        answer(await apply(f.approver, f.gift.id, "refund", 50_001)).status,
      ).toBe("pending");
      expect(answer(await refund(f.approver, f.gift.id, 1)).status).toBe(
        "approval_required",
      );
    }));

  it("answers a repeated refund command as before, also after the amount was lowered", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      const key = randomUUID();
      const first = answer(await refund(f.approver, f.gift.id, 50_000, key));
      expect(first.status).toBe("queued");
      await savePolicy(f.A.tenant, "one_approver", 100);
      expect(answer(await refund(f.approver, f.gift.id, 50_000, key))).toEqual(
        first,
      );
      await expect(writes(f)).resolves.toMatchObject({ refunds: 1 });
    }));

  it("answers a repeated correction command as before, also after the amount was lowered", () =>
    inTx(db, async () => {
      const f = await fixture(40_000);
      await savePolicy(f.A.tenant, "one_approver", 50_000);

      const correct = (amountCents: number, key: string) =>
        asCaller(db, f.approver, CORRECT, [f.gift.id, 0, key, { amountCents }]);

      const key = randomUUID();
      const first = answer(await correct(30_000, key));
      expect(first.status).toBe("applied");
      await savePolicy(f.A.tenant, "one_approver", 20_000);
      expect(answer(await correct(30_000, key))).toEqual(first);
      expect((await correct(25_000, key)).code).toBe("23505");
      expect(answer(await correct(25_000, randomUUID())).status).toBe(
        "approval_required",
      );
      await expect(writes(f)).resolves.toMatchObject({ applied: 1 });
    }));

  it("leaves out a waiting refund request that is more than the gift has left", () =>
    inTx(db, async () => {
      const f = await fixture(60_000);
      await savePolicy(f.A.tenant, "one_approver", 50_000);

      const tooMuch = await apply(f.approver, f.gift.id, "refund", 60_001);
      expect(answer(tooMuch).status).toBe("pending");

      const whole = answer(
        await apply(f.approver, f.gift.id, "refund", 60_000),
      );

      expect(whole.status).toBe("pending");
      expect(answer(await refund(f.other, f.gift.id, 1000)).status).toBe(
        "approval_required",
      );
      expect(
        answer(await asCaller(db, f.other, REFUSE, [whole.id])).status,
      ).toBe("refused");
      expect(answer(await refund(f.other, f.gift.id, 1000)).status).toBe(
        "queued",
      );
      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        refunds: 1,
        waiting: 1,
      });
    }));

  it("leaves out a waiting refund request that was made for an earlier revision of the gift", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);

      const earlier = answer(
        await apply(f.approver, f.gift.id, "refund", 60_000),
      );

      expect(earlier.status).toBe("pending");
      expect(answer(await refund(f.other, f.gift.id, 1000)).status).toBe(
        "approval_required",
      );

      const renamed = await asCaller(db, f.approver, APPLY, [
        f.gift.id,
        randomUUID(),
        "anonymity_correction",
        { anonymous: true },
        0,
      ]);

      expect(answer(renamed).status).toBe("applied");
      expect((await asCaller(db, f.other, DECIDE, [earlier.id])).code).toBe(
        "40001",
      );
      expect(answer(await refund(f.other, f.gift.id, 1000)).status).toBe(
        "queued",
      );
      expect(
        answer(await apply(f.approver, f.gift.id, "refund", 50_000, 1)).status,
      ).toBe("pending");
      expect(answer(await refund(f.other, f.gift.id, 1000)).status).toBe(
        "approval_required",
      );
      await expect(writes(f)).resolves.toEqual({
        applied: 1,
        refunds: 1,
        waiting: 2,
      });
    }));

  it("applies a correction at or below the amount and sends one above it to another person", () =>
    inTx(db, async () => {
      const f = await fixture(50_001);
      const finance = await staff(db, f.A, "finance");
      await savePolicy(f.A.tenant, "no_approval_required", null);
      expect(
        answer(await apply(finance, f.gift.id, "amount_correction", 50_000))
          .status,
      ).toBe("applied");
      await savePolicy(f.A.tenant, "no_approval_required", 50_000);

      expect(
        answer(await apply(finance, f.gift.id, "amount_correction", 45_000, 1))
          .status,
      ).toBe("applied");
      expect(
        answer(await apply(finance, f.gift.id, "amount_correction", 50_001, 2))
          .status,
      ).toBe("pending");
      await expect(writes(f)).resolves.toEqual({
        applied: 2,
        refunds: 0,
        waiting: 1,
      });
    }));

  it("refuses a revision that is newer than the gift it judged", () =>
    inTx(db, async () => {
      const f = await fixture(40_000);
      await savePolicy(f.A.tenant, "one_approver", 50_000);

      const early = await asCaller(db, f.approver, CORRECT, [
        f.gift.id,
        1,
        randomUUID(),
        { amountCents: 30_000 },
      ]);

      expect(early.code).toBe("40001");
      await expect(writes(f)).resolves.toMatchObject({ applied: 0 });
    }));

  it("tells the gift screen which actions are direct, and the money the rule compares", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      answer(await refund(f.approver, f.gift.id, 30_000));

      const view = answer(await asCaller(db, f.approver, VIEW, [f.gift.id]));

      expect(view.directActions).toEqual(["anonymity_correction", "refund"]);
      expect(view.approval).toEqual({
        ownershipMode: "one_approver",
        stronger: [],
        suppressed: [],
        secondApproverAmountCents: 50_000,
        giftCents: 100_000,
        refundedCents: 30_000,
        canChange: true,
      });
    }));

  it("tells the refunded total only where an amount is set, and only to staff who may refund", () =>
    inTx(db, async () => {
      const f = await fixture();
      answer(await refund(f.approver, f.gift.id, 30_000));

      const refundedTold = async (who: Staff) => {
        const view = answer(await asCaller(db, who, VIEW, [f.gift.id]));

        return readRow(view.approval).refundedCents;
      };

      await expect(refundedTold(f.approver)).resolves.toBeNull();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      await expect(refundedTold(f.approver)).resolves.toBe(30_000);
      await expect(refundedTold(f.preparer)).resolves.toBeNull();
    }));

  it.each([
    ["raised", 200_000],
    ["lowered", 100],
    ["removed", null],
  ])(
    "leaves a waiting request as it is when the amount is %s",
    (_name, amount) =>
      inTx(db, async () => {
        const f = await fixture();
        await savePolicy(f.A.tenant, "one_approver", 50_000);

        const request = answer(
          await apply(f.approver, f.gift.id, "refund", 60_000),
        );

        expect(request.status).toBe("pending");

        const { revision } = await readPolicy(f.other);
        answer(
          await asCaller(db, f.other, SAVE_POLICY, [
            "one_approver",
            amount,
            revision,
          ]),
        );
        await expect(writes(f)).resolves.toEqual({
          applied: 0,
          refunds: 0,
          waiting: 1,
        });
        expect(
          (await asCaller(db, f.approver, DECIDE, [request.id])).code,
        ).toBe("42501");
      }),
  );

  it("says who chose the policy, how many may approve and how many requests wait", () =>
    inTx(db, async () => {
      const f = await fixture();

      const fresh = await readPolicy(f.approver);
      expect(fresh).toEqual({
        ownershipMode: "one_approver",
        stronger: [],
        suppressed: [],
        secondApproverAmountCents: null,
        source: "default",
        approvers: 2,
        waiting: 0,
        revision: "none",
      });

      answer(
        await asCaller(
          db,
          f.approver,
          "SELECT public.set_large_gift_threshold($1,100000,'Board policy') AS answer",
          [f.A.tenant],
        ),
      );
      const unchosen = await readPolicy(f.approver);
      expect(unchosen).toMatchObject({
        source: "not_chosen",
        secondApproverAmountCents: null,
      });

      answer(
        await asCaller(db, f.approver, SAVE_POLICY, [
          "one_approver",
          50_000,
          unchosen.revision,
        ]),
      );
      answer(await apply(f.approver, f.gift.id, "refund", 60_000));
      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE id=$1",
        [f.other.assignment],
      );
      await expect(readPolicy(f.approver)).resolves.toMatchObject({
        source: "chosen",
        secondApproverAmountCents: 50_000,
        approvers: 1,
        waiting: 1,
      });
      await expect(readPolicy(f.stranger)).resolves.toMatchObject({
        source: "default",
        secondApproverAmountCents: null,
        approvers: 1,
        waiting: 0,
      });
    }));

  it("records the amount in the audit history", () =>
    inTx(db, async () => {
      const f = await fixture();
      answer(
        await asCaller(db, f.approver, SAVE_POLICY, [
          "no_approval_required",
          50_000,
          "none",
        ]),
      );
      await role(db, null);

      const { rows } = await db.query(
        "SELECT user_id,details FROM public.audit_logs WHERE tenant_id=$1 AND action='contribution_approval_policy_set'",
        [f.A.tenant],
      );

      expect(rows).toMatchObject([
        {
          user_id: f.approver.user,
          details: {
            mode: "no_approval_required",
            second_approver_amount_cents: 50_000,
          },
        },
      ]);
    }));

  it("keeps the amount when the running release saves, and removes it only when asked", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);

      expect(
        answer(
          await asCaller(db, f.approver, SAVE_AS_THE_RUNNING_RELEASE, [
            "no_approval_required",
          ]),
        ),
      ).toMatchObject({
        ownershipMode: "no_approval_required",
        secondApproverAmountCents: 50_000,
      });

      const { revision } = await readPolicy(f.approver);

      const saved = answer(
        await asCaller(db, f.approver, SAVE_POLICY, [
          "no_approval_required",
          null,
          revision,
        ]),
      );

      expect(saved.secondApproverAmountCents).toBeNull();
      expect(saved.revision).not.toBe(revision);
      await expect(readPolicy(f.approver)).resolves.toMatchObject({
        revision: saved.revision,
      });
    }));

  it("refuses a person without the capability, an amount of zero and a stale review, and changes nothing", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      const { revision } = await readPolicy(f.approver);

      expect((await asCaller(db, f.preparer, READ_POLICY, [])).code).toBe(
        "42501",
      );

      for (const [who, amount, seen, code] of [
        [f.preparer, 1000, revision, "42501"],
        [f.approver, 0, revision, "22023"],
        [f.approver, -1, revision, "22023"],
        [f.approver, 1000, "none", "40001"],
        [f.approver, 1000, null, "40001"],
      ] as const) {
        const refused = await asCaller(db, who, SAVE_POLICY, [
          "no_approval_required",
          amount,
          seen,
        ]);

        expect(refused.code).toBe(code);
      }

      await expect(readPolicy(f.approver)).resolves.toMatchObject({
        ownershipMode: "one_approver",
        secondApproverAmountCents: 50_000,
      });
    }));

  async function committedFixture() {
    await db.query("BEGIN");

    try {
      const f = await fixture();
      await savePolicy(f.A.tenant, "one_approver", 50_000);
      await db.query("COMMIT");
      committed.tenants.push(f.A.tenant, f.B.tenant);
      committed.users.push(
        f.approver.user,
        f.other.user,
        f.preparer.user,
        f.stranger.user,
      );

      return f;
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }

  async function atOnce(
    first: (session: Client) => Promise<Attempt>,
    second: (session: Client) => Promise<Attempt>,
  ) {
    const rival = new Client({ connectionString: ADMIN_URL });
    await rival.connect();

    try {
      await db.query("BEGIN");
      const earlier = await first(db);
      await rival.query("BEGIN");
      const pid = await pidOf(rival);
      const running = second(rival);
      const waited = await blockedBy(db, pid);
      await db.query("COMMIT");
      const later = await running;
      await rival.query("COMMIT");

      return { earlier, later, waited };
    } finally {
      await db.query("ROLLBACK");
      await rival.end();
    }
  }

  it("answers a refund command that waited for its own first run as that run did, whatever was asked meanwhile", async () => {
    const f = await committedFixture();
    const key = randomUUID();

    const send = (session: Client) =>
      asCaller(session, f.approver, REFUND, [f.gift.id, 30_000, key]);

    const [again, colleague] = [
      new Client({ connectionString: ADMIN_URL }),
      new Client({ connectionString: ADMIN_URL }),
    ];

    await Promise.all([again.connect(), colleague.connect()]);

    try {
      await db.query("BEGIN");
      const first = await send(db);
      expect(answer(first).status).toBe("queued");

      await again.query("BEGIN");
      const againPid = await pidOf(again);
      const repeated = send(again);
      await expect(blockedBy(db, againPid)).resolves.toBe(true);

      await colleague.query("BEGIN");
      const colleaguePid = await pidOf(colleague);

      const asking = asCaller(colleague, f.other, APPLY, [
        f.gift.id,
        randomUUID(),
        "refund",
        { amountCents: 60_000 },
        0,
      ]);

      await expect(blockedBy(db, colleaguePid)).resolves.toBe(true);
      await db.query("COMMIT");
      const asked = await asking;
      await colleague.query("COMMIT");
      const second = await repeated;
      await again.query("COMMIT");

      expect(answer(asked).status).toBe("pending");
      expect(answer(second)).toEqual(answer(first));
      await expect(writes(f)).resolves.toMatchObject({
        refunds: 1,
        waiting: 1,
      });
    } finally {
      await db.query("ROLLBACK");
      await Promise.all([again.end(), colleague.end()]);
    }
  });

  it.each([
    {
      command: "request_gift_refund",
      statement: REFUND,
      values: (gift: string) => [gift, 30_000, randomUUID()],
    },
    {
      command: "apply_posted_gift_item",
      statement: APPLY,
      values: (gift: string) => [
        gift,
        randomUUID(),
        "refund",
        { amountCents: 30_000 },
        0,
      ],
    },
  ])(
    "$command lets one of two refunds through when both start below the amount and pass it together",
    async ({ statement, values }) => {
      const f = await committedFixture();

      const send = (who: Staff) => (session: Client) =>
        asCaller(session, who, statement, values(f.gift.id));

      const { earlier, later, waited } = await atOnce(
        send(f.approver),
        send(f.other),
      );

      expect(waited).toBe(true);
      expect(answer(earlier).status).toBe("queued");
      expect(later.code).toBe("40001");
      await expect(writes(f)).resolves.toMatchObject({ refunds: 1 });

      await inTx(db, async () => {
        expect(answer(await refund(f.other, f.gift.id, 30_000)).status).toBe(
          "approval_required",
        );
      });
    },
  );

  it("goes down and up again to the same functions, owners and grants", () =>
    inTx(db, async () => {
      const installed = (await db.query(FUNCTIONS)).rows;
      await db.query(insideTransaction(`rollback_${CORRECTION}`));
      await db.query(insideTransaction(`rollback_${MIGRATION}`));
      const before = (await db.query(FUNCTIONS)).rows;
      await db.query(insideTransaction(MIGRATION));
      await db.query(insideTransaction(CORRECTION));

      expect(before.length).toBeLessThan(installed.length);
      expect((await db.query(FUNCTIONS)).rows).toEqual(installed);
    }));

  it("keeps the first of two edits that reviewed the same policy", async () => {
    const f = await committedFixture();
    let revision: unknown;
    await inTx(db, async () => {
      ({ revision } = await readPolicy(f.approver));
    });

    const save = (who: Staff, amount: number) => (session: Client) =>
      asCaller(session, who, SAVE_POLICY, ["one_approver", amount, revision]);

    const { earlier, later, waited } = await atOnce(
      save(f.approver, 20_000),
      save(f.other, 90_000),
    );

    expect(waited).toBe(true);
    expect(answer(earlier).secondApproverAmountCents).toBe(20_000);
    expect(later.code).toBe("40001");
    await inTx(db, async () => {
      await expect(readPolicy(f.other)).resolves.toMatchObject({
        secondApproverAmountCents: 20_000,
      });
    });
  });
});
