import type {
  DeductibilityAnswer,
  DeductibilityDefault,
  DeductibilityFacts,
} from "../../../../../packages/api/src/receipts/deductibility";

export const FULL = {
  deductibility_policy: "fully_deductible",
} satisfies DeductibilityAnswer;

export const NOT = {
  deductibility_policy: "non_deductible",
} satisfies DeductibilityAnswer;

export const DINNER = {
  deductibility_policy: "has_goods_services",
  goods_services_fmv: 4000,
  quid_pro_quo: "A dinner seat",
} satisfies DeductibilityAnswer;

export const LAPTOP = {
  deductibility_policy: "in_kind",
  in_kind_description: "A used laptop",
} satisfies DeductibilityAnswer;

type FundName = "first" | "second";

interface CaseLine {
  amount: number;
  fund?: FundName;
  fee?: true;
  own?: DeductibilityAnswer;
  shared?: true;
}

interface Expected {
  deductible: number | null;
  source: DeductibilityFacts["source"];
  value?: number;
  isDeductible?: boolean;
  isConfirmed?: boolean;
}

export interface DeductibilityCase {
  name: string;
  funds?: Partial<Record<FundName, DeductibilityAnswer>>;
  legalEntity?: DeductibilityDefault;
  organization?: DeductibilityDefault;
  lines: CaseLine[];
  left?: number[];
  total: number;
  expected: Expected[];
}

export const DEDUCTIBILITY_CASES: DeductibilityCase[] = [
  {
    name: "a benefit is taken off the gift",
    funds: { first: DINNER },
    lines: [{ amount: 10_000, fund: "first" }],
    total: 6000,
    expected: [{ deductible: 6000, source: "fund", value: 4000 }],
  },
  {
    name: "a refund is taken off what is left after the benefit",
    funds: { first: DINNER },
    lines: [{ amount: 10_000, fund: "first" }],
    left: [6000],
    total: 2000,
    expected: [{ deductible: 2000, source: "fund", value: 4000 }],
  },
  {
    name: "a benefit worth more than what is left gives 0 and never less",
    funds: { first: DINNER },
    lines: [{ amount: 10_000, fund: "first" }],
    left: [3999],
    total: 0,
    expected: [
      { deductible: 0, source: "fund", value: 4000, isDeductible: false },
    ],
  },
  {
    name: "one fund's value is taken off once over its lines",
    funds: { first: DINNER },
    lines: [
      { amount: 1500, fund: "first" },
      { amount: 7000, fund: "second", own: NOT },
      { amount: 5037, fund: "first" },
    ],
    total: 2537,
    expected: [
      { deductible: 0, source: "fund", value: 1500, isDeductible: false },
      { deductible: 0, source: "line", isDeductible: false },
      { deductible: 2537, source: "fund", value: 2500 },
    ],
  },
  {
    name: "a line's own answer comes first and has a value of its own",
    funds: { first: DINNER },
    legalEntity: "non_deductible",
    lines: [
      { amount: 5000, fund: "first", own: DINNER },
      { amount: 5000, fund: "first" },
    ],
    total: 2000,
    expected: [
      { deductible: 1000, source: "line", value: 4000 },
      { deductible: 1000, source: "fund", value: 4000 },
    ],
  },
  {
    name: "the issuer's default comes before the organization's",
    legalEntity: "non_deductible",
    organization: "fully_deductible",
    lines: [{ amount: 5000, fund: "first" }],
    total: 0,
    expected: [{ deductible: 0, source: "legal_entity", isDeductible: false }],
  },
  {
    name: "the organization's default comes before the built-in one",
    organization: "non_deductible",
    lines: [{ amount: 5000, fund: "first" }],
    total: 0,
    expected: [{ deductible: 0, source: "tenant", isDeductible: false }],
  },
  {
    name: "a gift nobody answered for counts in full and is not confirmed, and neither is its fee",
    lines: [
      { amount: 5037, fund: "first" },
      { amount: 163, fee: true },
    ],
    total: 5200,
    expected: [
      { deductible: 5037, source: "built_in", isConfirmed: false },
      { deductible: 163, source: "fee_cover", isConfirmed: false },
    ],
  },
  {
    name: "a gift in kind has no amount and stays out of the total",
    lines: [
      { amount: 5000, fund: "first", own: LAPTOP },
      { amount: 2500, fund: "second", own: FULL },
    ],
    total: 2500,
    expected: [
      { deductible: null, source: "line", isDeductible: false },
      { deductible: 2500, source: "line" },
    ],
  },
  {
    name: "a covered fee counts when a line of the gift does",
    funds: { first: DINNER, second: NOT },
    lines: [
      { amount: 10_000, fund: "first" },
      { amount: 2000, fund: "second" },
      { amount: 300, fee: true },
    ],
    total: 6300,
    expected: [
      { deductible: 6000, source: "fund", value: 4000 },
      { deductible: 0, source: "fund", isDeductible: false },
      { deductible: 300, source: "fee_cover" },
    ],
  },
  {
    name: "a covered fee does not count when nothing else in the gift does",
    funds: { first: NOT },
    lines: [
      { amount: 5000, fund: "first" },
      { amount: 150, fee: true },
    ],
    total: 0,
    expected: [
      { deductible: 0, source: "fund", isDeductible: false },
      { deductible: 0, source: "fee_cover", isDeductible: false },
    ],
  },
  {
    name: "a covered fee does not count once the only deductible line is refunded",
    funds: { first: FULL, second: NOT },
    lines: [
      { amount: 5000, fund: "first" },
      { amount: 5000, fund: "second" },
      { amount: 300, fee: true },
    ],
    left: [0, 5000, 150],
    total: 0,
    expected: [
      { deductible: 0, source: "fund" },
      { deductible: 0, source: "fund", isDeductible: false },
      { deductible: 0, source: "fee_cover", isDeductible: false },
    ],
  },
  {
    name: "what is left of a covered fee still counts when every other line is refunded and all of them counted in full",
    lines: [
      { amount: 5000, fund: "first" },
      { amount: 2000, fund: "second" },
      { amount: 300, fee: true },
    ],
    left: [0, 0, 100],
    total: 100,
    expected: [
      { deductible: 0, source: "built_in", isConfirmed: false },
      { deductible: 0, source: "built_in", isConfirmed: false },
      { deductible: 100, source: "fee_cover", isConfirmed: false },
    ],
  },
  {
    name: "what is left of a covered fee does not count when every other line is refunded and one of them never counted",
    funds: { first: FULL, second: NOT },
    lines: [
      { amount: 5000, fund: "first" },
      { amount: 2000, fund: "second" },
      { amount: 300, fee: true },
    ],
    left: [0, 0, 100],
    total: 0,
    expected: [
      { deductible: 0, source: "fund" },
      { deductible: 0, source: "fund", isDeductible: false },
      { deductible: 0, source: "fee_cover", isDeductible: false },
    ],
  },
  {
    name: "a covered fee can have an answer of its own",
    funds: { first: FULL },
    lines: [
      { amount: 5000, fund: "first" },
      { amount: 150, fee: true, own: NOT },
    ],
    total: 5000,
    expected: [
      { deductible: 5000, source: "fund" },
      { deductible: 0, source: "line", isDeductible: false },
    ],
  },
  {
    name: "one answer that several lines share has its value taken off once over their sum",
    lines: [
      { amount: 1500, own: DINNER, shared: true },
      { amount: 45_000, own: DINNER, shared: true },
    ],
    total: 42_500,
    expected: [
      { deductible: 0, source: "line", value: 1500, isDeductible: false },
      { deductible: 42_500, source: "line", value: 2500 },
    ],
  },
  {
    name: "a line with the same answer of its own does not join the lines that share one",
    lines: [
      { amount: 5000, own: DINNER },
      { amount: 3000, own: DINNER, shared: true },
      { amount: 5000, own: DINNER, shared: true },
    ],
    total: 5000,
    expected: [
      { deductible: 1000, source: "line", value: 4000 },
      { deductible: 0, source: "line", value: 3000, isDeductible: false },
      { deductible: 4000, source: "line", value: 1000 },
    ],
  },
  {
    name: "one item that several lines share has no amount on any of them",
    lines: [
      { amount: 4000, own: LAPTOP, shared: true },
      { amount: 2000, own: LAPTOP, shared: true },
      { amount: 1000, own: FULL },
    ],
    total: 1000,
    expected: [
      { deductible: null, source: "line", isDeductible: false },
      { deductible: null, source: "line", isDeductible: false },
      { deductible: 1000, source: "line" },
    ],
  },
  {
    name: "a refund of one line leaves the shared value on the others",
    lines: [
      { amount: 5000, own: DINNER, shared: true },
      { amount: 9000, own: DINNER, shared: true },
    ],
    left: [0, 9000],
    total: 5000,
    expected: [
      { deductible: 0, source: "line", value: 0, isDeductible: false },
      { deductible: 5000, source: "line", value: 4000 },
    ],
  },
];

export function caseInput(item: DeductibilityCase) {
  return {
    legal_entity_default: item.legalEntity ?? null,
    tenant_default: item.organization ?? null,
    lines: item.lines.map((line, index) => ({
      line_id: String(index + 1),
      amount: item.left?.[index] ?? line.amount,
      is_fee_cover: line.fee ?? false,
      override: line.own ?? null,
      is_shared: line.shared ?? false,
      designation: null,
      fund: line.fund
        ? { id: line.fund, answer: item.funds?.[line.fund] ?? null }
        : null,
    })),
  };
}

export function expectedFacts({ expected }: DeductibilityCase) {
  return expected.map((line) => ({
    deductible_amount: line.deductible,
    source: line.source,
    goods_services_fmv: line.value ?? null,
    is_deductible: line.isDeductible ?? true,
    is_confirmed: line.isConfirmed ?? true,
  }));
}
