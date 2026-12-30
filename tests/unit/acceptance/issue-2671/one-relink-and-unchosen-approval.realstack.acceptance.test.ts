import { randomUUID } from "node:crypto";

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

import { migrationBody, read } from "../issue-2674/harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  readInteger,
  readRow,
  readRows,
  readStagedGift,
  readText,
} from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  existingDonor,
  giftIntake,
  giftOf,
  inTx,
  pay,
  role,
  seedTwoTenants,
  staff,
  uniqueEmail,
} from "../issue-2681/wp8a-rest1-harness";
import type { Attempt, Fixture, Staff } from "../issue-2681/wp8a-rest1-harness";
import { blockedBy, pidOf } from "../issue-2681/wp8a-rest2a-harness";

const MIGRATIONS = "supabase/migrations";
const RELINK_MIGRATION = "20270357366717_al2671_one_confirmed_relink.sql";
const MODE = "20270357366718_al2671_unchosen_approval_mode.sql";

const EARLIER_RELINKS = [
  "20261130051200_wp8b_2a_review_relink_approve_commands.sql",
  "20270175010000_al2681_staff_money_commands.sql",
];

const RELINK_FIVE =
  "SELECT public.relink_staged_gift_donor($1,$2,$3,$4,$5) AS answer";

const RELINK_SIX =
  "SELECT public.relink_staged_gift_donor($1,$2,$3,$4,$5,'contribution_hub') AS answer";

const RELINK =
  "SELECT public.relink_staged_gift_donor($1,$2,$3,$4,$5,'contribution_hub',$6) AS answer";

const RELINK_WITHOUT_CONFIRMATION =
  "SELECT tenant_guard.relink_staged_gift_donor($1,$2,$3,$4,$5,'contribution_hub') AS answer";

const SAVE_POLICY =
  "SELECT public.set_contribution_approval_policy($1,$2,'{}','Board decision',true) AS answer";

const SET_THRESHOLD =
  "SELECT public.set_large_gift_threshold($1,100000,'Board decision') AS answer";

const SET_AUTO_POSTING =
  "SELECT public.set_auto_posting_enabled($1,true,'Board decision') AS answer";

const READ_POLICY =
  "SELECT public.read_contribution_approval_policy() AS answer";

const CORRECT =
  "SELECT public.correct_posted_gift($1,0,$2,'amount_correction',$3,'The bank slip says 90.00',true) AS answer";

const ASK =
  "SELECT public.request_contribution_change($1,'amount_correction',$2,'The bank slip says 90.00',true,$3,false) AS answer";

type Committed = Parameters<typeof removeTenantsAndLogins>[1];

type Mode = "no_approval_required" | "one_approver" | "separation_of_duties";

function answer(result: Attempt) {
  expect(result.ok, result.message).toBe(true);

  return readRow(readRow(result.rows[0]).answer);
}

function refusal(result: Attempt) {
  return { ok: result.ok, code: result.code };
}

function refusalWords({ ok, code, message }: Attempt) {
  return { ok, code, message };
}

function committedCheck(file: string) {
  const [, sql] =
    /-- Check begins\n([\s\S]+?)-- Check ends/.exec(
      read(`${MIGRATIONS}/${file}`),
    ) ?? [];

  if (!sql) {
    throw new Error(`${file} has no recovery check`);
  }

  return sql.replaceAll(/^-- ?/gm, "");
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the relink and approval database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("a waiting gift has one relink command", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const committed: Committed = { tenants: [], users: [] };

  beforeAll(() => db.connect());

  afterAll(async () => {
    try {
      await removeTenantsAndLogins(db, committed);
      assert.deepEqual(await leftovers(db, committed), {});
    } finally {
      await db.end();
    }
  });

  async function waitingGift(side: Fixture["A"]) {
    const intake = await giftIntake(db, side, { lines: [{ amount: 6500 }] });
    await pay(db, intake);
    const stage = readStagedGift(await giftOf(db, intake.donationId));

    const { rows } = await db.query(
      "SELECT updated_at::text AS revision FROM public.staged_gifts WHERE id=$1",
      [stage.id],
    );

    const donor = await existingDonor(db, side, {
      name: "Relink Target",
      email: uniqueEmail("one-relink"),
    });

    return {
      donationId: intake.donationId,
      donor,
      args: [
        side.tenant,
        stage.id,
        donor,
        readText(readRow(rows[0]).revision),
        "Matched by phone",
      ],
    };
  }

  async function traces(tenant: string) {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT
         (SELECT count(*)::int FROM public.contribution_corrections c WHERE c.tenant_id=$1) AS corrections,
         (SELECT count(*)::int FROM public.audit_logs a WHERE a.tenant_id=$1 AND a.action='staged_gift_donor_relinked') AS audited,
         (SELECT count(*)::int FROM public.crm_command_logs l WHERE l.tenant_id=$1 AND l.action='contributions.staged_gift.relink_donor') AS logged`,
      [tenant],
    );

    return readRow(rows[0]);
  }

  async function routines() {
    await role(db, null);

    const { rows } = await db.query(
      `SELECT p.oid::regprocedure::text AS routine,p.prosrc AS body,p.proowner::regrole::text AS owner,p.pronargdefaults::int AS defaults,
              pg_catalog.pg_get_functiondef(p.oid) AS definition,
              ARRAY(SELECT a.item::text FROM unnest(p.proacl) AS a(item) ORDER BY a.item::text COLLATE "C") AS grants
         FROM pg_catalog.pg_proc p
        WHERE p.pronamespace IN ('public'::regnamespace,'private'::regnamespace,'tenant_guard'::regnamespace)
          AND p.prokind='f'
        ORDER BY p.oid::regprocedure::text COLLATE "C"`,
    );

    return readRows(rows);
  }

  async function relinkCommitted() {
    const { rows } = await db.query({
      text: committedCheck(RELINK_MIGRATION),
      rowMode: "array",
    });

    return rows;
  }

  async function stateOf(tenant: string, donationId: string) {
    return {
      gift: await giftOf(db, donationId),
      traces: await traces(tenant),
    };
  }

  const NOTHING_WRITTEN = { corrections: 0, audited: 0, logged: 0 };
  const WRITTEN_ONCE = { corrections: 1, audited: 1, logged: 1 };

  async function setDonorStatus(client: Client, donor: string, status: string) {
    await client.query("UPDATE public.donors SET status=$2 WHERE id=$1", [
      donor,
      status,
    ]);
  }

  async function withCommittedGift(
    race: (
      rival: Client,
      fixture: {
        finance: Staff;
        gift: Awaited<ReturnType<typeof waitingGift>>;
        side: Fixture["A"];
      },
    ) => Promise<void>,
  ) {
    const rival = new Client({ connectionString: ADMIN_URL });
    await rival.connect();

    try {
      await db.query("BEGIN");
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const gift = await waitingGift(A);
      await role(db, null);
      await db.query("COMMIT");
      committed.tenants.push(A.tenant, B.tenant);
      committed.users.push(finance.user);
      await race(rival, { finance, gift, side: A });
    } finally {
      await db.query("ROLLBACK");
      await rival.end();
    }
  }

  it("writes nothing when the confirmation is left out, null or false, and with it moves the gift with one correction, one audit entry and one log entry, once", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const gift = await waitingGift(A);
      const before = await stateOf(A.tenant, gift.donationId);

      expect(before.traces).toEqual(NOTHING_WRITTEN);

      for (const { call, params, code } of [
        { call: RELINK_WITHOUT_CONFIRMATION, params: gift.args, code: "42883" },
        { call: RELINK, params: [...gift.args, null], code: "22023" },
        { call: RELINK, params: [...gift.args, false], code: "22023" },
      ]) {
        const refused = await asCaller(db, finance, call, params);

        expect(refusal(refused)).toEqual({ ok: false, code });
        await expect(stateOf(A.tenant, gift.donationId)).resolves.toEqual(
          before,
        );
      }

      const moved = answer(
        await asCaller(db, finance, RELINK, [...gift.args, true]),
      );

      const after = await stateOf(A.tenant, gift.donationId);

      expect(moved.donor_id).toBe(gift.donor);
      expect(after.traces).toEqual(WRITTEN_ONCE);
      expect(after.gift).toMatchObject({
        donor_id: gift.donor,
        donor_match_status: "corrected",
      });

      const repeated = await asCaller(db, finance, RELINK, [
        ...gift.args,
        true,
      ]);

      expect(refusal(repeated)).toEqual({ ok: false, code: "40001" });
      await expect(stateOf(A.tenant, gift.donationId)).resolves.toEqual(after);
    }));

  it("asks for the confirmation before it looks for the gift, and only after it knows the caller", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const development = await staff(db, A, "development");
      const gift = await waitingGift(A);
      const [tenant, , ...rest] = gift.args;
      const unknown = [tenant, randomUUID(), ...rest];

      expect(
        refusalWords(await asCaller(db, finance, RELINK, [...unknown, false])),
      ).toEqual({
        ok: false,
        code: "22023",
        message: "Confirmation required.",
      });
      expect(
        refusal(await asCaller(db, finance, RELINK, [...unknown, true])),
      ).toEqual({ ok: false, code: "P0002" });
      expect(
        refusal(await asCaller(db, development, RELINK, [...gift.args, false])),
      ).toEqual({ ok: false, code: "42501" });
    }));

  it("refuses an archived donor and writes nothing", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const gift = await waitingGift(A);
      const before = await stateOf(A.tenant, gift.donationId);

      for (const status of [
        "archived",
        " Archived ",
        "\tArchived\n",
        "\u00A0Archived\u00A0",
      ]) {
        await setDonorStatus(db, gift.donor, status);

        for (const [call, params] of [
          [RELINK, [...gift.args, true]],
          [RELINK_SIX, gift.args],
        ] as const) {
          expect(
            refusalWords(await asCaller(db, finance, call, [...params])),
          ).toEqual({
            ok: false,
            code: "23514",
            message: "donor_archived",
          });
          await expect(stateOf(A.tenant, gift.donationId)).resolves.toEqual(
            before,
          );
        }
      }

      await setDonorStatus(db, gift.donor, "active");
      answer(await asCaller(db, finance, RELINK, [...gift.args, true]));
    }));

  it("refuses a donor who is being archived at the same moment", () =>
    withCommittedGift(async (rival, { finance, gift, side }) => {
      const before = await stateOf(side.tenant, gift.donationId);

      await db.query("BEGIN");
      await setDonorStatus(db, gift.donor, "archived");
      await rival.query("BEGIN");
      const pid = await pidOf(rival);
      const relinking = asCaller(rival, finance, RELINK, [...gift.args, true]);
      const waited = await blockedBy(db, pid);
      await db.query("COMMIT");
      const refused = await relinking;
      await rival.query("ROLLBACK");

      expect(waited).toBe(true);
      expect(refusalWords(refused)).toEqual({
        ok: false,
        code: "23514",
        message: "donor_archived",
      });
      await expect(stateOf(side.tenant, gift.donationId)).resolves.toEqual(
        before,
      );
    }));

  it("lets one of two people move the gift at the same moment and tells the other that it changed", () =>
    withCommittedGift(async (rival, { finance, gift, side }) => {
      await db.query("BEGIN");

      const colleague = await staff(db, side, "finance");
      committed.users.push(colleague.user);

      const other = await existingDonor(db, side, {
        name: "Other Target",
        email: uniqueEmail("one-relink-other"),
      });

      await role(db, null);
      await db.query("COMMIT");

      const [tenant, stage, , ...rest] = gift.args;

      await db.query("BEGIN");
      const first = await asCaller(db, finance, RELINK, [...gift.args, true]);
      await rival.query("BEGIN");
      const pid = await pidOf(rival);

      const second = asCaller(rival, colleague, RELINK, [
        tenant,
        stage,
        other,
        ...rest,
        true,
      ]);

      const waited = await blockedBy(db, pid);
      await db.query("COMMIT");
      const late = await second;
      await rival.query("ROLLBACK");

      expect(waited).toBe(true);
      expect(answer(first).donor_id).toBe(gift.donor);
      expect(refusal(late)).toEqual({ ok: false, code: "40001" });
      await expect(
        stateOf(side.tenant, gift.donationId),
      ).resolves.toMatchObject({
        gift: { donor_id: gift.donor },
        traces: WRITTEN_ONCE,
      });
    }));

  it("keeps the six-argument call of the running release, which leaves the same records, and refuses the five-argument call", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const gift = await waitingGift(A);
      const before = await stateOf(A.tenant, gift.donationId);

      const refused = await asCaller(db, finance, RELINK_FIVE, gift.args);

      expect(refusal(refused)).toEqual({ ok: false, code: "42883" });
      await expect(stateOf(A.tenant, gift.donationId)).resolves.toEqual(before);

      const moved = answer(await asCaller(db, finance, RELINK_SIX, gift.args));

      expect(moved.donor_id).toBe(gift.donor);
      expect(moved.correction_id).toEqual(expect.any(String));
      await expect(traces(A.tenant)).resolves.toEqual(WRITTEN_ONCE);
    }));

  it("gives the older functions back with their text, owner and grants in the rollback, takes them again with the migration, and changes no other function", () =>
    inTx(db, async () => {
      const isRelink = ({ routine }: { routine?: unknown }) =>
        readText(routine).includes("relink_staged_gift_donor(");

      const signature = (types: string) =>
        `relink_staged_gift_donor(uuid,uuid,uuid,timestamp with time zone,${types})`;

      const inPublic = (types: string) => ({
        routine: signature(types),
        owner: "postgres",
        grants: ["authenticated=X/postgres", "postgres=X/postgres"],
        defaults: 0,
      });

      const inGuard = (types: string) => ({
        routine: `tenant_guard.${signature(types)}`,
        owner: "tenant_guard",
        grants: ["authenticated=X/tenant_guard", "tenant_guard=X/tenant_guard"],
        defaults: 0,
      });

      const relinksOf = (all: Awaited<ReturnType<typeof routines>>) =>
        all
          .filter((row) => isRelink(row))
          .map(({ routine, owner, grants, defaults }) => ({
            routine,
            owner,
            grants,
            defaults,
          }));

      const othersOf = (all: Awaited<ReturnType<typeof routines>>) =>
        all.filter((row) => !isRelink(row));

      const now = await routines();
      await expect(relinkCommitted()).resolves.toEqual([[true]]);
      expect(relinksOf(now)).toEqual([
        inPublic("text,text"),
        inPublic("text,text,boolean"),
        inGuard("text,text,boolean"),
      ]);

      await db.query(
        migrationBody(`${MIGRATIONS}/rollback_${RELINK_MIGRATION}`),
      );
      await expect(relinkCommitted()).resolves.toEqual([[false]]);

      const restored = await routines();

      expect(othersOf(restored)).toEqual(othersOf(now));
      expect(relinksOf(restored)).toEqual([
        inPublic("text"),
        inPublic("text,text"),
        inGuard("text"),
        inGuard("text,text"),
      ]);

      const earlier = EARLIER_RELINKS.map((file) =>
        read(`${MIGRATIONS}/${file}`),
      );

      for (const { body } of restored.filter((row) => isRelink(row))) {
        expect(earlier.some((sql) => sql.includes(readText(body)))).toBe(true);
      }

      const { A, B } = await seedTwoTenants(db);

      for (const [side, call] of [
        [A, RELINK_FIVE],
        [B, RELINK_SIX],
      ] as const) {
        const finance = await staff(db, side, "finance");
        const gift = await waitingGift(side);
        const moved = answer(await asCaller(db, finance, call, gift.args));
        expect(moved.donor_id).toBe(gift.donor);
      }

      await role(db, null);
      await db.query(migrationBody(`${MIGRATIONS}/${RELINK_MIGRATION}`));
      await expect(routines()).resolves.toEqual(now);
      await expect(relinkCommitted()).resolves.toEqual([[true]]);
    }));
});

describe.skipIf(!ADMIN_URL)(
  "an approval mode that nobody chose becomes one approver",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const committed: Committed = { tenants: [], users: [] };

    beforeAll(() => db.connect());

    afterAll(async () => {
      try {
        await removeTenantsAndLogins(db, committed);
        assert.deepEqual(await leftovers(db, committed), {});
      } finally {
        await db.end();
      }
    });

    async function savedByCore(tenant: string, mode: Mode) {
      await role(db, null);
      await db.query(
        "INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode) VALUES ($1,$2)",
        [tenant, mode],
      );
    }

    async function rowOf(tenant: string) {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT to_jsonb(p) AS policy FROM public.contribution_approval_policies p WHERE p.tenant_id=$1",
        [tenant],
      );

      return rows.length === 0 ? null : readRow(readRow(rows[0]).policy);
    }

    async function financeMayNotApprove() {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::regprocedure) AS definition",
      );

      await db.query(
        readText(readRow(rows[0]).definition).replace(
          "('staff_finance', 'contributions.approve_corrections')",
          "('staff_finance', 'contributions.apply_corrections')",
        ),
      );
    }

    async function capabilities(who: Staff) {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT authz.assignment_capabilities($1) AS held",
        [who.assignment],
      );

      return readRow(rows[0]).held;
    }

    async function auditEntries() {
      await role(db, null);

      const { rows } = await db.query(
        "SELECT count(*)::int AS entries FROM public.audit_logs",
      );

      return readInteger(readRow(rows[0]).entries);
    }

    async function leftToChange(client = db) {
      const { rows } = await client.query({
        text: committedCheck(MODE),
        rowMode: "array",
      });

      return rows;
    }

    const migrate = async (client = db) =>
      await client.query(migrationBody(`${MIGRATIONS}/${MODE}`));

    const settings = async (who: Staff) =>
      answer(await asCaller(db, who, READ_POLICY));

    async function organizations() {
      const first = await seedTwoTenants(db);
      const second = await seedTwoTenants(db);
      const third = await seedTwoTenants(db);

      return {
        untouched: first.A,
        tuned: first.B,
        chosen: second.A,
        chosenAgain: second.B,
        strict: third.A,
        withoutRow: third.B,
      };
    }

    it("changes the mode alone, only where nobody chose it, and the settings page goes on saying so", () =>
      inTx(db, async () => {
        const org = await organizations();
        const tuner = await staff(db, org.tuned, "admin");
        const chooser = await staff(db, org.chosen, "admin");
        const changer = await staff(db, org.chosenAgain, "admin");

        await savedByCore(org.untouched.tenant, "no_approval_required");
        await savedByCore(org.tuned.tenant, "no_approval_required");
        await savedByCore(org.chosenAgain.tenant, "no_approval_required");
        await savedByCore(org.strict.tenant, "separation_of_duties");
        answer(await asCaller(db, tuner, SET_THRESHOLD, [org.tuned.tenant]));
        answer(await asCaller(db, tuner, SET_AUTO_POSTING, [org.tuned.tenant]));
        answer(
          await asCaller(db, chooser, SAVE_POLICY, [
            "no_approval_required",
            ["refund"],
          ]),
        );
        answer(
          await asCaller(db, changer, SAVE_POLICY, [
            "separation_of_duties",
            [],
          ]),
        );
        answer(
          await asCaller(db, changer, SAVE_POLICY, [
            "no_approval_required",
            [],
          ]),
        );
        await role(db, null);
        await db.query(
          `UPDATE public.contribution_approval_policies
              SET stronger_approval_categories='{refund}',suppressed_gates='{fund_correction}',
                  second_approver_amount_cents=70000,reminder_hours=48,escalation_hours=72
            WHERE tenant_id=$1`,
          [org.tuned.tenant],
        );

        const before = {
          untouched: await rowOf(org.untouched.tenant),
          tuned: await rowOf(org.tuned.tenant),
          chosen: await rowOf(org.chosen.tenant),
          chosenAgain: await rowOf(org.chosenAgain.tenant),
          strict: await rowOf(org.strict.tenant),
        };

        expect(before.tuned).toMatchObject({
          ownership_mode: "no_approval_required",
          large_gift_threshold_cents: 100_000,
          auto_posting_enabled: true,
        });
        await expect(settings(tuner)).resolves.toMatchObject({
          ownershipMode: "no_approval_required",
          source: "not_chosen",
        });

        const audited = await auditEntries();

        for (const _run of ["first", "again"]) {
          await migrate();

          await expect(rowOf(org.untouched.tenant)).resolves.toEqual({
            ...before.untouched,
            ownership_mode: "one_approver",
          });
          await expect(rowOf(org.tuned.tenant)).resolves.toEqual({
            ...before.tuned,
            ownership_mode: "one_approver",
          });
          await expect(rowOf(org.chosen.tenant)).resolves.toEqual(
            before.chosen,
          );
          await expect(rowOf(org.chosenAgain.tenant)).resolves.toEqual(
            before.chosenAgain,
          );
          await expect(rowOf(org.strict.tenant)).resolves.toEqual(
            before.strict,
          );
          await expect(rowOf(org.withoutRow.tenant)).resolves.toBeNull();
          await expect(auditEntries()).resolves.toBe(audited);
          await expect(leftToChange()).resolves.toEqual([["0"]]);
        }

        const { rows } = await db.query(
          "SELECT current_setting('app.current_tenant_id',true) AS entered",
        );

        expect(rows).toEqual([{ entered: "" }]);
        await expect(settings(tuner)).resolves.toMatchObject({
          ownershipMode: "one_approver",
          source: "not_chosen",
        });
        await expect(settings(chooser)).resolves.toMatchObject({
          ownershipMode: "no_approval_required",
          source: "chosen",
        });
      }));

    it("runs on an empty table", () =>
      inTx(db, async () => {
        await db.query("DELETE FROM public.contribution_approval_policies");
        await migrate();

        const { rows } = await db.query(
          "SELECT tenant_id FROM public.contribution_approval_policies",
        );

        expect(rows).toEqual([]);
        await expect(leftToChange()).resolves.toEqual([["0"]]);
      }));

    it("leaves a waiting request waiting, and a person who may correct but not approve then asks instead of acting alone", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const approver = await staff(db, A, "admin");
        await financeMayNotApprove();
        const preparer = await staff(db, A, "finance");
        const held = await capabilities(preparer);
        expect(held).toContain("contributions.apply_corrections");
        expect(held).not.toContain("contributions.approve_corrections");
        await savedByCore(A.tenant, "no_approval_required");
        const intake = await giftIntake(db, A, { lines: [{ amount: 10_000 }] });
        await pay(db, intake);
        const stage = readStagedGift(await giftOf(db, intake.donationId));

        const revision = await db.query(
          "SELECT updated_at::text AS revision FROM public.staged_gifts WHERE id=$1",
          [stage.id],
        );

        const posted = answer(
          await asCaller(
            db,
            approver,
            "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,'Post fixture gift') AS answer",
            [
              A.tenant,
              stage.id,
              readRow(revision.rows[0]).revision,
              randomUUID(),
            ],
          ),
        );

        const gift = readText(posted.posted_gift_id);

        const asked = answer(
          await asCaller(db, preparer, ASK, [
            gift,
            { amountCents: 9000, reviewedRevision: 0 },
            randomUUID(),
          ]),
        );

        expect(asked.status).toBe("pending");
        await role(db, null);

        const requests = async () =>
          readRows(
            (
              await db.query(
                "SELECT to_jsonb(r) AS request FROM public.contribution_correction_requests r WHERE r.tenant_id=$1",
                [A.tenant],
              )
            ).rows,
          );

        const waiting = await requests();
        expect(waiting).toHaveLength(1);

        await db.query("SAVEPOINT before_migration");
        expect(
          answer(
            await asCaller(db, preparer, CORRECT, [
              gift,
              randomUUID(),
              { amountCents: 9000 },
            ]),
          ).status,
        ).toBe("applied");
        await db.query("ROLLBACK TO SAVEPOINT before_migration");

        await migrate();

        await expect(requests()).resolves.toEqual(waiting);
        expect(
          answer(
            await asCaller(db, preparer, CORRECT, [
              gift,
              randomUUID(),
              { amountCents: 9000 },
            ]),
          ).status,
        ).toBe("approval_required");
        await expect(settings(approver)).resolves.toMatchObject({
          waiting: 1,
        });
      }));

    it("waits for a policy that a person is saving and then keeps what they chose", async () => {
      const rival = new Client({ connectionString: ADMIN_URL });
      await rival.connect();

      try {
        await db.query("BEGIN");
        const { A, B } = await seedTwoTenants(db);
        const chooser = await staff(db, A, "admin");
        await savedByCore(A.tenant, "no_approval_required");
        await savedByCore(B.tenant, "no_approval_required");
        await db.query("COMMIT");
        committed.tenants.push(A.tenant, B.tenant);
        committed.users.push(chooser.user);

        await db.query("BEGIN");
        answer(
          await asCaller(db, chooser, SAVE_POLICY, [
            "no_approval_required",
            [],
          ]),
        );

        await rival.query("BEGIN");
        const pid = await pidOf(rival);
        const running = migrate(rival);
        const waited = await blockedBy(db, pid);
        await db.query("COMMIT");
        await running;

        const { rows } = await rival.query(
          `SELECT tenant_id,ownership_mode FROM public.contribution_approval_policies
            WHERE tenant_id=ANY($1::uuid[])`,
          [[A.tenant, B.tenant]],
        );

        const modes = new Map(
          readRows(rows).map((row) => [row.tenant_id, row.ownership_mode]),
        );

        await rival.query("ROLLBACK");

        expect(waited).toBe(true);
        expect(modes.get(A.tenant)).toBe("no_approval_required");
        expect(modes.get(B.tenant)).toBe("one_approver");
      } finally {
        await db.query("ROLLBACK");
        await rival.end();
      }
    });

    it("has a rollback that changes no schema object and no policy", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        await savedByCore(A.tenant, "no_approval_required");
        await migrate();
        const after = await rowOf(A.tenant);
        await db.query(migrationBody(`${MIGRATIONS}/rollback_${MODE}`));
        await expect(rowOf(A.tenant)).resolves.toEqual(after);
      }));
  },
);
