import type { Client } from "pg";

import type { FileRow } from "@asym/database/types";

import { runMoneySchedule } from "../../../../packages/api/src/donate/money-schedule";
import type { MoneyScheduleRpc } from "../../../../packages/api/src/donate/money-schedule";
import { readRows } from "../issue-2681/postgres-result";
import {
  asCaller,
  existingDonor,
  outcomeOf,
  replica,
} from "../issue-2681/wp8a-rest2a-harness";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { importOffice } from "./import-office";
import { receiptWorker } from "./receipt-worker";
import type { SampleOrganization } from "./sample-organization";
import { tellStory } from "./story";

const OLD_SYSTEM = "old_system";
const GIFTS_IN_A_PART = 5;

interface Work {
  side: Side;
  staff: Staff;
  size: number;
}

async function run(db: Client, sample: SampleOrganization) {
  const { kit, ours, finance, neighbour, neighbourFinance } = sample;
  const receipts = receiptWorker(db, sample);
  const imports = importOffice(db);
  const small: Work = { side: ours, staff: finance, size: 1 };
  const large: Work = { side: neighbour, staff: neighbourFinance, size: 12 };

  const ourPlace = (turns: unknown[]) =>
    turns
      .filter((tenant) => tenant === ours.tenant || tenant === neighbour.tenant)
      .indexOf(ours.tenant) + 1;

  async function importing(work: Work[]) {
    const uploads: { id: string; staff: Staff; tenant: string }[] = [];

    for (const { side, staff, size } of work) {
      const donor = await existingDonor(db, side, { name: "Old Giver" });

      const rows = Array.from(
        { length: size * GIFTS_IN_A_PART },
        (_, index): FileRow => ({
          kind: "gift",
          source: OLD_SYSTEM,
          external_id: `${donor}-${index}`,
          donor_ref: `core:${donor}`,
          gift_date: "2024-03-15",
          currency: "usd",
          amount: "2500",
          is_anonymous: false,
          lines: [
            { kind: "fund", target_ref: `core:${side.fund}`, amount: "2500" },
          ],
        }),
      );

      const id = await imports.upload(staff, OLD_SYSTEM, rows);
      uploads.push({ id, staff, tenant: side.tenant });
    }

    await imports.work();

    for (const { id, staff } of uploads) {
      await imports.confirm(staff, await imports.read(staff, id));
    }

    const written = await imports.work();

    return {
      uploads,
      place: ourPlace(
        written.map((batch) => uploads.find(({ id }) => id === batch)?.tenant),
      ),
    };
  }

  async function giving(work: Work[]) {
    for (const { side, staff, size } of work) {
      for (let gift = 0; gift < size; gift += 1) {
        const { stageId } = await kit.stage(side, staff);
        await replica(
          db,
          "update public.staged_gifts set created_at = created_at - make_interval(hours => $2) where id = $1",
          [stageId, size],
        );
      }
    }
  }

  async function posting() {
    const turns: unknown[] = [];

    const rpc: MoneyScheduleRpc = async (fn, args) => {
      const answer = await receipts.client.rpc(fn, args);

      if (fn === "auto_post_staged_gift") {
        turns.push(...readRows([answer.data]).map((gift) => gift.tenant_id));
      }

      return answer;
    };

    const noProvider = () => {
      throw new Error("Posting asks no payment provider");
    };

    await runMoneySchedule({
      rpc,
      paymentAdapter: noProvider,
      accountReader: noProvider,
    });

    return ourPlace(turns);
  }

  async function printing() {
    await replica(
      db,
      "update public.gift_receipt_files set created_at = created_at - interval '1 day' where tenant_id = $1",
      [neighbour.tenant],
    );
    const already = receipts.printed.length;
    await receipts.work();

    return ourPlace(
      receipts.printed.slice(already).map(({ tenantId }) => tenantId),
    );
  }

  for (const { side, staff } of [small, large]) {
    outcomeOf(
      await asCaller(
        db,
        staff,
        "select public.set_auto_posting_enabled($1,true,'Clean online gifts post themselves') r",
        [side.tenant],
      ),
    );
  }

  await giving([small]);

  const alone = {
    import: (await importing([small])).place,
    posting: await posting(),
    receipt: await printing(),
  };

  await giving([large, small]);
  const both = await importing([large, small]);

  const besideTheNeighbour = {
    import: both.place,
    posting: await posting(),
    receipt: await printing(),
  };

  async function seenOfTheNeighbour(who: Staff) {
    const facts = outcomeOf(
      await asCaller(
        db,
        who,
        `select jsonb_build_object(
           'donors', (select count(*) from public.donors where tenant_id = $1),
           'gifts', (select count(*) from public.posted_gifts where tenant_id = $1),
           'receipts', (select count(*) from public.gift_receipt_facts where tenant_id = $1)
         ) r`,
        [neighbour.tenant],
      ),
    );

    const [upload] = both.uploads;

    const file = await imports
      .read(who, upload?.id ?? "")
      .then(({ state, actual }) => ({ state, added: actual?.created }))
      .catch(String);

    return { ...facts, file };
  }

  return {
    alone,
    besideTheNeighbour,
    theNeighbourSeesOfItself: await seenOfTheNeighbour(neighbourFinance),
    weSeeOfTheNeighbour: await seenOfTheNeighbour(finance),
  };
}

tellStory({
  title: "a busy neighbour",
  expected: {
    alone: { import: 1, posting: 1, receipt: 1 },
    besideTheNeighbour: { import: 2, posting: 2, receipt: 2 },
    theNeighbourSeesOfItself: {
      donors: 13,
      gifts: 72,
      receipts: 12,
      file: { state: "committed", added: 60 },
    },
    weSeeOfTheNeighbour: {
      donors: 0,
      gifts: 0,
      receipts: 0,
      file: "ImportRpcError: Import batch not found",
    },
  },
  run,
  fault: "the posting queue forgets whose gift is whose",
  plant: async (db) => {
    await db.query(`do $$ begin
      execute replace(
        pg_get_functiondef('public.auto_post_due_work(integer,uuid[])'::regprocedure),
        'PARTITION BY g.tenant_id, seen.tried',
        'PARTITION BY seen.tried'
      );
    end $$`);
  },
  expectedWithFault: {
    alone: { import: 1, posting: 1, receipt: 1 },
    besideTheNeighbour: { import: 2, posting: 13, receipt: 2 },
  },
});
