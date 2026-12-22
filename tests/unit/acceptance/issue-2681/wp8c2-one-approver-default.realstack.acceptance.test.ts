import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  correctionRequiresApproval,
  resolveCorrectionApprovalPolicy,
} from "../../../../packages/api/src/admin/contribution-operations/approval-policy";
import { CONTRIBUTION_ACTION_TYPES } from "../../../../packages/api/src/admin/contribution-operations/types";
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
import {
  readBoolean,
  readInteger,
  readRow,
  readStagedGift,
  readText,
} from "./postgres-result";

const ACTIONS = [
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "payment_state_correction",
  "refund",
  "donor_relink",
] as const;

type Action = (typeof ACTIONS)[number];

const RETIRED_ACTION = "stripe_replay";

const GATED: Action[] = [
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "payment_state_correction",
  "refund",
];

const GATED_BUT_REFUND = GATED.filter((action) => action !== "refund");

interface PolicyCase {
  name: string;
  saved: {
    mode?: string;
    stronger?: string[];
    suppressed?: string[];
  } | null;
  approverAsks: Action[];
  preparerAsks: Action[];
}

const savedPolicyRow = z.object({
  ownership_mode: z.string(),
  stronger_approval_categories: z.array(z.string()),
  suppressed_gates: z.array(z.string()),
});

const POLICIES: PolicyCase[] = [
  {
    name: "no saved policy",
    saved: null,
    approverAsks: [],
    preparerAsks: GATED,
  },
  {
    name: "a saved row that never named a mode",
    saved: {},
    approverAsks: [],
    preparerAsks: GATED,
  },
  {
    name: "one approver",
    saved: { mode: "one_approver" },
    approverAsks: [],
    preparerAsks: GATED,
  },
  {
    name: "one approver with stronger categories",
    saved: { mode: "one_approver", stronger: ["refund", "donor_relink"] },
    approverAsks: ["refund"],
    preparerAsks: GATED,
  },
  {
    name: "one approver with a suppressed gate",
    saved: { mode: "one_approver", suppressed: ["refund"] },
    approverAsks: [],
    preparerAsks: GATED_BUT_REFUND,
  },
  {
    name: "separation of duties",
    saved: { mode: "separation_of_duties" },
    approverAsks: GATED,
    preparerAsks: GATED,
  },
  {
    name: "separation of duties with a suppressed gate and a stronger category",
    saved: {
      mode: "separation_of_duties",
      stronger: ["amount_correction"],
      suppressed: ["refund", "amount_correction"],
    },
    approverAsks: GATED_BUT_REFUND,
    preparerAsks: GATED_BUT_REFUND,
  },
  {
    name: "no approval required",
    saved: { mode: "no_approval_required" },
    approverAsks: [],
    preparerAsks: [],
  },
  {
    name: "no approval required with a stronger category",
    saved: {
      mode: "no_approval_required",
      stronger: ["amount_correction"],
      suppressed: ["amount_correction"],
    },
    approverAsks: ["amount_correction"],
    preparerAsks: ["amount_correction"],
  },
];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the real approval database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("one approver is the default policy", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  function answer(result: Attempt) {
    expect(result.ok, result.message).toBe(true);

    return readRow(readRow(result.rows[0]).answer);
  }

  async function savePolicy(tenant: string, saved: PolicyCase["saved"]) {
    await role(db, null);
    await db.query(
      "DELETE FROM public.contribution_approval_policies WHERE tenant_id=$1",
      [tenant],
    );

    if (!saved) {
      return;
    }

    await db.query(
      "INSERT INTO public.contribution_approval_policies(tenant_id) VALUES ($1)",
      [tenant],
    );
    await db.query(
      `UPDATE public.contribution_approval_policies
          SET ownership_mode=coalesce($2,ownership_mode),
              stronger_approval_categories=$3,suppressed_gates=$4
        WHERE tenant_id=$1`,
      [
        tenant,
        saved.mode ?? null,
        saved.stronger ?? [],
        saved.suppressed ?? [],
      ],
    );
  }

  async function databaseAsks(
    who: Staff,
    { assignment = who.assignment, entered = who.tenant } = {},
  ) {
    await role(db, null);
    await db.query("SELECT set_config('request.headers',$1,true)", [
      JSON.stringify({
        "x-asym-tenant": who.tenant,
        "x-asym-assignment": assignment,
      }),
    ]);
    await enterAs(db, "tenant_guard", entered);

    const { rows } = await db.query(
      `SELECT a.action,private.posted_action_needs_approval($1,a.action) AS asks
         FROM unnest($2::text[]) WITH ORDINALITY a(action,position) ORDER BY a.position`,
      [who.tenant, ACTIONS],
    );

    await role(db, null);
    await db.query(
      "SELECT set_config('request.headers','',true),set_config('app.current_tenant_id','',true)",
    );

    return rows
      .filter((row) => readBoolean(readRow(row).asks))
      .map((row) => readText(readRow(row).action));
  }

  async function savedRow(tenant: string) {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT ownership_mode,stronger_approval_categories,suppressed_gates
         FROM public.contribution_approval_policies WHERE tenant_id=$1`,
      [tenant],
    );

    return rows.length === 0 ? null : savedPolicyRow.parse(rows[0]);
  }

  async function typescriptAsks(who: Staff) {
    const policy = resolveCorrectionApprovalPolicy(await savedRow(who.tenant));

    const { rows } = await db.query(
      "SELECT unnest(authz.assignment_capabilities($1)) AS capability",
      [who.assignment],
    );

    const actorCapabilities = rows.map((row) =>
      readText(readRow(row).capability),
    );

    return ACTIONS.filter((actionType) =>
      correctionRequiresApproval({ actionType, policy, actorCapabilities }),
    );
  }

  describe.each(POLICIES)(
    "$name",
    ({ saved, approverAsks, preparerAsks }: PolicyCase) => {
      it("gives an approver and a preparer the same answer in the database and in TypeScript", () =>
        inTx(db, async () => {
          const { A } = await seedTwoTenants(db);
          const approver = await staff(db, A, "admin");
          const preparer = await staff(db, A, "finance");
          await savePolicy(A.tenant, saved);

          await expect(databaseAsks(approver)).resolves.toEqual(approverAsks);
          await expect(typescriptAsks(approver)).resolves.toEqual(approverAsks);
          await expect(databaseAsks(preparer)).resolves.toEqual(preparerAsks);
          await expect(typescriptAsks(preparer)).resolves.toEqual(preparerAsks);
        }));
    },
  );

  it("asks for approval when the selected assignment cannot be found or has ended, or the policy belongs to another organization", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const approver = await staff(db, A, "admin");

      await expect(
        databaseAsks(approver, { entered: B.tenant }),
      ).resolves.toEqual([...ACTIONS]);
      await expect(databaseAsks(approver, { assignment: "" })).resolves.toEqual(
        GATED,
      );
      await expect(
        databaseAsks(approver, { assignment: randomUUID() }),
      ).resolves.toEqual(GATED);

      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE id=$1",
        [approver.assignment],
      );
      await expect(databaseAsks(approver)).resolves.toEqual(GATED);
    }));

  async function postedGift(
    side: Fixture["A"],
    poster: Staff,
    amount = 10_000,
  ) {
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

    return readText(answer(posted).posted_gift_id);
  }

  async function fixture() {
    const { A } = await seedTwoTenants(db);

    const approver = await staff(db, A, "admin");
    const other = await staff(db, A, "admin");
    const preparer = await staff(db, A, "finance");
    const gift = await postedGift(A, approver);

    return { A, approver, other, preparer, gift };
  }

  type Posted = Awaited<ReturnType<typeof fixture>>;

  function correct(
    f: Posted,
    who: Staff,
    options: {
      action?: string;
      confirmed?: boolean;
      reason?: string;
      revision?: number;
    } = {},
  ) {
    return asCaller(
      db,
      who,
      "SELECT public.correct_posted_gift($1,$2,$3,$4,$5,$6,$7) AS answer",
      [
        f.gift,
        options.revision ?? 0,
        randomUUID(),
        options.action ?? "amount_correction",
        { amountCents: 9000 },
        options.reason ?? "The bank slip says 90.00",
        options.confirmed ?? true,
      ],
    );
  }

  function ask(f: Posted, who: Staff) {
    return asCaller(
      db,
      who,
      "SELECT public.request_contribution_change($1,'amount_correction',$2,$3,true,$4,false) AS answer",
      [
        f.gift,
        { amountCents: 9000, reviewedRevision: 0 },
        "The bank slip says 90.00",
        randomUUID(),
      ],
    );
  }

  function precheck(f: Posted, who: Staff) {
    return asCaller(
      db,
      who,
      "SELECT public.request_contribution_change($1,'amount_correction',$2,$3,true,$4,true) AS answer",
      [f.gift, { amountCents: 9000 }, "The bank slip says 90.00", randomUUID()],
    );
  }

  async function directActions(f: Posted, who: Staff) {
    return answer(
      await asCaller(
        db,
        who,
        "SELECT public.read_contribution_change_approvals($1,false) AS answer",
        [f.gift],
      ),
    ).directActions;
  }

  async function writes(f: Posted) {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT
         (SELECT count(*)::int FROM public.posted_gift_successors s WHERE s.posted_gift_id=$1) AS applied,
         (SELECT count(*)::int FROM public.contribution_correction_requests r WHERE r.posted_gift_id=$1 AND r.status='decision_pending') AS pending,
         (SELECT count(*)::int FROM public.contribution_approval_policies p WHERE p.tenant_id=$2) AS policies`,
      [f.gift, f.A.tenant],
    );

    const row = readRow(rows[0]);

    return {
      applied: readInteger(row.applied),
      pending: readInteger(row.pending),
      policies: readInteger(row.policies),
    };
  }

  async function history(f: Posted) {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT s.action,s.reason,s.actor_user_id,s.actor_assignment_id,a.action AS audited,a.user_id AS audited_user
         FROM public.posted_gift_successors s
         LEFT JOIN public.audit_logs a ON a.tenant_id=s.tenant_id
          AND a.action='posted_gift_corrected' AND a.resource_id=s.posted_gift_id::text
        WHERE s.posted_gift_id=$1`,
      [f.gift],
    );

    return rows.map((row) => readRow(row));
  }

  it("applies an approver's correction at once with no saved policy, and keeps the reason, the confirmation and the audit row", () =>
    inTx(db, async () => {
      const f = await fixture();

      expect((await correct(f, f.approver, { confirmed: false })).code).toBe(
        "22023",
      );
      expect((await correct(f, f.approver, { reason: " " })).code).toBe(
        "22023",
      );
      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        pending: 0,
        policies: 0,
      });

      expect(answer(await precheck(f, f.approver)).status).toBe(
        "execution_unavailable",
      );
      expect(answer(await correct(f, f.approver)).status).toBe("applied");
      await expect(writes(f)).resolves.toEqual({
        applied: 1,
        pending: 0,
        policies: 0,
      });
      await expect(history(f)).resolves.toEqual([
        {
          action: "amount_correction",
          reason: "The bank slip says 90.00",
          actor_user_id: f.approver.user,
          actor_assignment_id: f.approver.assignment,
          audited: "posted_gift_corrected",
          audited_user: f.approver.user,
        },
      ]);
    }));

  it.each([
    ["no saved policy", null],
    ["one approver", { mode: "one_approver" }],
  ] as const)(
    "sends finance staff without the approval capability to a request under %s",
    (_name, saved) =>
      inTx(db, async () => {
        const f = await fixture();
        await savePolicy(f.A.tenant, saved);

        await expect(directActions(f, f.approver)).resolves.toEqual([
          "amount_correction",
          "designation_correction",
          "fund_correction",
          "anonymity_correction",
        ]);
        await expect(directActions(f, f.preparer)).resolves.toEqual([]);
        expect(answer(await precheck(f, f.preparer)).status).toBe(
          "approval_required",
        );
        expect(answer(await correct(f, f.preparer)).status).toBe(
          "approval_required",
        );
        expect((await writes(f)).applied).toBe(0);

        const request = answer(await ask(f, f.preparer));

        expect(request.status).toBe("pending");
        await expect(writes(f)).resolves.toMatchObject({
          applied: 0,
          pending: 1,
        });

        const decided = await asCaller(
          db,
          f.approver,
          "SELECT public.decide_contribution_change_request($1,'approve',$2,true) AS answer",
          [request.id, "Checked the bank slip"],
        );

        expect(answer(decided).status).toBe("approved");
        await expect(writes(f)).resolves.toMatchObject({
          applied: 1,
          pending: 0,
        });
      }),
  );

  it("keeps separation of duties for an organization that chose it", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, { mode: "separation_of_duties" });

      await expect(directActions(f, f.approver)).resolves.toEqual([]);
      expect(answer(await precheck(f, f.approver)).status).toBe(
        "approval_required",
      );
      expect(answer(await correct(f, f.approver)).status).toBe(
        "approval_required",
      );
      expect((await writes(f)).applied).toBe(0);
    }));

  it("leaves a pending request waiting when the organization changes to one approver", () =>
    inTx(db, async () => {
      const f = await fixture();
      await savePolicy(f.A.tenant, { mode: "separation_of_duties" });
      expect(answer(await ask(f, f.approver)).status).toBe("pending");

      const changed = await asCaller(
        db,
        f.other,
        "SELECT public.set_contribution_approval_policy('one_approver','{}','{}',$1,true) AS answer",
        ["Reviewed the policy"],
      );

      expect(answer(changed).ownershipMode).toBe("one_approver");
      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        pending: 1,
        policies: 1,
      });
    }));

  it.each([
    [
      "large-gift threshold",
      "SELECT public.set_large_gift_threshold($1,100000,$2) AS answer",
    ],
    [
      "automatic posting",
      "SELECT public.set_auto_posting_enabled($1,true,$2) AS answer",
    ],
  ])(
    "saving the %s leaves one approver for an organization that chose no policy, and a chosen policy as it was",
    (_name, sql) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const admin = await staff(db, A, "admin");

        for (const [saved, mode] of [
          [null, "one_approver"],
          [{ mode: "separation_of_duties" }, "separation_of_duties"],
          [{ mode: "no_approval_required" }, "no_approval_required"],
        ] as const) {
          await savePolicy(A.tenant, saved);
          answer(await asCaller(db, admin, sql, [A.tenant, "Board policy"]));

          await expect(savedRow(A.tenant)).resolves.toMatchObject({
            ownership_mode: mode,
          });
        }
      }),
  );

  it("offers no direct path for a donor relink or the retired provider replay on a posted gift", () =>
    inTx(db, async () => {
      const f = await fixture();
      const typescriptActions: readonly string[] = CONTRIBUTION_ACTION_TYPES;

      expect(typescriptActions).not.toContain(RETIRED_ACTION);

      for (const action of ["donor_relink", RETIRED_ACTION]) {
        expect((await correct(f, f.approver, { action })).code).toBe("22023");
      }

      await expect(writes(f)).resolves.toEqual({
        applied: 0,
        pending: 0,
        policies: 0,
      });
    }));
});
