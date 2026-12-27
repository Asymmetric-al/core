import type { Client } from "pg";

import { crmKeptGivingKit } from "./crm-kept-giving-kit";
import { givingKit } from "./staff-report-kit";
import type { GiftLine } from "./staff-report-kit";
import { feeFund, worker } from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";

export function seededRandom(seed: number) {
  let state = seed;

  return () => {
    state = Math.imul(state + 0x6d_2b_79_f5, 1);
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

export async function randomLedger(
  db: Client,
  side: Side,
  actor: Staff,
  options: {
    seed: number;
    gifts: number;
    linked?: boolean;
    secondCurrency?: boolean;
  },
) {
  const random = seededRandom(options.seed);
  const kit = givingKit(db);
  const below = (n: number) => Math.floor(random() * n);

  const pick = <T>(list: readonly T[]) => {
    const value = list[below(list.length)];

    if (value === undefined) {
      throw new Error("Nothing to pick from");
    }

    return value;
  };

  const chance = (share: number) => random() < share;

  const day = () =>
    new Date(Date.UTC(2026, 0, 1 + below(150))).toISOString().slice(0, 10);

  const fee = await feeFund(db, side);

  const workers = [
    await worker(db, side, "standard"),
    await worker(db, side, "sensitive"),
    await worker(db, side, "restricted"),
    await worker(db, side, "high_risk"),
  ];

  const funds = [
    side.fund,
    await kit.fund(side, "General operations", { kind: "organization" }),
    await kit.fund(side, "Water projects", { kind: "organization" }),
    await kit.fund(side, "Field school"),
    await kit.fund(side, "Worker support", { worker: pick(workers) }),
  ];

  const donors = [
    await kit.donor(side, { name: "Ada Giver" }),
    await kit.donor(side, { name: "Ben Giver", organization: "Ben and Co" }),
    await kit.donor(side, { organization: "Hope Church" }),
    await kit.donor(side),
    await kit.donor(side, {
      name: "Cora Private",
      preferences: { defaultAnonymousToPublic: true },
    }),
    await kit.donor(side, {
      name: "Dan Private",
      preferences: { defaultAnonymousToRecipient: true },
    }),
    await kit.donor(side, {
      name: "Eve Named",
      preferences: { defaultAnonymousToPublic: "true" },
    }),
  ];

  const cad = options.secondCurrency
    ? await crmKeptGivingKit(db).cad(side)
    : null;

  const line = (): GiftLine =>
    chance(0.3)
      ? { cents: 1 + below(20_000), missionary: pick(workers) }
      : { cents: 1 + below(20_000), fund: pick(funds) };

  await kit.allowOlderGifts();

  for (let n = 0; n < options.gifts; n += 1) {
    if (chance(0.4)) {
      const amount = below(30_000);

      const gift = await kit.legacyGift(
        side,
        chance(0.1) ? null : pick(donors),
        amount,
        {
          anonymous: chance(0.15),
          currency: cad && chance(0.2) ? "cad" : "usd",
          date: day(),
          fund: chance(0.15) ? null : pick(funds),
          missionary: chance(0.3) ? pick(workers) : null,
          refund: chance(0.2) ? below(amount + 500) : 0,
          status: pick([
            "completed",
            "completed",
            " Succeeded ",
            "success",
            "pending",
            "refunded",
          ]),
        },
      );

      for (let c = below(4); c > 0; c -= 1) {
        await kit.correctLegacy(
          side,
          gift,
          pick([
            { amountCents: below(40_000) },
            { fundId: pick(funds) },
            { fundId: null, missionaryId: pick(workers) },
            { paymentStatus: pick(["completed", "refunded", "failed"]) },
            { designationLines: [] },
            ...(cad ? [{ currency: pick(["CAD ", "usd", "zzz", null]) }] : []),
            {
              designationLines: Array.from(
                { length: 1 + below(4) },
                (_, i) => ({
                  id: String(i),
                  amountCents: below(900) - 100,
                  fundId: chance(0.2) ? null : pick(funds),
                  missionaryId: chance(0.3) ? pick(workers) : null,
                }),
              ),
            },
          ]),
          chance(0.15) ? "reversed" : "applied",
        );
      }

      if (options.linked && chance(0.15)) {
        await kit.gift(side, pick(donors), day(), [line()], { donation: gift });
      }

      continue;
    }

    const abroad = cad !== null && chance(0.25);

    const lines = abroad
      ? [{ cents: 1 + below(20_000) }]
      : Array.from({ length: 1 + below(3) }, line);

    const withFee = !abroad && chance(0.3);

    const gift = await kit.gift(
      side,
      pick(donors),
      day(),
      withFee ? [...lines, { cents: 1 + below(300), fee: true }] : lines,
      {
        anonymous: chance(0.2),
        books: abroad ? (cad ?? undefined) : undefined,
        imported: chance(0.2),
      },
    );

    if (chance(0.5)) {
      continue;
    }

    const at = below(lines.length);
    const left = lines.map((each) => each.cents);
    const kept = left[at] ?? 0;

    if (chance(0.5)) {
      const refunded = chance(0.5) ? kept : 1 + below(kept);
      await kit.refund(gift, refunded, at);
      left[at] = kept - refunded;

      if (chance(0.4)) {
        const back = 1 + below(refunded);
        await kit.reinstate(gift, back, at);
        left[at] += back;
      }
    }

    if (chance(0.3)) {
      for (const [index, cents] of left.entries()) {
        if (cents > 0) {
          await kit.book(gift, "void", -cents, index);
        }
      }
    }

    if (!abroad && chance(0.4)) {
      await kit.moveFund(
        side,
        actor,
        gift,
        pick(funds),
        pick(funds.filter((id) => id !== fee)),
        at,
      );
    }

    if (chance(0.4)) {
      await kit.succeed(side, actor, gift, "anonymity_correction", {
        anonymous: chance(0.5),
      });
    }

    if (chance(0.1)) {
      await kit.succeed(side, actor, gift, "imported_void");
    }
  }

  return { cad, donors, funds, workers };
}
