import {
  differs,
  oracleProperty,
  pass,
  type Observation,
} from "@tanstack/oracles";
import fc from "fast-check";

import {
  deriveEffectiveContribution,
  type ContributionAdjustmentRecord,
  type OriginalContributionValues,
} from "../../src/admin/contribution-shared/effective-values";

type Status = "applied" | "reversed";

type Line = {
  id: string;
  amountCents: number;
  fundId: string | null;
  missionaryId: string | null;
  memo: string | null;
};

type Correction = {
  at: number;
  micro: number;
  readKey: number;
  status: Status;
  amountCents: number | undefined;
  fundId: string | null | undefined;
  missionaryId: string | null | undefined;
  paymentStatus: string | undefined;
  lines: Array<Line> | undefined;
};

type History = {
  original: OriginalContributionValues;
  corrections: Array<Correction>;
};

type Entry = Correction & { id: string; index: number };

type Plan = {
  original: OriginalContributionValues;
  entries: Array<Entry>;
  readOrder: Array<Entry>;
};

type Outcome<T> = { value: T } | { refused: string };

const FUNDS = ["fund-general", "fund-relief", "fund-schools"];
const MISSIONARIES = ["missionary-a", "missionary-b", "missionary-c"];
const PAYMENT_STATUSES = ["succeeded", "pending", "refunded", "failed"];
const LAST_MILLISECOND = 863_999_999;
const LARGEST_AMOUNT = 100_000_000;
const MICROS_PER_DAY = 86_400_000_000;

const fundIds = fc.option(fc.constantFrom(...FUNDS), { nil: null });
const missionaryIds = fc.option(fc.constantFrom(...MISSIONARIES), {
  nil: null,
});
const amounts = fc.integer({ min: 0, max: LARGEST_AMOUNT });

const designationLine: fc.Arbitrary<Line> = fc.record({
  id: fc.constantFrom("line-1", "line-2", "line-3"),
  amountCents: amounts,
  fundId: fundIds,
  missionaryId: missionaryIds,
  memo: fc.option(fc.constantFrom("in memory", "general support"), {
    nil: null,
  }),
});

const originals: fc.Arbitrary<OriginalContributionValues> = fc.record({
  amountCents: amounts,
  fundId: fundIds,
  missionaryId: missionaryIds,
  paymentStatus: fc.constantFrom(...PAYMENT_STATUSES),
});

const untouched = { nil: undefined, freq: 2 } as const;

function correctionsOf(
  statuses: ReadonlyArray<Status>,
  lines: fc.Arbitrary<Array<Line> | undefined>,
): fc.Arbitrary<Array<Correction>> {
  return fc.uniqueArray(
    fc.record({
      at: fc.integer({ min: 0, max: LAST_MILLISECOND }),
      micro: fc.constant(0),
      readKey: fc.nat({ max: 99 }),
      status: fc.constantFrom(...statuses),
      amountCents: fc.option(amounts, untouched),
      fundId: fc.option(fundIds, untouched),
      missionaryId: fc.option(missionaryIds, untouched),
      paymentStatus: fc.option(fc.constantFrom(...PAYMENT_STATUSES), untouched),
      lines,
    }),
    { selector: (correction) => correction.at, maxLength: 6 },
  );
}

const someLines = fc.option(
  fc.array(designationLine, { minLength: 1, maxLength: 3 }),
  untouched,
);

const appliedHistories: fc.Arbitrary<History> = fc.record({
  original: originals,
  corrections: correctionsOf(["applied"], someLines),
});

const mixedHistories: fc.Arbitrary<History> = fc.record({
  original: originals,
  corrections: correctionsOf(["applied", "reversed"], someLines),
});

const linelessHistories: fc.Arbitrary<History> = fc.record({
  original: originals,
  corrections: correctionsOf(["applied"], fc.constant(undefined)),
});

const pad = (value: number, width: number) =>
  String(value).padStart(width, "0");

function instantText(micros: number): string {
  const day = Math.floor(micros / MICROS_PER_DAY);
  const inDay = micros % MICROS_PER_DAY;
  const hours = Math.floor(inDay / 3_600_000_000);
  const minutes = Math.floor(inDay / 60_000_000) % 60;
  const seconds = Math.floor(inDay / 1_000_000) % 60;
  return `2026-12-${pad(day + 1, 2)}T${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}.${pad(inDay % 1_000_000, 6)}Z`;
}

const microsOf = (entry: Entry) => entry.at * 1000 + entry.micro;

function adjustmentRecord(entry: Entry): ContributionAdjustmentRecord {
  return {
    id: entry.id,
    adjustmentType: "correction",
    status: entry.status,
    effectiveValues: {
      ...(entry.amountCents === undefined
        ? {}
        : { amountCents: entry.amountCents }),
      ...(entry.fundId === undefined ? {} : { fundId: entry.fundId }),
      ...(entry.missionaryId === undefined
        ? {}
        : { missionaryId: entry.missionaryId }),
      ...(entry.paymentStatus === undefined
        ? {}
        : { paymentStatus: entry.paymentStatus }),
      ...(entry.lines === undefined
        ? {}
        : { designationLines: entry.lines.map((line) => ({ ...line })) }),
    },
    reason: "staff correction",
    actorProfileId: "staff-1",
    sourceSurface: "contribution_hub",
    createdAt: instantText(microsOf(entry)),
  };
}

function planReads(history: History): Plan {
  const entries = history.corrections.map((correction, index) => ({
    ...correction,
    id: `adj-${index}`,
    index,
  }));
  return {
    original: history.original,
    entries,
    readOrder: [...entries].sort(
      (left, right) => left.readKey - right.readKey || right.index - left.index,
    ),
  };
}

function outcomeOf<T>(run: () => T): Outcome<T> {
  try {
    return { value: run() };
  } catch (error) {
    return { refused: error instanceof Error ? error.name : "not an error" };
  }
}

const fold = (plan: Plan, order: ReadonlyArray<Entry>) =>
  deriveEffectiveContribution({
    original: { ...plan.original },
    adjustments: order.map(adjustmentRecord),
  });

const seenAt = (trace: ReadonlyArray<Observation>, checkpoint: string) =>
  trace.find((observation) => observation.checkpoint === checkpoint)?.value;

const replaceAt = (
  trace: ReadonlyArray<Observation>,
  checkpoint: string,
  value: unknown,
) =>
  trace.map((observation) =>
    observation.checkpoint === checkpoint
      ? { ...observation, value }
      : observation,
  );

function latestValue<T>(
  entries: ReadonlyArray<Entry>,
  valueOf: (entry: Entry) => T | undefined,
  original: T,
): T {
  let owed = original;
  let latestAt = -1;
  for (const entry of entries) {
    const value = valueOf(entry);
    if (value !== undefined && entry.at > latestAt) {
      owed = value;
      latestAt = entry.at;
    }
  }
  return owed;
}

const SCALAR_FIELDS = [
  "amountCents",
  "fundId",
  "missionaryId",
  "paymentStatus",
] as const;

type ScalarField = (typeof SCALAR_FIELDS)[number];

function owedEffective(plan: Plan): OriginalContributionValues {
  return {
    amountCents: latestValue(
      plan.entries,
      (entry) => entry.amountCents,
      plan.original.amountCents,
    ),
    fundId: latestValue(
      plan.entries,
      (entry) => entry.fundId,
      plan.original.fundId,
    ),
    missionaryId: latestValue(
      plan.entries,
      (entry) => entry.missionaryId,
      plan.original.missionaryId,
    ),
    paymentStatus: latestValue(
      plan.entries,
      (entry) => entry.paymentStatus,
      plan.original.paymentStatus,
    ),
  };
}

const touches = (entry: Entry, field: ScalarField) =>
  entry[field] !== undefined;

function blank(at: number, readKey: number): Correction {
  return {
    at,
    micro: 0,
    readKey,
    status: "applied",
    amountCents: undefined,
    fundId: undefined,
    missionaryId: undefined,
    paymentStatus: undefined,
    lines: undefined,
  };
}

const firstAt = (history: History) =>
  Math.min(history.corrections[0]?.at ?? 0, LAST_MILLISECOND - 1);

const NO_CORRECTIONS = "a gift with no corrections";
const LATER_READ_FIRST =
  "a later correction of a field read before an earlier one";
const CLEARED_TO_NULL = "a correction that clears the fund";
const CORRECTED_TO_ZERO = "a correction to zero cents";
const LEFT_ALONE_BY_LATER =
  "a later correction that leaves an earlier corrected field alone";

function foldStates(
  plan: Plan,
  _trace: ReadonlyArray<Observation>,
  owed: OriginalContributionValues,
): Array<string> {
  const latestAt = Math.max(-1, ...plan.entries.map((entry) => entry.at));
  const laterReadFirst = SCALAR_FIELDS.some((field) => {
    const read = plan.readOrder.filter((entry) => touches(entry, field));
    return read.some((entry, position) =>
      read.slice(position + 1).some((after) => after.at < entry.at),
    );
  });
  const leftAlone = SCALAR_FIELDS.some((field) => {
    const supplier = latestValue<Entry | null>(
      plan.entries,
      (entry) => (touches(entry, field) ? entry : undefined),
      null,
    );
    return supplier !== null && supplier.at < latestAt;
  });
  return [
    ...(plan.entries.length === 0 ? [NO_CORRECTIONS] : []),
    ...(laterReadFirst ? [LATER_READ_FIRST] : []),
    ...(owed.fundId === null && plan.original.fundId !== null
      ? [CLEARED_TO_NULL]
      : []),
    ...(owed.amountCents === 0 && plan.original.amountCents !== 0
      ? [CORRECTED_TO_ZERO]
      : []),
    ...(leftAlone ? [LEFT_ALONE_BY_LATER] : []),
  ];
}

const readEffectiveValues = (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "effective",
    outcomeOf(() => fold(plan, plan.readOrder).effective),
  );

const checkEffectiveValues = (
  _plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: OriginalContributionValues,
) =>
  differs("effective", "latest correction", seenAt(trace, "effective"), {
    value: owed,
  }) ?? pass;

oracleProperty({
  id: "contribution.effective.latest-correction-wins",
  law: {
    statement:
      "For every gift and every list of applied corrections with distinct creation times at least one millisecond apart, supplied in any order, each of the amount, fund, missionary and payment status in effect is the value set by the correction created latest among those that set it, and the original value when none sets it.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "Corrections use the canonical append-only contribution ledger"',
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "CRM, Hub, detail and reporting consume the same effective fold"',
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "related donor-visible and staff-visible read models derive from the same corrected contribution truth"',
    ].join("\n"),
    limits:
      "Creation times are distinct and at least one millisecond apart. The fold compares creation times as Date values, which keep milliseconds, and does not break equal instants by id, while the receipt reader orders by creation time at full precision and then id; corrections less than a millisecond apart are a known finding, repaired with its law in a later change. Only applied corrections are generated: no accepted text says what a reversed correction contributes. Replacement designation lines are not asserted: ADR-CD-004 rules out replacing a whole line array, and this fold does exactly that for gifts not yet on postings.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: appliedHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      NO_CORRECTIONS,
      LATER_READ_FIRST,
      CLEARED_TO_NULL,
      CORRECTED_TO_ZERO,
      LEFT_ALONE_BY_LATER,
    ],
    constructed: [
      {
        name: NO_CORRECTIONS,
        enters: [NO_CORRECTIONS],
        build: (generated): History => ({ ...generated, corrections: [] }),
      },
      {
        name: LATER_READ_FIRST,
        enters: [LATER_READ_FIRST],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated) + 1, 0),
              amountCents: 1 + (generated.original.amountCents % 1000),
            },
            {
              ...blank(firstAt(generated), 1),
              amountCents: 2000 + (generated.original.amountCents % 1000),
            },
          ],
        }),
      },
      {
        name: CLEARED_TO_NULL,
        enters: [CLEARED_TO_NULL],
        build: (generated): History => ({
          original: { ...generated.original, fundId: "fund-relief" },
          corrections: [
            { ...blank(firstAt(generated), 1), fundId: "fund-schools" },
            { ...blank(firstAt(generated) + 1, 0), fundId: null },
          ],
        }),
      },
      {
        name: CORRECTED_TO_ZERO,
        enters: [CORRECTED_TO_ZERO],
        build: (generated): History => ({
          original: {
            ...generated.original,
            amountCents: 1 + (generated.original.amountCents % 1000),
          },
          corrections: [{ ...blank(firstAt(generated), 0), amountCents: 0 }],
        }),
      },
      {
        name: LEFT_ALONE_BY_LATER,
        enters: [LEFT_ALONE_BY_LATER],
        build: (generated): History => ({
          original: { ...generated.original, missionaryId: "missionary-a" },
          corrections: [
            {
              ...blank(firstAt(generated) + 1, 0),
              amountCents: generated.original.amountCents,
            },
            {
              ...blank(firstAt(generated), 1),
              missionaryId: "missionary-b",
            },
          ],
        }),
      },
    ],
  },
  resolve: planReads,
  model: owedEffective,
  reached: foldStates,
  driver: readEffectiveValues,
  check: checkEffectiveValues,
  calibrations: [
    {
      name: "a fold that keeps the last correction read",
      law: "latest correction",
      history: { constructed: LATER_READ_FIRST },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: {
            ...owedEffective(plan),
            amountCents: 2000 + (plan.original.amountCents % 1000),
          },
        }),
    },
    {
      name: "a fold that reads a null fund as no correction",
      law: "latest correction",
      history: { constructed: CLEARED_TO_NULL },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: { ...owedEffective(plan), fundId: "fund-schools" },
        }),
    },
    {
      name: "a fold where a later correction resets the fields it leaves alone",
      law: "latest correction",
      history: { constructed: LEFT_ALONE_BY_LATER },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: { ...owedEffective(plan), missionaryId: "missionary-a" },
        }),
    },
  ],
});

type Stored = {
  outcome: "returned" | { refused: string };
  original: OriginalContributionValues;
  corrections: Array<ContributionAdjustmentRecord>;
};

const AMOUNT_CORRECTED = "an applied correction that changes the amount";
const LINES_REPLACED = "an applied correction that carries designation lines";
const REVERSED_CORRECTION = "a reversed correction";

const owedStoredRecords = (plan: Plan): Stored => ({
  outcome: "returned",
  original: { ...plan.original },
  corrections: plan.entries.map(adjustmentRecord),
});

function storedStates(plan: Plan): Array<string> {
  const applied = plan.entries.filter((entry) => entry.status === "applied");
  return [
    ...(applied.some(
      (entry) =>
        entry.amountCents !== undefined &&
        entry.amountCents !== plan.original.amountCents,
    )
      ? [AMOUNT_CORRECTED]
      : []),
    ...(applied.some((entry) => entry.lines !== undefined)
      ? [LINES_REPLACED]
      : []),
    ...(plan.entries.some((entry) => entry.status === "reversed")
      ? [REVERSED_CORRECTION]
      : []),
  ];
}

function foldThenRereadRecords(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  const original = { ...plan.original };
  const records = plan.entries.map(adjustmentRecord);
  const readOrder = plan.readOrder.map((entry) => records[entry.index]);
  const outcome = outcomeOf(() =>
    deriveEffectiveContribution({
      original,
      adjustments: readOrder.flatMap((record) =>
        record === undefined ? [] : [record],
      ),
    }),
  );
  observe("stored", {
    outcome: "value" in outcome ? "returned" : outcome,
    original,
    corrections: records,
  });
}

const checkStoredRecords = (
  _plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: Stored,
) => differs("stored", "original kept", seenAt(trace, "stored"), owed) ?? pass;

oracleProperty({
  id: "contribution.effective.original-unchanged",
  law: {
    statement:
      "For every gift and every list of corrections, applied or reversed, deriving the effective values leaves the original values and every correction record exactly as they were.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "Never patch settled money"',
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "Corrections use the canonical append-only contribution ledger"',
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "the platform records a correction rather than silently overwriting money or allocation truth"',
    ].join("\n"),
    limits:
      "Checks the objects handed to the fold, not any stored row: which rows each reader loads is outside this function. Creation times are distinct and at least one millisecond apart, for the reason stated under contribution.effective.latest-correction-wins.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: mixedHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [AMOUNT_CORRECTED, LINES_REPLACED, REVERSED_CORRECTION],
    constructed: [
      {
        name: AMOUNT_CORRECTED,
        enters: [AMOUNT_CORRECTED],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              amountCents:
                generated.original.amountCents === 0
                  ? 1
                  : generated.original.amountCents - 1,
              fundId: generated.original.fundId === null ? "fund-relief" : null,
            },
          ],
        }),
      },
      {
        name: LINES_REPLACED,
        enters: [LINES_REPLACED],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              lines: [
                {
                  id: "line-1",
                  amountCents: generated.original.amountCents,
                  fundId: "fund-schools",
                  missionaryId: null,
                  memo: null,
                },
              ],
            },
          ],
        }),
      },
      {
        name: REVERSED_CORRECTION,
        enters: [REVERSED_CORRECTION],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              status: "reversed",
              paymentStatus: "refunded",
            },
          ],
        }),
      },
    ],
  },
  resolve: planReads,
  model: owedStoredRecords,
  reached: storedStates,
  driver: foldThenRereadRecords,
  check: checkStoredRecords,
  calibrations: [
    {
      name: "a fold that writes the corrected amount into the original",
      law: "original kept",
      history: { constructed: AMOUNT_CORRECTED },
      corrupt: (trace, plan) =>
        replaceAt(trace, "stored", {
          ...owedStoredRecords(plan),
          original: {
            ...plan.original,
            amountCents: plan.entries[0]?.amountCents ?? 0,
          },
        }),
    },
    {
      name: "a fold that drops the lines from the correction it applied",
      law: "original kept",
      history: { constructed: LINES_REPLACED },
      corrupt: (trace, plan) =>
        replaceAt(trace, "stored", {
          ...owedStoredRecords(plan),
          corrections: owedStoredRecords(plan).corrections.map((record) => ({
            ...record,
            effectiveValues: {},
          })),
        }),
    },
  ],
});

const TWO_READ_ORDERS = "two or more corrections read in opposite orders";
const LINES_CORRECTED_TWICE = "two corrections that both carry lines";

const owedOneTruth = (): "the same result in every read order" =>
  "the same result in every read order";

function readOrderStates(plan: Plan): Array<string> {
  return [
    ...(plan.entries.length > 1 ? [TWO_READ_ORDERS] : []),
    ...(plan.entries.some((entry) => entry.status === "reversed")
      ? [REVERSED_CORRECTION]
      : []),
    ...(plan.entries.filter((entry) => entry.lines !== undefined).length > 1
      ? [LINES_CORRECTED_TWICE]
      : []),
  ];
}

const readInTwoOrders = (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe("reads", [
    outcomeOf(() => fold(plan, plan.readOrder)),
    outcomeOf(() => fold(plan, [...plan.readOrder].reverse())),
  ]);

function checkOneTruth(_plan: Plan, trace: ReadonlyArray<Observation>) {
  const reads = seenAt(trace, "reads");
  const [first, second]: Array<unknown> = Array.isArray(reads) ? reads : [];
  const returned =
    typeof first === "object" && first !== null && "value" in first;
  const owed = returned ? first : { value: "a returned result" };
  return (
    differs("reads", "read order", first, owed) ??
    differs("reads", "read order", second, first) ??
    pass
  );
}

oracleProperty({
  id: "contribution.effective.read-order-independent",
  law: {
    statement:
      "For every gift and every list of corrections, applied or reversed, with distinct creation times at least one millisecond apart, the whole result of the fold, effective values, designation lines and the changed-field summary, is the same whichever order the corrections are read in.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "CRM, Hub, detail and reporting consume the same effective fold"',
      'openspec/specs/contribution-operations/spec.md § Mission Control Contribution Operations Has Gift-First And Donor-First Entry Points :: "they MUST show the same canonical gift truth"',
    ].join("\n"),
    limits:
      "Creation times are distinct and at least one millisecond apart: two corrections less than a millisecond apart are the known finding stated under contribution.effective.latest-correction-wins. Each history is read in two orders, a generated one and its reverse. The law says nothing about what a reversed correction or a line array contributes, only that it does not depend on read order.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: mixedHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [TWO_READ_ORDERS, REVERSED_CORRECTION, LINES_CORRECTED_TWICE],
    constructed: [
      {
        name: LINES_CORRECTED_TWICE,
        enters: [TWO_READ_ORDERS, LINES_CORRECTED_TWICE],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              lines: [
                {
                  id: "line-1",
                  amountCents: 100,
                  fundId: "fund-general",
                  missionaryId: null,
                  memo: null,
                },
              ],
            },
            {
              ...blank(firstAt(generated) + 1, 1),
              lines: [
                {
                  id: "line-2",
                  amountCents: 200,
                  fundId: null,
                  missionaryId: "missionary-b",
                  memo: "general support",
                },
              ],
            },
          ],
        }),
      },
      {
        name: REVERSED_CORRECTION,
        enters: [TWO_READ_ORDERS, REVERSED_CORRECTION],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              amountCents: 4242,
            },
            {
              ...blank(firstAt(generated) + 1, 1),
              status: "reversed",
              amountCents: 4343,
            },
          ],
        }),
      },
    ],
  },
  resolve: planReads,
  model: owedOneTruth,
  reached: readOrderStates,
  driver: readInTwoOrders,
  check: checkOneTruth,
  calibrations: [
    {
      name: "a fold whose lines follow the read order",
      law: "read order",
      history: { constructed: LINES_CORRECTED_TWICE },
      corrupt: (trace, plan) => {
        const reads = seenAt(trace, "reads");
        const first: unknown = Array.isArray(reads) ? reads[0] : undefined;
        const result =
          typeof first === "object" && first !== null && "value" in first
            ? first.value
            : {};
        return replaceAt(trace, "reads", [
          first,
          {
            value: {
              ...(typeof result === "object" ? result : {}),
              effectiveDesignationLines: plan.entries[0]?.lines ?? null,
            },
          },
        ]);
      },
    },
  ],
});

type Summary = { changed: Array<string>; differs: boolean };

const RESTATED_VALUE = "a correction that restates the original value";
const FIELD_CHANGED = "a field whose effective value differs";

function owedSummary(plan: Plan): Summary {
  const effective = owedEffective(plan);
  const changed = SCALAR_FIELDS.filter(
    (field) => effective[field] !== plan.original[field],
  ).sort();
  return { changed, differs: changed.length > 0 };
}

function summaryStates(plan: Plan): Array<string> {
  const effective = owedEffective(plan);
  return [
    ...(plan.entries.length === 0 ? [NO_CORRECTIONS] : []),
    ...(SCALAR_FIELDS.some(
      (field) =>
        plan.entries.some((entry) => touches(entry, field)) &&
        effective[field] === plan.original[field],
    )
      ? [RESTATED_VALUE]
      : []),
    ...(SCALAR_FIELDS.some((field) => effective[field] !== plan.original[field])
      ? [FIELD_CHANGED]
      : []),
  ];
}

const readSummary = (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "summary",
    outcomeOf(() => {
      const result = fold(plan, plan.readOrder);
      return {
        changed: [...result.changedFields].sort(),
        differs: result.materiallyDiffers,
      };
    }),
  );

const checkSummary = (
  _plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: Summary,
) =>
  differs("summary", "before and after", seenAt(trace, "summary"), {
    value: owed,
  }) ?? pass;

oracleProperty({
  id: "contribution.effective.changed-fields-match",
  law: {
    statement:
      "For every gift and every list of applied corrections without designation lines, with distinct creation times at least one millisecond apart, the result lists as changed exactly the fields whose effective value differs from the original, and reports a difference exactly when it lists one.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "expose original versus effective values when useful"',
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "the original gift remains explainable through before/after summary"',
    ].join("\n"),
    limits:
      "Only the amount, fund, missionary and payment status. Corrections that carry designation lines are not generated: the fold cannot compare them with the staged lines, and ADR-CD-004 rules out whole-array replacement. The order of the listed fields is not asserted. Creation times are distinct and at least one millisecond apart, for the reason stated under contribution.effective.latest-correction-wins.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: linelessHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [NO_CORRECTIONS, RESTATED_VALUE, FIELD_CHANGED],
    constructed: [
      {
        name: NO_CORRECTIONS,
        enters: [NO_CORRECTIONS],
        build: (generated): History => ({ ...generated, corrections: [] }),
      },
      {
        name: RESTATED_VALUE,
        enters: [RESTATED_VALUE, FIELD_CHANGED],
        build: (generated): History => ({
          original: { ...generated.original, fundId: "fund-general" },
          corrections: [
            {
              ...blank(firstAt(generated), 0),
              fundId: "fund-relief",
              paymentStatus:
                generated.original.paymentStatus === "refunded"
                  ? "failed"
                  : "refunded",
            },
            { ...blank(firstAt(generated) + 1, 1), fundId: "fund-general" },
          ],
        }),
      },
    ],
  },
  resolve: planReads,
  model: owedSummary,
  reached: summaryStates,
  driver: readSummary,
  check: checkSummary,
  calibrations: [
    {
      name: "a summary that lists every field a correction touched",
      law: "before and after",
      history: { constructed: RESTATED_VALUE },
      corrupt: (trace) =>
        replaceAt(trace, "summary", {
          value: { changed: ["fundId", "paymentStatus"], differs: true },
        }),
    },
    {
      name: "a summary that reports a difference with nothing changed",
      law: "before and after",
      history: { constructed: NO_CORRECTIONS },
      corrupt: (trace) =>
        replaceAt(trace, "summary", { value: { changed: [], differs: true } }),
    },
  ],
});
