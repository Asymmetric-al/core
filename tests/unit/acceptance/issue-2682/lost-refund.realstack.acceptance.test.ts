import { randomUUID } from "node:crypto";

import type { Client } from "pg";
import { z } from "zod";

import {
  createStripeProviderFake,
  loseAfterActing,
} from "../../../fixtures/stripe-provider-fake";
import {
  readCommand,
  readRowId,
  readText,
} from "../issue-2681/postgres-result";
import {
  asCaller,
  makeDue,
  role,
  windowEndsIn,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Staff } from "../issue-2681/wp8a-rest2a-harness";
import { runWorker } from "../issue-2681/wp8a-p2r2a-worker";
import { readPrinted, receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const DAY_MS = 86_400_000;

const refundsInDoubt = z.object({
  items: z.array(
    z.object({
      amount: z.number(),
      state: z.string(),
      refundCheck: z.string().optional(),
    }),
  ),
});

const offered = z.object({
  lines: z.array(z.object({ availableCents: z.number() })),
});

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, secondFinance } = sample;
  const receipts = receiptWorker(db);
  const stripe = createStripeProviderFake();

  const purpose = async (name: string) =>
    readRowId(
      (
        await kit.rows(
          "insert into public.funds(tenant_id,legal_entity_id,name,public_visibility) values ($1,$2,$3,'direct_link_only') returning id",
          [ours.tenant, ours.entity, name],
        )
      )[0],
    );

  await role(db, null);
  await db.query(
    "insert into private.staff_refund_activation(tenant_id) values($1)",
    [ours.tenant],
  );

  const given = await kit.stage(ours, finance, {
    lines: [
      { amount: 6000, fund: await purpose("Wells") },
      { amount: 4000, fund: await purpose("School") },
    ],
  });

  const { posted_gift_id: gift } = await kit.approve(given);
  const donor = await kit.login(ours, given.giver.id);

  async function everybodySees() {
    const { staff, portal, portalLedger, receipt } = await kit.everywhere(
      ours,
      gift,
      given.donation,
      given.giver.id,
      donor.user,
    );

    const purposes = await kit.rows(
      "select fund_name as name from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
      [ours.tenant, given.donation],
    );

    return {
      purposes: purposes.map(({ name }) => name),
      staff,
      donor: portal,
      donorHistory: portalLedger,
      receipt,
    };
  }

  const refund = async (who: Staff, cents: number) =>
    await asCaller(
      db,
      who,
      "select public.apply_posted_gift_item($1,$2,'refund',$3,$4,'The donor asked for it',true) r",
      [
        gift,
        randomUUID(),
        { amountCents: cents },
        await kit.revision(ours.tenant, gift),
      ],
    );

  async function freeToRefund(cents: number) {
    const answer = await asCaller(
      db,
      secondFinance,
      "select public.preview_posted_gift_split($1,$2,'refund',$3) r",
      [gift, await kit.revision(ours.tenant, gift), cents],
    );

    return answer.ok
      ? offered
          .parse(readCommand(answer.rows[0]))
          .lines.map(({ availableCents }) => availableCents)
      : answer.message;
  }

  async function staffRead() {
    const page = await asCaller(
      db,
      finance,
      "select public.parked_provider_work(null,null,50) r",
    );

    return refundsInDoubt.parse(readCommand(page.rows[0])).items;
  }

  const print = async () =>
    (await receipts.work()).map((page) => readPrinted(page)["Gift amount"]);

  await kit.correct(finance, gift, "fund_correction", {
    lineId: await kit.lineId(gift, 1),
    fundId: ours.fund,
  });
  const printedFirst = await print();

  const asked = await refund(finance, 3000);
  const operation = readText(readCommand(asked.rows[0]).id);
  const reply = loseAfterActing();
  let madeAtStripe = "";

  stripe.script({
    run: async (call) =>
      await reply.run({
        ...call,
        act: () => {
          const made = call.act();
          madeAtStripe = made.id;

          return made;
        },
      }),
  });
  await runWorker(db, operation, stripe);
  stripe.advanceMs(2 * DAY_MS);
  await windowEndsIn(db, operation, -1);
  await makeDue(db, operation);
  await runWorker(db, operation, stripe);

  const untilStripeAnswers = {
    ...(await everybodySees()),
    staffRead: await staffRead(),
    free: await freeToRefund(7000),
    aCentMore: await freeToRefund(7001),
    aCentMoreIsTaken: (await refund(secondFinance, 7001)).ok,
    printed: await print(),
  };

  await runWorker(db, operation, stripe);

  const onceStripeAnswered = {
    ...(await everybodySees()),
    printed: await print(),
  };

  await kit.event(given, "refund", "succeeded", 3000, madeAtStripe);
  await kit.event(given, "refund", "succeeded", 3000, madeAtStripe);

  return {
    printedFirst,
    untilStripeAnswers,
    onceStripeAnswered,
    afterTwoNoticesOfIt: {
      ...(await everybodySees()),
      printed: await print(),
      free: await freeToRefund(7000),
    },
    refundsAtStripe: stripe
      .requests()
      .filter(({ method, path }) => method === "POST" && path === "/v1/refunds")
      .map(({ body }) => body.amount),
  };
}

const HUNDRED = {
  purposes: ["Spring banquet", "School"],
  staff: [6000, 4000],
  donor: [6000, 4000],
  donorHistory: [6000, 4000],
  receipt: [6000, 4000],
};

const SEVENTY = {
  purposes: ["Spring banquet", "School"],
  staff: [4200, 2800],
  donor: [4200, 2800],
  donorHistory: [4200, 2800],
  receipt: [4200, 2800],
};

tellStory({
  title:
    "a refund of 30.00 succeeds and the reply is lost, after the 60.00 of a 60.00 and 40.00 gift moved to another purpose",
  expected: {
    printedFirst: ["$100.00"],
    untilStripeAnswers: {
      ...HUNDRED,
      staffRead: [{ amount: 3000, state: "parked", refundCheck: "scheduled" }],
      free: [4200, 2800],
      aCentMore: "Refund exceeds available balance",
      aCentMoreIsTaken: false,
      printed: [],
    },
    onceStripeAnswered: { ...SEVENTY, printed: ["$70.00"] },
    afterTwoNoticesOfIt: { ...SEVENTY, printed: [], free: [4200, 2800] },
    refundsAtStripe: ["3000"],
  },
  run,
  fault: "a lost reply lets go of the money the refund holds",
  plant: async (db) => {
    await db.query(`
      create function private.planted_release() returns trigger
      language plpgsql security definer set search_path = '' as $$
      begin
        update private.posted_refund_reservations set state = 'released'
         where operation_id = new.id and state = 'held';
        return null;
      end $$;
      create trigger zz_planted_release after update on public.donation_saga_outbox
        for each row when (new.request_kind = 'refund' and new.status = 'parked')
        execute function private.planted_release()`);
  },
  expectedWithFault: {
    untilStripeAnswers: { free: [6000, 4000], aCentMoreIsTaken: true },
  },
});
