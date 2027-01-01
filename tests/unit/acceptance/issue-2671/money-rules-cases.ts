import * as fc from "fast-check";

import {
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "../../../../packages/api/src/donate/fee-policy";
import type { Side, Staff } from "../issue-2681/wp8a-rest2a-harness";

import type {
  Footprint,
  StoredLine,
  StoredDonation,
  ReviewState,
} from "./money-rules-rows";

export const SEED = 20_261_204;
export const GIFT_RUNS = 400;
export const REVIEW_RUNS = 120;
export const CONSTRUCTED_GIFTS = 54;
export const { min: LEAST, max: MOST } = USD_GIFT_BOUNDS_CENTS;

type Entity = "first" | "second";

type Caller = "guest" | "signed_in";

type FeeKind = "none" | "quoted" | "largest" | "above" | "arbitrary";

type Target = { fund?: string; missionary?: string; entity: Entity };

type GiftLine = { target: Target; amount: number };

export type World = {
  side: Side;
  other: Side;
  host: string;
  home: string;
  giver: { user_id: string; email: string; email_confirmed: boolean };
  reviewer: Staff;
  entityId: Record<Entity, string>;
  account: Record<Entity, string>;
  feeFund: Record<Entity, string>;
  targets: {
    first: [Target, Target, Target, Target];
    second: [Target, Target, Target];
  };
};

type Rule =
  | "a line is not a positive amount"
  | "the lines name two legal entities"
  | "the fee cover is negative or above six percent of the donor's lines plus 100 cents"
  | "the amount charged is outside the fee policy's bounds"
  | "no donor line"
  | "the lines do not sum to the amount charged"
  | "the fee-cover line is not the intake's";

export type Owed = { accept: boolean; broken: Rule[] };

export type GiftCase = {
  label: string;
  caller: Caller;
  lines: GiftLine[];
  fee: number;
  feeKind: FeeKind;
};

export type GiftSeen = {
  accepted: boolean;
  refusal: string | null;
  charged: number | null;
  donation: StoredDonation | null;
  lines: StoredLine[];
  before: Footprint;
  after: Footprint;
};

type Edit =
  | "redesignate"
  | "sum_low"
  | "sum_high"
  | "fee_changed"
  | "fee_moved"
  | "fee_doubled"
  | "fee_added"
  | "other_entity";

type Element = {
  fund_id?: string;
  missionary_id?: string;
  amount: number;
  entity: Entity;
  fee: boolean;
};

export type Staged = {
  id: string;
  amount: number;
  entity: Entity;
  fee: number;
  observed: { charged: number; staged: number; entityId: string };
  revision: string;
  intakeLines: StoredLine[];
  stagedLines: StoredLine[];
  stagedAtCommit: string | null;
};

export type ReviewCase = { label: string; edit: Edit; elements: Element[] };

export type GiftState = {
  gift: ReviewState;
  lines: StoredLine[];
  counts: Footprint;
  reviewAudit: number;
  reviewCommands: number;
};

type WriteSeen = {
  stage: "accepted" | "call" | "commit";
  refusal: string | null;
  before: GiftState;
  after: GiftState;
};

export type ReviewSeen = {
  gift: Staged;
  review: ReviewCase;
  owed: Owed;
  command: WriteSeen & { writes: string[] };
  direct: WriteSeen & { deleteRefusal: string | null };
};

export const largestFee = (gift: number) => Math.floor((gift * 6) / 100) + 100;

const quotedFee = (gift: number) =>
  quoteGiftProcessingFee({
    giftAmountCents: gift,
    coverFees: true,
    paymentMethod: "card",
  }).coverAmountCents;

export const total = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);

const outside = (cents: number) => cents < LEAST || cents > MOST;

export function planGift(c: GiftCase): Owed {
  const broken: Rule[] = [];
  const gift = total(c.lines.map((l) => l.amount));

  if (c.lines.some((l) => l.amount < 1)) {
    broken.push("a line is not a positive amount");
  }

  if (new Set(c.lines.map((l) => l.target.entity)).size > 1) {
    broken.push("the lines name two legal entities");
  }

  if (c.fee < 0 || c.fee > largestFee(gift)) {
    broken.push(
      "the fee cover is negative or above six percent of the donor's lines plus 100 cents",
    );
  }

  if (outside(gift + c.fee)) {
    broken.push("the amount charged is outside the fee policy's bounds");
  }

  return { accept: broken.length === 0, broken };
}

export function planAllocations(
  gift: Staged,
  elements: Element[],
  world: World,
): Owed {
  const broken: Rule[] = [];

  if (elements.some((e) => e.amount < 1)) {
    broken.push("a line is not a positive amount");
  }

  if (elements.some((e) => e.entity !== gift.entity)) {
    broken.push("the lines name two legal entities");
  }

  if (elements.every((e) => e.fee)) {
    broken.push("no donor line");
  }

  if (total(elements.map((e) => e.amount)) !== gift.amount) {
    broken.push("the lines do not sum to the amount charged");
  }

  const fees = elements.filter((e) => e.fee);

  const [fee] = fees;

  const keptFee =
    gift.fee === 0
      ? fees.length === 0
      : fees.length === 1 &&
        fee !== undefined &&
        fee.fund_id === world.feeFund[gift.entity] &&
        fee.amount === gift.fee;

  if (!keptFee) {
    broken.push("the fee-cover line is not the intake's");
  }

  return { accept: broken.length === 0, broken };
}

function split(cents: number, weights: number[]): number[] {
  const used = weights.slice(0, Math.max(1, Math.min(weights.length, cents)));
  const spare = cents - used.length;
  const weight = total(used);
  const shares = used.map((w) => 1 + Math.floor((spare * w) / weight));
  const [first] = shares;

  if (first === undefined) {
    throw new RangeError("A gift split needs at least one weight");
  }

  shares[0] = first + (cents - total(shares));

  return shares;
}

function largestGiftCharging(charged: number, feeAt: (gift: number) => number) {
  if (1 + feeAt(1) > charged) {
    return 1;
  }

  let low = 1;
  let high = charged;

  while (low < high) {
    const mid = Math.ceil((low + high) / 2);

    if (mid + feeAt(mid) <= charged) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }

  return low;
}

const flip = (e: Entity): Entity => (e === "first" ? "second" : "first");

const weighted = <T>(...options: [fc.Arbitrary<T>, number][]) =>
  fc.oneof(...options.map(([arbitrary, weight]) => ({ arbitrary, weight })));

export const EDGES = [LEAST - 1, LEAST, LEAST + 1, MOST - 1, MOST, MOST + 1];

export const rawGift = fc.record({
  caller: fc.constantFrom<Caller>("guest", "signed_in"),
  anchor: fc.constantFrom<"gift" | "charged">("gift", "charged"),
  cents: weighted<number>(
    [fc.constantFrom(...EDGES), 3],
    [fc.integer({ min: 1, max: 2000 }), 2],
    [fc.integer({ min: 1, max: MOST + 1000 }), 3],
  ),
  feeKind: fc.constantFrom<FeeKind>(
    "none",
    "quoted",
    "largest",
    "above",
    "arbitrary",
  ),
  arbitraryFee: fc.integer({ min: 0, max: 6000 }),
  weights: fc.array(fc.integer({ min: 1, max: 1000 }), {
    minLength: 1,
    maxLength: 5,
  }),
  picks: fc.array(fc.nat({ max: 99 }), { minLength: 6, maxLength: 6 }),
  entity: fc.constantFrom<Entity>("first", "second"),
  stray: weighted<number | null>(
    [fc.constant(null), 7],
    [fc.nat({ max: 4 }), 3],
  ),
  zeroLine: weighted<boolean>([fc.constant(false), 9], [fc.constant(true), 1]),
});

type RawGift = typeof rawGift extends fc.Arbitrary<infer T> ? T : never;

function feeAtFor(kind: FeeKind, arbitrary: number) {
  return (gift: number) => {
    if (kind === "none") {
      return 0;
    }

    if (kind === "quoted") {
      return quotedFee(gift);
    }

    if (kind === "largest") {
      return largestFee(gift);
    }

    if (kind === "above") {
      return largestFee(gift) + 1;
    }

    return arbitrary;
  };
}

function pickedTarget(pool: Target[], pick: number | undefined) {
  if (pick === undefined) {
    throw new RangeError("No target pick for this gift line");
  }

  const target = pool[pick % pool.length];

  if (target === undefined) {
    throw new RangeError("No gift target at the generated index");
  }

  return target;
}

export function generatedGift(
  world: World,
  raw: RawGift,
  label: string,
): GiftCase {
  const feeAt = feeAtFor(raw.feeKind, raw.arbitraryFee);

  const gift =
    raw.anchor === "gift" ? raw.cents : largestGiftCharging(raw.cents, feeAt);

  const amounts = split(gift, raw.weights.slice(0, raw.zeroLine ? 4 : 5));

  const lines = amounts.map((amount, i) => {
    const entity =
      raw.stray !== null && i === raw.stray % amounts.length
        ? flip(raw.entity)
        : raw.entity;

    const pool = world.targets[entity];

    return { target: pickedTarget(pool, raw.picks[i]), amount };
  });

  if (raw.zeroLine) {
    const pool = world.targets[raw.entity];
    lines.push({ target: pickedTarget(pool, raw.picks[5]), amount: 0 });
  }

  return {
    label,
    caller: raw.caller,
    lines,
    fee: feeAt(gift),
    feeKind: raw.feeKind,
  };
}

export function constructedGifts(world: World): GiftCase[] {
  const [fund, listed, workerFund, worker] = world.targets.first;
  const [secondFund, secondWorkerFund, secondWorker] = world.targets.second;

  const one = (amount: number, target = fund): GiftLine[] => [
    { target, amount },
  ];

  const cases: Omit<GiftCase, "caller">[] = [
    {
      label: "fee at the bound of 10,000",
      lines: one(10_000),
      fee: 600,
      feeKind: "largest",
    },
    {
      label: "fee one cent above the bound of 10,000",
      lines: one(10_000),
      fee: 601,
      feeKind: "above",
    },
    {
      label: "fee at the bound of 59 (102.95)",
      lines: one(59),
      fee: 102,
      feeKind: "largest",
    },
    {
      label: "fee one cent above the bound of 59",
      lines: one(59),
      fee: 103,
      feeKind: "above",
    },
    {
      label: "fee at the bound of 60 (103)",
      lines: one(60),
      fee: 103,
      feeKind: "largest",
    },
    {
      label: "fee one cent above the bound of 60",
      lines: one(60),
      fee: 104,
      feeKind: "above",
    },
    {
      label: "fee at the bound of 95,000,000",
      lines: one(95_000_000, listed),
      fee: 4_750_100,
      feeKind: "largest",
    },
    {
      label: "fee one cent above the bound of 95,000,000",
      lines: one(95_000_000, listed),
      fee: 4_750_101,
      feeKind: "above",
    },
    {
      label: "the card quote on 10,000",
      lines: one(10_000, worker),
      fee: quotedFee(10_000),
      feeKind: "quoted",
    },
    {
      label: "the card quote on the minimum",
      lines: one(LEAST, workerFund),
      fee: quotedFee(LEAST),
      feeKind: "quoted",
    },
    ...EDGES.map((cents) => ({
      label: `amount charged ${cents} with no fee`,
      lines: [
        { target: fund, amount: cents - Math.floor(cents / 2) },
        { target: worker, amount: Math.floor(cents / 2) },
      ],
      fee: 0,
      feeKind: "none" as const,
    })),
    ...EDGES.map((charge) => {
      const fee = charge <= LEAST + 1 ? 10 : 1000;
      const otherTarget = charge === MOST - 1 ? worker : fund;

      return {
        label: `amount charged ${charge} with fee cover`,
        lines: one(charge - fee, charge === MOST ? workerFund : otherTarget),
        fee,
        feeKind: "arbitrary" as const,
      };
    }),
    {
      label: "lines of two legal entities, everything else within the rules",
      lines: [
        { target: fund, amount: 6000 },
        { target: secondWorker, amount: 4000 },
      ],
      fee: 330,
      feeKind: "quoted",
    },
    {
      label: "lines of two legal entities, the second entity's fund first",
      lines: [
        { target: secondFund, amount: 2500 },
        { target: workerFund, amount: 2500 },
      ],
      fee: 0,
      feeKind: "none",
    },
    {
      label: "every line on the second legal entity",
      lines: [
        { target: secondFund, amount: 2500 },
        { target: secondWorkerFund, amount: 2500 },
        { target: secondWorker, amount: 1050 },
      ],
      fee: quotedFee(6050),
      feeKind: "quoted",
    },
    {
      label: "a line of zero cents",
      lines: [
        { target: fund, amount: 5000 },
        { target: listed, amount: 0 },
      ],
      fee: 0,
      feeKind: "none",
    },
    {
      label: "a fee cover of minus one cent",
      lines: one(10_000),
      fee: -1,
      feeKind: "arbitrary",
    },
  ];

  return cases.flatMap((c) =>
    (["guest", "signed_in"] as const).map((caller) => ({
      ...c,
      label: `constructed (${caller}): ${c.label}`,
      caller,
    })),
  );
}

const reviewCents = weighted<number>(
  [fc.integer({ min: LEAST, max: 5000 }), 2],
  [fc.integer({ min: LEAST, max: 20_000_000 }), 2],
);

export const rawReview = fc.record({
  cents: reviewCents,
  covered: fc.boolean(),
  entity: fc.constantFrom<Entity>("first", "second"),
  weights: fc.array(fc.integer({ min: 1, max: 1000 }), {
    minLength: 1,
    maxLength: 4,
  }),
  picks: fc.array(fc.nat({ max: 99 }), { minLength: 5, maxLength: 5 }),
  edit: weighted<Edit>(
    [fc.constant("redesignate"), 5],
    [
      fc.constantFrom<Edit>(
        "sum_low",
        "sum_high",
        "fee_changed",
        "fee_moved",
        "fee_doubled",
        "fee_added",
        "other_entity",
      ),
      7,
    ],
  ),
  newWeights: fc.array(fc.integer({ min: 1, max: 1000 }), {
    minLength: 1,
    maxLength: 5,
  }),
  newPicks: fc.array(fc.nat({ max: 99 }), { minLength: 5, maxLength: 5 }),
  delta: weighted<number>(
    [fc.constant(1), 3],
    [fc.integer({ min: 2, max: 5000 }), 2],
  ),
  feeAt: fc.nat({ max: 5 }),
  stray: fc.nat({ max: 4 }),
});

type RawReview = typeof rawReview extends fc.Arbitrary<infer T> ? T : never;

export const REVIEW_EDGES = [
  { edit: "fee_changed", delta: 50, covered: true, donor: 1, fees: [81] },
  { edit: "fee_changed", delta: 5000, covered: true, donor: 1, fees: [81] },
  { edit: "fee_changed", delta: 31, covered: true, donor: 81, fees: [1] },
  { edit: "fee_added", delta: 5000, covered: false, donor: 1, fees: [49] },
  { edit: "sum_low", delta: 5000, covered: true, donor: 1, fees: [32] },
] as const;

export function edgeReview(edge: (typeof REVIEW_EDGES)[number]): RawReview {
  return {
    cents: 50,
    covered: edge.covered,
    entity: "first",
    weights: [1],
    picks: [0, 0, 0, 0, 0],
    edit: edge.edit,
    newWeights: edge.delta === 5000 ? [1, 2, 3, 4, 5] : [1],
    newPicks: [1, 0, 2, 3, 1],
    delta: edge.delta,
    feeAt: 1,
    stray: 0,
  };
}

export function reviewGift(world: World, raw: RawReview): GiftCase {
  const pool = world.targets[raw.entity];
  const amounts = split(raw.cents, raw.weights);

  return {
    label: "the gift under review",
    caller: "guest",
    lines: amounts.map((amount, i) => ({
      target: pickedTarget(pool, raw.picks[i]),
      amount,
    })),
    fee: raw.covered ? quotedFee(raw.cents) : 0,
    feeKind: raw.covered ? "quoted" : "none",
  };
}

export function editOf(
  world: World,
  gift: Staged,
  raw: RawReview,
  label: string,
) {
  const donor = gift.amount - gift.fee;
  let edit = raw.edit;

  if (
    gift.fee === 0 &&
    ["fee_changed", "fee_moved", "fee_doubled"].includes(edit)
  ) {
    edit = "fee_added";
  }

  if (gift.fee > 0 && edit === "fee_added") {
    edit = "fee_doubled";
  }

  if (edit === "fee_doubled" && donor - gift.fee < 1) {
    edit = "sum_high";
  }

  if ((edit === "sum_low" || edit === "fee_added") && donor < 2) {
    edit = "sum_high";
  }

  const delta =
    edit === "fee_changed" && raw.delta % 2 === 1 && gift.fee > raw.delta
      ? -raw.delta
      : Math.min(raw.delta, donor - 1);

  const feeElement = (amount: number): Element => ({
    fund_id: world.feeFund[gift.entity],
    amount,
    entity: gift.entity,
    fee: true,
  });

  const fees: Element[] = [];

  if (edit === "fee_changed") {
    fees.push(feeElement(gift.fee + delta));
  } else if (edit === "fee_doubled") {
    fees.push(feeElement(gift.fee), feeElement(gift.fee));
  } else if (edit === "fee_added") {
    fees.push(feeElement(delta));
  } else if (edit !== "fee_moved" && gift.fee > 0) {
    fees.push(feeElement(gift.fee));
  }

  let donorCents: number;

  if (edit === "sum_low") {
    donorCents = donor - delta;
  } else if (edit === "sum_high") {
    donorCents = donor + raw.delta;
  } else {
    donorCents = gift.amount - total(fees.map((fee) => fee.amount));
  }

  const amounts = split(donorCents, raw.newWeights);

  const donors: Element[] = amounts.map((amount, i) => {
    const entity =
      edit === "other_entity" && i === raw.stray % amounts.length
        ? flip(gift.entity)
        : gift.entity;

    const pool = world.targets[entity];
    const target = pickedTarget(pool, raw.newPicks[i]);

    return {
      ...(target.fund === undefined
        ? { missionary_id: target.missionary }
        : { fund_id: target.fund }),
      amount,
      entity,
      fee: false,
    };
  });

  const at = raw.feeAt % (donors.length + 1);
  const elements = [...donors.slice(0, at), ...fees, ...donors.slice(at)];

  return { label, edit, elements };
}

export const asArgument = (elements: Element[]) =>
  JSON.stringify(
    elements.map((e) =>
      e.fund_id === undefined
        ? { missionary_id: e.missionary_id, amount: e.amount }
        : { fund_id: e.fund_id, amount: e.amount },
    ),
  );

export const refusalOf = (a: { code?: string; message?: string }) =>
  `${a.code} ${a.message}`;

const lineKey = (l: {
  fund_id?: string | null;
  missionary_id?: string | null;
  amount: number;
  is_fee_cover?: boolean;
  fee?: boolean;
}) =>
  `${l.fund_id ?? "-"}|${l.missionary_id ?? "-"}|${l.amount}|${l.is_fee_cover ?? l.fee}`;

export const sortedKeys = (lines: Parameters<typeof lineKey>[0][]) =>
  lines.map(lineKey).sort();

export const show = (value: unknown) => JSON.stringify(value);

export const only = (owed: Owed, rule: Rule) =>
  owed.broken.length === 1 && owed.broken[0] === rule;

export const within = (owed: Owed, rule: Rule) =>
  owed.broken.every((b) => b === rule);
