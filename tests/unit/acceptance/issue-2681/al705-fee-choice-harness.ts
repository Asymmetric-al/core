import type { Client } from "pg";
import { expect } from "vitest";
import { z } from "zod";

import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import { readCommand, readRow, readText } from "./postgres-result";
import {
  admitHosts,
  asCaller,
  begin,
  feeFund,
  guestContact,
  outcomeOf,
  role,
  signedInStep,
  verifiedActor,
} from "./wp8a-rest2a-harness";

import type { Staff } from "./wp8a-rest2a-harness";

export const MIGRATION = "20270357366783_al705_fee_choice.sql";

export const NEXT_MIGRATION = "20270357366784_al695_missionary_words.sql";

export const LINE_CONTROLS = "20270357366961_al812_monthly_line_controls.sql";

export const DEFAULT = { choice: "optional_opt_out", rate_bps: 290 };

export const SAVE_SQL =
  "select public.set_card_fee_setting($1,$2,$3,$4,$5) as r";

export const READ_SQL = "select public.read_card_fee_setting($1) as r";

export const REASON = "The board decided on 12 March";

export type Choice = "off" | "optional_opt_in" | "optional_opt_out";

export type Request = {
  cents: number;
  fee: number;
  rate?: number;
  key?: string;
};

export const savedSetting = z.object({
  choice: z.string(),
  rate_bps: z.number(),
  revision: z.number(),
});

export function feeChoiceKit(db: Client) {
  const kit = monthlyKit(db);

  const world = async () => {
    const seeded = await kit.world();
    const actor = verifiedActor();
    await kit.rows(
      "insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())",
      [actor.user_id, actor.email],
    );
    await feeFund(db, seeded.A);
    await feeFund(db, seeded.B);

    return {
      ...seeded,
      hosts: await admitHosts(db, seeded.A),
      hostsB: await admitHosts(db, seeded.B),
      fund: await kit.orgFund(seeded.A, { name: "Clean water" }),
      actor,
      contact: guestContact(),
      giver: await kit.newGiver(seeded.A),
    };
  };

  type World = Awaited<ReturnType<typeof world>>;

  const read = async (who: Staff) =>
    savedSetting.parse(
      outcomeOf(await asCaller(db, who, READ_SQL, [who.tenant])),
    );

  const save = async (who: Staff, choice: Choice, rate: number) => {
    const { revision } = await read(who);

    return outcomeOf(
      await asCaller(db, who, SAVE_SQL, [
        who.tenant,
        choice,
        rate,
        revision,
        REASON,
      ]),
    );
  };

  const oneTime = (w: World, { cents, fee, rate, key }: Request) => ({
    key,
    fee,
    lines: [{ fund: w.fund, amount: cents }],
    contact:
      rate === undefined
        ? w.contact
        : { ...w.contact, shown_card_rate_bps: rate },
  });

  const monthly = async (
    w: World,
    { cents, fee, rate, key }: Request,
    guestHost?: string,
  ) =>
    (
      await kit.enter(w.A, [{ fund: w.fund, cents }], {
        giver: w.giver,
        coverFees: fee > 0,
        cardRateBps: rate,
        key,
        guestHost,
      })
    ).result;

  const giftAmounts = (id: string) =>
    kit.saved(
      `select jsonb_build_object('cents',amount::int,'fee',is_fee_cover) as v
         from public.donation_intake_lines where donation_id=$1 order by line_number`,
      id,
    );

  const monthlyAmounts = (id: string) =>
    kit.saved(
      `select jsonb_build_object('cents',t.amount_cents::int,'fee',l.is_fee_cover) as v
         from public.recurring_lines l join public.recurring_line_terms t on t.line_id=l.id
        where l.group_id=$1 order by l.line_num,t.version_num`,
      id,
    );

  const WAYS = [
    {
      way: "a guest's one-time gift",
      give: (w: World, request: Request) =>
        begin(db, { host: w.hosts.site, ...oneTime(w, request) }),
      id: "donation_id",
      amounts: giftAmounts,
    },
    {
      way: "a signed-in one-time gift",
      give: (w: World, request: Request) =>
        signedInStep(
          db,
          { host: w.hosts.home, actor: w.actor, ...oneTime(w, request) },
          "checked_begin",
          { repeat_check: "clear" },
        ),
      id: "donation_id",
      amounts: giftAmounts,
    },
    {
      way: "a guest's monthly gift",
      give: (w: World, request: Request) => monthly(w, request, w.hosts.site),
      id: "group_id",
      amounts: monthlyAmounts,
    },
    {
      way: "a signed-in monthly gift",
      give: (w: World, request: Request) => monthly(w, request),
      id: "group_id",
      amounts: monthlyAmounts,
    },
  ] as const;

  type Way = (typeof WAYS)[number];

  const given = async (way: Way, w: World, request: Request) => {
    const answer = await way.give(w, request);
    expect(answer.ok, answer.message).toBe(true);
    const command = readCommand(answer.rows[0]);
    const id = readText(command[way.id]);

    return {
      id,
      outcome: command.outcome,
      amounts: await way.amounts(id),
    };
  };

  const amountsOf = (cents: number, fee: number) =>
    fee > 0
      ? [
          { cents, fee: false },
          { cents: fee, fee: true },
        ]
      : [{ cents, fee: false }];

  const everythingSaved = async (tenant: string) =>
    await kit.rows(
      `select (select count(*)::int from public.donations where tenant_id=$1) as gifts,
              (select count(*)::int from public.donation_intake_lines where tenant_id=$1) as lines,
              (select count(*)::int from public.donation_intake_contacts where tenant_id=$1) as contacts,
              (select count(*)::int from public.donation_intake_requests where tenant_id=$1) as keys,
              (select count(*)::int from public.donation_saga_outbox where tenant_id=$1) as payments,
              (select count(*)::int from public.recurring_groups where tenant_id=$1) as monthly,
              (select count(*)::int from public.recurring_lines where tenant_id=$1) as monthly_lines,
              (select count(*)::int from public.recurring_provider_ops where tenant_id=$1) as monthly_payments`,
      [tenant],
    );

  const refusesAndSavesNothing = async (
    way: Way,
    w: World,
    request: Request,
  ) => {
    const before = await everythingSaved(w.A.tenant);
    await expect(way.give(w, request)).resolves.toMatchObject({
      ok: false,
      code: "22023",
      message: "fee_changed",
    });
    await expect(everythingSaved(w.A.tenant)).resolves.toEqual(before);
  };

  const onCheckout = async (host: string) => {
    await role(db, "service_role");

    const { rows } = await db.query(
      "select public.checkout_card_fee($1) as fee",
      [host],
    );

    await role(db, null);

    return readRow(rows[0]).fee;
  };

  const amountsOfDonation = async (donation: string) =>
    (await giftAmounts(donation)).map(
      (line) => z.object({ cents: z.number() }).parse(line).cents,
    );

  return {
    kit,
    world,
    read,
    save,
    oneTime,
    monthly,
    giftAmounts,
    monthlyAmounts,
    WAYS,
    given,
    amountsOf,
    everythingSaved,
    refusesAndSavesNothing,
    onCheckout,
    amountsOfDonation,
  };
}

export type FeeChoiceWorld = Awaited<
  ReturnType<ReturnType<typeof feeChoiceKit>["world"]>
>;
