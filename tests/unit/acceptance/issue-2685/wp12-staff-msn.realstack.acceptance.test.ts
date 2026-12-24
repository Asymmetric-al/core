import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  endClean,
  enterAs,
  existingDonor,
  giftIntake,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import { commitment, linkInvoice } from "./monthly-commitment-fixture";
import {
  staffCancelArgs,
  staffCommitmentsArgs,
} from "../../../../packages/api/src/admin/recurring/service";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";

import type { Tables } from "@asym/database/types";
import type { Attempt, Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import type { Monthly } from "./monthly-commitment-fixture";

async function visibleDonor(
  db: pg.Client,
  side: Side,
  name: string,
  assignedTo: string | null = null,
) {
  const donor = await existingDonor(db, side, { name });
  await db.query(
    `UPDATE public.donors SET giving_preferences='{"defaultAnonymousToRecipient": false}'::jsonb, ministry_assignment_id=$2 WHERE id=$1`,
    [donor, assignedTo],
  );

  return donor;
}

async function donorWith(
  db: pg.Client,
  side: Side,
  name: string,
  preferences: unknown,
) {
  const donor = await existingDonor(db, side, { name });
  await role(db, null);
  await db.query(
    "UPDATE public.donors SET giving_preferences=$2::jsonb WHERE id=$1",
    [donor, JSON.stringify(preferences)],
  );

  return donor;
}

async function missionaryCaller(db: pg.Client, side: Side) {
  const p = await person(db, side, { link: true, worker: true });

  const assignment = readRowId(
    (
      await db.query(
        `INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1,$2,'missionary',true) RETURNING id`,
        [p.user, side.tenant],
      )
    ).rows[0],
  );

  return { user: p.user, assignment, tenant: side.tenant, worker: p.worker };
}

const readStaff = (
  db: pg.Client,
  who: Staff,
  args = staffCommitmentsArgs(who.tenant, {}),
) =>
  asCaller(
    db,
    who,
    "SELECT public.staff_recurring_commitments($1,$2,$3,$4) AS r",
    [args.p_tenant, args.p_donor, args.p_status, args.p_limit],
  );

async function staffIn(
  db: pg.Client,
  side: Side,
  staffRole: string,
  administrator = false,
) {
  const who = await staff(db, side, "development");
  await db.query(
    "UPDATE authz.memberships SET staff_role=$2::authz.staff_role, is_tenant_admin=$3 WHERE id=$1",
    [who.assignment, staffRole, administrator],
  );

  return who;
}

async function restrict(db: pg.Client, side: Side, donor: string) {
  await role(db, null);
  await db.query(
    `UPDATE public.parties SET security_level='restricted', security_level_source='manual', public_alias='Private giver'
     WHERE tenant_id=$1 AND id=(SELECT party_id FROM public.donors WHERE tenant_id=$1 AND id=$2)`,
    [side.tenant, donor],
  );
}

const readSupport = (
  db: pg.Client,
  who: Staff,
  donors: string[] | null = null,
) => {
  const args = supportArgs(who.tenant, donors);

  return asCaller(
    db,
    who,
    "SELECT public.missionary_recurring_support($1,$2,$3) AS r",
    [args.p_tenant, args.p_donor_ids, args.p_limit],
  );
};

const cancelAsStaff = (
  db: pg.Client,
  who: Staff,
  group: string,
  reason: string,
  revision: number,
  key: string,
) => {
  const args = staffCancelArgs(who.tenant, group, { reason, revision, key });

  return asCaller(
    db,
    who,
    "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
    [args.p_tenant, args.p_group, args.p_reason, args.p_rev, args.p_key],
  );
};

function answerOf(a: Attempt) {
  expect(a, `${a.code} ${a.message}`).toMatchObject({ ok: true });

  return a.rows[0]?.r;
}

function rowsOf(a: Attempt) {
  return z.array(z.record(z.string(), z.unknown())).parse(answerOf(a));
}

async function giftsOf(db: pg.Client, who: Staff, donorId: string) {
  return rowsOf(
    await readStaff(db, who, staffCommitmentsArgs(who.tenant, { donorId })),
  );
}

function stopOf(a: Attempt) {
  return z
    .object({
      outcome: z.enum(["stop_requested", "already_stopping"]),
      group_id: z.uuid(),
      status: z.literal("stop_pending"),
      revision: z.int().nonnegative(),
      op_id: z.uuid(),
    })
    .parse(answerOf(a));
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migration database",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("monthly giving for staff and missionaries", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  it("reports whether a pending commitment has a subscription without sharing provider IDs", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");

      const waiting = await commitment(db, A, {
        status: "pending",
        invoice: null,
      });

      const linked = await commitment(db, A, {
        status: "pending",
        invoice: null,
      });

      await db.query(
        "UPDATE public.recurring_execution_legs SET sub_id=NULL WHERE tenant_id=$1 AND id=$2",
        [A.tenant, waiting.leg],
      );

      const rows = rowsOf(await readStaff(db, finance));

      expect(rows.find((r) => r.group_id === waiting.group)).toMatchObject({
        has_subscription: false,
      });
      expect(rows.find((r) => r.group_id === linked.group)).toMatchObject({
        has_subscription: true,
      });
      expect(JSON.stringify(rows)).not.toContain(linked.sub);
    }));

  it("continues past fifty gifts with tied creation times, without crossing organizations", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const elsewhere = await commitment(db, B);
      const older = await commitment(db, A, { needsProof: true });
      await db.query(
        "UPDATE public.recurring_groups SET created_at = now() - interval '1 year' WHERE tenant_id=$1 AND id=$2",
        [A.tenant, older.group],
      );
      const groups = [];

      for (let i = 0; i < 51; i++) {
        groups.push((await commitment(db, A, { invoice: null })).group);
      }

      groups.sort();
      const first = rowsOf(await readStaff(db, finance));
      expect(first.map((row) => row.group_id)).toEqual(groups.slice(0, 50));

      const next = rowsOf(
        await readStaff(
          db,
          finance,
          staffCommitmentsArgs(A.tenant, {
            after: groups[49],
          }),
        ),
      );

      expect(next.map((row) => row.group_id)).toEqual([
        groups[50],
        older.group,
      ]);
      expect(next[1]).toMatchObject({ needs_proof: true, status: "active" });
      await expect(
        readStaff(
          db,
          finance,
          staffCommitmentsArgs(A.tenant, {
            after: elsewhere.group,
          }),
        ),
      ).resolves.toMatchObject({ ok: false, code: "P0002" });
    }));

  it("names verified donors to staff without finance rights only when visible and keeps a restricted worker's alias", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const reader = await staff(db, A, "development");
      const named = await visibleDonor(db, A, "Named giver");
      const quiet = await existingDonor(db, A, { name: "Quiet giver" });
      const restricted = await visibleDonor(db, A, "Restricted giver");
      await db.query(
        `UPDATE public.parties SET security_level='restricted', security_level_source='manual', public_alias='Private giver'
         WHERE tenant_id=$1 AND id=(SELECT party_id FROM public.donors WHERE tenant_id=$1 AND id=$2)`,
        [A.tenant, restricted],
      );
      const field = await worker(db, A, "restricted");

      const identified = await commitment(db, A, {
        donor: named,
        worker: field,
      });

      await commitment(db, A, { donor: named, anonymous: true });
      await commitment(db, A, { donor: named, needsProof: true });
      const undecided = await commitment(db, A, { donor: quiet });
      await commitment(db, A, { donor: restricted });
      const rows = rowsOf(await readStaff(db, reader));
      expect(rows).toHaveLength(5);
      expect(
        rows.find((row) => row.group_id === identified.group),
      ).toMatchObject({
        donor_label: "Named giver",
        donor_id: named,
        lines: [expect.objectContaining({ label: "Field partner" })],
      });
      expect(
        rows.find((row) => row.group_id === undecided.group),
      ).toMatchObject({ donor_label: "Quiet giver", donor_id: quiet });

      for (const row of rows.filter(
        (item) =>
          item.group_id !== identified.group &&
          item.group_id !== undecided.group,
      )) {
        expect(row).toMatchObject({ donor_id: null, donor_label: null });
      }

      const filtered = rowsOf(
        await readStaff(
          db,
          reader,
          staffCommitmentsArgs(A.tenant, { donorId: named }),
        ),
      );

      expect(filtered.map((row) => row.group_id)).toEqual([identified.group]);
      await expect(giftsOf(db, reader, quiet)).resolves.toMatchObject([
        { group_id: undecided.group, donor_label: "Quiet giver" },
      ]);

      for (const staffRole of ["mobilizer", "hr", "member_care"]) {
        expect(
          rowsOf(await readStaff(db, await staffIn(db, A, staffRole))),
          staffRole,
        ).toEqual(rows);
      }
    }));

  it.each([
    ["finance", false],
    ["development", true],
  ] as const)(
    "names the donor of every confirmed monthly gift to %s staff, administrator %s",
    (staffRole, administrator) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const reader = await staffIn(db, A, staffRole, administrator);
        const named = await visibleDonor(db, A, "Named giver");
        const undecided = await existingDonor(db, A, { name: "Quiet giver" });
        const restricted = await visibleDonor(db, A, "Restricted giver");
        const matched = await visibleDonor(db, A, "Matched giver");
        await restrict(db, A, restricted);

        const open = await commitment(db, A, { donor: named });

        const anonymous = await commitment(db, A, {
          donor: named,
          anonymous: true,
        });

        const quiet = await commitment(db, A, { donor: undecided });
        const hidden = await commitment(db, A, { donor: restricted });

        const unproven = await commitment(db, A, {
          donor: matched,
          needsProof: true,
        });

        const donors = new Map(
          rowsOf(await readStaff(db, reader)).map((row) => [
            row.group_id,
            [row.donor_id, row.donor_label],
          ]),
        );

        expect(donors).toEqual(
          new Map([
            [open.group, [named, "Named giver"]],
            [anonymous.group, [named, "Named giver"]],
            [quiet.group, [undecided, "Quiet giver"]],
            [hidden.group, [null, null]],
            [unproven.group, [null, null]],
          ]),
        );

        expect(
          (await giftsOf(db, reader, named)).map((row) => row.group_id),
        ).toEqual([open.group, anonymous.group].sort());
        await expect(giftsOf(db, reader, undecided)).resolves.toMatchObject([
          { group_id: quiet.group, donor_label: "Quiet giver" },
        ]);
        await expect(giftsOf(db, reader, restricted)).resolves.toEqual([]);
        await expect(giftsOf(db, reader, matched)).resolves.toEqual([]);
      }),
  );

  it.each(["development", "mobilizer", "hr", "member_care"])(
    "names a donor to %s staff unless one of the two settings is exactly true",
    (staffRole) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const reader = await staffIn(db, A, staffRole);

        const cases: [string, unknown, boolean][] = [
          ["No settings", {}, true],
          [
            "Both off",
            {
              defaultAnonymousToPublic: false,
              defaultAnonymousToRecipient: false,
            },
            true,
          ],
          ["Unrelated setting", { receiptFormat: true }, true],
          [
            "Text instead of a switch",
            {
              defaultAnonymousToPublic: "true",
              defaultAnonymousToRecipient: "true",
            },
            true,
          ],
          [
            "Number and null",
            { defaultAnonymousToPublic: 1, defaultAnonymousToRecipient: null },
            true,
          ],
          [
            "Nested switch",
            {
              defaultAnonymousToPublic: { value: true },
              defaultAnonymousToRecipient: [true],
            },
            true,
          ],
          ["List of settings", ["defaultAnonymousToPublic", true], true],
          [
            "Hidden from the public",
            {
              defaultAnonymousToPublic: true,
              defaultAnonymousToRecipient: false,
            },
            false,
          ],
          [
            "Hidden from missionaries",
            {
              defaultAnonymousToPublic: false,
              defaultAnonymousToRecipient: true,
            },
            false,
          ],
          [
            "Hidden beside a malformed setting",
            {
              defaultAnonymousToPublic: "no",
              defaultAnonymousToRecipient: true,
            },
            false,
          ],
        ];

        const expected = new Map<unknown, unknown>();

        for (const [name, preferences, shown] of cases) {
          const donor = await donorWith(db, A, name, preferences);
          const gift = await commitment(db, A, { donor });
          expected.set(gift.group, shown ? [donor, name] : [null, null]);

          expect(
            (await giftsOf(db, reader, donor)).map((row) => row.group_id),
            name,
          ).toEqual(shown ? [gift.group] : []);
        }

        expect(
          new Map(
            rowsOf(await readStaff(db, reader)).map((row) => [
              row.group_id,
              [row.donor_id, row.donor_label],
            ]),
          ),
        ).toEqual(expected);
      }),
  );

  it.each(["development", "mobilizer", "hr", "member_care"])(
    "answers %s staff the same for a donor without a monthly gift and for one whose gift hides its donor",
    (staffRole) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const reader = await staffIn(db, A, staffRole);
        const none = await visibleDonor(db, A, "Not a monthly giver");
        const anonymous = await visibleDonor(db, A, "Anonymous giver");

        const hiddenFromPublic = await donorWith(db, A, "Public setting", {
          defaultAnonymousToPublic: true,
          defaultAnonymousToRecipient: false,
        });

        const hiddenFromRecipient = await donorWith(db, A, "Other setting", {
          defaultAnonymousToRecipient: true,
        });

        const restricted = await visibleDonor(db, A, "Restricted giver");
        const matched = await visibleDonor(db, A, "Matched giver");
        await restrict(db, A, restricted);
        await commitment(db, A, { donor: anonymous, anonymous: true });
        await commitment(db, A, { donor: hiddenFromPublic });
        await commitment(db, A, { donor: hiddenFromRecipient });
        await commitment(db, A, { donor: restricted });
        await commitment(db, A, { donor: matched, needsProof: true });

        const answer = (donorId: string) =>
          readStaff(db, reader, staffCommitmentsArgs(A.tenant, { donorId }));

        const nothing = await answer(none);
        expect(rowsOf(nothing)).toEqual([]);

        for (const [name, donor] of Object.entries({
          anonymous,
          hiddenFromPublic,
          hiddenFromRecipient,
          restricted,
          matched,
        })) {
          await expect(answer(donor), name).resolves.toEqual(nothing);
        }

        expect(
          rowsOf(await readStaff(db, reader)).map((row) => [
            row.donor_id,
            row.donor_label,
          ]),
        ).toEqual(Array.from({ length: 5 }, () => [null, null]));
      }),
  );

  it("uses billing order for latest status and still flags an earlier unpaid invoice", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const gift = await commitment(db, A);
      await db.query(
        `UPDATE public.recurring_invoices SET period_start='2027-02-01', period_end='2027-03-01',
           created_at='2027-02-02' WHERE tenant_id=$1 AND id=$2`,
        [A.tenant, gift.invoiceRow],
      );
      await db.query(
        `INSERT INTO public.recurring_invoices
           (tenant_id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status,period_start,period_end,created_at)
         VALUES ($1,$2,$3,$4,false,'in_lateJanuary',2500,0,'usd','payment_failed','2027-01-01','2027-02-01','2027-02-03')`,
        [A.tenant, gift.group, gift.leg, A.account],
      );
      expect(rowsOf(await readStaff(db, finance))).toMatchObject([
        { invoice_status: "paid", has_failed_invoice: true },
      ]);
    }));

  it("replays the same allocation in either order but returns the recorded split for a conflicting adoption", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const admin = await staff(db, A, "admin");
      const second = await staff(db, A, "admin");
      const donor = await visibleDonor(db, A, "Confirmed giver");

      const gift = await commitment(db, A, {
        donor,
        invoice: "reconciliation_needed",
      });

      const extra = randomUUID();
      const field = await worker(db, A, "standard");
      await db.query(
        `INSERT INTO public.recurring_lines (tenant_id,id,group_id,legal_entity_id,line_num,missionary_id,is_fee_cover,status)
         VALUES ($1,$2,$3,$4,2,$5,false,'active')`,
        [A.tenant, extra, gift.group, A.entity, field],
      );
      const pi = `pi_${randomUUID().replaceAll("-", "")}`;
      const event = await storeEvent(db, A, { pi, amount: 3000 });
      await role(db, null);
      await db.query(
        "UPDATE public.recurring_invoices SET paid_cents=3000, pi_id=$1 WHERE tenant_id=$2 AND id=$3",
        [pi, A.tenant, gift.invoiceRow],
      );
      const caseId = randomUUID();
      await db.query(
        `INSERT INTO public.recurring_invoice_cases (tenant_id,id,inv_row_id,event_id,kind,expected_cents,paid_cents,currency)
         VALUES ($1,$2,$3,$4,'amount_mismatch',2500,3000,'usd')`,
        [A.tenant, caseId, gift.invoiceRow, event.id],
      );

      const lines = [
        { line_id: gift.line, amount_cents: 1800 },
        { line_id: extra, amount_cents: 1200 },
      ];

      const adopt = async (who: Staff, split: typeof lines) => {
        const answer = await asCaller(
          db,
          who,
          "SELECT public.adopt_recurring_invoice_case($1,$2,$3,$4) AS r",
          [
            A.tenant,
            caseId,
            JSON.stringify(split),
            "Allocation confirmed by phone",
          ],
        );

        expect(answer).toMatchObject({ ok: true });

        return z
          .looseObject({ donation_id: z.uuid(), staged_gift_id: z.uuid() })
          .parse(answer.rows[0]?.r);
      };

      const first = await adopt(admin, lines);
      expect(first).toMatchObject({ outcome: "adopted" });

      const ids = {
        donation_id: first.donation_id,
        staged_gift_id: first.staged_gift_id,
      };

      await expect(
        adopt(second, [{ line_id: extra, amount_cents: 3000 }]),
      ).resolves.toMatchObject({
        ...ids,
        outcome: "allocation_conflict",
        recorded_lines: lines,
      });
      await expect(adopt(admin, [...lines].reverse())).resolves.toMatchObject({
        ...ids,
        outcome: "already_adopted",
      });
      await expect(
        adopt(second, [
          { line_id: extra, amount_cents: 1800 },
          { line_id: gift.line, amount_cents: 1200 },
        ]),
      ).resolves.toMatchObject({
        ...ids,
        outcome: "allocation_conflict",
        recorded_lines: lines,
      });
      await role(db, null);
      expect(
        (
          await db.query(
            "SELECT id FROM public.donations WHERE tenant_id=$1 AND stripe_payment_intent_id=$2",
            [A.tenant, pi],
          )
        ).rows,
      ).toEqual([{ id: first.donation_id }]);
      expect(
        (
          await db.query(
            "SELECT res_user_id FROM public.recurring_invoice_cases WHERE tenant_id=$1 AND id=$2",
            [A.tenant, caseId],
          )
        ).rows,
      ).toEqual([{ res_user_id: admin.user }]);
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS n FROM public.audit_logs WHERE tenant_id=$1 AND action='recurring_invoice_case_adopted' AND resource_id=$2",
            [A.tenant, caseId],
          )
        ).rows,
      ).toEqual([{ n: 1 }]);
    }));

  it(
    "shows staff every commitment of their organization, email-matched ones and failed invoices included",
    () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const donor = await visibleDonor(db, A, "Monthly donor");
        const field = await worker(db, A, "standard");

        const failed = await commitment(db, A, {
          donor,
          worker: field,
          status: "past_due",
          invoice: "payment_failed",
        });

        const matched = await commitment(db, A, { donor, needsProof: true });
        await commitment(db, B, {});
        const event = await storeEvent(db, A, {});
        await role(db, null);
        await db.query(
          `INSERT INTO public.recurring_invoice_cases (tenant_id,inv_row_id,event_id,kind,expected_cents,paid_cents,currency)
           VALUES ($1,$2,$3,'amount_mismatch',2500,2000,'usd')`,
          [A.tenant, failed.invoiceRow, event.id],
        );
        const finance = await staff(db, A, "finance");

        const rows = rowsOf(await readStaff(db, finance));

        expect(rows.map((r) => z.string().parse(r.group_id)).sort()).toEqual(
          [failed.group, matched.group].sort(),
        );
        expect(rows.find((r) => r.group_id === failed.group)).toMatchObject({
          status: "past_due",
          revision: 3,
          ctrl_state: "managed",
          amount_cents: 2500,
          currency: "usd",
          lines: [
            {
              line_id: failed.line,
              label: "Rest1 worker",
              amount_cents: 2500,
              is_fee_cover: false,
            },
          ],
          giving_tz: "America/Chicago",
          anchor_date: "2027-01-31",
          invoice_status: "payment_failed",
          donor_id: donor,
          needs_proof: false,
          cases: [
            {
              kind: "amount_mismatch",
              expected_cents: 2500,
              paid_cents: 2000,
              currency: "usd",
            },
          ],
        });
        expect(rows.find((r) => r.group_id === matched.group)).toMatchObject({
          needs_proof: true,
          cases: [],
        });

        const pastDue = rowsOf(
          await readStaff(
            db,
            finance,
            staffCommitmentsArgs(A.tenant, { status: "past_due" }),
          ),
        );

        expect(pastDue.map((r) => r.group_id)).toEqual([failed.group]);

        const other = await staff(db, B, "finance");

        expect(
          rowsOf(await readStaff(db, other)).map((r) => r.group_id),
        ).not.toContain(failed.group);

        const worker_ = await missionaryCaller(db, A);

        await expect(readStaff(db, worker_)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      }),
    60_000,
  );

  it(
    "shows a missionary the monthly support given to them and hides donors who are anonymous or restricted",
    () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const me = await missionaryCaller(db, A);
        const someoneElse = await worker(db, A, "standard");
        const named = await visibleDonor(db, A, "Named partner", me.worker);

        const quiet = await existingDonor(db, A, { name: "Quiet partner" });

        const restricted = await visibleDonor(
          db,
          A,
          "Restricted partner",
          me.worker,
        );

        await role(db, null);
        await db.query(
          "UPDATE public.parties SET security_level='restricted',security_level_source='manual',public_alias='Protected Supporter' WHERE tenant_id=$1 AND id=(SELECT party_id FROM public.donors WHERE tenant_id=$1 AND id=$2)",
          [A.tenant, restricted],
        );
        await commitment(db, A, {
          donor: restricted,
          worker: me.worker,
          amount: 3600,
        });

        const failing = await commitment(db, A, {
          donor: named,
          worker: me.worker,
          status: "past_due",
          invoice: "payment_failed",
          amount: 4000,
        });

        const anon = await commitment(db, A, {
          donor: named,
          worker: me.worker,
          anonymous: true,
        });

        const byDefault = await commitment(db, A, {
          donor: quiet,
          worker: me.worker,
        });

        await commitment(db, A, {
          donor: named,
          worker: me.worker,
          needsProof: true,
        });
        await commitment(db, A, { donor: named, worker: someoneElse });
        await commitment(db, A, { donor: named });

        const rows = rowsOf(await readSupport(db, me));

        expect(rows).toHaveLength(4);
        expect(rows).toContainEqual(
          expect.objectContaining({ donor_id: null, amount_cents: 3600 }),
        );
        const nextDate: unknown = expect.any(String);
        expect(rows).toEqual(
          expect.arrayContaining([
            {
              donor_id: named,
              amount_cents: 4000,
              currency: "usd",
              status: "past_due",
              next_date: nextDate,
              pause: null,
              skipped_next: null,
              skipped_dates: [],
              invoice_status: "payment_failed",
              uncollected: false,
            },
            expect.objectContaining({ donor_id: null, status: "active" }),
          ]),
        );
        expect(rows.filter((r) => r.donor_id === null)).toHaveLength(3);
        expect(failing.group && anon.group && byDefault.group).toBeTruthy();

        const one = rowsOf(await readSupport(db, me, [named]));

        expect(one).toEqual([
          expect.objectContaining({ donor_id: named, amount_cents: 4000 }),
        ]);
        expect(rowsOf(await readSupport(db, me, [quiet]))).toEqual([]);
        expect(rowsOf(await readSupport(db, me, [restricted]))).toEqual([]);

        const finance = await staff(db, A, "finance");

        await expect(readSupport(db, finance)).resolves.toMatchObject({
          ok: false,
          code: "42501",
        });
      }),
    60_000,
  );

  it(
    "ends the commitment on every signed-in surface when the provider cancels it",
    () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const me = await missionaryCaller(db, A);
        const donor = await visibleDonor(db, A, "Lapsed partner", me.worker);

        const c = await commitment(db, A, {
          donor,
          worker: me.worker,
          status: "cancelled",
          invoice: "payment_failed",
        });

        await db.query(
          `UPDATE public.recurring_groups SET ended_at=now(), ended_reason='provider_unpaid', cancel_kind='provider' WHERE id=$1`,
          [c.group],
        );
        const finance = await staff(db, A, "finance");

        expect(rowsOf(await readStaff(db, finance))).toEqual([
          expect.objectContaining({
            group_id: c.group,
            status: "cancelled",
            next_date: null,
          }),
        ]);
        expect(rowsOf(await readSupport(db, me))).toEqual([
          expect.objectContaining({
            donor_id: donor,
            status: "cancelled",
            next_date: null,
          }),
        ]);
      }),
    60_000,
  );

  it(
    "lets staff with corrections stop an email-matched commitment once, with a reason, and queues one provider stop",
    () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const donor = await existingDonor(db, A, { name: "Matched donor" });
        const c = await commitment(db, A, { donor, needsProof: true });
        const finance = await staff(db, A, "finance");
        const key = randomUUID();

        const first = await cancelAsStaff(
          db,
          finance,
          c.group,
          "Donor phoned the office",
          3,
          key,
        );

        const answer = stopOf(first);

        expect(answer).toMatchObject({
          outcome: "stop_requested",
          group_id: c.group,
          status: "stop_pending",
          revision: 4,
        });

        const again = await cancelAsStaff(
          db,
          finance,
          c.group,
          "Donor phoned the office",
          3,
          key,
        );

        expect(stopOf(again)).toMatchObject({
          group_id: c.group,
          status: "stop_pending",
          revision: 4,
          op_id: answer.op_id,
        });

        await role(db, null);

        const ops = await db.query(
          `SELECT request_kind, idem_key, status, req_params, cohort_id FROM public.recurring_provider_ops WHERE group_id=$1`,
          [c.group],
        );

        expect(ops.rows).toEqual([
          {
            request_kind: "cancel_subscription",
            idem_key: `rec:${c.group}:cancel`,
            status: "queued",
            req_params: {
              subscription: c.sub,
              invoice_now: false,
              prorate: false,
            },
            cohort_id: c.cohort,
          },
        ]);

        const stored = await db.query(
          `SELECT commitment_status AS status, cancel_kind, cancel_reason, cancel_user_id, cancel_at IS NOT NULL AS stamped FROM public.recurring_groups WHERE id=$1`,
          [c.group],
        );

        expect(stored.rows[0]).toEqual({
          status: "stop_pending",
          cancel_kind: "staff",
          cancel_reason: "Donor phoned the office",
          cancel_user_id: finance.user,
          stamped: true,
        });

        const stale = await commitment(db, A, { donor });

        await expect(
          cancelAsStaff(
            db,
            finance,
            stale.group,
            "Donor asked",
            2,
            randomUUID(),
          ),
        ).resolves.toMatchObject({ ok: false, code: "40001" });
        await expect(
          cancelAsStaff(db, finance, stale.group, "no", 3, randomUUID()),
        ).resolves.toMatchObject({ ok: false, code: "22023" });

        const quarantined = await commitment(db, A, {
          donor,
          ctrl: "quarantined",
        });

        await expect(
          cancelAsStaff(
            db,
            finance,
            quarantined.group,
            "Donor asked",
            3,
            randomUUID(),
          ),
          "a quarantined cohort has no record-only stop path and stays refused",
        ).resolves.toMatchObject({ ok: false, code: "55000" });

        const ended = await commitment(db, A, { donor, status: "cancelled" });

        expect(
          answerOf(
            await cancelAsStaff(
              db,
              finance,
              ended.group,
              "Donor asked",
              3,
              randomUUID(),
            ),
          ),
        ).toMatchObject({
          outcome: "already_ended",
          status: "cancelled",
          op_id: null,
        });

        const careOnly = await staff(db, A, "development");

        await expect(
          cancelAsStaff(
            db,
            careOnly,
            stale.group,
            "Donor asked",
            3,
            randomUUID(),
          ),
        ).resolves.toMatchObject({ ok: false, code: "42501" });

        const other = await staff(db, B, "finance");

        const elsewhere = staffCancelArgs(B.tenant, stale.group, {
          reason: "Donor asked",
          revision: 3,
          key: randomUUID(),
        });

        await expect(
          asCaller(
            db,
            other,
            "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
            [
              elsewhere.p_tenant,
              elsewhere.p_group,
              elsewhere.p_reason,
              elsewhere.p_rev,
              elsewhere.p_key,
            ],
          ),
        ).resolves.toMatchObject({ ok: false, code: "P0002" });

        await role(db, null);
        expect(
          (
            await db.query(
              "SELECT commitment_status AS status FROM public.recurring_groups WHERE id=$1",
              [stale.group],
            )
          ).rows[0],
        ).toEqual({ status: "active" });
      }),
    60_000,
  );

  it(
    "records a staff stop on a guest's gift after its payment account disconnects, parked for the lost account and never sent",
    () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const c = await commitment(db, A, { donor: null });
        const key = randomUUID();

        await role(db, null);
        await db.query(
          "UPDATE public.payment_account_bindings SET status='disconnected',disconnected_at=now() WHERE tenant_id=$1 AND id=$2",
          [A.tenant, A.binding],
        );

        const recorded = z
          .object({
            outcome: z.literal("stop_recorded"),
            group_id: z.uuid(),
            status: z.literal("stop_pending"),
            revision: z.int().nonnegative(),
            op_id: z.uuid(),
          })
          .parse(
            answerOf(
              await cancelAsStaff(
                db,
                finance,
                c.group,
                "Guest phoned the office",
                3,
                key,
              ),
            ),
          );

        expect(recorded).toMatchObject({ group_id: c.group, revision: 4 });

        for (const [revision, retryKey] of [
          [3, key],
          [4, randomUUID()],
        ] as const) {
          expect(
            answerOf(
              await cancelAsStaff(
                db,
                finance,
                c.group,
                "Guest phoned again",
                revision,
                retryKey,
              ),
            ),
            "a repeat returns the same recorded stop without queuing a send",
          ).toEqual({
            outcome: "stop_recorded",
            group_id: c.group,
            status: "stop_pending",
            revision: 4,
            op_id: recorded.op_id,
          });
        }

        await role(db, null);

        expect(
          (
            await db.query(
              `SELECT id, request_kind, idem_key, status, park_reason, parked_at IS NOT NULL AS parked, attempts, sent_at, req_params
                 FROM public.recurring_provider_ops WHERE group_id=$1`,
              [c.group],
            )
          ).rows,
          "the stop is kept for the lost account and is never made sendable",
        ).toEqual([
          {
            id: recorded.op_id,
            request_kind: "cancel_subscription",
            idem_key: `rec:${c.group}:cancel`,
            status: "parked",
            park_reason: "binding_disconnected",
            parked: true,
            attempts: 0,
            sent_at: null,
            req_params: {
              subscription: c.sub,
              invoice_now: false,
              prorate: false,
            },
          },
        ]);

        expect(
          (
            await db.query(
              `SELECT g.commitment_status AS status, g.cancel_kind, g.cancel_reason, g.cancel_user_id, g.ended_at, c.ctrl_state
                 FROM public.recurring_groups g JOIN public.recurring_cohorts c ON c.group_id=g.id WHERE g.id=$1`,
              [c.group],
            )
          ).rows,
          "the gift reads as stop pending, never as ended, and Core still does not control it",
        ).toEqual([
          {
            status: "stop_pending",
            cancel_kind: "staff",
            cancel_reason: "Guest phoned the office",
            cancel_user_id: finance.user,
            ended_at: null,
            ctrl_state: "control_lost",
          },
        ]);

        expect(
          rowsOf(await readStaff(db, finance)),
          "staff see the stop as recorded and not as a failed send",
        ).toEqual([
          expect.objectContaining({
            group_id: c.group,
            status: "stop_pending",
            ctrl_state: "control_lost",
            stop_failed: false,
          }),
        ]);
      }),
    60_000,
  );

  it(
    "sends a dead cancellation again when staff stop the gift again, and refuses when nothing can send it",
    () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = await existingDonor(db, A, { name: "Stopping partner" });
        const c = await commitment(db, A, { donor });

        const first = stopOf(
          await cancelAsStaff(
            db,
            finance,
            c.group,
            "Donor phoned the office",
            3,
            randomUUID(),
          ),
        );

        const stopAgain = () =>
          cancelAsStaff(
            db,
            finance,
            c.group,
            "Donor phoned again",
            4,
            randomUUID(),
          );

        const opState = async () => {
          await role(db, null);

          return (
            await db.query<
              Pick<
                Tables<"recurring_provider_ops">,
                "status" | "attempts" | "park_reason"
              > & { send_deadline: Date | null }
            >(
              "SELECT status, attempts, send_deadline, park_reason FROM public.recurring_provider_ops WHERE id=$1",
              [first.op_id],
            )
          ).rows[0];
        };

        for (const dead of [
          "status='dead_letter',park_reason='dead_letter',attempts=8",
          "status='refused',park_reason=NULL,attempts=1",
          "status='parked',park_reason='outcome_unknown',unknown_out=true,attempts=8",
        ]) {
          await role(db, null);
          await db.query(
            `UPDATE public.recurring_provider_ops SET ${dead},parked_at=now(),sent_at=now()-interval '1 day',send_deadline=now()-interval '1 hour',next_at=now()+interval '1 day' WHERE id=$1`,
            [first.op_id],
          );
          expect(stopOf(await stopAgain())).toMatchObject({
            outcome: "already_stopping",
            status: "stop_pending",
            op_id: first.op_id,
          });
          await expect(opState()).resolves.toEqual({
            status: "queued",
            attempts: 0,
            send_deadline: null,
            park_reason: null,
          });
        }

        await db.query(
          "UPDATE public.recurring_provider_ops SET status='dead_letter',park_reason='dead_letter' WHERE id=$1",
          [first.op_id],
        );
        await db.query(
          "UPDATE public.recurring_cohorts SET ctrl_state='control_lost' WHERE id=$1",
          [c.cohort],
        );
        await expect(stopAgain()).resolves.toMatchObject({
          ok: false,
          code: "55000",
        });

        const orphan = await commitment(db, A, {
          donor,
          status: "stop_pending",
        });

        await expect(
          cancelAsStaff(
            db,
            finance,
            orphan.group,
            "Donor asked",
            3,
            randomUUID(),
          ),
        ).resolves.toMatchObject({ ok: false, code: "55000" });
      }),
    60_000,
  );
});

async function monthlyGift(
  db: pg.Client,
  side: Side,
  c: Monthly,
  g: { donor?: string | null; paidAt?: string } = {},
) {
  const pi = `pi_${randomUUID().replaceAll("-", "")}`;
  await enterAs(db, "tenant_guard", side.tenant);

  const written = z
    .object({ donation_id: z.uuid(), staged_gift_id: z.uuid() })
    .parse(
      (
        await db.query<{ r: unknown }>(
          "SELECT private.recurring_gift($1,$2,$3::jsonb,2500,'usd',$4,$5,$6,'[]'::jsonb) AS r",
          [
            side.tenant,
            c.group,
            JSON.stringify([{ fund_id: side.fund, amount: 2500 }]),
            pi,
            g.donor ?? null,
            `evt_${randomUUID().replaceAll("-", "")}`,
          ],
        )
      ).rows[0]?.r,
    );

  await role(db, null);
  await db.query("UPDATE public.staged_gifts SET paid_at=$2 WHERE id=$1", [
    written.staged_gift_id,
    g.paidAt ?? "2026-12-05T17:00:00Z",
  ]);

  return {
    donation: written.donation_id,
    staged: written.staged_gift_id,
    pi,
  };
}

type MonthlyGift = Awaited<ReturnType<typeof monthlyGift>>;

async function collect(
  db: pg.Client,
  side: Side,
  c: Monthly,
  g: Parameters<typeof monthlyGift>[3] = {},
) {
  const gift = await monthlyGift(db, side, c, g);
  await linkInvoice(db, side, c, gift);

  return gift;
}

async function addLine(
  db: pg.Client,
  side: Side,
  c: Monthly,
  l: {
    num: number;
    cents: number;
    worker?: string;
    fee?: boolean;
    ended?: boolean;
  },
) {
  await role(db, null);
  const line = randomUUID();
  const target = [l.worker ? null : side.fund, l.worker ?? null];
  await db.query(
    `INSERT INTO public.recurring_lines (tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      side.tenant,
      line,
      c.group,
      side.entity,
      l.num,
      ...target,
      l.fee ?? false,
      l.ended ? "ended" : "active",
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_line_terms (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
     VALUES ($1,$2,$3,2,2,$4,$5,$6,$7,'2027-01-31','intake')`,
    [side.tenant, c.group, line, ...target, l.fee ?? false, l.cents],
  );
}

async function approveAndPost(
  db: pg.Client,
  finance: Staff,
  gift: { staged: string },
) {
  const stage = await db.query<{ at: string }>(
    "SELECT updated_at::text AS at FROM public.staged_gifts WHERE id=$1",
    [gift.staged],
  );

  const posted = z
    .looseObject({ posted_gift_id: z.uuid() })
    .parse(
      answerOf(
        await asCaller(
          db,
          finance,
          "SELECT public.approve_and_post_staged_gift($1,$2,$3,$4,$5) AS r",
          [
            finance.tenant,
            gift.staged,
            stage.rows[0]?.at,
            randomUUID(),
            "Monthly gift checked",
          ],
        ),
      ),
    );

  return posted.posted_gift_id;
}

async function correctAnonymity(
  db: pg.Client,
  finance: Staff,
  gift: MonthlyGift,
  anonymous: boolean,
) {
  await role(db, null);
  await db.query(
    `INSERT INTO public.contribution_approval_policies (tenant_id, ownership_mode)
     VALUES ($1, 'no_approval_required') ON CONFLICT (tenant_id) DO NOTHING`,
    [finance.tenant],
  );

  const postedId = await approveAndPost(db, finance, gift);

  const state = await db.query<{ revision: number }>(
    "SELECT revision FROM private.posted_gift_revision_state WHERE posted_gift_id=$1",
    [postedId],
  );

  expect(
    answerOf(
      await asCaller(
        db,
        finance,
        `SELECT public.correct_posted_gift(p_gift_id => $1, p_revision => $2, p_command => $3,
           p_action => 'anonymity_correction', p_proposal => $4::jsonb, p_reason => $5, p_confirmed => true) AS r`,
        [
          postedId,
          state.rows[0]?.revision,
          randomUUID(),
          JSON.stringify({ anonymous }),
          "The giver changed their choice",
        ],
      ),
    ),
  ).toMatchObject({ status: "applied" });
}

const askCommitment = (db: pg.Client, who: Staff, donation: string | null) =>
  asCaller(db, who, "SELECT public.staff_gift_commitment($1) AS r", [donation]);

const commitmentOf = async (db: pg.Client, who: Staff, donation: string) =>
  answerOf(await askCommitment(db, who, donation));

const CALENDAR_DATE: unknown = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/);

const WITHHELD = { linked: true, commitment: null };

const NOT_LINKED = { linked: false, commitment: null };

const FULL_READERS = [
  ["finance", false],
  ["development", true],
] as const;

const OTHER_STAFF = ["development", "mobilizer", "hr", "member_care"] as const;

describe.skipIf(!ADMIN_URL)("the monthly commitment behind a gift", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });

  beforeAll(async () => {
    await db.connect();
  });

  afterAll(() => endClean(db));

  it.each([
    ...FULL_READERS,
    ...OTHER_STAFF.map((staffRole) => [staffRole, false] as const),
  ])(
    "answers %s staff, administrator %s, with the figures the monthly gift list shows",
    (staffRole, administrator) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const reader = await staffIn(db, A, staffRole, administrator);
        const donor = await existingDonor(db, A, { name: "Named giver" });
        const c = await commitment(db, A, { donor, invoice: null });
        const field = await worker(db, A, "standard");
        await addLine(db, A, c, { num: 2, cents: 1500, worker: field });
        await addLine(db, A, c, { num: 3, cents: 120, fee: true });
        await addLine(db, A, c, { num: 4, cents: 900, ended: true });
        const gift = await collect(db, A, c, { donor });

        const older = await collect(db, A, c, {
          donor,
          paidAt: "2026-11-05T17:00:00Z",
        });

        const listed = rowsOf(await readStaff(db, reader))[0];

        const answer = {
          linked: true,
          commitment: {
            group_id: c.group,
            status: "active",
            cadence: "monthly",
            amount_cents: 4120,
            currency: "usd",
            labels: ["R1a fund", "Rest1 worker"],
            next_date: CALENDAR_DATE,
            gift_count: 2,
            last_gift_date: "2026-12-05",
          },
        };

        const read = await commitmentOf(db, reader, gift.donation);
        expect(read).toEqual(answer);
        await expect(commitmentOf(db, reader, older.donation)).resolves.toEqual(
          read,
        );
        expect(read).toMatchObject({
          commitment: {
            group_id: listed?.group_id,
            status: listed?.status,
            amount_cents: listed?.amount_cents,
            currency: listed?.currency,
            next_date: listed?.next_date,
            labels: z
              .array(z.object({ label: z.string(), is_fee_cover: z.boolean() }))
              .parse(listed?.lines)
              .filter((line) => !line.is_fee_cover)
              .map((line) => line.label),
          },
        });
      }),
    60_000,
  );

  it("gives no latest gift date from a gift whose date is not set yet, and still counts that gift", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donor = await existingDonor(db, A, { name: "Waiting giver" });

      const setZone = (zone: string | null) =>
        db.query(
          "UPDATE public.legal_entities SET tax_time_zone = $3 WHERE tenant_id = $1 AND id = $2",
          [A.tenant, A.entity, zone],
        );

      await setZone(null);
      const waiting = await commitment(db, A, { donor, invoice: null });

      const undated = await collect(db, A, waiting, {
        donor,
        paidAt: "2026-10-05T17:00:00Z",
      });

      await expect(
        commitmentOf(db, finance, undated.donation),
      ).resolves.toMatchObject({
        commitment: { gift_count: 1, last_gift_date: null },
      });

      await role(db, null);
      await setZone("America/Chicago");
      await expect(
        commitmentOf(db, finance, undated.donation),
      ).resolves.toMatchObject({
        commitment: { gift_count: 1, last_gift_date: "2026-10-05" },
      });

      await role(db, null);
      await setZone(null);
      await collect(db, A, waiting, { donor, paidAt: "2026-11-05T17:00:00Z" });

      await expect(
        commitmentOf(db, finance, undated.donation),
      ).resolves.toMatchObject({
        commitment: { gift_count: 2, last_gift_date: "2026-10-05" },
      });
    }));

  it("keeps the date of a gift posted before staged gifts had one", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donor = await existingDonor(db, A, { name: "Early giver" });
      const c = await commitment(db, A, { donor, invoice: null });
      const early = await collect(db, A, c, { donor });
      await approveAndPost(db, finance, early);

      await role(db, null);
      await db.query("SET LOCAL session_replication_role = replica");
      await db.query(
        "UPDATE public.staged_gifts SET gift_date = NULL, gift_date_time_zone = NULL, paid_at = NULL WHERE id = $1",
        [early.staged],
      );
      await db.query("SET LOCAL session_replication_role = origin");

      await expect(
        commitmentOf(db, finance, early.donation),
      ).resolves.toMatchObject({
        commitment: { gift_count: 1, last_gift_date: "2026-12-05" },
      });
    }));

  it("withholds an anonymous monthly gift's commitment from staff outside finance and not from finance or the administrator", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const donor = await existingDonor(db, A, { name: "Quiet giver" });

      const c = await commitment(db, A, {
        donor,
        anonymous: true,
        invoice: null,
      });

      const gift = await collect(db, A, c, { donor });

      for (const staffRole of OTHER_STAFF) {
        await expect(
          commitmentOf(db, await staffIn(db, A, staffRole), gift.donation),
          staffRole,
        ).resolves.toEqual(WITHHELD);
      }

      for (const [staffRole, administrator] of FULL_READERS) {
        await expect(
          commitmentOf(
            db,
            await staffIn(db, A, staffRole, administrator),
            gift.donation,
          ),
          staffRole,
        ).resolves.toMatchObject({
          linked: true,
          commitment: { group_id: c.group, gift_count: 1 },
        });
      }
    }));

  it("withholds the commitment when either the gift or the commitment is anonymous", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const mobilizer = await staffIn(db, A, "mobilizer");
      const donor = await existingDonor(db, A, { name: "Changing giver" });

      for (const anonymous of [true, false]) {
        const c = await commitment(db, A, { donor, anonymous, invoice: null });
        const corrected = await collect(db, A, c, { donor });
        const untouched = await collect(db, A, c, { donor });
        await correctAnonymity(db, finance, corrected, !anonymous);

        await expect(
          commitmentOf(db, mobilizer, corrected.donation),
          `a gift corrected to anonymous ${!anonymous}`,
        ).resolves.toEqual(WITHHELD);
        await expect(
          commitmentOf(db, finance, corrected.donation),
        ).resolves.toMatchObject({
          commitment: { group_id: c.group, gift_count: 2 },
        });

        const named: unknown = expect.objectContaining({
          group_id: c.group,
          gift_count: 1,
        });

        await expect(
          commitmentOf(db, mobilizer, untouched.donation),
          "the other gift of the same commitment",
        ).resolves.toEqual({
          linked: true,
          commitment: anonymous ? null : named,
        });
      }
    }));

  it.each([
    ["the public", { defaultAnonymousToPublic: true }, true],
    ["missionaries", { defaultAnonymousToRecipient: true }, true],
    ["nobody", { defaultAnonymousToPublic: false }, false],
    [
      "nobody, by a malformed setting",
      { defaultAnonymousToPublic: "true" },
      false,
    ],
  ] as const)(
    "follows the monthly gift list for a donor hidden from %s",
    (_label, preferences, hidden) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = await donorWith(db, A, "Settled giver", preferences);
        const c = await commitment(db, A, { donor, invoice: null });
        const gift = await collect(db, A, c, { donor });

        const shown: unknown = expect.objectContaining({ group_id: c.group });

        for (const staffRole of OTHER_STAFF) {
          const reader = await staffIn(db, A, staffRole);
          const [listed] = rowsOf(await readStaff(db, reader));
          const read = await commitmentOf(db, reader, gift.donation);

          expect(listed?.donor_id, staffRole).toBe(hidden ? null : donor);
          expect(read, staffRole).toEqual({
            linked: true,
            commitment: hidden ? null : shown,
          });
        }

        await expect(
          commitmentOf(db, finance, gift.donation),
        ).resolves.toMatchObject({ commitment: { group_id: c.group } });
      }),
  );

  it("shows the commitment of a donor matched only by email, unless that donor chose anonymity", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const mobilizer = await staffIn(db, A, "mobilizer");
      const matched = await existingDonor(db, A, { name: "Matched giver" });

      const quiet = await donorWith(db, A, "Matched and quiet", {
        defaultAnonymousToRecipient: true,
      });

      const open = await commitment(db, A, {
        donor: matched,
        needsProof: true,
        invoice: null,
      });

      const closed = await commitment(db, A, {
        donor: quiet,
        needsProof: true,
        invoice: null,
      });

      const guest = await commitment(db, A, { donor: null, invoice: null });
      const openGift = await collect(db, A, open, { donor: matched });
      const closedGift = await collect(db, A, closed, { donor: quiet });
      const guestGift = await collect(db, A, guest);
      const guestNamedLater = await collect(db, A, guest, { donor: quiet });

      for (const reader of [finance, mobilizer]) {
        await expect(
          commitmentOf(db, reader, openGift.donation),
        ).resolves.toMatchObject({ commitment: { group_id: open.group } });
        await expect(
          commitmentOf(db, reader, guestGift.donation),
        ).resolves.toMatchObject({ commitment: { group_id: guest.group } });
      }

      for (const [gift, c] of [
        [closedGift, closed],
        [guestNamedLater, guest],
      ] as const) {
        await expect(
          commitmentOf(db, mobilizer, gift.donation),
        ).resolves.toEqual(WITHHELD);
        await expect(
          commitmentOf(db, finance, gift.donation),
        ).resolves.toMatchObject({
          commitment: { group_id: c.group },
        });
      }
    }));

  it("withholds a restricted donor's commitment from every reader, whichever record names the donor", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const donor = await existingDonor(db, A, { name: "Restricted giver" });
      await restrict(db, A, donor);
      const named = await commitment(db, A, { donor, invoice: null });
      const guest = await commitment(db, A, { donor: null, invoice: null });
      const byBoth = await collect(db, A, named, { donor });
      const byCommitment = await collect(db, A, named);
      const byGift = await collect(db, A, guest, { donor });

      const readers = [
        ...FULL_READERS,
        ...OTHER_STAFF.map((staffRole) => [staffRole, false] as const),
      ];

      for (const [staffRole, administrator] of readers) {
        const reader = await staffIn(db, A, staffRole, administrator);

        for (const gift of [byBoth, byCommitment, byGift]) {
          await expect(
            commitmentOf(db, reader, gift.donation),
            staffRole,
          ).resolves.toEqual(WITHHELD);
        }
      }
    }));

  it.each(["restricted", "high_risk"] as const)(
    "names a %s worker by the public alias to every reader",
    (level) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const donor = await existingDonor(db, A, { name: "Named giver" });
        const field = await worker(db, A, level);

        const c = await commitment(db, A, {
          donor,
          worker: field,
          invoice: null,
        });

        const gift = await collect(db, A, c, { donor });

        for (const [staffRole, administrator] of [
          ...FULL_READERS,
          ["member_care", false] as const,
        ]) {
          await expect(
            commitmentOf(
              db,
              await staffIn(db, A, staffRole, administrator),
              gift.donation,
            ),
            staffRole,
          ).resolves.toMatchObject({
            commitment: { labels: ["Field partner"] },
          });
        }
      }),
  );

  it("reports no commitment for a gift without one, and says the same for another organization's gift", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donor = await existingDonor(db, A, { name: "Named giver" });
      const theirs = await existingDonor(db, B, { name: "Other giver" });
      const c = await commitment(db, A, { donor, invoice: null });
      const other = await commitment(db, B, { donor: theirs, invoice: null });
      const unlinked = await monthlyGift(db, A, c, { donor });
      const elsewhere = await collect(db, B, other, { donor: theirs });
      const once = await giftIntake(db, A);
      await role(db, null);

      const pledge = readRowId(
        (
          await db.query(
            "INSERT INTO public.donor_pledges (tenant_id, donor_id, amount, frequency, start_date) VALUES ($1,$2,2500,'monthly',current_date) RETURNING id",
            [A.tenant, donor],
          )
        ).rows[0],
      );

      const legacy = readRowId(
        (
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, donation_type, is_recurring, recurring_interval, pledge_id, intake_format)
             VALUES ($1,$2,2500,'usd','completed','recurring',true,'monthly',$3,'legacy_header') RETURNING id`,
            [A.tenant, donor, pledge],
          )
        ).rows[0],
      );

      for (const donation of [
        unlinked.donation,
        elsewhere.donation,
        once.donationId,
        legacy,
        randomUUID(),
      ]) {
        await expect(commitmentOf(db, finance, donation)).resolves.toEqual(
          NOT_LINKED,
        );
      }

      expect(answerOf(await askCommitment(db, finance, null))).toEqual(
        NOT_LINKED,
      );
      await expect(
        commitmentOf(db, await staff(db, B, "finance"), elsewhere.donation),
      ).resolves.toMatchObject({ commitment: { group_id: other.group } });
    }));

  it("refuses everyone who is not active staff of the organization", () =>
    inTx(db, async () => {
      const { A, B } = await seedTwoTenants(db);
      const donor = await existingDonor(db, A, { name: "Named giver" });
      const c = await commitment(db, A, { donor, invoice: null });
      const gift = await collect(db, A, c, { donor });
      const finance = await staff(db, A, "finance");
      const outsider = await staff(db, B, "finance");
      const former = await staff(db, A, "finance");
      const giver = await person(db, A, { link: true, donor: true });
      await role(db, null);
      await db.query(
        "UPDATE authz.memberships SET is_active=false WHERE id=$1",
        [former.assignment],
      );

      const giverAssignment = readRowId(
        (
          await db.query(
            "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1,$2,'donor',true) RETURNING id",
            [giver.user, A.tenant],
          )
        ).rows[0],
      );

      const refused = {
        donor: {
          user: giver.user,
          tenant: A.tenant,
          assignment: giverAssignment,
        },
        missionary: await missionaryCaller(db, A),
        "former staff": former,
        "another organization's assignment": {
          ...outsider,
          tenant: A.tenant,
        },
        "someone else's assignment": {
          ...outsider,
          tenant: A.tenant,
          assignment: finance.assignment,
        },
      };

      for (const [name, who] of Object.entries(refused)) {
        await expect(
          askCommitment(db, who, gift.donation),
          name,
        ).resolves.toMatchObject({ ok: false, code: "42501" });
      }

      for (const name of ["anon", "service_role", "tenant_guard"]) {
        await role(db, name);

        const asked = await attempt(
          db,
          "SELECT public.staff_gift_commitment($1)",
          [gift.donation],
        );

        await role(db, null);
        expect(asked, name).toMatchObject({
          ok: false,
          code: "42501",
          message: "permission denied for function staff_gift_commitment",
        });
      }

      await expect(
        commitmentOf(db, finance, gift.donation),
      ).resolves.toMatchObject({ commitment: { group_id: c.group } });
    }));

  it.each(["eur", "jpy"])(
    "keeps a commitment's own currency (%s) and shows its amount after a confirmed change",
    (currency) =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const donor = await existingDonor(db, A, { name: "Named giver" });
        const c = await commitment(db, A, { donor, currency, invoice: null });
        const gift = await collect(db, A, c, { donor });

        await expect(
          commitmentOf(db, finance, gift.donation),
        ).resolves.toMatchObject({
          commitment: { amount_cents: 2500, currency },
        });
        await db.query(
          `INSERT INTO public.recurring_item_bindings (tenant_id,leg_id,line_id,item_id,active_cents,is_current)
           VALUES ($1,$2,$3,'si_previous',2500,false),($1,$2,$3,'si_current',4000,true)`,
          [A.tenant, c.leg, c.line],
        );

        const [listed] = rowsOf(await readStaff(db, finance));
        expect(listed).toMatchObject({ amount_cents: 4000, currency });
        await expect(
          commitmentOf(db, finance, gift.donation),
        ).resolves.toMatchObject({
          commitment: { amount_cents: 4000, currency },
        });
      }),
  );

  it("gives a next date only while the commitment collects", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donor = await existingDonor(db, A, { name: "Named giver" });
      const dated: Record<string, boolean> = {};

      for (const status of [
        "pending",
        "active",
        "past_due",
        "stop_pending",
        "cancelled",
        "not_started",
      ]) {
        const c = await commitment(db, A, { donor, status, invoice: null });
        const gift = await collect(db, A, c, { donor });

        const read = z
          .object({
            commitment: z.looseObject({
              status: z.literal(status),
              next_date: z.string().nullable(),
            }),
          })
          .parse(await commitmentOf(db, finance, gift.donation));

        dated[status] = read.commitment.next_date !== null;
      }

      expect(dated).toEqual({
        pending: false,
        active: true,
        past_due: true,
        stop_pending: false,
        cancelled: false,
        not_started: false,
      });
    }));

  it("moves the next date past a skipped gift, as the monthly gift list does", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const finance = await staff(db, A, "finance");
      const donor = await existingDonor(db, A, { name: "Named giver" });
      const c = await commitment(db, A, { donor, invoice: null });
      const gift = await collect(db, A, c, { donor });

      const nextDate = async () =>
        z
          .object({ commitment: z.looseObject({ next_date: z.string() }) })
          .parse(await commitmentOf(db, finance, gift.donation)).commitment
          .next_date;

      const before = await nextDate();
      await role(db, null);
      await db.query(
        `INSERT INTO public.recurring_provider_ops
          (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
         VALUES ($1,$2,$3,1,$4,$5,false,'skip_occurrence',$2::uuid::text,jsonb_build_object('change',jsonb_build_object('date',$6::text)),repeat('c',64),'linked',1,5,now(),false)`,
        [A.tenant, c.group, c.cohort, A.binding, A.account, before],
      );

      const listed = rowsOf(await readStaff(db, finance))[0];
      const after = await nextDate();
      expect(Date.parse(after)).toBeGreaterThan(Date.parse(before));
      expect(listed).toMatchObject({
        next_date: after,
        skip: { date: before, state: "confirmed" },
      });
    }));

  it("marks an anonymous commitment in the list for finance and the administrator, and never says why a donor is withheld", () =>
    inTx(db, async () => {
      const { A } = await seedTwoTenants(db);
      const named = await existingDonor(db, A, { name: "Named giver" });
      const matched = await existingDonor(db, A, { name: "Matched giver" });
      const restricted = await existingDonor(db, A, { name: "Hidden giver" });

      const quiet = await donorWith(db, A, "Settled giver", {
        defaultAnonymousToPublic: true,
      });

      await restrict(db, A, restricted);

      const groups = {
        open: await commitment(db, A, { donor: named }),
        anonymous: await commitment(db, A, { donor: named, anonymous: true }),
        settled: await commitment(db, A, { donor: quiet }),
        restricted: await commitment(db, A, {
          donor: restricted,
          anonymous: true,
        }),
        matched: await commitment(db, A, {
          donor: matched,
          needsProof: true,
          anonymous: true,
        }),
        guest: await commitment(db, A, { anonymous: true }),
      };

      const marks = async (who: Staff) => {
        const rows = rowsOf(await readStaff(db, who));

        return Object.fromEntries(
          Object.entries(groups).map(([name, c]) => {
            const row = rows.find(
              (candidate) => candidate.group_id === c.group,
            );

            return [name, [row?.donor_id, row?.is_anonymous]];
          }),
        );
      };

      for (const [staffRole, administrator] of FULL_READERS) {
        await expect(
          marks(await staffIn(db, A, staffRole, administrator)),
          staffRole,
        ).resolves.toEqual({
          open: [named, false],
          anonymous: [named, true],
          settled: [quiet, false],
          restricted: [null, null],
          matched: [null, null],
          guest: [null, null],
        });
      }

      for (const staffRole of OTHER_STAFF) {
        await expect(
          marks(await staffIn(db, A, staffRole)),
          staffRole,
        ).resolves.toEqual({
          open: [named, false],
          anonymous: [null, null],
          settled: [null, null],
          restricted: [null, null],
          matched: [null, null],
          guest: [null, null],
        });
      }
    }));
});
