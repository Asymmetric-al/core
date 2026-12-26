import type { Client } from "pg";
import { expect } from "vitest";

import type { DeductibilityAnswer } from "../../../../packages/api/src/receipts/deductibility";
import { readRow, readText } from "../issue-2681/postgres-result";
import { asCaller, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { readPrinted, receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const BANQUET_SEAT: DeductibilityAnswer = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 3012,
  quid_pro_quo: "A banquet seat",
};

const NOTHING: DeductibilityAnswer = {
  deductibility_policy: "fully_deductible",
};

const seen = (html: string) => {
  const printed = readPrinted(html);

  return {
    gift: printed["Gift amount"],
    deductible: printed["Tax-deductible amount"],
    received: printed["Goods or services received"] ?? "",
    saysNothingWasGiven: /no goods or services/iu.test(html),
  };
};

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, neighbour, neighbourFinance } = sample;
  const worker = receiptWorker(db, sample);

  const give = async (side: Side, who: Staff, amount: number) =>
    await kit.stage(side, who, { lines: [{ amount }] });

  type Given = Awaited<ReturnType<typeof give>>;

  const post = async (given: Given) =>
    (await kit.approve(given)).posted_gift_id;

  async function answer(who: Staff, given: Given, what: DeductibilityAnswer) {
    const [line] = await kit.rows(
      "select id from public.donation_intake_lines where donation_id=$1",
      [given.donation],
    );

    const { ok, code, message } = await asCaller(
      db,
      who,
      "select public.set_gift_line_deductibility($1,$2,$3::jsonb,'Asked the donor') r",
      [who.tenant, readRow(line).id, JSON.stringify(what)],
    );

    await role(db, null);

    return ok ? "answered" : `${code} ${message}`;
  }

  const print = async () => (await worker.work()).map(seen);

  const banquet = await give(ours, finance, 27_537);
  const gift = await post(banquet);
  await post(await give(neighbour, neighbourFinance, 27_537));
  const whileNobodyHasAnswered = await print();

  const neighbourAnswers = await answer(
    neighbourFinance,
    banquet,
    BANQUET_SEAT,
  );

  const financeAnswers = await answer(finance, banquet, BANQUET_SEAT);
  const onceAnswered = await print();

  const donor = await kit.login(ours, banquet.giver.id);

  const opened = await asCaller(
    db,
    donor,
    "select storage_key from public.donor_own_receipt_file_download($1)",
    [gift],
  );

  const donorOpens = opened.rows.map((row) =>
    seen(worker.stored.get(readText(row.storage_key)) ?? ""),
  );

  await post(await give(ours, finance, 4163));
  const smallAndUnanswered = await print();

  const plain = await give(ours, finance, 9876);
  await answer(finance, plain, NOTHING);
  await post(plain);
  const answeredWithNothing = await print();

  return {
    whileNobodyHasAnswered,
    neighbourAnswers,
    financeAnswers,
    onceAnswered,
    donorOpens,
    smallAndUnanswered,
    answeredWithNothing,
  };
}

const THE_BANQUET_RECEIPT = {
  gift: "$275.37",
  deductible: "$245.25",
  received: expect.stringMatching(
    /following: A banquet seat\. .* \$30\.12\./u,
  ) as unknown,
  saysNothingWasGiven: false,
};

tellStory({
  title: "a banquet seat, 275.37 with a seat worth 30.12",
  expected: {
    whileNobodyHasAnswered: [],
    neighbourAnswers: "P0002 gift_line_not_found",
    financeAnswers: "answered",
    onceAnswered: [THE_BANQUET_RECEIPT],
    donorOpens: [THE_BANQUET_RECEIPT],
    smallAndUnanswered: [
      {
        gift: "$41.63",
        deductible: "$41.63",
        received: "",
        saysNothingWasGiven: false,
      },
    ],
    answeredWithNothing: [
      {
        gift: "$98.76",
        deductible: "$98.76",
        received: expect.stringMatching(/^No goods or services/u) as unknown,
        saysNothingWasGiven: true,
      },
    ],
  },
  run,
  fault: "a gift nobody has answered for counts as answered",
  plant: async (db) => {
    await db.query(`
      create function private.planted_answer() returns trigger
      language plpgsql security definer set search_path = '' as $$
      begin
        new.lines_snapshot := pg_catalog.replace(
          new.lines_snapshot::text, '"is_confirmed": false', '"is_confirmed": true')::jsonb;
        return new;
      end $$;
      create trigger aa_planted_answer before insert on public.gift_receipt_facts
        for each row execute function private.planted_answer()`);
  },
  expectedWithFault: {
    whileNobodyHasAnswered: [
      { gift: "$275.37", saysNothingWasGiven: true },
      { gift: "$275.37", saysNothingWasGiven: true },
    ],
    smallAndUnanswered: [{ gift: "$41.63", saysNothingWasGiven: true }],
  },
});
