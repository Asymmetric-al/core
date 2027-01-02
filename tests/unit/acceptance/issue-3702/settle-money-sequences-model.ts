import { createHash } from "node:crypto";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { dayIn } from "../issue-1091/refunds-harness";
import { chargeOn } from "../issue-1099/fees-harness";

type Family = "charge" | "refund" | "dispute" | "topup" | "adjustment";

export const PAIRS = {
  charge: { family: "charge", cents: 6100, on: [-1, 9], back: [-1, 12] },
  refund: { family: "refund", cents: 2000, on: [-1, 10], back: [-1, 17] },
  dispute: { family: "dispute", cents: 10_000, on: [-2, 20], back: [-1, 18] },
  outside: { family: "refund", cents: 3000, on: [-2, 11], back: [-1, 13] },
  outside_dispute: {
    family: "dispute",
    cents: 3300,
    on: [-1, 6],
    back: [-1, 14],
  },
  outside_charge: {
    family: "charge",
    cents: 3600,
    on: [-1, 7],
    back: [-1, 15],
  },
  top_up: { family: "topup", cents: 4000, on: [-1, 8], back: [-1, 16] },
  early_top_up: { family: "topup", cents: 3000, on: null, back: [-3, 18] },
  early_refund: { family: "refund", cents: 2300, on: null, back: [-3, 19] },
  early_payment: {
    family: "refund",
    cents: 5000,
    on: [-3, 20],
    back: [-2, 12],
  },
  unposted: { family: "charge", cents: 2500, on: [-2, 6], back: null },
  unposted_refund: {
    family: "refund",
    cents: 2500,
    on: [-1, 11],
    back: null,
  },
  adjustment: {
    family: "adjustment",
    cents: 1500,
    on: [-2, 14],
    back: [-1, 5],
  },
} as const satisfies Record<
  string,
  {
    family: Family;
    cents: number;
    on: readonly [number, number] | null;
    back: readonly [number, number] | null;
  }
>;

export type Pair = keyof typeof PAIRS;

export const PAIR_NAMES = [
  "charge",
  "refund",
  "dispute",
  "outside",
  "outside_dispute",
  "outside_charge",
  "top_up",
  "early_top_up",
  "early_refund",
  "early_payment",
  "unposted",
  "unposted_refund",
  "adjustment",
] as const satisfies readonly Pair[];

export const LATER = [-1, 26] as const;

export const LAST_DAY = dayIn(...LATER);

export const DAY_AFTER = dayIn(-1, 27);

export const OPENING_CENTS = 5700;

export const PAID = [
  { left: dayIn(-1, 22), arrives: dayIn(-1, 24) },
  { left: dayIn(-1, 23), arrives: dayIn(-1, 25) },
] as const;

type Kind = Pick<ComponentFacts, "type" | "reporting_category">;

const KINDS: Record<Family, { out: Kind; back: Kind }> = {
  charge: {
    out: { type: "charge", reporting_category: "charge" },
    back: {
      type: "payment_failure_refund",
      reporting_category: "charge_failure",
    },
  },
  refund: {
    out: { type: "refund", reporting_category: "refund" },
    back: { type: "refund_failure", reporting_category: "refund_failure" },
  },
  dispute: {
    out: { type: "adjustment", reporting_category: "dispute" },
    back: { type: "adjustment", reporting_category: "dispute_reversal" },
  },
  topup: {
    out: { type: "topup", reporting_category: "topup" },
    back: { type: "topup_reversal", reporting_category: "topup_reversal" },
  },
  adjustment: {
    out: { type: "adjustment", reporting_category: "other_adjustment" },
    back: { type: "adjustment", reporting_category: "other_adjustment" },
  },
};

const COMES_IN: ReadonlySet<Family> = new Set(["charge", "topup"]);

export type Step =
  | {
      kind: "arrives";
      pair: Pair;
      back: boolean;
      named: boolean;
      heard: boolean;
      later: boolean;
    }
  | { kind: "hears"; of: number }
  | { kind: "loses" }
  | { kind: "changes"; of: number; how: Change; both: boolean }
  | { kind: "decides"; row: number; to: number; fund: number }
  | { kind: "takes_back"; row: number }
  | { kind: "releases" }
  | { kind: "pays"; but: number };

export const CHANGES = [
  "less",
  "more",
  "as_before",
  "currency",
  "payment",
] as const;

export type Change = (typeof CHANGES)[number];

export interface Movement {
  slot: string;
  facts: ComponentFacts;
  first: ComponentFacts;
  earlier: ComponentFacts[];
  early: boolean;
}

export interface Named {
  category: string;
  payment?: string;
  source?: string;
}

export interface Entry {
  id: string;
  entry: string;
  event: string;
  hand: boolean;
  undoes: string | null;
  payout: string | null;
  names: Named | null;
  component: string | null;
  funds: Record<string, number>;
  cents: number;
}

export interface Stands {
  cents: number;
  entries: Entry[];
}

export const EMPTY: Stands = { cents: 0, entries: [] };

export const isReady = ({ review_sha256: digest = null }: UnvalidatedFields) =>
  digest !== null;

export const uuidOf = (text: string) => {
  const digest = createHash("md5").update(text).digest("hex");

  return [
    digest.slice(0, 8),
    digest.slice(8, 12),
    digest.slice(12, 16),
    digest.slice(16, 20),
    digest.slice(20),
  ].join("-");
};

export const charged = (
  { stage }: { stage: { pi: string } },
  date: string,
  cents: number,
) => chargeOn(date, cents, 0, { payment_intent: stage.pi });

export function made(
  family: Family,
  back: boolean,
  date: string,
  cents: number,
  over: Partial<ComponentFacts>,
) {
  const comesIn = COMES_IN.has(family) !== back;
  const kind = KINDS[family][back ? "back" : "out"];

  const source =
    family === "adjustment"
      ? { source_kind: null, source_livemode: null }
      : { source_kind: family };

  return chargeOn(date, comesIn ? cents : -cents, 0, {
    ...kind,
    payment_intent: null,
    ...source,
    ...over,
  });
}

export const cameBack = ({ reporting_category: category }: ComponentFacts) =>
  category === "topup_reversal" ||
  category === "dispute_reversal" ||
  category.endsWith("_failure");

export const familyOf = ({ reporting_category: category }: ComponentFacts) =>
  category.split("_")[0];

export const centsOf = ({ facts }: Movement) =>
  facts.currency === "usd" ? facts.amount : 0;

export const beyond = (cents: number, amount: number) =>
  cents > 0 ? cents > Math.max(amount, 0) : cents < Math.min(amount, 0);

export const isPartOf = (cents: number, amount: number) =>
  cents === 0 ||
  (Math.sign(cents) === Math.sign(amount) &&
    Math.abs(cents) < Math.abs(amount));

export const fits = (facts: ComponentFacts, named: Named) =>
  facts.reporting_category === named.category &&
  (named.source === undefined
    ? facts.payment_intent === named.payment
    : facts.source_id === named.source);

export function pairNamed(name: string | undefined): Pair {
  const pair = PAIR_NAMES.find((one) => one === name);

  if (!pair) {
    throw new Error(`Expected a pair: ${name}`);
  }

  return pair;
}

const ACCOUNT_ROLES = [
  "expense",
  "other_asset",
  "other_liability",
  "other_income",
  "bank",
] as const;

export function accountNamed(name: string) {
  const found = ACCOUNT_ROLES.find((one) => one === name);

  if (!found) {
    throw new Error(`Expected an account: ${name}`);
  }

  return found;
}
