import { randomUUID } from "node:crypto";

import type pg from "pg";

import { postingKit } from "./donor-giving-posting-harness";
import {
  readInteger,
  readRow,
  readRowId,
  readRows,
  readText,
} from "./postgres-result";
import {
  asCaller,
  existingDonor,
  feeFund,
  outcomeOf,
  role,
} from "./wp8a-rest2a-harness";
import type { Side, Staff } from "./wp8a-rest2a-harness";

export function ledgerKit(db: pg.Client, eventTime?: () => number) {
  const kit = postingKit(db, eventTime);

  async function rows(sql: string, args: unknown[] = []) {
    await role(db, null);

    return readRows((await db.query(sql, args)).rows);
  }

  async function importedGift(
    side: Side,
    amounts: number[],
    options: { fee?: number } = {},
  ) {
    const donor = await existingDonor(db, side, { name: "Ada Giver" });
    const id = randomUUID();
    const fee = options.fee ?? 0;
    const total = amounts.reduce((sum, cents) => sum + cents, 0) + fee;
    await rows("set constraints all deferred");
    await rows(
      `insert into public.posted_gifts
         (id,tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,amount,
          fee_cover_amount_cents,currency,gift_date,recorded_outside_asym,import_batch_id,
          receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
       values ($1,$2,$1::uuid::text,'import',$3,$4,$5,$6,'usd','2026-03-04',true,$7,
          'recorded_outside_asym','recorded_outside_asym','import')`,
      [id, side.tenant, donor, side.entity, total, fee, randomUUID()],
    );

    const lines = [
      ...amounts.map((amount) => ({ amount, fund: side.fund, fee: false })),
      ...(fee > 0
        ? [{ amount: fee, fund: await feeFund(db, side), fee: true }]
        : []),
    ];

    for (const [index, line] of lines.entries()) {
      await rows(
        `insert into public.posted_gift_lines
           (tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount,is_fee_cover)
         values ($1,$2,$3,'usd',$4,$5,$6,$7)`,
        [
          side.tenant,
          id,
          side.entity,
          index + 1,
          line.fund,
          line.amount,
          line.fee,
        ],
      );
    }

    await rows("set constraints all immediate");
    await rows("set constraints all deferred");

    return { id, donor };
  }

  const entries = (gift: string) =>
    rows(
      `select l.line_number::int line, e.entry_kind kind, e.amount_delta_cents::int cents
         from public.posted_gift_entries e
         left join public.posted_gift_lines l on (l.tenant_id,l.id)=(e.tenant_id,e.posted_gift_line_id)
        where e.posted_gift_id=$1
        order by e.created_at, e.entry_kind collate "C", l.line_number nulls last, e.amount_delta_cents`,
      [gift],
    );

  const numbered = (gift: string) =>
    rows(
      `select e.entry_number number, e.entry_kind kind, l.line_number::int line, e.amount_delta_cents::int cents
         from public.posted_gift_entries e
         left join public.posted_gift_lines l on (l.tenant_id,l.id)=(e.tenant_id,e.posted_gift_line_id)
        where e.posted_gift_id=$1
        order by e.entry_number nulls first, e.created_at, l.line_number`,
      [gift],
    );

  const names = async (gift: string) =>
    (
      await rows(
        "select posted_name as name from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
        [gift],
      )
    ).map((row) => row.name);

  const receiptLabels = async (gift: string) =>
    (
      await rows(
        `select x->>'label' as label from public.gift_receipt_facts f
           cross join jsonb_array_elements(f.lines_snapshot) with ordinality a(x,n)
          where f.posted_gift_id=$1 and f.facts_version=1 order by n`,
        [gift],
      )
    ).map((row) => row.label);

  const firstPosting = (gift: string) =>
    rows(
      `select to_jsonb(g) gift,
              (select jsonb_agg(to_jsonb(l) order by l.line_number)
                 from public.posted_gift_lines l where l.posted_gift_id=g.id) lines
         from public.posted_gifts g where g.id=$1`,
      [gift],
    );

  const receipts = (gift: string) =>
    rows(
      `select f.facts_version::int version, f.fact_reason reason, f.total_amount_cents::int total,
              f.tax_deductible_amount_cents::int deductible,
              (select jsonb_agg((x->>'amount_cents')::int order by n)
                 from jsonb_array_elements(f.lines_snapshot) with ordinality a(x,n)) lines
         from public.gift_receipt_facts f where f.posted_gift_id=$1 order by f.facts_version`,
      [gift],
    );

  async function login(side: Side, donor: string) {
    const user = randomUUID();
    await rows(
      "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
      [user, `${user}@example.test`],
    );
    await rows(
      "insert into public.profiles(id,user_id,email) values($1,$1,$2) on conflict (id) do update set user_id=$1",
      [user, `${user}@example.test`],
    );
    await rows(
      `insert into public.account_links(tenant_id,user_id,party_id,linked_via)
       select tenant_id,$2,party_id,'account_claim' from public.donors where tenant_id=$1 and id=$3`,
      [side.tenant, user, donor],
    );

    const assignment = readRowId(
      (
        await rows(
          "insert into authz.memberships(user_id,tenant_id,role) values($1,$2,'donor') returning id",
          [user, side.tenant],
        )
      )[0],
    );

    return { user, assignment, tenant: side.tenant };
  }

  const amounts = async (sql: string, args: unknown[]) =>
    (await rows(sql, args)).map((row) => readInteger(row.cents));

  async function clearHolds(who: Staff, stageId: string) {
    const holds = await rows(
      "select id from public.staged_gift_holds where staged_gift_id=$1 and resolved_at is null",
      [stageId],
    );

    for (const hold of holds) {
      outcomeOf(
        await asCaller(db, who, "select public.resolve_gift_hold($1,$2,$3) r", [
          who.tenant,
          readRowId(hold),
          "Checked the worker with their office",
        ]),
      );
    }
  }

  const refundable = (side: Side, gift: string) =>
    amounts(
      "select cents::int from private.posted_refundable_balances($1,$2) order by line_number",
      [side.tenant, gift],
    );

  async function everywhere(
    side: Side,
    gift: string,
    donation: string,
    donor: string,
    user: string,
  ) {
    const portal = readRow(
      (
        await rows(
          `select (select jsonb_agg((x->>'amount')::int order by (x->>'line_number')::int)
                     from jsonb_array_elements(p.donation->'lines') x) detail,
                  (select jsonb_agg((x->>'effective_amount_cents')::int)
                     from jsonb_array_elements(p.posted_lines) x) ledger,
                  (select min((x->>'fee_cover_amount_cents')::int)
                     from jsonb_array_elements(p.posted_lines) x) fee
             from public.donor_portal_gift_page($1,$2,$3,'',10) p where p.gift_key='i:'||$4::text`,
          [side.tenant, donor, user, donation],
        )
      )[0],
    );

    const receipt = (await receipts(gift)).at(-1);

    return {
      refundable: await refundable(side, gift),
      staff: await amounts(
        "select amount::int cents from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
        [side.tenant, donation],
      ),
      worker: await amounts(
        "select effective_amount_cents::int cents from public.posted_gift_effective_lines where posted_gift_id=$1 order by 1 desc",
        [gift],
      ),
      portal: portal.detail,
      portalLedger: portal.ledger,
      portalFee: portal.fee,
      receipt: receipt?.lines,
      receiptTotal: receipt?.total,
    };
  }

  const lineId = async (gift: string, line: number) =>
    readRowId(
      (
        await rows(
          "select id from public.posted_gift_lines where posted_gift_id=$1 and line_number=$2",
          [gift, line],
        )
      )[0],
    );

  const decision = async (side: Side, gift: string) =>
    readText(
      readRow(
        (
          await rows(
            "select decision::text from private.current_receipt_source($1,$2)",
            [side.tenant, gift],
          )
        )[0],
      ).decision,
    );

  return {
    ...kit,
    rows,
    importedGift,
    entries,
    numbered,
    names,
    receiptLabels,
    firstPosting,
    receipts,
    login,
    clearHolds,
    refundable,
    everywhere,
    lineId,
    decision,
  };
}
