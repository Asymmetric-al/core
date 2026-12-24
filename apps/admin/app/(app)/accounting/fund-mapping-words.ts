import {
  MAPPING_REASON_LIMIT,
  MAPPING_REFUSED,
} from "@asym/api/admin/accounting/mapping-answer";
import type {
  FundMapping,
  MappingChange,
  MappingFund,
  MappingMissionary,
} from "@asym/api/admin/accounting/mapping-answer";
import { formatCents } from "@asym/missionary/components/money-units";

import type { UseMapping } from "./fund-mapping-api";

export type Draft = Readonly<Record<string, string | null>>;

export interface Reviewed {
  mapping: FundMapping;
  changes: MappingChange[];
}

export interface Attempt {
  command: UseMapping;
  before: FundMapping;
}

export type Fate = "stored" | "overtaken" | "later" | "unknown";

const FUND_MEANINGS: Record<MappingFund["restrictionClass"], string> = {
  unrestricted: "For general use",
  purpose_restricted: "For a specific purpose",
};

export const fundMeaning = ({ restrictionClass }: MappingFund) =>
  FUND_MEANINGS[restrictionClass];

export function tellApart(items: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();

  for (const { name } of items) {
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }

  return new Map(
    items.map(({ id, name }) => [
      id,
      (counts.get(name) ?? 0) > 1 ? `${name} (${id.slice(0, 8)})` : name,
    ]),
  );
}

export function choiceOf(
  { id, fundId }: MappingMissionary,
  funds: readonly MappingFund[],
  draft: Draft,
) {
  const chosen = draft[id];

  return chosen === null ||
    funds.some((fund) => fund.id === chosen && fund.isActive)
    ? (chosen ?? null)
    : fundId;
}

export function withChoice(
  draft: Draft,
  { id, fundId }: MappingMissionary,
  chosen: string | null,
): Draft {
  const { [id]: _earlier, ...others } = draft;

  return chosen === fundId ? others : { ...others, [id]: chosen };
}

export const changesOf = (
  { missionaries, funds }: FundMapping,
  draft: Draft,
): MappingChange[] =>
  missionaries.flatMap((missionary) => {
    const fundId = choiceOf(missionary, funds, draft);

    return fundId === missionary.fundId
      ? []
      : [{ missionaryId: missionary.id, fundId }];
  });

const whatWasReviewed = ({ mapping, changes }: Reviewed) =>
  JSON.stringify([
    mapping.version,
    mapping.books,
    mapping.openingDate,
    mapping.missionaries.map(({ id, needs }) => [id, needs]),
    changes,
  ]);

export const isSameReview = (left: Reviewed, right: Reviewed) =>
  whatWasReviewed(left) === whatWasReviewed(right);

export function stillWithoutFund(
  { missionaries }: FundMapping,
  changes: readonly MappingChange[],
) {
  const changed = new Map(
    changes.map(({ missionaryId, fundId }) => [missionaryId, fundId]),
  );

  return missionaries.filter(({ id, needs }) =>
    changed.has(id) ? changed.get(id) === null : needs !== null,
  ).length;
}

const giftsOf = ({ waiting }: Pick<MappingMissionary, "waiting">) =>
  waiting.reduce((total, { gifts }) => total + gifts, 0);

export const needingFirst = (missionaries: readonly MappingMissionary[]) =>
  [...missionaries].sort(
    (left, right) =>
      Number(left.needs === null) - Number(right.needs === null) ||
      giftsOf(right) - giftsOf(left),
  );

export const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const missionariesInWords = (count: number) =>
  counted(count, "missionary", "missionaries");

export const waitingInWords = (
  missionary: Pick<MappingMissionary, "waiting">,
) => {
  const count = giftsOf(missionary);

  if (count === 0) {
    return "No gifts are waiting.";
  }

  const money = missionary.waiting
    .map(({ amount, currency }) => formatCents(amount, currency))
    .join(" and ");

  return `${counted(count, "gift is", "gifts are")} waiting: ${money}`;
};

export function reasonProblem(reason: string) {
  if (!reason) {
    return MAPPING_REFUSED.reason_missing;
  }

  return (reason.match(/./gsu) ?? []).length > MAPPING_REASON_LIMIT
    ? MAPPING_REFUSED.reason_too_long
    : undefined;
}

const assignmentsOf = ({ missionaries }: FundMapping) =>
  new Map(missionaries.map(({ id, fundId }) => [id, fundId]));

const assignedCount = (assignments: ReadonlyMap<string, string | null>) =>
  [...assignments.values()].filter((fundId) => fundId !== null).length;

export function fateOf(
  { command, before }: Attempt,
  mapping: FundMapping,
): Fate {
  const ours = command.expectedVersion + 1;

  if (mapping.version < ours) {
    return "unknown";
  }

  const next = mapping.versions.find(({ version }) => version === ours);

  if (next?.reason !== command.reason) {
    return "overtaken";
  }

  if (mapping.version > ours) {
    return "later";
  }

  const now = assignmentsOf(mapping);
  const expected = assignmentsOf(before);

  for (const { missionaryId, fundId } of command.changes) {
    expected.set(missionaryId, fundId);
  }

  return assignedCount(now) === assignedCount(expected) &&
    [...expected].every(
      ([id, fundId]) => fundId === null || now.get(id) === fundId,
    )
    ? "stored"
    : "overtaken";
}
