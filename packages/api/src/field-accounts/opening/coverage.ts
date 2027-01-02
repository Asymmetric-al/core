import { createHash } from "node:crypto";

const LARGEST_AMOUNT = 9_223_372_036_854_775_807n;

export type OpeningDisposition =
  | "exact_history"
  | "opening_residual"
  | "reference_only"
  | "intentional_exclusion"
  | "unresolved";

export interface OpeningPosition {
  accountId: string;
  reportedMinor: bigint;
  authorizedMinor: bigint;
  residualMinor: bigint;
  resolvedBy: {
    owner: "external_obligation" | "lifecycle_disposition";
    reference: string;
  } | null;
}

export interface OpeningFact {
  family: string;
  id: string;
  groupId: string | null;
  accountId: string | null;
  amountMinor: bigint;
  occurredAtMicros: bigint;
  sequence: number;
  disposition: OpeningDisposition;
  notBalanceBearing: string | null;
}

export interface OpeningGroup {
  family: string;
  id: string;
  factIds: string[];
  currencies: string[];
  determination: {
    accountId: string;
    startsAtMicros: bigint;
    endsAtMicros: bigint;
    partialPeriodPolicy: string;
  } | null;
}

export interface OpeningPackage {
  tenantId: string;
  legalEntityId: string;
  currency: string;
  throughMicros: bigint;
  accountIds: string[];
  positions: OpeningPosition[];
  families: {
    name: string;
    completeThroughMicros: bigint;
    assessments: boolean;
  }[];
  groups: OpeningGroup[];
  facts: OpeningFact[];
  control: { accounts: number; facts: number; reportedMinor: bigint };
}

const causeOrder = [
  "accounts_missing",
  "position_count",
  "family_incomplete",
  "fact_repeated",
  "fact_unplaced",
  "fact_unresolved",
  "fact_after_boundary",
  "exclusion_unproved",
  "group_split",
  "group_crosses_currencies",
  "assessment_incomplete",
  "history_order_unclear",
  "history_negative",
  "position_negative",
  "position_unexplained",
  "position_not_conserved",
  "control_total_differs",
  "amount_out_of_range",
] as const;

export type OpeningCause = (typeof causeOrder)[number];

type Hold = (code: OpeningCause, id: string) => void;

const inOrder = (left: string | bigint, right: string | bigint) => {
  if (left === right) {
    return 0;
  }

  return left < right ? -1 : 1;
};

const factKey = (family: string, id: string) => `${family}/${id}`;
const isBlank = (text: string | null) => !text?.trim();

const inRange = (amount: bigint) =>
  amount >= -LARGEST_AMOUNT && amount <= LARGEST_AMOUNT;

const sum = (amounts: bigint[]) =>
  amounts.reduce((total, amount) => total + amount, 0n);

const sorted = <Item>(
  items: Item[],
  compare: (left: Item, right: Item) => number,
) => [...items].sort(compare);

const repeated = (items: string[]) => {
  const seen = new Set<string>();

  return items.filter((item) => seen.size === seen.add(item).size);
};

const grouped = (
  facts: OpeningFact[],
  keyOf: (fact: OpeningFact) => string,
) => {
  const groups = new Map<string, OpeningFact[]>();

  for (const fact of facts) {
    const key = keyOf(fact);
    const group = groups.get(key);

    if (group) {
      group.push(fact);
    } else {
      groups.set(key, [fact]);
    }
  }

  return groups;
};

const byKey = (
  left: { family: string; id: string },
  right: { family: string; id: string },
) => inOrder(left.family, right.family) || inOrder(left.id, right.id);

const byMoment = (left: OpeningFact, right: OpeningFact) =>
  inOrder(left.occurredAtMicros, right.occurredAtMicros) ||
  left.sequence - right.sequence ||
  inOrder(left.family, right.family) ||
  inOrder(left.groupId ?? "", right.groupId ?? "") ||
  inOrder(left.id, right.id);

const sameMoment = (left: OpeningFact, right: OpeningFact) =>
  left.occurredAtMicros === right.occurredAtMicros &&
  left.sequence === right.sequence;

const sameGroup = (left: OpeningFact, right: OpeningFact) =>
  left.groupId !== null &&
  left.groupId === right.groupId &&
  left.family === right.family;

function checkFacts(input: OpeningPackage, hold: Hold) {
  const accounts = new Set(input.accountIds);
  const families = new Set(input.families.map((family) => family.name));
  const seen = new Set<string>();

  for (const fact of input.facts) {
    const key = factKey(fact.family, fact.id);

    if (seen.has(key)) {
      hold("fact_repeated", key);
    }

    seen.add(key);

    const needsAccount =
      fact.disposition === "exact_history" ||
      fact.disposition === "opening_residual";

    if (
      !families.has(fact.family) ||
      (fact.accountId === null ? needsAccount : !accounts.has(fact.accountId))
    ) {
      hold("fact_unplaced", key);
    }

    if (fact.disposition === "unresolved") {
      hold("fact_unresolved", key);
    }

    if (fact.occurredAtMicros >= input.throughMicros) {
      hold("fact_after_boundary", key);
    }

    if (
      fact.disposition === "intentional_exclusion" &&
      isBlank(fact.notBalanceBearing)
    ) {
      hold("exclusion_unproved", key);
    }

    if (!inRange(fact.amountMinor)) {
      hold("amount_out_of_range", key);
    }
  }
}

function checkGroups(input: OpeningPackage, hold: Hold) {
  const members = grouped(
    input.facts.filter((fact) => fact.groupId !== null),
    (fact) => factKey(fact.family, fact.groupId ?? ""),
  );

  const declared = input.groups.map((group) => factKey(group.family, group.id));
  const known = new Set(declared);

  for (const key of [
    ...repeated(declared),
    ...[...members.keys()].filter((group) => !known.has(group)),
  ]) {
    hold("group_split", key);
  }

  for (const group of input.groups) {
    const key = factKey(group.family, group.id);
    const facts = members.get(key) ?? [];

    if (group.currencies.some((currency) => currency !== input.currency)) {
      if (facts.some((fact) => fact.disposition !== "reference_only")) {
        hold("group_crosses_currencies", key);
      }
    } else if (
      facts.length !== group.factIds.length ||
      facts.some((fact) => !group.factIds.includes(fact.id)) ||
      new Set(facts.map((fact) => fact.disposition)).size !== 1
    ) {
      hold("group_split", key);
    }
  }
}

function checkAssessments(input: OpeningPackage, hold: Hold) {
  const assessed = new Set(
    input.families
      .filter((family) => family.assessments)
      .map((family) => family.name),
  );

  const determinations = new Map(
    input.groups.map((group) => [
      factKey(group.family, group.id),
      group.determination,
    ]),
  );

  const periods: {
    key: string;
    accountId: string;
    start: bigint;
    end: bigint;
  }[] = [];

  for (const [key, facts] of grouped(
    input.facts.filter(
      (fact) =>
        fact.disposition === "exact_history" && assessed.has(fact.family),
    ),
    (fact) => factKey(fact.family, fact.groupId ?? fact.id),
  )) {
    const determination = determinations.get(key);

    if (
      !determination ||
      isBlank(determination.partialPeriodPolicy) ||
      determination.startsAtMicros >= determination.endsAtMicros ||
      facts.some(
        (fact) =>
          fact.groupId === null || fact.accountId !== determination.accountId,
      )
    ) {
      hold("assessment_incomplete", key);
    } else {
      periods.push({
        key,
        accountId: determination.accountId,
        start: determination.startsAtMicros,
        end: determination.endsAtMicros,
      });
    }
  }

  let longest: (typeof periods)[number] | undefined;

  for (const period of sorted(
    periods,
    (left, right) =>
      inOrder(left.accountId, right.accountId) ||
      inOrder(left.start, right.start) ||
      inOrder(left.key, right.key),
  )) {
    const earlier =
      longest?.accountId === period.accountId ? longest : undefined;

    if (earlier && period.start < earlier.end) {
      hold("assessment_incomplete", earlier.key);
      hold("assessment_incomplete", period.key);
    }

    longest = earlier && earlier.end >= period.end ? earlier : period;
  }
}

function historyOf(accountId: string, facts: OpeningFact[], hold: Hold) {
  let balance = 0n;

  for (const [index, fact] of facts.entries()) {
    const next = facts.at(index + 1);

    balance += fact.amountMinor;

    if (!inRange(balance)) {
      hold("amount_out_of_range", accountId);
    }

    if (next && sameMoment(fact, next)) {
      if (sameGroup(fact, next)) {
        continue;
      }

      hold("history_order_unclear", accountId);
    }

    if (balance < 0n) {
      hold("history_negative", accountId);
    }
  }

  return balance;
}

function checkPosition(position: OpeningPosition, exact: bigint, hold: Hold) {
  const { accountId, reportedMinor, authorizedMinor, residualMinor } = position;

  if (authorizedMinor < 0n) {
    hold("position_negative", accountId);
  }

  if (
    reportedMinor !== authorizedMinor &&
    isBlank(position.resolvedBy?.reference ?? null)
  ) {
    hold("position_unexplained", accountId);
  }

  if (residualMinor < 0n || exact + residualMinor !== authorizedMinor) {
    hold("position_not_conserved", accountId);
  }

  if (![reportedMinor, authorizedMinor, residualMinor].every(inRange)) {
    hold("amount_out_of_range", accountId);
  }
}

function digestOf(input: OpeningPackage) {
  const text = JSON.stringify([
    "field_account_opening_package@1",
    input.tenantId,
    input.legalEntityId,
    input.currency,
    input.throughMicros.toString(),
    sorted(input.accountIds, inOrder),
    sorted(input.positions, (left, right) =>
      inOrder(left.accountId, right.accountId),
    ).map((position) => [
      position.accountId,
      position.reportedMinor.toString(),
      position.authorizedMinor.toString(),
      position.residualMinor.toString(),
      position.resolvedBy?.owner ?? null,
      position.resolvedBy?.reference ?? null,
    ]),
    sorted(input.families, (left, right) => inOrder(left.name, right.name)).map(
      (family) => [
        family.name,
        family.completeThroughMicros.toString(),
        family.assessments,
      ],
    ),
    sorted(input.groups, byKey).map((group) => [
      group.family,
      group.id,
      sorted(group.factIds, inOrder),
      sorted(group.currencies, inOrder),
      group.determination && [
        group.determination.accountId,
        group.determination.startsAtMicros.toString(),
        group.determination.endsAtMicros.toString(),
        group.determination.partialPeriodPolicy,
      ],
    ]),
    sorted(input.facts, byKey).map((fact) => [
      fact.family,
      fact.id,
      fact.groupId,
      fact.accountId,
      fact.amountMinor.toString(),
      fact.occurredAtMicros.toString(),
      fact.sequence,
      fact.disposition,
      fact.notBalanceBearing,
    ]),
    [
      input.control.accounts,
      input.control.facts,
      input.control.reportedMinor.toString(),
    ],
  ]);

  return createHash("sha256").update(text, "utf-8").digest("hex");
}

export function proveOpeningCoverage(input: OpeningPackage) {
  const held = new Map<OpeningCause, Set<string>>();

  const hold: Hold = (code, id) => {
    held.set(code, (held.get(code) ?? new Set()).add(id));
  };

  const accountIds = sorted(input.accountIds, inOrder);

  if (accountIds.length === 0) {
    hold("accounts_missing", input.currency);
  }

  const positions = new Map(
    input.positions.map((position) => [position.accountId, position]),
  );

  const known = new Set(accountIds);

  for (const accountId of [
    ...repeated(accountIds),
    ...repeated(input.positions.map((position) => position.accountId)),
    ...accountIds.filter((id) => !positions.has(id)),
    ...[...positions.keys()].filter((id) => !known.has(id)),
  ]) {
    hold("position_count", accountId);
  }

  for (const family of input.families) {
    if (family.completeThroughMicros < input.throughMicros) {
      hold("family_incomplete", family.name);
    }
  }

  checkFacts(input, hold);
  checkGroups(input, hold);
  checkAssessments(input, hold);

  const history = grouped(
    sorted(
      input.facts.filter((fact) => fact.disposition === "exact_history"),
      byMoment,
    ),
    (fact) => fact.accountId ?? "",
  );

  const accounts = accountIds.flatMap((accountId) => {
    const position = positions.get(accountId);

    if (!position) {
      return [];
    }

    const exact = historyOf(accountId, history.get(accountId) ?? [], hold);

    checkPosition(position, exact, hold);

    return {
      accountId,
      exactHistoryMinor: exact,
      residualMinor: position.residualMinor,
      positionMinor: position.authorizedMinor,
    };
  });

  if (
    input.control.accounts !== input.positions.length ||
    input.control.facts !== input.facts.length ||
    input.control.reportedMinor !==
      sum(input.positions.map((position) => position.reportedMinor))
  ) {
    hold("control_total_differs", input.currency);
  }

  if (held.size > 0) {
    return {
      outcome: "blocked",
      causes: causeOrder.flatMap((code) => {
        const ids = held.get(code);

        return ids ? { code, ids: sorted([...ids], inOrder) } : [];
      }),
    } as const;
  }

  const countOf = (disposition: OpeningDisposition) =>
    input.facts.filter((fact) => fact.disposition === disposition).length;

  return {
    outcome: "complete",
    packageSha256: digestOf(input),
    accounts,
    totals: {
      exactHistoryMinor: sum(accounts.map((item) => item.exactHistoryMinor)),
      residualMinor: sum(accounts.map((item) => item.residualMinor)),
      positionMinor: sum(accounts.map((item) => item.positionMinor)),
    },
    dispositions: {
      exact_history: countOf("exact_history"),
      opening_residual: countOf("opening_residual"),
      reference_only: countOf("reference_only"),
      intentional_exclusion: countOf("intentional_exclusion"),
      unresolved: countOf("unresolved"),
    },
  } as const;
}
