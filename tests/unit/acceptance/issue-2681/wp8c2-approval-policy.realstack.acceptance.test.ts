import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  enterAs,
  giftIntake,
  giftOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
  GUARD_TEST_REVOKES,
} from "./wp8a-rest1-harness";
import type { Attempt, Fixture, Side, Staff } from "./wp8a-rest1-harness";

import { blockedBy, pidOf } from "./wp8a-rest2a-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readStagedGift,
  readText,
} from "./postgres-result";

const requestSql =
  "SELECT public.request_contribution_change($1,$2,$3::jsonb || jsonb_build_object('reviewedRevision',0),$4,$5,$6,$7) AS answer";

const decideSql =
  "SELECT public.decide_contribution_change_request($1,$2,$3,$4) AS answer";

const policySql =
  "SELECT public.set_contribution_approval_policy($1,$2,$3,$4,$5) AS answer";

const readSql =
  "SELECT public.read_contribution_change_approvals($1,false) AS answer";

function answer(result: Attempt) {
  expect(result.ok, result.message).toBe(true);

  return readRow(readRow(result.rows[0]).answer);
}

async function post(db: Client, side: Side, actor: Staff) {
  const intake = await giftIntake(db, side);
  await pay(db, intake);
  const stage = readStagedGift(await giftOf(db, intake.donationId));

  const revision = await db.query(
    "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
    [stage.id],
  );

  const result = await asCaller(
    db,
    actor,
    "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS posted",
    [
      side.tenant,
      stage.id,
      readRow(revision.rows[0]).updated_at,
      randomUUID(),
      "Post fixture gift",
    ],
  );

  expect(result.ok, result.message).toBe(true);

  return {
    id: readText(readRow(readRow(result.rows[0]).posted).posted_gift_id),
    intake: intake.donationId,
  };
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the real approval database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "posted gift change approval in the selected assignment",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    let fx: Fixture;
    let asker: Staff;
    let admin: Staff;
    let second: Staff;
    let dualB: Staff;
    let none: Staff;

    let gift: Awaited<ReturnType<typeof post>>;
    let foreign: Awaited<ReturnType<typeof post>>;

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");

      try {
        fx = await seedTwoTenants(db);
        asker = await staff(db, fx.A, "development");
        admin = await staff(db, fx.A, "admin");
        second = await staff(db, fx.A, "admin");

        const membership = await db.query(
          "INSERT INTO authz.memberships (user_id,tenant_id,role,staff_role,is_tenant_admin) VALUES ($1,$2,'staff','finance',true) RETURNING id",
          [admin.user, fx.B.tenant],
        );

        dualB = {
          user: admin.user,
          tenant: fx.B.tenant,
          assignment: readRowId(membership.rows[0]),
        };
        none = await staff(db, fx.A, "finance");
        await db.query(
          "UPDATE authz.memberships SET role='donor',staff_role=NULL WHERE id=$1",
          [none.assignment],
        );
        gift = await post(db, fx.A, admin);
        foreign = await post(db, fx.B, dualB);

        for (const statement of GUARD_TEST_REVOKES) {
          await db.query(statement);
        }

        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    });

    afterAll(() => endClean(db));

    function request(
      who: Staff,
      id = gift.id,
      action = "amount_correction",
      reason = "Review the amount",
      confirmed = true,
      direct = false,
      key = randomUUID(),
    ) {
      return asCaller(db, who, requestSql, [
        id,
        action,
        { amountCents: 150 },
        reason,
        confirmed,
        key,
        direct,
      ]);
    }

    function decision(
      who: Staff,
      id: string,
      verdict = "approve",
      reason = "Checked the request",
      confirmed = true,
    ) {
      return asCaller(db, who, decideSql, [id, verdict, reason, confirmed]);
    }

    function policy(
      who: Staff,
      mode = "separation_of_duties",
      strong: string[] = [],
      suppressed: string[] = [],
      confirmed = true,
    ) {
      return asCaller(db, who, policySql, [
        mode,
        strong,
        suppressed,
        "Reviewed the policy",
        confirmed,
      ]);
    }

    async function activateRefunds() {
      await db.query(
        "INSERT INTO private.staff_refund_activation(tenant_id) VALUES ($1)",
        [fx.A.tenant],
      );
    }

    it("defaults to one approver and queues a development request without creating a policy row", () =>
      inTx(db, async () => {
        const direct = await request(
          asker,
          gift.id,
          "amount_correction",
          "Check amount",
          true,
          true,
        );

        expect(direct.code).toBe("42501");
        expect(answer(await request(asker)).status).toBe("pending");
        expect(
          readInteger(
            readRow(
              (
                await db.query(
                  "SELECT count(*)::int AS n FROM public.contribution_approval_policies WHERE tenant_id=$1",
                  [fx.A.tenant],
                )
              ).rows[0],
            ).n,
          ),
        ).toBe(0);

        await enterAs(db, "tenant_guard", fx.A.tenant);

        for (const [caller, required] of [
          [asker, true],
          [admin, false],
        ] as const) {
          await db.query("SELECT set_config('request.headers',$1,true)", [
            JSON.stringify({
              "x-asym-tenant": caller.tenant,
              "x-asym-assignment": caller.assignment,
            }),
          ]);

          const { rows } = await db.query(
            "SELECT private.posted_action_needs_approval($1,'amount_correction') AS required",
            [caller.tenant],
          );

          expect(readRow(rows[0]).required).toBe(required);
        }
      }));

    it("keeps stronger categories above suppression and relaxed ownership", () =>
      inTx(db, async () => {
        answer(
          await policy(
            admin,
            "no_approval_required",
            ["amount_correction"],
            ["amount_correction"],
          ),
        );
        expect(
          answer(
            await request(
              admin,
              gift.id,
              "amount_correction",
              "Check amount",
              true,
              true,
            ),
          ).status,
        ).toBe("approval_required");
        expect(
          answer(
            await request(admin, gift.id, "refund", "Check refund", true, true),
          ).status,
        ).toBe("execution_unavailable");
      }));

    it("honors suppression under separation of duties unless the stronger list also names the action", () =>
      inTx(db, async () => {
        answer(
          await policy(
            admin,
            "separation_of_duties",
            ["amount_correction"],
            ["refund", "amount_correction"],
          ),
        );
        expect(
          answer(
            await request(admin, gift.id, "refund", "Check refund", true, true),
          ).status,
        ).toBe("execution_unavailable");
        expect(
          answer(
            await request(
              admin,
              gift.id,
              "amount_correction",
              "Check amount",
              true,
              true,
            ),
          ).status,
        ).toBe("approval_required");
      }));

    it("never lets an asker decide their own request, even as administrator", () =>
      inTx(db, async () => {
        answer(await policy(admin, "one_approver"));
        const r = answer(await request(admin));

        for (const verdict of ["approve", "reject"]) {
          expect((await decision(admin, readText(r.id), verdict)).code).toBe(
            "42501",
          );
        }
      }));

    it("requires the refund capability in addition to request authority", () =>
      inTx(db, async () => {
        expect((await request(asker, gift.id, "refund")).code).toBe("42501");
      }));

    it("rechecks the requester's refund authority at decision time", () =>
      inTx(db, async () => {
        await activateRefunds();
        const r = answer(await request(admin, gift.id, "refund"));
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin=false, staff_role='development' WHERE id=$1",
          [admin.assignment],
        );
        expect((await decision(second, readText(r.id))).code).toBe("42501");
      }));

    it("refuses an approver who lost the capability after the request", () =>
      inTx(db, async () => {
        const r = answer(await request(asker));
        await db.query(
          "UPDATE authz.memberships SET is_tenant_admin=false, staff_role='development' WHERE id=$1",
          [second.assignment],
        );
        expect((await decision(second, readText(r.id))).code).toBe("42501");
      }));

    it("requires explicit confirmation on each command", () =>
      inTx(db, async () => {
        const r = answer(await request(asker));
        expect(
          (
            await request(
              asker,
              gift.id,
              "amount_correction",
              "Check amount",
              false,
            )
          ).code,
        ).toBe("22023");
        expect(
          (
            await decision(
              admin,
              readText(r.id),
              "approve",
              "Checked request",
              false,
            )
          ).code,
        ).toBe("22023");
        expect((await policy(admin, "one_approver", [], [], false)).code).toBe(
          "22023",
        );
      }));

    it.each(["ab", "x".repeat(501), "\u00A0\u3000\uFEFF"])(
      "rejects invalid trimmed reason %#",
      (reason) =>
        inTx(db, async () => {
          expect(
            (await request(asker, gift.id, "amount_correction", reason)).code,
          ).toBe("22023");
        }),
    );

    it("stores the trimmed reason and binds replay to the original proposal", () =>
      inTx(db, async () => {
        const key = randomUUID();

        const r = answer(
          await request(
            asker,
            gift.id,
            "amount_correction",
            "\u3000new value\u00A0",
            true,
            false,
            key,
          ),
        );

        expect(
          answer(
            await request(
              asker,
              gift.id,
              "amount_correction",
              "new value",
              true,
              false,
              key,
            ),
          ).id,
        ).toBe(r.id);
        expect(
          (
            await request(
              asker,
              gift.id,
              "amount_correction",
              "different value",
              true,
              false,
              key,
            )
          ).code,
        ).toBe("23505");
        expect(
          readRow(
            (
              await db.query(
                "SELECT reason FROM public.contribution_correction_requests WHERE id=$1",
                [r.id],
              )
            ).rows[0],
          ).reason,
        ).toBe("new value");
      }));

    it("answers foreign and absent gift and request IDs alike for a dual member", () =>
      inTx(db, async () => {
        const b = answer(await request(dualB, foreign.id));
        const foreignDecision = await decision(admin, readText(b.id));
        const absentDecision = await decision(admin, randomUUID());
        expect(foreignDecision).toEqual(absentDecision);
        expect((await decision(admin, readText(b.id))).code).toBe("P0002");
        const foreignRequest = await request(admin, foreign.id);
        const absentRequest = await request(admin, randomUUID());
        expect(foreignRequest).toEqual(absentRequest);
        const foreignRead = await asCaller(db, admin, readSql, [foreign.id]);
        const absentRead = await asCaller(db, admin, readSql, [randomUUID()]);
        expect(foreignRead).toEqual(absentRead);
        expect(
          answer(await asCaller(db, dualB, readSql, [foreign.id])),
        ).toMatchObject({ requests: [{ id: b.id, status: "pending" }] });
      }));

    it("keeps settings scoped to the dual member's selected assignment", () =>
      inTx(db, async () => {
        answer(await policy(dualB, "one_approver", ["refund"]));
        answer(await policy(admin, "no_approval_required"));

        const readB = () =>
          db.query(
            "SELECT ownership_mode, stronger_approval_categories, updated_at FROM public.contribution_approval_policies WHERE tenant_id=$1",
            [fx.B.tenant],
          );

        const before = await readB();
        expect(before.rows).toMatchObject([
          {
            ownership_mode: "one_approver",
            stronger_approval_categories: ["refund"],
          },
        ]);

        const inner =
          "SELECT tenant_guard.set_contribution_approval_policy($1,'no_approval_required','{}','{}','Reviewed policy',true)";

        const denied = await asCaller(db, admin, inner, [fx.B.tenant]);
        expect(denied).toMatchObject({ code: "42501", rows: [] });
        await expect(
          asCaller(db, admin, inner, [randomUUID()]),
        ).resolves.toEqual(denied);
        expect((await readB()).rows).toEqual(before.rows);
      }));

    it("requires the named assignment even when there is one live membership", () =>
      inTx(db, async () => {
        for (const headers of [null, { "x-asym-tenant": admin.tenant }]) {
          const r = await asCaller(db, admin, readSql, [gift.id], headers);
          expect(r).toMatchObject({ ok: false, code: "42501", rows: [] });
        }
      }));

    it("can reject a refund after the requester loses refund authority", () =>
      inTx(db, async () => {
        await activateRefunds();
        const r = answer(await request(admin, gift.id, "refund"));
        expect(
          (
            await db.query(
              "UPDATE authz.memberships SET is_tenant_admin=false, staff_role='development' WHERE id=$1",
              [admin.assignment],
            )
          ).rowCount,
        ).toBe(1);
        await expect(decision(second, readText(r.id))).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        expect(
          answer(await decision(second, readText(r.id), "reject")),
        ).toMatchObject({
          id: r.id,
          status: "refused",
        });
      }));

    it.each([
      [
        "set_contribution_approval_policy",
        "$1,'one_approver','{}','{}','Checked configuration',true",
      ],
      [
        "request_contribution_change",
        "$1,$2,'amount_correction','{\"amountCents\":150}','Review correction',true,gen_random_uuid(),false",
      ],
      [
        "decide_contribution_change_request",
        "$1,$2,'reject','Review request',true",
      ],
      ["read_contribution_change_approvals", "$1,$2,false"],
    ])("requires an explicit assignment on a direct %s call", (name, args) =>
      inTx(db, async () => {
        const r = await asCaller(
          db,
          second,
          `SELECT tenant_guard.${name}(${args})`,
          args.includes("$2") ? [fx.A.tenant, gift.id] : [fx.A.tenant],
          { "x-asym-tenant": fx.A.tenant },
        );

        expect(r).toMatchObject({ ok: false, code: "42501", rows: [] });
      }),
    );

    it("shows a requester only their own request on a shared posted gift", () =>
      inTx(db, async () => {
        const own = answer(await request(asker));
        const other = answer(await request(admin));
        expect(
          answer(await asCaller(db, asker, readSql, [gift.id])).requests,
        ).toEqual([expect.objectContaining({ id: own.id, canDecide: false })]);

        const visible = answer(
          await asCaller(db, second, readSql, [gift.id]),
        ).requests;

        expect(visible).toHaveLength(2);
        expect(visible).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: own.id }),
            expect.objectContaining({ id: other.id }),
          ]),
        );
      }));

    it("binds the selected non-fee allocation before a reviewer sees the proposal", () =>
      inTx(db, async () => {
        const line = readRowId(
          (
            await db.query(
              "select id from public.posted_gift_lines where posted_gift_id=$1 and not is_fee_cover",
              [gift.id],
            )
          ).rows[0],
        );

        const key = randomUUID();

        const submit = (lineId: string) =>
          asCaller(db, asker, requestSql, [
            gift.id,
            "designation_correction",
            { lineId, designation: "Community" },
            "Check allocation",
            true,
            key,
            false,
          ]);

        const saved = answer(await submit(line));
        expect(
          readRow(
            (
              await db.query(
                "select payload from public.contribution_correction_requests where id=$1",
                [saved.id],
              )
            ).rows[0],
          ).payload,
        ).toEqual({ lineId: line, designation: "Community" });
        expect(answer(await submit(line))).toEqual(saved);
        expect((await submit(randomUUID())).code).toBe("23505");

        const wrong = await asCaller(db, asker, requestSql, [
          gift.id,
          "designation_correction",
          { lineId: randomUUID(), designation: "Community" },
          "Check allocation",
          true,
          randomUUID(),
          false,
        ]);

        expect(wrong.code).toBe("22023");
      }));

    it("validates and stores the Unicode-trimmed designation", () =>
      inTx(db, async () => {
        const proposed = (designation: string) =>
          asCaller(db, asker, requestSql, [
            gift.id,
            "designation_correction",
            { designation },
            "Review designation",
            true,
            randomUUID(),
            false,
          ]);

        await expect(proposed("\u0085\u3000")).resolves.toMatchObject({
          ok: false,
          code: "22023",
        });
        const r = answer(await proposed("\u0085Training\u3000"));
        expect(
          (
            await db.query(
              "SELECT payload->>'designation' AS label FROM public.contribution_correction_requests WHERE id=$1",
              [r.id],
            )
          ).rows,
        ).toEqual([{ label: "Training" }]);
      }));

    it("allows an approver to refuse a request whose requester profile has gone", () =>
      inTx(db, async () => {
        const r = answer(await request(asker));
        expect(
          (
            await db.query(
              "UPDATE public.contribution_correction_requests SET requested_by_profile_id=NULL WHERE id=$1",
              [r.id],
            )
          ).rowCount,
        ).toBe(1);
        const read = await asCaller(db, admin, readSql, [gift.id]);
        expect(answer(read).requests).toEqual([
          expect.objectContaining({ id: r.id, canDecide: true }),
        ]);
        await expect(decision(admin, readText(r.id))).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
        expect(
          answer(await decision(admin, readText(r.id), "reject")),
        ).toMatchObject({
          status: "refused",
        });
      }));

    it("limits EXECUTE to the two owners and the signed-in API role", async () => {
      const entries = await db.query(
        `SELECT n.nspname,p.proname,
        pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS definer,
        has_function_privilege('authenticated',p.oid,'execute') AS signed_in,
        has_function_privilege('anon',p.oid,'execute') AS anonymous,
        has_function_privilege('service_role',p.oid,'execute') AS service
        FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname IN ('tenant_guard','public') AND p.proname=ANY($1::text[])`,
        [
          [
            "set_contribution_approval_policy",
            "request_contribution_change",
            "decide_contribution_change_request",
            "read_contribution_change_approvals",
          ],
        ],
      );

      expect(entries.rowCount).toBe(9);

      for (const row of readRows(entries.rows)) {
        expect(row).toMatchObject({
          owner: row.nspname === "public" ? "postgres" : "tenant_guard",
          definer: row.nspname === "tenant_guard",
          signed_in: true,
          anonymous: false,
          service: false,
        });
      }
    });

    it("refuses a viewer without the capabilities before looking up a record", () =>
      inTx(db, async () => {
        expect((await policy(none)).code).toBe("42501");
        expect((await request(none)).code).toBe("42501");
        expect((await decision(none, randomUUID())).code).toBe("42501");
        expect((await asCaller(db, none, readSql, [gift.id])).code).toBe(
          "42501",
        );
      }));

    it("replays the saved fund selection after closure but denies a new request", () =>
      inTx(db, async () => {
        const key = randomUUID();

        const submit = (command: string, fund: string) =>
          asCaller(db, asker, requestSql, [
            gift.id,
            "fund_correction",
            { fundId: fund },
            "Move to this fund",
            true,
            command,
            false,
          ]);

        const saved = answer(await submit(key, fx.A.fund));
        await db.query(
          "update public.funds set is_active=false where tenant_id=$1 and id=$2",
          [fx.A.tenant, fx.A.fund],
        );
        expect(answer(await submit(key, fx.A.fund))).toEqual(saved);
        expect((await submit(key, fx.B.fund)).code).toBe("23505");
        expect((await submit(randomUUID(), fx.A.fund)).code).toBe("22023");
      }));

    it("requires the selected assignment for a reconciliation", () =>
      inTx(db, async () => {
        const r = await asCaller(
          db,
          admin,
          "select public.run_local_giving_reconciliation(null) as answer",
          [],
          { "x-asym-tenant": fx.A.tenant },
        );

        expect(r.code).toBe("42501");
      }));

    it("keeps a donation-keyed request visible to the old caller without exposing a posted request to its pending sweep", () =>
      inTx(db, async () => {
        const legacy = await db.query(
          "INSERT INTO public.contribution_correction_requests(tenant_id,donation_id,action_type,reason,source_surface) VALUES($1,$2,'amount_correction','Check legacy gift','api') RETURNING id",
          [fx.A.tenant, gift.intake],
        );

        const r = answer(await request(asker));

        const adminVisible = await asCaller(
          db,
          admin,
          "SELECT status FROM public.contribution_correction_requests WHERE tenant_id=$1",
          [fx.A.tenant],
        );

        expect(adminVisible.ok, adminVisible.message).toBe(true);
        expect(adminVisible.rows).toEqual([{ status: "pending" }]);

        const askerVisible = await asCaller(
          db,
          asker,
          "SELECT tenant_id, donation_id, status FROM public.contribution_correction_requests",
        );

        expect(askerVisible.ok, askerVisible.message).toBe(true);
        expect(askerVisible.rows).toEqual([
          {
            tenant_id: fx.A.tenant,
            donation_id: gift.intake,
            status: "pending",
          },
        ]);
        expect((await decision(admin, readRowId(legacy.rows[0]))).code).toBe(
          "P0002",
        );
        await role(db, "service_role");

        const changed = await db.query(
          "UPDATE public.contribution_correction_requests SET status='approved' WHERE id=$1 AND status='pending'",
          [r.id],
        );

        expect(changed.rowCount).toBe(0);
      }));

    it("executes the first approval once and returns a conflict to the losing approver", async () => {
      const right = new Client({ connectionString: ADMIN_URL });
      await right.connect();

      try {
        await db.query("BEGIN");
        const r = answer(await request(asker));
        await db.query("COMMIT");

        const counts = async () =>
          readRow(
            (
              await db.query(
                `SELECT (SELECT count(*) FROM public.posted_gift_entries WHERE posted_gift_id=$1) entries,
                (SELECT count(*) FROM public.gift_receipt_facts WHERE posted_gift_id=$1) receipts,
                (SELECT count(*) FROM public.donation_saga_outbox WHERE donation_id=$2) operations`,
                [gift.id, gift.intake],
              )
            ).rows[0],
          );

        const before = await counts();
        await db.query("BEGIN");
        const first = answer(await decision(admin, readText(r.id)));
        expect(first.status).toBe("approved");
        await right.query("BEGIN");
        const rivalPid = await pidOf(right);

        const rival = asCaller(right, second, decideSql, [
          r.id,
          "reject",
          "Different decision",
          true,
        ]);

        await expect(blockedBy(db, rivalPid)).resolves.toBe(true);
        await db.query("COMMIT");
        const returned = await rival;
        await right.query("COMMIT");
        expect(returned.code).toBe("40001");
        const after = await counts();
        expect(Number(after.entries)).toBe(Number(before.entries) + 1);
        expect(after.operations).toBe(before.operations);
        await db.query("BEGIN");
        expect(answer(await decision(admin, readText(r.id))).status).toBe(
          "approved",
        );
        await expect(counts()).resolves.toEqual(after);
        expect(
          (
            await db.query(
              "SELECT decided_by_profile_id,decision_reason,applied_adjustment_id FROM public.contribution_correction_requests WHERE id=$1",
              [r.id],
            )
          ).rows,
        ).toEqual([
          {
            decided_by_profile_id: admin.user,
            decision_reason: "Checked the request",
            applied_adjustment_id: null,
          },
        ]);
      } finally {
        await db.query("ROLLBACK");
        await right.end();
      }
    });
  },
);
