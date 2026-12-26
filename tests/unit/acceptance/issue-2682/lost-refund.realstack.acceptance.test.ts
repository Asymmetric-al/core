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
  readRows,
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
import { donorScreen } from "./donor-screen";
import { readPrinted, readPrintedLines, receiptWorker } from "./receipt-worker";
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
  const receipts = receiptWorker(db, sample);
  const stripe = createStripeProviderFake();
  let madeAtStripe = "";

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
    await role(db, "service_role");

    const staff = await db.query(
      "select fund_name, amount::int from public.line_based_gift_lines($1,array[$2::uuid]) order by line_number",
      [ours.tenant, given.donation],
    );

    return {
      staff: readRows(staff.rows).map((row) => [row.fund_name, row.amount]),
      donor: await donorScreen(db, donor, given.giver.id),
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
    (await receipts.work()).map((page) => ({
      gift: readPrinted(page)["Gift amount"],
      lines: readPrintedLines(page),
    }));

  const refundsReadAt = async () => ({
    ...(await everybodySees()),
    staffAreTold: await staffRead(),
    free: await freeToRefund(7000),
    aCentMore: await freeToRefund(7001),
    refundOfACentMore: (await refund(secondFinance, 7001)).message,
    printed: await print(),
  });

  const noticeOfIt = async () =>
    (await kit.event(given, "refund", "succeeded", 3000, madeAtStripe)).reduced
      .outcome;

  async function onlyTried<T>(what: () => Promise<T>) {
    await role(db, null);
    await db.query("savepoint tried");
    const answer = await what();
    await role(db, null);
    await db.query("rollback to savepoint tried");

    return answer;
  }

  await kit.correct(finance, gift, "fund_correction", {
    lineId: await kit.lineId(gift, 1),
    fundId: ours.fund,
  });
  const printedFirst = await print();

  const asked = await refund(finance, 3000);
  const operation = readText(readCommand(asked.rows[0]).id);
  const reply = loseAfterActing();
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
  const straightAfter = await refundsReadAt();

  const theRestIsRefunded = await onlyTried(
    async () => (await refund(secondFinance, 7000)).ok,
  );

  const askedAgainTheSameDayAndTold = await onlyTried(async () => {
    await makeDue(db, operation);
    await runWorker(db, operation, stripe);
    await noticeOfIt();

    return await everybodySees();
  });

  stripe.advanceMs(2 * DAY_MS);
  await windowEndsIn(db, operation, -1);
  await makeDue(db, operation);
  await runWorker(db, operation, stripe);
  const twoDaysLater = await refundsReadAt();
  await runWorker(db, operation, stripe);

  const onceStripeAnswered = {
    ...(await everybodySees()),
    printed: await print(),
  };

  const notices = [await noticeOfIt(), await noticeOfIt()];

  return {
    printedFirst,
    straightAfter,
    theRestIsRefunded,
    askedAgainTheSameDayAndTold,
    twoDaysLater,
    onceStripeAnswered,
    notices,
    afterBothNotices: {
      ...(await everybodySees()),
      printed: await print(),
      free: await freeToRefund(7000),
    },
    askedOfStripe: stripe
      .requests()
      .map(
        ({ method, replayed }) => `${method}${replayed ? " (the same)" : ""}`,
      ),
  };
}

const HUNDRED = {
  staff: [
    ["Spring banquet", 6000],
    ["School", 4000],
  ],
  donor: [
    {
      given: 10_000,
      refunded: 0,
      kept: [
        ["Spring banquet", 6000],
        ["School", 4000],
      ],
    },
  ],
};

const SEVENTY = {
  staff: [
    ["Spring banquet", 4200],
    ["School", 2800],
  ],
  donor: [
    {
      given: 10_000,
      refunded: 3000,
      kept: [
        ["Spring banquet", 4200],
        ["School", 2800],
      ],
    },
  ],
};

const UNTIL_STRIPE_ANSWERS = {
  ...HUNDRED,
  free: [4200, 2800],
  aCentMore: "Refund exceeds available balance",
  refundOfACentMore: "Refund exceeds available balance",
  printed: [],
};

tellStory({
  title:
    "a refund of 30.00 succeeds and the reply is lost, after the 60.00 of a 60.00 and 40.00 gift moved to another purpose",
  expected: {
    printedFirst: [
      { gift: "$100.00", lines: ["Spring banquet $60.00", "School $40.00"] },
    ],
    straightAfter: { ...UNTIL_STRIPE_ANSWERS, staffAreTold: [] },
    theRestIsRefunded: true,
    askedAgainTheSameDayAndTold: SEVENTY,
    twoDaysLater: {
      ...UNTIL_STRIPE_ANSWERS,
      staffAreTold: [
        { amount: 3000, state: "parked", refundCheck: "scheduled" },
      ],
    },
    onceStripeAnswered: {
      ...SEVENTY,
      printed: [
        { gift: "$70.00", lines: ["Spring banquet $42.00", "School $28.00"] },
      ],
    },
    notices: ["applied", "applied"],
    afterBothNotices: { ...SEVENTY, printed: [], free: [4200, 2800] },
    askedOfStripe: ["POST", "POST (the same)", "GET"],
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
    straightAfter: { free: [4200, 2800] },
    twoDaysLater: { free: [6000, 4000], refundOfACentMore: undefined },
  },
});
