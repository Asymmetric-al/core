import { randomUUID } from "node:crypto";
import * as pg from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import { readRowId } from "../../../fixtures/pg-results";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  endClean,
  existingDonor,
  inTx,
  person,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  worker,
} from "../issue-2681/wp8a-rest1-harness";
import {
  staffCancelArgs,
  staffCommitmentsArgs,
} from "../../../../packages/api/src/admin/recurring/service";
import { supportArgs } from "../../../../packages/api/src/missionary-portal/recurring-support";

import type { Tables } from "@asym/database/types";
import type { Attempt, Side, Staff } from "../issue-2681/wp8a-rest1-harness";

type Commitment = {
  donor?: string | null;
  worker?: string;
  needsProof?: boolean;
  status?: string;
  anonymous?: boolean;
  ctrl?: string;
  invoice?: string | null;
  amount?: number;
};

async function commitment(db: pg.Client, side: Side, c: Commitment = {}) {
  await role(db, null);
  const group = randomUUID();
  const line = randomUUID();
  const cohort = randomUUID();
  const leg = randomUUID();
  const sub = `sub_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
  await db.query(
    `INSERT INTO public.recurring_groups
      (tenant_id,id,donor_id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,cover_fees,pm_class,is_anonymous,surface,key_digest,req_digest,needs_proof,commitment_status,commitment_revision)
     VALUES ($1,$2,$3,$4,$5,$6,false,'usd','monthly',false,'card',$7,'website',md5($2::uuid::text)||md5($1::uuid::text),repeat('b',64),$8,$9,3)`,
    [
      side.tenant,
      group,
      c.donor ?? null,
      side.entity,
      side.binding,
      side.account,
      c.anonymous ?? false,
      c.needsProof ?? false,
      c.status ?? "active",
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_lines (tenant_id,id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
     VALUES ($1,$2,$3,$4,1,$5,$6,false,'active')`,
    [
      side.tenant,
      line,
      group,
      side.entity,
      c.worker ? null : side.fund,
      c.worker ?? null,
    ],
  );

  for (const [rev, cents] of [
    [1, 1000],
    [2, c.amount ?? 2500],
  ]) {
    await db.query(
      `INSERT INTO public.recurring_line_terms (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind)
       VALUES ($1,$2,$3,$4,$4,$5,$6,false,$7,'2027-01-31','intake')`,
      [
        side.tenant,
        group,
        line,
        rev,
        c.worker ? null : side.fund,
        c.worker ?? null,
        cents,
      ],
    );
  }

  await db.query(
    `INSERT INTO public.recurring_cohorts (tenant_id,id,group_id,binding_id,provider_account_id,livemode,ctrl_state,cohort_rev)
     VALUES ($1,$2,$3,$4,$5,false,$6,1)`,
    [
      side.tenant,
      cohort,
      group,
      side.binding,
      side.account,
      c.ctrl ?? "managed",
    ],
  );
  await db.query(
    `INSERT INTO public.recurring_schedule_epochs (tenant_id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
     VALUES ($1,$2,1,'monthly','America/Chicago','2027-01-31',31,'2027-01-31')`,
    [side.tenant, cohort],
  );
  await db.query(
    `INSERT INTO public.recurring_execution_legs (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,sub_id,is_current)
     VALUES ($1,$2,$3,1,1,$4,false,$5,true)`,
    [side.tenant, leg, cohort, side.account, sub],
  );

  let invoiceRow: string | null = null;

  if (c.invoice !== null) {
    invoiceRow = randomUUID();
    await db.query(
      `INSERT INTO public.recurring_invoices (tenant_id,id,group_id,leg_id,provider_account_id,livemode,invoice_id,due_cents,paid_cents,currency,invoice_status)
       VALUES ($1,$2,$3,$4,$5,false,$6,2500,0,'usd',$7)`,
      [
        side.tenant,
        invoiceRow,
        group,
        leg,
        side.account,
        `in_${randomUUID().replaceAll("-", "").slice(0, 20)}`,
        c.invoice ?? "paid",
      ],
    );
  }

  return { group, line, cohort, leg, sub, invoiceRow };
}

async function visibleDonor(db: pg.Client, side: Side, name: string) {
  const donor = await existingDonor(db, side, { name });
  await db.query(
    `UPDATE public.donors SET giving_preferences='{"defaultAnonymousToRecipient": false}'::jsonb WHERE id=$1`,
    [donor],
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
        const named = await visibleDonor(db, A, "Named partner");
        const quiet = await existingDonor(db, A, { name: "Quiet partner" });
        const restricted = await visibleDonor(db, A, "Restricted partner");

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
        const donor = await visibleDonor(db, A, "Lapsed partner");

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
