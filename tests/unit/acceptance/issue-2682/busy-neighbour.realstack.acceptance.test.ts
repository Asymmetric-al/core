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
  const small: Work = { side: ours, staff: finance, size: 2 };
  const large: Work = { side: neighbour, staff: neighbourFinance, size: 12 };

  const ourPlaces = (turns: unknown[]) =>
    turns
      .filter((tenant) => tenant === ours.tenant || tenant === neighbour.tenant)
      .flatMap((tenant, index) => (tenant === ours.tenant ? [index + 1] : []));

  const fileSeenBy = async (who: Staff, id = "") =>
    await imports
      .read(who, id)
      .then(({ state, actual }) => ({ state, added: actual?.created }))
      .catch(String);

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
      places: ourPlaces(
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

    return ourPlaces(turns);
  }

  async function printing() {
    await replica(
      db,
      "update public.gift_receipt_files set created_at = created_at - interval '1 day' where tenant_id = $1",
      [neighbour.tenant],
    );
    const already = receipts.printed.length;
    await receipts.work();

    return ourPlaces(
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
  const first = await importing([small]);

  const alone = {
    imports: first.places,
    file: await fileSeenBy(finance, first.uploads[0]?.id),
    posting: await posting(),
    receipts: await printing(),
  };

  await giving([large, small]);
  const both = await importing([large, small]);
  const [theirFile, ourFile] = both.uploads;

  const besideTheNeighbour = {
    imports: both.places,
    file: await fileSeenBy(finance, ourFile?.id),
    posting: await posting(),
    receipts: await printing(),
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

    return { ...facts, file: await fileSeenBy(who, theirFile?.id) };
  }

  return {
    alone,
    besideTheNeighbour,
    theNeighbourSeesOfItself: await seenOfTheNeighbour(neighbourFinance),
    weSeeOfTheNeighbour: await seenOfTheNeighbour(finance),
  };
}

const OUR_FILE = { state: "committed", added: 10 };

const ALONE = {
  imports: [1, 2],
  file: OUR_FILE,
  posting: [1, 2],
  receipts: [1, 2],
};

const EVERY_OTHER_TURN = {
  imports: [2, 4],
  file: OUR_FILE,
  posting: [2, 4],
  receipts: [2, 4],
};

tellStory({
  title:
    "a busy neighbour imports, posts and prints a great deal, and we still get every other turn",
  expected: {
    alone: ALONE,
    besideTheNeighbour: EVERY_OTHER_TURN,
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
    alone: ALONE,
    besideTheNeighbour: { ...EVERY_OTHER_TURN, posting: [13, 14] },
  },
});
