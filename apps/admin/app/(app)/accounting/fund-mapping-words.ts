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

export function changesOf(
  { missionaries, funds }: FundMapping,
  draft: Draft,
): MappingChange[] {
  const open = new Set(
    funds.filter(({ isActive }) => isActive).map(({ id }) => id),
  );

  return missionaries.flatMap(({ id, fundId }) => {
    const chosen = draft[id];

    return chosen === undefined ||
      chosen === fundId ||
      (chosen !== null && !open.has(chosen))
      ? []
      : [{ missionaryId: id, fundId: chosen }];
  });
}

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

const giftsOf = ({ waiting }: MappingMissionary) =>
  waiting.reduce((total, { gifts }) => total + gifts, 0);

export const needingFirst = (missionaries: readonly MappingMissionary[]) =>
  [...missionaries].sort(
    (left, right) =>
      Number(left.needs === null) - Number(right.needs === null) ||
      giftsOf(right) - giftsOf(left),
  );

const counted = (count: number, one: string, many: string) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export const missionariesInWords = (count: number) =>
  counted(count, "missionary", "missionaries");

export const waitingInWords = (missionary: MappingMissionary) => {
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

export function fateOf(command: UseMapping, mapping: FundMapping): Fate {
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

  const now = new Map(
    mapping.missionaries.map(({ id, fundId }) => [id, fundId]),
  );

  return command.changes.every(
    ({ missionaryId, fundId }) => now.get(missionaryId) === fundId,
  )
    ? "stored"
    : "overtaken";
}
