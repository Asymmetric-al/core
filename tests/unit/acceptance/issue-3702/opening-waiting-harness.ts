import type { Client } from "pg";

import { dayIn, noonOf } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { givingKit } from "./openings-harness";
import { booksOpenedWith, chargeOf, processorFor } from "./payouts-harness";

export const CHARGED = dayIn(-4, 28);

type Payment = Pick<Gift, "stage">;

interface Amounts {
  opening: number;
  waiting: number[];
  posted: number[];
}

export async function opensWith(
  db: Client,
  { opening, waiting, posted }: Amounts,
) {
  const giving = givingKit(db);
  const inTime: Gift[] = [];
  const stages: Payment[] = [];

  const books = await booksOpenedWith(db, {
    processor: { water: opening },
    meanwhile: async ({ org, water }) => {
      for (const amount of posted) {
        inTime.push(
          await giving.posted(org, noonOf(CHARGED), [{ fund: water, amount }]),
        );
      }

      for (const amount of waiting) {
        stages.push({
          stage: await giving.given(org, noonOf(CHARGED), [
            { fund: water, amount },
          ]),
        });
      }
    },
  });

  const processor = processorFor(db, books.org);

  const postedCharges = inTime.map((one, place) =>
    chargeOf(one, CHARGED, posted[place] ?? 0, 0),
  );

  const charges = stages.map((one, place) =>
    chargeOf(one, CHARGED, waiting[place] ?? 0, 0),
  );

  await processor.counts(...postedCharges, ...charges);

  return { org: books.org, processor };
}
