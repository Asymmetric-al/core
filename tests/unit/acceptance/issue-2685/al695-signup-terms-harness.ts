import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { expect } from "vitest";

import { recurringCommand } from "../../../../packages/api/src/donate/guest/recurring-intake-handler";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import {
  claimArgs,
  reportArgs,
} from "../../../../packages/api/src/donate/recurring-operations/run";
import { invoiceApplyArgs } from "../../../../packages/api/src/stripe/payment-event-types";
import {
  CORE_DONOR_NAME,
  donorAssignment,
} from "../issue-2671/n5-2-signed-in-checkout-harness";
import { pageSends } from "../issue-2681/page-sends";
import type { Shown } from "../issue-2681/page-sends";
import {
  readCommand,
  readInteger,
  readRow,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import { ledgerKit } from "../issue-2681/void-order-line-names-harness";
import {
  asCaller,
  attempt,
  claimEvent,
  existingDonor,
  feeFund,
  outcomeOf,
  person,
  requiredFixture,
  role,
  storeEvent,
} from "../issue-2681/wp8a-rest1-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest1-harness";
import { firstMonthlyCheckout } from "./monthly-checkout-fixture";

const DAY = 86_400;

const FIRST_PERIOD = 1_800_000_000;

const sid = (prefix: string) =>
  `${prefix}_${randomUUID().replaceAll("-", "").slice(0, 20)}`;

export type SignUpLine = { fund?: string; missionary?: string; cents: number };

export type MonthlyGiver = Pick<Staff, "user" | "assignment"> & {
  email: string;
};

export type SignUpOptions = {
  coverFees?: boolean;
  cardRateBps?: number;
  anonymous?: boolean;
  key?: string;
  guestHost?: string;
  giver?: MonthlyGiver;
  fundTerms?: readonly Shown[];
  restart?: { groupId: string; known: string[] };
};

type MonthlyLine = { id: string; item: string; cents: number; fee: boolean };

export type Monthly = {
  side: Side;
  group: string;
  sub: string;
  customer: string;
  firstInvoice: string;
  donor: Staff;
  lines: MonthlyLine[];
};

export type ChargeOptions = {
  cents?: number[];
  start?: number;
  reason?: string;
  pi?: string;
  at?: number;
};

export type AdoptionOptions = { at?: number; reason?: string };

export function monthlyKit(db: Client) {
  const kit = ledgerKit(db);
  let period = FIRST_PERIOD;

  async function service(sql: string, params: unknown[]) {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id','',true)");
    await role(db, "service_role");
    const result = await attempt(db, sql, params);
    await role(db, null);

    return result;
  }

  const machine = async (sql: string, params: unknown[]) =>
    outcomeOf(await service(sql, params));

  async function send(op: string, answer: RecurringProviderAnswer) {
    const claim = claimArgs(op);

    const claimed = await machine(
      "select public.claim_recurring_op($1,$2) as r",
      [claim.p_op, claim.p_lease],
    );

    expect(claimed.outcome).toBe("claimed");
    const report = reportArgs(op, readInteger(claimed.attempt), answer);

    await expect(
      machine("select public.record_recurring_op_result($1,$2,$3) as r", [
        report.p_op,
        report.p_attempt,
        JSON.stringify(report.p_res),
      ]),
    ).resolves.toMatchObject({ status: "linked" });
  }

  async function newGiver(side: Side): Promise<MonthlyGiver> {
    const login = await person(db, side, { link: true, donor: true });

    return {
      user: login.user,
      email: login.email,
      assignment: await donorAssignment(db, side.tenant, login.user),
    };
  }

  async function enter(
    side: Side,
    lines: SignUpLine[],
    options: SignUpOptions = {},
  ) {
    const giver = options.giver ?? (await newGiver(side));
    const guest = options.guestHost !== undefined;

    const [first, ...rest] = lines.map((line) =>
      line.fund
        ? { fundId: line.fund, amountCents: line.cents }
        : {
            missionaryId: requiredFixture(line.missionary),
            amountCents: line.cents,
          },
    );

    const { result } = await firstMonthlyCheckout(db, (anchorDate) => {
      const command = recurringCommand(
        options.guestHost ?? CORE_DONOR_NAME,
        {
          key: options.key ?? randomUUID(),
          surface: guest ? "website" : "donor_account",
          mode: guest ? "guest" : "signed_in",
          cadence: "monthly",
          anchorDate,
          paymentMethod: "card",
          isAnonymous: options.anonymous ?? false,
          coverFees: options.coverFees ?? false,
          cardRateBps: options.cardRateBps,
          lines: [requiredFixture(first), ...rest],
          contact: { email: giver.email, firstName: "Ada", lastName: "Giver" },
          challengeToken: "test",
          ...pageSends(options.fundTerms),
          restart: options.restart,
        },
        guest
          ? null
          : { user_id: giver.user, email: giver.email, email_confirmed: true },
      );

      const args = Object.entries(command.args);

      return service(
        `select public.${command.fn}(${args.map(([name], i) => `${name} => $${i + 1}`).join(",")}) as r`,
        args.map(([, value]: [string, unknown]) =>
          value instanceof Object ? JSON.stringify(value) : value,
        ),
      );
    });

    return { giver, result };
  }

  async function linkSubscription(
    side: Side,
    group: string,
    giver: MonthlyGiver,
  ): Promise<Monthly> {
    const saved = await kit.rows(
      `select l.id, t.amount_cents::int as cents, l.is_fee_cover as fee
         from public.recurring_lines l
         join public.recurring_line_terms t on t.line_id=l.id
        where l.group_id=$1 order by l.line_num`,
      [group],
    );

    const [cohort] = await kit.rows(
      "select customer_id from public.recurring_cohorts where group_id=$1",
      [group],
    );

    const { customer_id: customer } = readRow(cohort);

    const gift: Monthly = {
      side,
      group,
      sub: sid("sub"),
      customer: customer === null ? sid("cus") : readText(customer),
      firstInvoice: sid("in"),
      donor: {
        user: giver.user,
        tenant: side.tenant,
        assignment: giver.assignment,
      },
      lines: saved.map((row) => ({
        id: readRowId(row),
        item: sid("si"),
        cents: readInteger(row.cents),
        fee: row.fee === true,
      })),
    };

    const [op] = await kit.rows(
      "select id from public.recurring_provider_ops where group_id=$1 and request_kind='create_subscription'",
      [group],
    );

    const [account] = await kit.rows(
      `select a.recurring_product_id as product from public.payment_provider_accounts a
         join public.recurring_provider_ops o
           on (o.tenant_id,o.provider_account_id,o.livemode)=(a.tenant_id,a.provider_account_id,a.livemode)
        where o.id=$1`,
      [readRowId(op)],
    );

    const { product } = readRow(account);

    await send(readRowId(op), {
      result: "succeeded",
      providerObjectId: gift.sub,
      subscriptionId: gift.sub,
      customerId: gift.customer,
      productId: product === null ? sid("prod") : readText(product),
      latestInvoiceId: gift.firstInvoice,
      paymentIntentId: sid("pi"),
      status: "incomplete",
      items: gift.lines.map((line) => ({
        lineId: line.id,
        itemId: line.item,
        priceId: sid("price"),
      })),
    });

    return gift;
  }

  async function signUp(
    side: Side,
    lines: SignUpLine[],
    options: SignUpOptions = {},
  ): Promise<Monthly> {
    if (options.coverFees) {
      await feeFund(db, side);
    }

    const { giver, result } = await enter(side, lines, options);

    const group = readText(readRow(outcomeOf(result)).group_id);

    return await linkSubscription(side, group, giver);
  }

  async function charge(gift: Monthly, options: ChargeOptions = {}) {
    const start = options.start ?? period;
    period = Math.max(period, start) + 30 * DAY;
    const cents = options.cents ?? gift.lines.map((line) => line.cents);
    const total = cents.reduce((sum, amount) => sum + amount, 0);

    const [earlier] = await kit.rows(
      "select count(*)::int as n from public.recurring_invoices where group_id=$1",
      [gift.group],
    );

    const isFirst = readInteger(readRow(earlier).n) === 0;
    const id = isFirst ? gift.firstInvoice : sid("in");

    const object = {
      id,
      object: "invoice",
      amount_due: total,
      amount_paid: total,
      currency: "usd",
      livemode: false,
      customer: gift.customer,
      created: start,
      billing_reason:
        options.reason ??
        (isFirst ? "subscription_create" : "subscription_cycle"),
      parent: {
        type: "subscription_details",
        subscription_details: { subscription: gift.sub },
      },
      lines: {
        object: "list",
        has_more: false,
        data: gift.lines.map((line, index) => ({
          id: sid("il"),
          object: "line_item",
          amount: cents[index],
          currency: "usd",
          period: { start, end: start + 30 * DAY },
          parent: {
            type: "subscription_item_details",
            subscription_item_details: { subscription_item: line.item },
          },
        })),
      },
    };

    const stored = await storeEvent(db, gift.side, {
      type: "invoice.paid",
      created: options.at,
      payload: (event) => ({ ...event, data: { object } }),
    });

    const claimed = await claimEvent(db, stored.id);

    const args = invoiceApplyArgs(stored.id, readInteger(claimed.attempt), {
      id,
      payments: {
        data: [
          {
            status: "paid",
            payment: {
              type: "payment_intent",
              payment_intent: options.pi ?? sid("pi"),
            },
          },
        ],
      },
    });

    return await machine(
      "select public.apply_invoice(p_event => $1::uuid, p_attempt => $2::integer, p_payments => $3::jsonb) as r",
      [args.p_event, args.p_attempt, JSON.stringify(args.p_payments)],
    );
  }

  async function paid(gift: Monthly, options: ChargeOptions = {}) {
    const answer = await charge(gift, options);
    expect(answer).toMatchObject({ outcome: "applied" });

    return readText(answer.donation_id);
  }

  async function adopt(
    who: Staff,
    gift: Monthly,
    caseId: unknown,
    cents: number[],
    order = gift.lines.map((_, index) => index),
    reason = "Checked with the donor",
  ) {
    const answer = readCommand(
      (
        await asCaller(
          db,
          who,
          "select public.adopt_recurring_invoice_case($1,$2,$3::jsonb,$4) as r",
          [
            gift.side.tenant,
            readText(caseId),
            JSON.stringify(
              order.map((index) => ({
                line_id: requiredFixture(gift.lines[index]).id,
                amount_cents: cents[index],
              })),
            ),
            reason,
          ],
        )
      ).rows[0],
    );

    expect(answer).toMatchObject({ outcome: "adopted" });

    return readText(answer.donation_id);
  }

  async function askAmount(
    gift: Monthly,
    index: number,
    cents: number,
    fee: number,
  ) {
    const [group] = await kit.rows(
      "select commitment_revision as rev from public.recurring_groups where id=$1",
      [gift.group],
    );

    return await asCaller(
      db,
      gift.donor,
      `select public.change_recurring_amount(p_tenant => $1, p_group => $2, p_line => $3,
         p_cents => $4, p_fee => $5, p_rev => $6, p_key => $7) as r`,
      [
        gift.side.tenant,
        gift.group,
        requiredFixture(gift.lines[index]).id,
        cents,
        fee,
        readInteger(readRow(group).rev),
        randomUUID(),
      ],
    );
  }

  async function changeAmount(
    gift: Monthly,
    index: number,
    cents: number,
    fee = 0,
  ) {
    const line = requiredFixture(gift.lines[index]);
    const changed = outcomeOf(await askAmount(gift, index, cents, fee));
    line.cents = cents;
    const feeLine = gift.lines.find((other) => fee > 0 && other.fee);

    if (feeLine) {
      feeLine.cents = fee;
    }

    await send(readText(changed.op_id), {
      result: "succeeded",
      providerObjectId: gift.sub,
      items: (feeLine ? [line, feeLine] : [line]).map((part) => ({
        lineId: part.id,
        itemId: part.item,
        priceId: sid("price"),
      })),
    });

    return Date.parse(`${readText(changed.effective_date)}T00:00:00Z`) / 1000;
  }

  async function skipNext(gift: Monthly) {
    const next = await kit.rows(
      `select private.recurring_next_date(c.tenant_id,c.id)::text as day, g.commitment_revision as rev
         from public.recurring_cohorts c join public.recurring_groups g on g.id=c.group_id
        where c.group_id=$1`,
      [gift.group],
    );

    const { day, rev } = readRow(next[0]);

    const skipped = outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "select public.skip_recurring_gift($1,$2,$3,$4,$5) as r",
        [
          gift.side.tenant,
          gift.group,
          readText(day),
          readInteger(rev),
          randomUUID(),
        ],
      ),
    );

    await send(readText(skipped.op_id), {
      result: "succeeded",
      providerObjectId: gift.sub,
      status: "active",
    });
  }

  const guard = async (tenant: string) => {
    await role(db, null);
    await db.query("select set_config('app.current_tenant_id',$1,true)", [
      tenant,
    ]);
    await role(db, "tenant_guard");
  };

  async function post(side: Side, who: Staff, donation: string) {
    const [row] = await kit.rows(
      "select id from public.staged_gifts where donation_id=$1",
      [donation],
    );

    const stage = {
      side,
      who,
      donation,
      stageId: readRowId(row),
      pi: "",
      giver: { id: "", email: "", last: "" },
    };

    await kit.clearHolds(who, stage.stageId);

    return (await kit.approve(stage)).posted_gift_id;
  }

  async function moveTo(who: Staff, donation: string, fund: string) {
    const [stage] = await kit.rows(
      "select id, updated_at::text as rev, amount::int as amount from public.staged_gifts where donation_id=$1",
      [donation],
    );

    const { rev, amount } = readRow(stage);

    outcomeOf(
      await asCaller(
        db,
        who,
        "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4::timestamptz,$5) as r",
        [
          who.tenant,
          readRowId(stage),
          JSON.stringify([{ fund_id: fund, amount, line_number: 1 }]),
          readText(rev),
          "The donor's letter names another fund",
        ],
      ),
    );
  }

  async function adoptParked(
    side: Side,
    who: Staff,
    fund: string,
    { at, reason = "Reviewed payment evidence" }: AdoptionOptions = {},
  ) {
    const stored = await storeEvent(db, side, {
      pi: sid("pi"),
      created: at,
      amount: 2500,
      received: 2500,
      metadata: {},
    });

    await guard(side.tenant);

    const parked = await db.query(
      "insert into public.payment_event_cases(tenant_id,kind,event_id,payment_object_id) values($1,'unmatched_payment',$2,$3) returning id",
      [side.tenant, stored.id, stored.pi],
    );

    const adopted = readCommand(
      (
        await asCaller(
          db,
          who,
          "select public.resolve_parked_provider_work('event_case',$1,0,'adopt',$3,true,null,$2::jsonb) as r",
          [
            readRowId(parked.rows[0]),
            JSON.stringify([{ fund_id: fund, amount: 2500 }]),
            reason,
          ],
        )
      ).rows[0],
    );

    const donation = readText(adopted.donationId);
    const donor = await existingDonor(db, side, { name: "Reviewed Giver" });

    const [stage] = await kit.rows(
      "select id, updated_at::text as rev from public.staged_gifts where donation_id=$1",
      [donation],
    );

    outcomeOf(
      await asCaller(
        db,
        who,
        "select public.relink_staged_gift_donor($1,$2,$3,$4,$5,$6,true) as r",
        [
          side.tenant,
          readRowId(stage),
          donor,
          readText(readRow(stage).rev),
          "Reviewed donor evidence",
          "contribution_hub",
        ],
      ),
    );

    return { donation, pi: readText(stored.pi) };
  }

  const saved = async (sql: string, id: string) =>
    (await kit.rows(sql, [id])).map((row) => row.v);

  const terms = (group: string) =>
    saved(
      `select t.purpose_snapshot as v from public.recurring_line_terms t
         join public.recurring_lines l on l.id=t.line_id
        where t.group_id=$1 order by l.line_num, t.version_num`,
      group,
    );

  const signupOnIntake = (donation: string) =>
    saved(
      "select purpose_snapshot->'monthly_signup_terms' as v from public.donation_intake_lines where donation_id=$1 order by line_number",
      donation,
    );

  const signupOnPosted = (gift: string) =>
    saved(
      "select purpose_snapshot->'monthly_signup_terms' as v from public.posted_gift_lines where posted_gift_id=$1 order by line_number",
      gift,
    );

  const wholeLines = async (donation: string, gift: string) =>
    JSON.stringify([
      await saved(
        "select to_jsonb(l) as v from public.donation_intake_lines l where donation_id=$1",
        donation,
      ),
      await saved(
        "select to_jsonb(l) as v from public.posted_gift_lines l where posted_gift_id=$1",
        gift,
      ),
    ]);

  async function orgFund(
    side: Side,
    values: { name: string; note?: string; code?: string },
  ) {
    const [row] = await kit.rows(
      `insert into public.funds
         (tenant_id,legal_entity_id,name,fund_kind,restriction_class,public_visibility,public_note,fund_code)
       values ($1,$2,$3,'organization','unrestricted','listed',$4,$5) returning id`,
      [
        side.tenant,
        side.entity,
        values.name,
        values.note ?? null,
        values.code ?? `f-${randomUUID().slice(0, 8)}`,
      ],
    );

    return readRowId(row);
  }

  const inReplica = async (sql: string, params: unknown[]) => {
    await kit.rows("set local session_replication_role=replica");
    await kit.rows(sql, params);
    await kit.rows("set local session_replication_role=origin");
  };

  return {
    ...kit,
    send,
    newGiver,
    enter,
    linkSubscription,
    signUp,
    charge,
    paid,
    adopt,
    askAmount,
    changeAmount,
    skipNext,
    guard,
    post,
    moveTo,
    adoptParked,
    terms,
    signupOnIntake,
    signupOnPosted,
    wholeLines,
    orgFund,
    inReplica,
    saved,
  };
}
