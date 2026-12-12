import { randomUUID } from "node:crypto";

import fc from "fast-check";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  quoteGiftProcessingFee,
  USD_GIFT_BOUNDS_CENTS,
} from "../../../../packages/api/src/donate/fee-policy";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  begin,
  missionary,
  paymentIntent,
  recordReference,
  rest2aWorld,
  role,
  secondEntityBinding,
  signedInStep,
  staff,
  storeEvent,
  verifiedActor,
  work,
  type Attempt,
  type GiftRequest,
  type Side,
  type Staff,
} from "../issue-2681/wp8a-rest2a-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const SEED = 20261204;
const GIFT_RUNS = 400;
const REVIEW_RUNS = 120;
const CONSTRUCTED_GIFTS = 48;
const { min: LEAST, max: MOST } = USD_GIFT_BOUNDS_CENTS;

type Entity = "first" | "second";
type Caller = "guest" | "signed_in";
type FeeKind = "none" | "quoted" | "largest" | "above" | "arbitrary";
type Target = { fund?: string; missionary?: string; entity: Entity };
type GiftLine = { target: Target; amount: number };

type World = {
  side: Side;
  other: Side;
  host: string;
  home: string;
  giver: { user_id: string; email: string; email_confirmed: boolean };
  reviewer: Staff;
  entityId: Record<Entity, string>;
  account: Record<Entity, string>;
  feeFund: Record<Entity, string>;
  targets: Record<Entity, Target[]>;
};

type Rule =
  | "a line is not a positive amount"
  | "the lines name two legal entities"
  | "the fee cover is negative or above five percent of the donor's lines plus 100 cents"
  | "the amount charged is outside the fee policy's bounds"
  | "no donor line"
  | "the lines do not sum to the amount charged"
  | "the fee-cover line is not the intake's";

type Owed = { accept: boolean; broken: Rule[] };

type GiftCase = {
  label: string;
  caller: Caller;
  lines: GiftLine[];
  fee: number;
  feeKind: FeeKind;
};

type Footprint = Record<string, number>;

type StoredLine = {
  line_number: number;
  fund_id: string | null;
  missionary_id: string | null;
  is_fee_cover: boolean;
  amount: number;
  legal_entity_id: string;
};

type GiftSeen = {
  accepted: boolean;
  refusal: string | null;
  charged: number | null;
  donation: { amount: number; legal_entity_id: string } | null;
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

type Staged = {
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

type ReviewCase = { label: string; edit: Edit; elements: Element[] };

type GiftState = {
  gift: Record<string, unknown>;
  lines: StoredLine[];
  counts: Footprint;
};

type WriteSeen = {
  stage: "accepted" | "call" | "commit";
  refusal: string | null;
  before: GiftState;
  after: GiftState;
};

type ReviewSeen = {
  gift: Staged;
  review: ReviewCase;
  owed: Owed;
  command: WriteSeen & { writes: string[] };
  direct: WriteSeen & { deleteRefusal: string | null };
};

const largestFee = (gift: number) => Math.floor(gift / 20) + 100;

const quotedFee = (gift: number) =>
  quoteGiftProcessingFee({
    giftAmountCents: gift,
    coverFees: true,
    paymentMethod: "card",
  }).coverAmountCents;

const total = (amounts: number[]) => amounts.reduce((a, b) => a + b, 0);

const outside = (cents: number) => cents < LEAST || cents > MOST;

const undecided = (gift: number, charged: number) =>
  gift < LEAST !== charged < LEAST || gift > MOST !== charged > MOST;

function planGift(c: GiftCase): Owed {
  const broken: Rule[] = [];
  const gift = total(c.lines.map((l) => l.amount));
  if (c.lines.some((l) => l.amount < 1))
    broken.push("a line is not a positive amount");
  if (new Set(c.lines.map((l) => l.target.entity)).size > 1)
    broken.push("the lines name two legal entities");
  if (c.fee < 0 || c.fee > largestFee(gift))
    broken.push(
      "the fee cover is negative or above five percent of the donor's lines plus 100 cents",
    );
  if (outside(gift + c.fee))
    broken.push("the amount charged is outside the fee policy's bounds");
  return { accept: broken.length === 0, broken };
}

function planAllocations(
  gift: Staged,
  elements: Element[],
  world: World,
): Owed {
  const broken: Rule[] = [];
  if (elements.some((e) => e.amount < 1))
    broken.push("a line is not a positive amount");
  if (elements.some((e) => e.entity !== gift.entity))
    broken.push("the lines name two legal entities");
  if (elements.every((e) => e.fee)) broken.push("no donor line");
  if (total(elements.map((e) => e.amount)) !== gift.amount)
    broken.push("the lines do not sum to the amount charged");
  const fees = elements.filter((e) => e.fee);
  const keptFee =
    gift.fee === 0
      ? fees.length === 0
      : fees.length === 1 &&
        fees[0]!.fund_id === world.feeFund[gift.entity] &&
        fees[0]!.amount === gift.fee;
  if (!keptFee) broken.push("the fee-cover line is not the intake's");
  return { accept: broken.length === 0, broken };
}

function split(cents: number, weights: number[]): number[] {
  const used = weights.slice(0, Math.max(1, Math.min(weights.length, cents)));
  const spare = cents - used.length;
  const weight = total(used);
  const shares = used.map((w) => 1 + Math.floor((spare * w) / weight));
  shares[0]! += cents - total(shares);
  return shares;
}

function largestGiftCharging(charged: number, feeAt: (gift: number) => number) {
  if (1 + feeAt(1) > charged) return 1;
  let low = 1;
  let high = charged;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (mid + feeAt(mid) <= charged) low = mid;
    else high = mid - 1;
  }
  return low;
}

const flip = (e: Entity): Entity => (e === "first" ? "second" : "first");

const weighted = <T>(...options: Array<[fc.Arbitrary<T>, number]>) =>
  fc.oneof(...options.map(([arbitrary, weight]) => ({ arbitrary, weight })));

const EDGES = [LEAST - 1, LEAST, LEAST + 1, MOST - 1, MOST, MOST + 1];

const rawGift = fc.record({
  caller: fc.constantFrom<Caller>("guest", "signed_in"),
  anchor: fc.constantFrom<"gift" | "charged">("gift", "charged"),
  cents: weighted<number>(
    [fc.constantFrom(...EDGES), 3],
    [fc.integer({ min: 1, max: 2_000 }), 2],
    [fc.integer({ min: 1, max: MOST + 1_000 }), 3],
  ),
  feeKind: fc.constantFrom<FeeKind>(
    "none",
    "quoted",
    "largest",
    "above",
    "arbitrary",
  ),
  arbitraryFee: fc.integer({ min: 0, max: 6_000 }),
  weights: fc.array(fc.integer({ min: 1, max: 1_000 }), {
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
  return (gift: number) =>
    kind === "none"
      ? 0
      : kind === "quoted"
        ? quotedFee(gift)
        : kind === "largest"
          ? largestFee(gift)
          : kind === "above"
            ? largestFee(gift) + 1
            : arbitrary;
}

function generatedGift(world: World, raw: RawGift, label: string): GiftCase {
  const feeAt = feeAtFor(raw.feeKind, raw.arbitraryFee);
  const gift =
    raw.anchor === "gift" ? raw.cents : largestGiftCharging(raw.cents, feeAt);
  const decided = !undecided(gift, gift + feeAt(gift));
  const amounts = split(gift, raw.weights.slice(0, raw.zeroLine ? 4 : 5));
  const lines = amounts.map((amount, i) => {
    const entity =
      raw.stray !== null && i === raw.stray % amounts.length
        ? flip(raw.entity)
        : raw.entity;
    const pool = world.targets[entity];
    return { target: pool[raw.picks[i]! % pool.length]!, amount };
  });
  if (raw.zeroLine) {
    const pool = world.targets[raw.entity];
    lines.push({ target: pool[raw.picks[5]! % pool.length]!, amount: 0 });
  }
  return {
    label,
    caller: raw.caller,
    lines,
    fee: decided ? feeAt(gift) : 0,
    feeKind: decided ? raw.feeKind : "none",
  };
}

function constructedGifts(world: World): GiftCase[] {
  const [fund, listed, workerFund, worker] = world.targets.first;
  const [secondFund, secondWorkerFund, secondWorker] = world.targets.second;
  const one = (amount: number, target = fund!): GiftLine[] => [
    { target, amount },
  ];
  const cases: Array<Omit<GiftCase, "caller">> = [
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
        { target: fund!, amount: cents - Math.floor(cents / 2) },
        { target: worker!, amount: Math.floor(cents / 2) },
      ],
      fee: 0,
      feeKind: "none" as const,
    })),
    {
      label: "amount charged 49 with a fee",
      lines: one(39),
      fee: 10,
      feeKind: "arbitrary",
    },
    {
      label: "amount charged at the maximum with a fee",
      lines: one(MOST - 1_000, workerFund),
      fee: 1_000,
      feeKind: "arbitrary",
    },
    {
      label: "amount charged one below the maximum with a fee",
      lines: one(MOST - 1_001, worker),
      fee: 1_000,
      feeKind: "arbitrary",
    },
    {
      label: "lines of two legal entities, everything else within the rules",
      lines: [
        { target: fund!, amount: 6_000 },
        { target: secondWorker!, amount: 4_000 },
      ],
      fee: 330,
      feeKind: "quoted",
    },
    {
      label: "lines of two legal entities, the second entity's fund first",
      lines: [
        { target: secondFund!, amount: 2_500 },
        { target: workerFund!, amount: 2_500 },
      ],
      fee: 0,
      feeKind: "none",
    },
    {
      label: "every line on the second legal entity",
      lines: [
        { target: secondFund!, amount: 2_500 },
        { target: secondWorkerFund!, amount: 2_500 },
        { target: secondWorker!, amount: 1_050 },
      ],
      fee: quotedFee(6_050),
      feeKind: "quoted",
    },
    {
      label: "a line of zero cents",
      lines: [
        { target: fund!, amount: 5_000 },
        { target: listed!, amount: 0 },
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
  [fc.integer({ min: LEAST, max: 5_000 }), 2],
  [fc.integer({ min: LEAST, max: 20_000_000 }), 2],
);

const rawReview = fc.record({
  cents: reviewCents,
  covered: fc.boolean(),
  entity: fc.constantFrom<Entity>("first", "second"),
  weights: fc.array(fc.integer({ min: 1, max: 1_000 }), {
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
  newWeights: fc.array(fc.integer({ min: 1, max: 1_000 }), {
    minLength: 1,
    maxLength: 5,
  }),
  newPicks: fc.array(fc.nat({ max: 99 }), { minLength: 5, maxLength: 5 }),
  delta: weighted<number>(
    [fc.constant(1), 3],
    [fc.integer({ min: 2, max: 5_000 }), 2],
  ),
  feeAt: fc.nat({ max: 5 }),
  stray: fc.nat({ max: 4 }),
});

type RawReview = typeof rawReview extends fc.Arbitrary<infer T> ? T : never;

const REVIEW_EDGES = [
  { edit: "fee_changed", delta: 50, covered: true, donor: 1, fees: [81] },
  { edit: "fee_changed", delta: 5_000, covered: true, donor: 1, fees: [81] },
  { edit: "fee_changed", delta: 31, covered: true, donor: 81, fees: [1] },
  { edit: "fee_added", delta: 5_000, covered: false, donor: 1, fees: [49] },
  { edit: "sum_low", delta: 5_000, covered: true, donor: 1, fees: [32] },
] as const;

function edgeReview(edge: (typeof REVIEW_EDGES)[number]): RawReview {
  return {
    cents: 50,
    covered: edge.covered,
    entity: "first",
    weights: [1],
    picks: [0, 0, 0, 0, 0],
    edit: edge.edit,
    newWeights: edge.delta === 5_000 ? [1, 2, 3, 4, 5] : [1],
    newPicks: [1, 0, 2, 3, 1],
    delta: edge.delta,
    feeAt: 1,
    stray: 0,
  };
}

function reviewGift(world: World, raw: RawReview): GiftCase {
  const pool = world.targets[raw.entity];
  const amounts = split(raw.cents, raw.weights);
  return {
    label: "the gift under review",
    caller: "guest",
    lines: amounts.map((amount, i) => ({
      target: pool[raw.picks[i]! % pool.length]!,
      amount,
    })),
    fee: raw.covered ? quotedFee(raw.cents) : 0,
    feeKind: raw.covered ? "quoted" : "none",
  };
}

function editOf(world: World, gift: Staged, raw: RawReview, label: string) {
  const donor = gift.amount - gift.fee;
  let edit = raw.edit;
  if (
    gift.fee === 0 &&
    ["fee_changed", "fee_moved", "fee_doubled"].includes(edit)
  )
    edit = "fee_added";
  if (gift.fee > 0 && edit === "fee_added") edit = "fee_doubled";
  if (edit === "fee_doubled" && donor - gift.fee < 1) edit = "sum_high";
  if ((edit === "sum_low" || edit === "fee_added") && donor < 2)
    edit = "sum_high";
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
  const fees: Element[] =
    edit === "fee_moved"
      ? []
      : edit === "fee_changed"
        ? [feeElement(gift.fee + delta)]
        : edit === "fee_doubled"
          ? [feeElement(gift.fee), feeElement(gift.fee)]
          : edit === "fee_added"
            ? [feeElement(delta)]
            : gift.fee > 0
              ? [feeElement(gift.fee)]
              : [];
  const donorCents =
    edit === "sum_low"
      ? donor - delta
      : edit === "sum_high"
        ? donor + raw.delta
        : gift.amount - total(fees.map((fee) => fee.amount));
  const amounts = split(donorCents, raw.newWeights);
  const donors: Element[] = amounts.map((amount, i) => {
    const entity =
      edit === "other_entity" && i === raw.stray % amounts.length
        ? flip(gift.entity)
        : gift.entity;
    const pool = world.targets[entity];
    const target = pool[raw.newPicks[i]! % pool.length]!;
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

const asArgument = (elements: Element[]) =>
  JSON.stringify(
    elements.map((e) =>
      e.fund_id !== undefined
        ? { fund_id: e.fund_id, amount: e.amount }
        : { missionary_id: e.missionary_id, amount: e.amount },
    ),
  );

const refusalOf = (a: { code?: string; message?: string }) =>
  `${a.code} ${a.message}`;

const lineKey = (l: {
  fund_id?: string | null;
  missionary_id?: string | null;
  amount: number;
  is_fee_cover?: boolean;
  fee?: boolean;
}) =>
  `${l.fund_id ?? "-"}|${l.missionary_id ?? "-"}|${l.amount}|${l.is_fee_cover ?? l.fee}`;

const sortedKeys = (lines: Parameters<typeof lineKey>[0][]) =>
  lines.map(lineKey).sort();

const show = (value: unknown) => JSON.stringify(value);

const FOOTPRINT = `
  SELECT (SELECT count(*) FROM public.donations WHERE tenant_id = ANY($1::uuid[]))::int AS intakes,
         (SELECT count(*) FROM public.donation_intake_lines WHERE tenant_id = ANY($1::uuid[]))::int AS lines,
         (SELECT count(*) FROM public.donation_intake_contacts WHERE tenant_id = ANY($1::uuid[]))::int AS contacts,
         (SELECT count(*) FROM public.donation_intake_requests WHERE tenant_id = ANY($1::uuid[]))::int AS keys,
         (SELECT count(*) FROM public.donation_saga_outbox WHERE tenant_id = ANY($1::uuid[]))::int AS requests,
         (SELECT count(*) FROM public.audit_logs WHERE tenant_id = ANY($1::uuid[]))::int AS audit,
         (SELECT count(*) FROM public.crm_command_logs WHERE tenant_id = ANY($1::uuid[]))::int AS commands,
         (SELECT count(*) FROM public.donors WHERE tenant_id = ANY($1::uuid[]))::int AS donors,
         (SELECT count(*) FROM public.parties WHERE tenant_id = ANY($1::uuid[]))::int AS parties,
         (SELECT count(*) FROM public.staged_gifts WHERE tenant_id = ANY($1::uuid[]))::int AS staged,
         (SELECT count(*) FROM public.staged_gift_allocations WHERE tenant_id = ANY($1::uuid[]))::int AS allocations,
         (SELECT count(*) FROM public.staged_gift_holds WHERE tenant_id = ANY($1::uuid[]))::int AS holds`;

const LINES = `
  SELECT line_number, fund_id, missionary_id, is_fee_cover, amount::bigint AS amount, legal_entity_id
    FROM public.%TABLE% WHERE %KEY% = $1 ORDER BY line_number`;

const storedLines = (rows: Array<Record<string, unknown>>): StoredLine[] =>
  rows.map((r) => ({
    line_number: r.line_number as number,
    fund_id: r.fund_id as string | null,
    missionary_id: r.missionary_id as string | null,
    is_fee_cover: r.is_fee_cover as boolean,
    amount: Number(r.amount),
    legal_entity_id: r.legal_entity_id as string,
  }));

describe.skipIf(!ADMIN_URL)(
  `AL-2671 SQL gift intake, staff review and deferred balance checks on PostgreSQL (fast-check seed ${SEED}, ${GIFT_RUNS} generated and ${CONSTRUCTED_GIFTS} constructed gifts, ${REVIEW_RUNS} generated and ${REVIEW_EDGES.length} constructed reviews)`,
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let world: World;
    let gifts: Array<{ c: GiftCase; owed: Owed; seen: GiftSeen }> = [];
    let reviews: ReviewSeen[] = [];

    async function footprint(): Promise<Footprint> {
      await role(db, null);
      return (
        await db.query(FOOTPRINT, [[world.side.tenant, world.other.tenant]])
      ).rows[0] as Footprint;
    }

    async function linesOf(table: string, key: string, id: string) {
      await role(db, null);
      return storedLines(
        (
          await db.query(
            LINES.replace("%TABLE%", table).replace("%KEY%", key),
            [id],
          )
        ).rows,
      );
    }

    async function commitChecks(
      scope: "all" | "allocation-delete" = "all",
    ): Promise<string | null> {
      await role(db, null);
      try {
        await db.query(
          scope === "allocation-delete"
            ? "SAVEPOINT money_commit; SET CONSTRAINTS public.staged_gift_allocations_delete_balance IMMEDIATE"
            : "SAVEPOINT money_commit; SET CONSTRAINTS ALL IMMEDIATE",
        );
        return null;
      } catch (error) {
        return refusalOf(error as { code?: string; message?: string });
      } finally {
        await db.query(
          "ROLLBACK TO money_commit; RELEASE SAVEPOINT money_commit",
        );
      }
    }

    function request(c: GiftCase, key = randomUUID()): GiftRequest {
      return {
        host: c.caller === "guest" ? world.host : world.home,
        surface: c.caller === "guest" ? "website" : "donor_account",
        key,
        lines: c.lines.map((l) => ({
          ...(l.target.fund === undefined
            ? { missionary: l.target.missionary }
            : { fund: l.target.fund }),
          amount: l.amount,
        })),
        fee: c.fee,
        actor: c.caller === "guest" ? null : world.giver,
      };
    }

    async function call(c: GiftCase): Promise<Attempt> {
      return c.caller === "guest"
        ? begin(db, request(c))
        : signedInStep(db, request(c), "begin");
    }

    async function give(c: GiftCase): Promise<GiftSeen> {
      await db.query("SAVEPOINT money_gift");
      try {
        const before = await footprint();
        const a = await call(c);
        const r = a.ok
          ? (a.rows[0]!.r as {
              outcome?: string;
              donation_id?: string;
              amount?: number;
            })
          : null;
        const created =
          r?.outcome === "created" && typeof r.donation_id === "string";
        const donation = created
          ? ((
              await db.query(
                "SELECT amount::bigint AS amount, legal_entity_id FROM public.donations WHERE id = $1",
                [r.donation_id],
              )
            ).rows[0] as
              { amount: string; legal_entity_id: string } | undefined)
          : undefined;
        const lines = created
          ? await linesOf(
              "donation_intake_lines",
              "donation_id",
              r.donation_id!,
            )
          : [];
        const atCommit = created ? await commitChecks() : null;
        if (atCommit !== null)
          await db.query("ROLLBACK TO SAVEPOINT money_gift");
        const after = await footprint();
        return {
          accepted: created && atCommit === null,
          refusal: a.ok
            ? atCommit === null
              ? created
                ? null
                : `answered ${show(r)}`
              : `at commit: ${atCommit}`
            : refusalOf(a),
          charged: created ? Number(r.amount) : null,
          donation: donation
            ? {
                amount: Number(donation.amount),
                legal_entity_id: donation.legal_entity_id,
              }
            : null,
          lines,
          before,
          after,
        };
      } finally {
        await db.query("ROLLBACK TO money_gift; RELEASE SAVEPOINT money_gift");
      }
    }

    async function paid(c: GiftCase): Promise<Staged> {
      const entity = c.lines[0]!.target.entity;
      const amount = total(c.lines.map((line) => line.amount)) + c.fee;
      const a = await call(c);
      if (!a.ok)
        throw new Error(
          `a gift the plan accepts was refused while preparing a review: ${refusalOf(a)} ${show(c)}`,
        );
      const r = a.rows[0]!.r as {
        donation_id: string;
        operation_id: string;
        amount: number;
      };
      const pi = paymentIntent();
      await recordReference(db, r.donation_id, pi);
      const event = await storeEvent(
        db,
        { ...world.side, account: world.account[entity] },
        {
          pi,
          amount,
          metadata: {
            asym_operation: r.operation_id,
            asym_intake: r.donation_id,
          },
        },
      );
      const outcome = await work(db, event.id);
      await role(db, null);
      const gift = (
        await db.query(
          `SELECT id, amount::bigint AS amount, legal_entity_id, updated_at::text AS revision
             FROM public.staged_gifts WHERE donation_id = $1`,
          [r.donation_id],
        )
      ).rows[0] as
        | {
            id: string;
            amount: string;
            legal_entity_id: string;
            revision: string;
          }
        | undefined;
      if (!gift)
        throw new Error(
          `paying ${r.donation_id} staged no gift for the review campaign: the payment answered ${show(outcome)}`,
        );
      return {
        id: gift.id,
        amount,
        entity,
        fee: c.fee,
        observed: {
          charged: Number(r.amount),
          staged: Number(gift.amount),
          entityId: gift.legal_entity_id,
        },
        revision: gift.revision,
        intakeLines: await linesOf(
          "donation_intake_lines",
          "donation_id",
          r.donation_id,
        ),
        stagedLines: await linesOf(
          "staged_gift_allocations",
          "staged_gift_id",
          gift.id,
        ),
        stagedAtCommit: await commitChecks(),
      };
    }

    async function giftState(id: string): Promise<GiftState> {
      await role(db, null);
      const gift = (
        await db.query(
          "SELECT amount::bigint AS amount, updated_at::text AS revision, allocation_status, reviewed_at::text AS reviewed_at FROM public.staged_gifts WHERE id = $1",
          [id],
        )
      ).rows[0] as Record<string, unknown>;
      const lines = await linesOf(
        "staged_gift_allocations",
        "staged_gift_id",
        id,
      );
      return { gift, lines, counts: await footprint() };
    }

    async function reviewed(
      gift: Staged,
      edit: ReviewCase,
    ): Promise<ReviewSeen["command"]> {
      const writes: string[] = [];
      const observe = (notice: { code?: string; message?: string }) => {
        if (notice.code === "P2671") writes.push(notice.message ?? "");
      };
      await db.query(`SAVEPOINT money_review;
        SET LOCAL client_min_messages = notice;
        SET LOCAL test.observe_review_writes = 'on'`);
      try {
        const before = await giftState(gift.id);
        db.on("notice", observe);
        const a = await asCaller(
          db,
          world.reviewer,
          "SELECT public.review_staged_gift_allocations($1, $2, $3::jsonb, $4::timestamptz, $5) AS r",
          [
            world.side.tenant,
            gift.id,
            asArgument(edit.elements),
            gift.revision,
            "Generated re-designation of the donor's lines",
          ],
        ).finally(() => db.off("notice", observe));
        const atCommit = a.ok ? await commitChecks() : null;
        return {
          writes,
          stage: !a.ok ? "call" : atCommit === null ? "accepted" : "commit",
          refusal: a.ok ? atCommit : refusalOf(a),
          before,
          after: await giftState(gift.id),
        };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT money_review");
      }
    }

    async function writtenDirectly(
      gift: Staged,
      edit: ReviewCase,
    ): Promise<ReviewSeen["direct"]> {
      await db.query("SAVEPOINT money_direct");
      try {
        const before = await giftState(gift.id);
        await role(db, "service_role");
        const removed = await attempt(
          db,
          "DELETE FROM public.staged_gift_allocations WHERE tenant_id = $1 AND staged_gift_id = $2",
          [world.side.tenant, gift.id],
        );
        const written = removed.ok
          ? await attempt(
              db,
              `INSERT INTO public.staged_gift_allocations
                 (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
               SELECT $1, $2, $3, e.ordinality, (e.value ->> 'fund_id')::uuid, (e.value ->> 'missionary_id')::uuid,
                      (e.value ->> 'fee')::boolean, (e.value ->> 'amount')::bigint
                 FROM jsonb_array_elements($4::jsonb) WITH ORDINALITY AS e(value, ordinality)`,
              [
                world.side.tenant,
                gift.id,
                world.entityId[gift.entity],
                show(
                  edit.elements.map((e) => ({
                    fund_id: e.fund_id ?? null,
                    missionary_id: e.missionary_id ?? null,
                    fee: e.fee,
                    amount: e.amount,
                  })),
                ),
              ],
            )
          : removed;
        await role(db, null);
        const deleteRefusal = written.ok
          ? await commitChecks("allocation-delete")
          : null;
        const atCommit = written.ok ? await commitChecks() : null;
        if (!written.ok || atCommit !== null)
          await db.query("ROLLBACK TO SAVEPOINT money_direct");
        return {
          deleteRefusal,
          stage: !written.ok
            ? "call"
            : atCommit === null
              ? "accepted"
              : "commit",
          refusal: written.ok ? atCommit : refusalOf(written),
          before,
          after: await giftState(gift.id),
        };
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT money_direct");
      }
    }

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      const w = await rest2aWorld(db);
      const second = await secondEntityBinding(db, w.A);
      const insertFund = async (
        entity: string,
        name: string,
        visibility: string,
        worker: string | null = null,
        purpose: string | null = null,
      ) => {
        await role(db, null);
        return (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, public_visibility, missionary_id, system_purpose)
               VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
            [w.A.tenant, entity, name, visibility, worker, purpose],
          )
        ).rows[0].id as string;
      };
      const secondFee = await insertFund(
        w.A.otherEntity,
        "Second entity fee cover",
        "hidden",
        null,
        "fee_cover",
      );
      const workerFirst = await missionary(db, w.A);
      const workerSecond = await missionary(db, w.A, w.A.otherEntity);
      const listedFirst = await insertFund(w.A.entity, "Listed fund", "listed");
      const workerFundFirst = await insertFund(
        w.A.entity,
        "Worker fund",
        "listed",
        workerFirst,
      );
      const workerFundSecond = await insertFund(
        w.A.otherEntity,
        "Second entity worker fund",
        "direct_link_only",
        workerSecond,
      );
      const giver = verifiedActor();
      await role(db, null);
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [giver.user_id, giver.email],
      );
      await db.query(
        "INSERT INTO authz.memberships (user_id, tenant_id, role, is_active) VALUES ($1, $2, 'donor', true)",
        [giver.user_id, w.A.tenant],
      );
      world = {
        side: w.A,
        other: w.B,
        host: w.hostsA.site,
        home: w.hostsA.home,
        giver,
        reviewer: await staff(db, w.A, "finance"),
        entityId: { first: w.A.entity, second: w.A.otherEntity },
        account: { first: w.A.account, second: second.account },
        feeFund: { first: w.feeA, second: secondFee },
        targets: {
          first: [
            { fund: w.A.fund, entity: "first" },
            { fund: listedFirst, entity: "first" },
            { fund: workerFundFirst, entity: "first" },
            { missionary: workerFirst, entity: "first" },
          ],
          second: [
            { fund: second.fund, entity: "second" },
            { fund: workerFundSecond, entity: "second" },
            { missionary: workerSecond, entity: "second" },
          ],
        },
      };
    }, 60_000);

    afterAll(async () => {
      await db.query("ROLLBACK");
      await db.end();
    });

    const only = (owed: Owed, rule: Rule) =>
      owed.broken.length === 1 && owed.broken[0] === rule;

    const within = (owed: Owed, rule: Rule) =>
      owed.broken.every((b) => b === rule);

    describe("gifts begun as the guest and as the signed-in giver, each rolled back", () => {
      beforeAll(async () => {
        const cases = [
          ...constructedGifts(world),
          ...fc
            .sample(rawGift, { seed: SEED, numRuns: GIFT_RUNS })
            .map((raw, i) =>
              generatedGift(world, raw, `generated gift ${i + 1}`),
            ),
        ];
        gifts = [];
        for (const c of cases)
          gifts.push({ c, owed: planGift(c), seen: await give(c) });
      }, 120_000);

      it("intake accepts exactly the gifts with positive lines for one legal entity, a permitted fee and an amount within the policy bounds (plan 221, 426)", () => {
        expect(gifts.length).toBe(GIFT_RUNS + CONSTRUCTED_GIFTS);
        for (const { c, owed, seen } of gifts)
          expect(
            seen.accepted,
            `${c.label}: the plan ${owed.accept ? "accepts" : `refuses (${owed.broken.join("; ")})`}, the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}: ${show(c)}`,
          ).toBe(owed.accept);
        const accepted = gifts.filter((g) => g.owed.accept);
        expect(
          accepted.length,
          "the campaign reaches accepted gifts",
        ).toBeGreaterThan(100);
        expect(
          gifts.length - accepted.length,
          "the campaign reaches refused gifts",
        ).toBeGreaterThan(100);
        for (const caller of ["guest", "signed_in"] as const)
          expect(
            accepted.filter((g) => g.c.caller === caller).length,
            `the campaign reaches accepted gifts from the ${caller} caller`,
          ).toBeGreaterThan(30);
      });

      it("the donor's lines and any fee line on the same legal entity's reserved fund sum exactly to the charge in cents (plan 221, 426, 1165 and donation-lifecycle 70–71)", () => {
        const accepted = gifts.filter((g) => g.seen.accepted);
        expect(
          accepted.filter((g) => g.c.fee > 0).length,
          "the campaign reaches accepted gifts with a fee cover",
        ).toBeGreaterThan(30);
        expect(
          accepted.filter((g) => g.c.fee === 0 && g.c.lines.length > 1).length,
          "the campaign reaches accepted split gifts with no fee cover",
        ).toBeGreaterThan(10);
        for (const { c, seen } of accepted) {
          const entity = world.entityId[c.lines[0]!.target.entity];
          const gift = total(c.lines.map((l) => l.amount));
          const why = `${c.label}: ${show({ case: c, stored: seen.lines })}`;
          expect(seen.charged, why).toBe(gift + c.fee);
          expect(seen.donation, why).toEqual({
            amount: gift + c.fee,
            legal_entity_id: entity,
          });
          expect(total(seen.lines.map((l) => l.amount)), why).toBe(
            gift + c.fee,
          );
          expect(
            seen.lines
              .filter((l) => !l.is_fee_cover)
              .map((l) => ({
                fund_id: l.fund_id,
                missionary_id: l.missionary_id,
                amount: l.amount,
              })),
            why,
          ).toEqual(
            c.lines.map((l) => ({
              fund_id: l.target.fund ?? null,
              missionary_id: l.target.missionary ?? null,
              amount: l.amount,
            })),
          );
          expect(
            seen.lines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
            why,
          ).toEqual(
            c.fee > 0
              ? [
                  {
                    fund_id: world.feeFund[c.lines[0]!.target.entity],
                    amount: c.fee,
                  },
                ]
              : [],
          );
          expect(
            new Set(seen.lines.map((l) => l.legal_entity_id)),
            why,
          ).toEqual(new Set([entity]));
          expect(seen.after.intakes - seen.before.intakes, why).toBe(1);
          expect(seen.after.lines - seen.before.lines, why).toBe(
            c.lines.length + (c.fee > 0 ? 1 : 0),
          );
        }
      });

      it("intake accepts fees from zero through five percent of the donor's lines plus 100 cents, including the card quote, and refuses a cent outside either bound (plan 221)", () => {
        const judged = gifts.filter((g) =>
          within(
            g.owed,
            "the fee cover is negative or above five percent of the donor's lines plus 100 cents",
          ),
        );
        for (const { c, owed, seen } of judged)
          expect(
            seen.accepted,
            `${c.label}: fee ${c.fee} on lines of ${total(c.lines.map((l) => l.amount))} (largest ${largestFee(total(c.lines.map((l) => l.amount)))}); the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}`,
          ).toBe(owed.accept);
        for (const caller of ["guest", "signed_in"] as const) {
          const mine = judged.filter((g) => g.c.caller === caller);
          expect(
            mine.filter((g) => g.c.feeKind === "largest" && g.owed.accept)
              .length,
            `${caller}: a fee exactly at the bound is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.feeKind === "above" && !g.owed.accept)
              .length,
            `${caller}: a fee one cent above the bound is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.feeKind === "quoted").length,
            `${caller}: the fee policy's quote is reached`,
          ).toBeGreaterThan(3);
          expect(
            mine.filter((g) => g.c.fee < 0 && !g.owed.accept).length,
            `${caller}: a negative fee cover is reached`,
          ).toBe(1);
        }
        for (const { c, owed } of gifts.filter((g) => g.c.feeKind === "quoted"))
          expect(
            owed.broken,
            `${c.label}: the card quote ${c.fee} is within five percent of the lines plus 100 cents`,
          ).not.toContain(
            "the fee cover is negative or above five percent of the donor's lines plus 100 cents",
          );
      });

      it("intake refuses a gift spanning two legal entities with the reason the donor server uses for its single-entity notice (plan 221, 750, 1173)", () => {
        const spanning = gifts.filter((g) =>
          g.owed.broken.includes("the lines name two legal entities"),
        );
        for (const caller of ["guest", "signed_in"] as const)
          expect(
            spanning.filter(
              (g) =>
                g.c.caller === caller &&
                only(g.owed, "the lines name two legal entities"),
            ).length,
            `${caller}: a gift whose only fault is its two legal entities is reached`,
          ).toBeGreaterThan(5);
        for (const { c, seen } of spanning)
          expect(seen.accepted, `${c.label}: ${show(c)}`).toBe(false);
        for (const { c, seen } of spanning.filter((g) =>
          only(g.owed, "the lines name two legal entities"),
        ))
          expect(seen.refusal, `${c.label}: ${show(c)}`).toBe(
            "22023 lines_span_entities",
          );
      });

      it(`intake accepts ${LEAST} through ${MOST} cents and refuses one cent outside each bound. Cases where the gift and charge straddle a bound are excluded because the policy leaves which amount governs open (USD_GIFT_BOUNDS_CENTS and plan 221)`, () => {
        const judged = gifts.filter((g) =>
          within(
            g.owed,
            "the amount charged is outside the fee policy's bounds",
          ),
        );
        for (const { c, owed, seen } of judged)
          expect(
            seen.accepted,
            `${c.label}: charged ${total(c.lines.map((l) => l.amount)) + c.fee}; the database ${seen.accepted ? "accepted" : `refused (${seen.refusal})`}`,
          ).toBe(owed.accept);
        for (const caller of ["guest", "signed_in"] as const)
          for (const edge of EDGES)
            expect(
              judged.filter(
                (g) =>
                  g.c.caller === caller &&
                  total(g.c.lines.map((l) => l.amount)) + g.c.fee === edge,
              ).length,
              `${caller}: an amount charged of ${edge} is reached`,
            ).toBeGreaterThan(0);
        for (const { c } of gifts)
          expect(
            undecided(
              total(c.lines.map((l) => l.amount)),
              total(c.lines.map((l) => l.amount)) + c.fee,
            ),
            `${c.label}: no generated gift straddles a bound`,
          ).toBe(false);
      });

      it("each invalid gift receives a validation refusal and leaves intake, lines, contacts, keys, payment requests, audit, command log and donor records unchanged (plan 422, 426)", () => {
        const refused = gifts.filter((g) => !g.seen.accepted);
        expect(
          refused.length,
          "the campaign reaches refused gifts",
        ).toBeGreaterThan(100);
        for (const { c, seen } of refused) {
          expect(seen.refusal, show(c)).toMatch(
            /^22023 (lines_invalid|fee_cover_out_of_range|lines_span_entities|amount_out_of_range)$/,
          );
          expect(seen.after, `${c.label}: ${seen.refusal}`).toEqual(
            seen.before,
          );
        }
      });
    });

    describe("a paid gift's allocations reviewed by staff and written directly, each rolled back", () => {
      beforeAll(async () => {
        await role(db, null);
        await db.query(`
          CREATE FUNCTION pg_temp.observe_review_write() RETURNS trigger
          LANGUAGE plpgsql AS $$
          BEGIN
            IF pg_catalog.current_setting('test.observe_review_writes', true) = 'on' THEN
              RAISE NOTICE USING ERRCODE = 'P2671', MESSAGE = TG_TABLE_NAME, DETAIL = TG_OP;
            END IF;
            RETURN NULL;
          END $$;
        `);
        for (const table of [
          "staged_gifts",
          "staged_gift_allocations",
          "audit_logs",
          "crm_command_logs",
        ])
          await db.query(`
            CREATE TRIGGER observe_review_write
            BEFORE INSERT OR UPDATE OR DELETE ON public.${table}
            FOR EACH STATEMENT EXECUTE FUNCTION pg_temp.observe_review_write()
          `);
        reviews = [];
        const raws = [
          ...fc.sample(rawReview, { seed: SEED, numRuns: REVIEW_RUNS }),
          ...REVIEW_EDGES.map(edgeReview),
        ];
        for (const [i, raw] of raws.entries()) {
          await db.query("SAVEPOINT money_staged");
          try {
            const gift = await paid(reviewGift(world, raw));
            const review = editOf(
              world,
              gift,
              raw,
              i < REVIEW_RUNS
                ? `generated review ${i + 1}`
                : `constructed review on ${raw.cents} cents, ${raw.edit}, delta ${raw.delta}`,
            );
            reviews.push({
              gift,
              review,
              owed: planAllocations(gift, review.elements, world),
              command: await reviewed(gift, review),
              direct: await writtenDirectly(gift, review),
            });
          } finally {
            await db.query(
              "ROLLBACK TO money_staged; RELEASE SAVEPOINT money_staged",
            );
          }
        }
      }, 150_000);

      it("each generated review isolates the intended rule, even when a requested fee increase would consume the last donor cent", () => {
        expect(reviews.length).toBe(REVIEW_RUNS + REVIEW_EDGES.length);
        for (const [i, edge] of REVIEW_EDGES.entries()) {
          const { gift, review } = reviews[REVIEW_RUNS + i]!;
          expect(gift.fee, review.label).toBe(edge.covered ? 32 : 0);
          expect(review.edit, review.label).toBe(edge.edit);
          expect(
            review.elements.map((e) => [e.fee, e.amount]),
            review.label,
          ).toEqual([
            [false, edge.donor],
            ...edge.fees.map((amount) => [true, amount]),
          ]);
        }
        for (const { gift, review, owed } of reviews) {
          const why = `${review.label} (${review.edit}) ${show(review.elements)}`;
          const donors = review.elements.filter((e) => !e.fee);
          expect(donors.length, why).toBeGreaterThan(0);
          for (const line of review.elements) {
            expect(
              Number.isSafeInteger(line.amount) && line.amount > 0,
              why,
            ).toBe(true);
          }
          const sum = total(review.elements.map((e) => e.amount));
          if (review.edit === "sum_low" || review.edit === "sum_high") {
            expect(owed.broken, why).toEqual([
              "the lines do not sum to the amount charged",
            ]);
            if (review.edit === "sum_low")
              expect(sum, why).toBeLessThan(gift.amount);
            else expect(sum, why).toBeGreaterThan(gift.amount);
            continue;
          }
          expect(sum, why).toBe(gift.amount);
          if (review.edit === "redesignate") {
            expect(owed.broken, why).toEqual([]);
            continue;
          }
          if (review.edit === "other_entity") {
            expect(owed.broken, why).toEqual([
              "the lines name two legal entities",
            ]);
            continue;
          }
          expect(owed.broken, why).toEqual([
            "the fee-cover line is not the intake's",
          ]);
          for (const line of donors) {
            expect(world.targets[gift.entity], why).toContainEqual({
              entity: gift.entity,
              ...(line.fund_id
                ? { fund: line.fund_id }
                : { missionary: line.missionary_id }),
            });
          }
          const fees = review.elements.filter((e) => e.fee);
          for (const fee of fees)
            expect(fee.fund_id, why).toBe(world.feeFund[gift.entity]);
          if (review.edit === "fee_changed") {
            expect(fees, why).toHaveLength(1);
            expect(fees[0]!.amount, why).not.toBe(gift.fee);
          } else if (review.edit === "fee_doubled") {
            expect(
              fees.map((f) => f.amount),
              why,
            ).toEqual([gift.fee, gift.fee]);
          } else if (review.edit === "fee_added") {
            expect(gift.fee, why).toBe(0);
            expect(fees, why).toHaveLength(1);
          } else expect(fees, why).toHaveLength(0);
        }
      });

      it("staging preserves intake lines and staff can re-designate donor lines within one legal entity while preserving the charge and fee line (plan 430, 464, 1165)", () => {
        expect(reviews.length).toBe(REVIEW_RUNS + REVIEW_EDGES.length);
        for (const { gift, review } of reviews) {
          const why = `${review.label}: ${show(gift)}`;
          expect(gift.observed, why).toEqual({
            charged: gift.amount,
            staged: gift.amount,
            entityId: world.entityId[gift.entity],
          });
          expect(gift.stagedAtCommit, why).toBeNull();
          expect(sortedKeys(gift.stagedLines), why).toEqual(
            sortedKeys(gift.intakeLines),
          );
        }
        const accepted = reviews.filter((r) => r.owed.accept);
        expect(
          accepted.filter((r) => r.gift.fee > 0).length,
          "the campaign reaches re-designations of gifts with a fee cover",
        ).toBeGreaterThan(10);
        expect(
          accepted.filter((r) => r.gift.fee === 0).length,
          "the campaign reaches re-designations of gifts with no fee cover",
        ).toBeGreaterThan(10);
        for (const { gift, review, command } of accepted) {
          const why = `${review.label}: ${command.refusal} ${show({ gift, elements: review.elements })}`;
          expect(command.stage, why).toBe("accepted");
          expect(Number(command.after.gift.amount), why).toBe(gift.amount);
          expect(total(command.after.lines.map((l) => l.amount)), why).toBe(
            gift.amount,
          );
          expect(sortedKeys(command.after.lines), why).toEqual(
            sortedKeys(review.elements),
          );
          expect(
            command.after.lines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
            why,
          ).toEqual(
            gift.intakeLines
              .filter((l) => l.is_fee_cover)
              .map((l) => ({ fund_id: l.fund_id, amount: l.amount })),
          );
        }
      });

      it("review refuses wrong totals, changed fee lines and targets of another legal entity before any write to the gift, lines, audit or command log (plan 430, 464, 1177)", () => {
        const refused = reviews.filter((r) => !r.owed.accept);
        for (const edit of [
          "sum_low",
          "sum_high",
          "fee_changed",
          "fee_moved",
          "fee_doubled",
          "fee_added",
          "other_entity",
        ] as const)
          expect(
            reviews
              .slice(0, REVIEW_RUNS)
              .filter((r) => !r.owed.accept && r.review.edit === edit).length,
            `the campaign reaches a ${edit} review`,
          ).toBeGreaterThan(2);
        for (const { gift, review, owed, command } of refused) {
          const why = `${review.label} (${review.edit}; the plan refuses: ${owed.broken.join("; ")}): ${command.stage} ${command.refusal} ${show({ gift, elements: review.elements })}`;
          expect(command.stage, why).toBe("call");
          expect(command.refusal, why).toBe(
            review.edit === "other_entity"
              ? "23514 staged_gift_allocation_target_invalid"
              : review.edit.startsWith("fee_")
                ? "23514 staged_gift_fee_line_fixed"
                : "23514 staged_gift_allocations_unbalanced",
          );
          expect(command.after, why).toEqual(command.before);
          expect(command.writes, why).toEqual([]);
        }
        const controls = reviews.filter((r) => r.owed.accept);
        expect(
          controls.length,
          "valid reviews calibrate the write probe",
        ).toBeGreaterThan(0);
        for (const { command, review } of controls) {
          const why = `${review.label}: valid review control (${command.refusal ?? "accepted"})`;
          expect(command.stage, why).toBe("accepted");
          expect(new Set(command.writes), why).toEqual(
            new Set([
              "staged_gift_allocations",
              "staged_gifts",
              "crm_command_logs",
              "audit_logs",
            ]),
          );
        }
      });

      it("deferred checks allow balanced two-statement rewrites under default timing and reject wrong totals or a changed fee line by commit (Phase 13 PRD 815, 2026, plan 430 and donation-lifecycle 70–71)", () => {
        const balanced = reviews.filter((r) => r.owed.accept);
        const unbalanced = reviews
          .slice(0, REVIEW_RUNS)
          .filter(
            (r) =>
              !r.owed.accept &&
              !r.owed.broken.includes("the lines name two legal entities"),
          );
        expect(
          balanced.length,
          "the campaign reaches balanced rewrites",
        ).toBeGreaterThan(20);
        expect(
          unbalanced.filter(
            (r) => r.review.edit === "sum_low" || r.review.edit === "sum_high",
          ).length,
          "the campaign reaches rewrites that do not sum",
        ).toBeGreaterThan(5);
        expect(
          unbalanced.filter((r) => r.review.edit.startsWith("fee_")).length,
          "the campaign reaches rewrites that change the fee-cover line",
        ).toBeGreaterThan(5);
        for (const { gift, review, direct } of balanced) {
          const why = `${review.label}: ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(direct.deleteRefusal, why).toBeNull();
          expect(direct.stage, why).toBe("accepted");
          expect(Number(direct.after.gift.amount), why).toBe(gift.amount);
          expect(sortedKeys(direct.after.lines), why).toEqual(
            sortedKeys(review.elements),
          );
        }
        for (const { gift, review, owed, direct } of reviews) {
          if (owed.accept) continue;
          const why = `${review.label} (${review.edit}): ${direct.refusal} ${show({ gift, elements: review.elements })}`;
          expect(direct.stage, why).not.toBe("accepted");
          if (review.edit === "other_entity" || review.edit === "fee_doubled") {
            expect(direct.stage, why).toBe("call");
            expect(direct.refusal, why).toMatch(
              review.edit === "other_entity" ? /^23503 / : /^23505 /,
            );
          } else {
            expect(
              direct.deleteRefusal,
              `${why}: the rewrite must fail independently of pending staging checks`,
            ).toBe("23514 staged_gift_allocations_unbalanced");
            expect(direct.stage, why).toBe("commit");
            expect(direct.refusal, why).toBe(
              "23514 staged_gift_allocations_unbalanced",
            );
          }
          expect(direct.after, why).toEqual(direct.before);
        }
      });
    });
  },
);
