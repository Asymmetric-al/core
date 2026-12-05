import {
  differs,
  oracleProperty,
  pass,
  violation,
  type Observation,
} from "@tanstack/oracles";
import fc from "fast-check";

import {
  CONTRIBUTION_SOURCE_SURFACES,
  type ContributionActionType,
  type ContributionSourceSurface,
} from "../../src/admin/contribution-operations/types";
import {
  deriveEffectiveContribution,
  type ContributionAdjustmentRecord,
  type OriginalContributionValues,
} from "../../src/admin/contribution-shared/effective-values";

import type { PaymentStateCorrectionStatus } from "../../src/admin/contribution-operations/payment-status-allowlist";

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
  adjustmentType: AdjustmentType;
  sourceSurface: ContributionSourceSurface;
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
const ADJUSTMENT_TYPES = [
  "amount_correction",
  "designation_correction",
  "fund_correction",
  "allocation_correction",
  "payment_state_correction",
] as const satisfies ReadonlyArray<ContributionActionType>;
type AdjustmentType = (typeof ADJUSTMENT_TYPES)[number];

const priorPaymentStatus = {
  pending: "processing",
  processing: "pending",
  completed: "pending",
  failed: "pending",
  refunded: "succeeded",
  success: "processing",
  succeeded: "processing",
} satisfies Record<PaymentStateCorrectionStatus, PaymentStateCorrectionStatus>;
const PAYMENT_STATUSES = Object.keys(priorPaymentStatus);
const LAST_MILLISECOND = 863_999_999;
const MICROS_PER_DAY = 86_400_000_000;

const fundIds = fc.option(fc.oneof(fc.constantFrom(...FUNDS), fc.uuid()), {
  nil: null,
});
const missionaryIds = fc.option(
  fc.oneof(fc.constantFrom(...MISSIONARIES), fc.uuid()),
  {
    nil: null,
  },
);
const amounts = fc.maxSafeNat();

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
  return fc.array(
    fc.record({
      at: fc.oneof(fc.constant(0), fc.nat({ max: LAST_MILLISECOND })),
      micro: fc.oneof(fc.nat({ max: 1 }), fc.nat({ max: 999 })),
      readKey: fc.nat({ max: 99 }),
      status: fc.constantFrom(...statuses),
      adjustmentType: fc.constantFrom(...ADJUSTMENT_TYPES),
      sourceSurface: fc.constantFrom(...CONTRIBUTION_SOURCE_SURFACES),
      amountCents: fc.option(amounts, untouched),
      fundId: fc.option(fundIds, untouched),
      missionaryId: fc.option(missionaryIds, untouched),
      paymentStatus: fc.option(fc.constantFrom(...PAYMENT_STATUSES), untouched),
      lines,
    }),
    { maxLength: 6 },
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

function instantText(
  micros: number,
  compact: boolean,
  offsetHours: number,
): string {
  const wall = micros + offsetHours * 3_600_000_000;
  const day = Math.floor(wall / MICROS_PER_DAY);
  const inDay = wall % MICROS_PER_DAY;
  const hours = Math.floor(inDay / 3_600_000_000);
  const minutes = Math.floor(inDay / 60_000_000) % 60;
  const seconds = Math.floor(inDay / 1_000_000) % 60;
  const fraction = pad(inDay % 1_000_000, 6);
  const digits = compact ? fraction.replace(/0+$/, "") : fraction;
  const zone = offsetHours === 0 ? "Z" : `+${pad(offsetHours, 2)}:00`;
  return `2026-12-${pad(day + 1, 2)}T${pad(hours, 2)}:${pad(minutes, 2)}:${pad(seconds, 2)}${digits && `.${digits}`}${zone}`;
}

const microsOf = (entry: Entry) => entry.at * 1000 + entry.micro;

function adjustmentRecord(entry: Entry): ContributionAdjustmentRecord {
  return {
    id: entry.id,
    adjustmentType: entry.adjustmentType,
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
    sourceSurface: entry.sourceSurface,
    createdAt: instantText(
      microsOf(entry),
      entry.readKey % 2 === 1,
      entry.readKey % 3 === 0 ? 7 : 0,
    ),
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

const SCALAR_FIELDS = [
  "amountCents",
  "fundId",
  "missionaryId",
  "paymentStatus",
] as const;

type ScalarField = (typeof SCALAR_FIELDS)[number];

function latestSuppliers(plan: Plan, field: ScalarField) {
  const suppliers = plan.entries.filter((entry) => entry[field] !== undefined);
  const latest = Math.max(...suppliers.map(microsOf));
  return suppliers.filter((entry) => microsOf(entry) === latest);
}

function owedEffective(plan: Plan): Array<OriginalContributionValues> {
  let allowed = [plan.original];
  for (const field of SCALAR_FIELDS) {
    const suppliers = latestSuppliers(plan, field);
    if (suppliers.length === 0) continue;
    const values = new Set(suppliers.map((entry) => entry[field]));
    allowed = allowed.flatMap((candidate) =>
      [...values].map((value) => ({ ...candidate, [field]: value })),
    );
  }
  return allowed;
}

function checkAllowed(
  checkpoint: string,
  law: string,
  observed: unknown,
  allowed: ReadonlyArray<unknown>,
) {
  return allowed.some(
    (candidate) => !differs(checkpoint, law, observed, candidate),
  )
    ? pass
    : violation(checkpoint, "the observation is outside the allowed set", law, {
        actual: observed,
        expected: allowed,
      });
}

const touches = (entry: Entry, field: ScalarField) =>
  entry[field] !== undefined;

function blank(
  at: number,
  readKey: number,
  adjustmentType: AdjustmentType = "amount_correction",
): Correction {
  return {
    at,
    micro: 0,
    readKey,
    status: "applied",
    adjustmentType,
    sourceSurface: "contribution_hub",
    amountCents: undefined,
    fundId: undefined,
    missionaryId: undefined,
    paymentStatus: undefined,
    lines: undefined,
  };
}

const writerOriginal: OriginalContributionValues = {
  amountCents: 101,
  fundId: "aa364b57-821c-402a-8ffc-ce49301001c2",
  missionaryId: "missionary-a",
  paymentStatus: "pending",
};

const writerHistories = CONTRIBUTION_SOURCE_SURFACES.flatMap(
  (sourceSurface) => {
    const cases = [
      { ...blank(0, 0), amountCents: 259 },
      { ...blank(0, 0), amountCents: 100_000_001 },
      { ...blank(0, 0), amountCents: Number.MAX_SAFE_INTEGER },
      {
        ...blank(0, 0, "designation_correction"),
        fundId: "ab368b57-821c-402a-8ffc-ce49301001c3",
      },
      { ...blank(0, 0, "fund_correction"), fundId: null },
      {
        ...blank(0, 0, "allocation_correction"),
        fundId: null,
        missionaryId: "missionary-b",
      },
    ];
    return [
      ...cases.map((correction) => ({
        name: `${sourceSurface} ${correction.adjustmentType} ${correction.amountCents ?? "destination"}`,
        history: {
          original: writerOriginal,
          corrections: [{ ...correction, sourceSurface }],
        },
      })),
      ...Object.entries(priorPaymentStatus).map(
        ([paymentStatus, originalStatus]) => ({
          name: `${sourceSurface} payment state corrected to ${paymentStatus}`,
          history: {
            original: { ...writerOriginal, paymentStatus: originalStatus },
            corrections: [
              {
                ...blank(0, 0, "payment_state_correction"),
                sourceSurface,
                paymentStatus,
              },
            ],
          },
        }),
      ),
    ];
  },
);

const firstAt = (history: History) =>
  Math.min(history.corrections[0]?.at ?? 0, LAST_MILLISECOND - 1);

const NO_CORRECTIONS = "a gift with no corrections";
const LATER_READ_FIRST =
  "a later correction of a field read before an earlier one";
const CLEARED_TO_NULL = "a correction that clears the fund";
const CORRECTED_TO_ZERO = "a correction to zero cents";
const LEFT_ALONE_BY_LATER =
  "a later correction that leaves an earlier corrected field alone";

const SAME_MILLISECOND = "competing amounts a microsecond apart";
const SAME_INSTANT = "competing amounts at the same instant";
const THREE_AT_ONE_INSTANT = "three competing amounts at the same instant";
const THREE_WRITTEN_ALIKE =
  "three competing amounts at one instant, written alike";

function precisionStates(plan: Plan): Array<string> {
  const states = new Set<string>();
  for (const [index, entry] of plan.entries.entries()) {
    if (entry.status !== "applied" || entry.amountCents === undefined) continue;
    for (const other of plan.entries.slice(index + 1)) {
      if (
        other.status === "applied" &&
        other.amountCents !== undefined &&
        other.amountCents !== entry.amountCents &&
        other.at === entry.at
      ) {
        if (other.micro === entry.micro) states.add(SAME_INSTANT);
        if (Math.abs(other.micro - entry.micro) === 1)
          states.add(SAME_MILLISECOND);
      }
    }
  }
  return [...states];
}

const precisionHistories = [
  {
    name: SAME_MILLISECOND,
    enters: [SAME_MILLISECOND],
    build: (generated: History): History => ({
      original: generated.original,
      corrections: [
        { ...blank(0, 0), micro: 1, amountCents: 0 },
        { ...blank(0, 1), amountCents: 1 },
      ],
    }),
  },
  {
    name: SAME_INSTANT,
    enters: [SAME_INSTANT],
    build: (generated: History): History => ({
      original: generated.original,
      corrections: [
        { ...blank(0, 0), amountCents: 0 },
        { ...blank(0, 0), amountCents: 1 },
      ],
    }),
  },
];

function foldStates(
  plan: Plan,
  _trace: ReadonlyArray<Observation>,
  owed: Array<OriginalContributionValues>,
): Array<string> {
  const latestAt = Math.max(-1, ...plan.entries.map(microsOf));
  const laterReadFirst = SCALAR_FIELDS.some((field) => {
    const read = plan.readOrder.filter((entry) => touches(entry, field));
    return read.some((entry, position) =>
      read
        .slice(position + 1)
        .some((after) => microsOf(after) < microsOf(entry)),
    );
  });
  const leftAlone = SCALAR_FIELDS.some((field) => {
    return latestSuppliers(plan, field).some(
      (entry) => microsOf(entry) < latestAt,
    );
  });
  return [
    ...(plan.entries.length === 0 ? [NO_CORRECTIONS] : []),
    ...precisionStates(plan),
    ...(laterReadFirst ? [LATER_READ_FIRST] : []),
    ...(owed.every((values) => values.fundId === null) &&
    plan.original.fundId !== null
      ? [CLEARED_TO_NULL]
      : []),
    ...(owed.every((values) => values.amountCents === 0) &&
    plan.original.amountCents !== 0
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
  owed: Array<OriginalContributionValues>,
) =>
  checkAllowed(
    "effective",
    "latest correction",
    seenAt(trace, "effective"),
    owed.map((value) => ({ value })),
  );

oracleProperty({
  id: "contribution.effective.latest-correction-wins",
  law: {
    statement:
      "For every gift and every list of applied corrections supplied in any order from any correction action or source surface, each of the amount, fund, missionary and payment status in effect is one of the values supplied at the latest creation instant for that field, and the original value when none sets it.",
    authority: [
      'openspec/contracts/contribution-operations.md#contract-72571c0077f0d8d5eb90 :: "they MUST call the same backend contribution action layer and return the same canonical contribution truth after mutation."',
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "Corrections use the canonical append-only contribution ledger"',
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "CRM, Hub, detail and reporting consume the same effective fold"',
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "related donor-visible and staff-visible read models derive from the same corrected contribution truth"',
    ].join("\n"),
    limits:
      "Histories use finite database timestamps at microsecond precision and distinct record IDs. Equally recent suppliers may contribute any of their supplied values for that field. Only applied corrections are generated: no accepted text says what a reversed correction contributes. This law checks scalar values. The allocation law covers the unambiguous designation sets.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#creationTime",
    "src/admin/contribution-shared/effective-values.ts#orderContributionAdjustments",
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: appliedHistories,
    fixed: writerHistories,
    runs: 100,
    fixedSeeds: [20261204],
    states: [
      NO_CORRECTIONS,
      LATER_READ_FIRST,
      SAME_MILLISECOND,
      SAME_INSTANT,
      CLEARED_TO_NULL,
      CORRECTED_TO_ZERO,
      LEFT_ALONE_BY_LATER,
    ],
    constructed: [
      ...precisionHistories,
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
      name: "a fold that loses a microsecond",
      law: "latest correction",
      history: { constructed: SAME_MILLISECOND },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: { ...plan.original, amountCents: 1 },
        }),
    },
    {
      name: "a tie returns an amount neither correction supplied",
      law: "latest correction",
      history: { constructed: SAME_INSTANT },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: { ...plan.original, amountCents: 2 },
        }),
    },
    {
      name: "a fold that keeps the last correction read",
      law: "latest correction",
      history: { constructed: LATER_READ_FIRST },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: {
            ...owedEffective(plan)[0],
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
          value: { ...owedEffective(plan)[0], fundId: "fund-schools" },
        }),
    },
    {
      name: "a fold where a later correction resets the fields it leaves alone",
      law: "latest correction",
      history: { constructed: LEFT_ALONE_BY_LATER },
      corrupt: (trace, plan) =>
        replaceAt(trace, "effective", {
          value: { ...owedEffective(plan)[0], missionaryId: "missionary-a" },
        }),
    },
  ],
});

type Stored = {
  outcome: "returned" | { refused: string };
  original: OriginalContributionValues;
  corrections: Array<ContributionAdjustmentRecord>;
  handed: Array<unknown>;
};

const AMOUNT_CORRECTED = "an applied correction that changes the amount";
const LINES_REPLACED = "an applied correction that carries designation lines";
const REVERSED_CORRECTION = "a reversed correction";

const idOf = (record: unknown) =>
  typeof record === "object" && record !== null && "id" in record
    ? String(record.id)
    : "";

const byId = (records: ReadonlyArray<unknown>): Array<unknown> =>
  [...records].sort((left, right) => idOf(left).localeCompare(idOf(right)));

const owedStoredRecords = (plan: Plan): Stored => ({
  outcome: "returned",
  original: { ...plan.original },
  corrections: plan.entries.map(adjustmentRecord),
  handed: byId(plan.entries.map(adjustmentRecord)),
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
  const handed = plan.readOrder.flatMap((entry) => {
    const record = records[entry.index];
    return record === undefined ? [] : [record];
  });
  const outcome = outcomeOf(() =>
    deriveEffectiveContribution({ original, adjustments: handed }),
  );
  observe("stored", {
    outcome: "value" in outcome ? "returned" : outcome,
    original,
    corrections: records,
    handed: byId(handed),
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
      "Checks the objects handed to the fold, not any stored row: which rows each reader loads is outside this function. The list handed over must still hold every record, unchanged; the order the fold leaves that list in is not checked, because no accepted text fixes it.",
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
    {
      name: "a fold that removes a correction from the list it was handed",
      law: "original kept",
      history: { constructed: REVERSED_CORRECTION },
      corrupt: (trace, plan) =>
        replaceAt(trace, "stored", {
          ...owedStoredRecords(plan),
          handed: [],
        }),
    },
  ],
});

const TWO_READ_ORDERS = "two or more corrections read in opposite orders";
const LINES_CORRECTED_TWICE = "two corrections that both carry lines";

function tiedAmounts(plan: Plan, writtenAlike = false): number {
  const amounts = new Map<string, Set<number>>();
  for (const entry of plan.entries) {
    if (entry.status !== "applied" || entry.amountCents === undefined) continue;
    const at = [
      microsOf(entry),
      ...(writtenAlike ? [entry.readKey % 2, entry.readKey % 3 === 0] : []),
    ].join("/");
    amounts.set(at, (amounts.get(at) ?? new Set()).add(entry.amountCents));
  }
  return Math.max(0, ...[...amounts.values()].map((tied) => tied.size));
}

const rotations = (order: ReadonlyArray<Entry>): Array<Array<Entry>> =>
  order.length === 0
    ? [[]]
    : order.map((_entry, start) => [
        ...order.slice(start),
        ...order.slice(0, start),
      ]);

const readOrders = (plan: Plan): Array<Array<Entry>> => [
  ...rotations(plan.readOrder),
  ...rotations([...plan.readOrder].reverse()),
];

const owedOneTruth = (): "the same result in every read order" =>
  "the same result in every read order";

function readOrderStates(plan: Plan): Array<string> {
  return [
    ...precisionStates(plan),
    ...(plan.entries.length > 1 ? [TWO_READ_ORDERS] : []),
    ...(tiedAmounts(plan) > 2 ? [THREE_AT_ONE_INSTANT] : []),
    ...(tiedAmounts(plan, true) > 2 ? [THREE_WRITTEN_ALIKE] : []),
    ...(plan.entries.some((entry) => entry.status === "reversed")
      ? [REVERSED_CORRECTION]
      : []),
    ...(plan.entries.filter((entry) => entry.lines !== undefined).length > 1
      ? [LINES_CORRECTED_TWICE]
      : []),
  ];
}

function readOrderResult(plan: Plan, order: Array<Entry>) {
  const result = fold(plan, order);
  return { ...result, changedFields: [...result.changedFields].sort() };
}

const readInEveryRotation = (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "reads",
    readOrders(plan).map((order) =>
      outcomeOf(() => readOrderResult(plan, order)),
    ),
  );

function checkOneTruth(_plan: Plan, trace: ReadonlyArray<Observation>) {
  const reads = seenAt(trace, "reads");
  const [first, ...others]: Array<unknown> = Array.isArray(reads) ? reads : [];
  const returned =
    typeof first === "object" && first !== null && "value" in first;
  const owed = returned ? first : { value: "a returned result" };
  const compared = others.length === 0 ? [undefined] : others;
  return (
    differs("reads", "read order", first, owed) ??
    compared
      .map((read) => differs("reads", "read order", read, first))
      .find((difference) => difference !== undefined) ??
    pass
  );
}

oracleProperty({
  id: "contribution.effective.read-order-independent",
  law: {
    statement:
      "For every gift and every list of corrections, applied or reversed, effective values, designation lines, the difference flag and the changed-field names with their multiplicities agree whichever order the corrections are read in.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "CRM, Hub, detail and reporting consume the same effective fold"',
      'openspec/specs/contribution-operations/spec.md § Mission Control Contribution Operations Has Gift-First And Donor-First Entry Points :: "they MUST show the same canonical gift truth"',
    ].join("\n"),
    limits:
      "Histories use finite database timestamps and distinct record IDs. Agreement includes corrections within one millisecond and at exactly one instant. Each history is read in a generated order, its reverse and every rotation of both, which for three corrections is every order; longer histories are read in twice their length of orders, not all. The presentation order of changed-field names is free. This relation requires agreement without selecting the monetary effect of a reversed correction or a policy for competing allocation corrections.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#creationTime",
    "src/admin/contribution-shared/effective-values.ts#orderContributionAdjustments",
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: mixedHistories,
    runs: 100,
    fixedSeeds: [20261204],
    fixed: [
      {
        name: "amount then fund and fund then amount",
        history: {
          original: writerOriginal,
          corrections: [
            { ...blank(0, 0), amountCents: 259 },
            { ...blank(1, 1, "fund_correction"), fundId: "fund-relief" },
          ],
        },
      },
      {
        name: "two amounts recorded a microsecond apart in one millisecond",
        history: {
          original: writerOriginal,
          corrections: [
            { ...blank(0, 0), micro: 1, amountCents: 259 },
            { ...blank(0, 1), amountCents: 311 },
          ],
        },
      },
    ],
    states: [
      TWO_READ_ORDERS,
      REVERSED_CORRECTION,
      LINES_CORRECTED_TWICE,
      SAME_MILLISECOND,
      SAME_INSTANT,
      THREE_AT_ONE_INSTANT,
      THREE_WRITTEN_ALIKE,
    ],
    constructed: [
      ...precisionHistories,
      {
        name: THREE_AT_ONE_INSTANT,
        enters: [TWO_READ_ORDERS, SAME_INSTANT, THREE_AT_ONE_INSTANT],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            { ...blank(0, 1), amountCents: 1 },
            { ...blank(0, 0), amountCents: 2 },
            { ...blank(0, 2), amountCents: 3 },
          ],
        }),
      },
      {
        name: THREE_WRITTEN_ALIKE,
        enters: [
          TWO_READ_ORDERS,
          SAME_INSTANT,
          THREE_AT_ONE_INSTANT,
          THREE_WRITTEN_ALIKE,
        ],
        build: (generated): History => ({
          original: generated.original,
          corrections: [
            { ...blank(0, 4), amountCents: 1 },
            { ...blank(0, 4), amountCents: 2 },
            { ...blank(0, 4), amountCents: 3 },
          ],
        }),
      },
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
  driver: readInEveryRotation,
  check: checkOneTruth,
  calibrations: [
    {
      name: "a fold that keeps the middle correction read at a three-way tie",
      law: "read order",
      history: { constructed: THREE_AT_ONE_INSTANT },
      corrupt: (trace, plan) =>
        replaceAt(
          trace,
          "reads",
          readOrders(plan).map((order) => {
            const amountCents = order[1]?.amountCents ?? 0;
            return {
              value: {
                effective: { ...plan.original, amountCents },
                effectiveDesignationLines: null,
                changedFields:
                  plan.original.amountCents === amountCents
                    ? []
                    : ["amountCents"],
                materiallyDiffers: plan.original.amountCents !== amountCents,
              },
            };
          }),
        ),
    },
    {
      name: "a fold that keeps the middle correction read when three tied timestamps are written alike",
      law: "read order",
      history: { constructed: THREE_WRITTEN_ALIKE },
      corrupt: (trace, plan) =>
        replaceAt(
          trace,
          "reads",
          readOrders(plan).map((order) => {
            const amountCents = order[1]?.amountCents ?? 0;
            return {
              value: {
                effective: { ...plan.original, amountCents },
                effectiveDesignationLines: null,
                changedFields:
                  plan.original.amountCents === amountCents
                    ? []
                    : ["amountCents"],
                materiallyDiffers: plan.original.amountCents !== amountCents,
              },
            };
          }),
        ),
    },
    {
      name: "equally recent corrections follow delivery order",
      law: "read order",
      history: { constructed: SAME_INSTANT },
      corrupt: (trace, plan) =>
        replaceAt(
          trace,
          "reads",
          [0, 1].map((amountCents) => ({
            value: {
              effective: { ...plan.original, amountCents },
              effectiveDesignationLines: null,
              changedFields:
                plan.original.amountCents === amountCents
                  ? []
                  : ["amountCents"],
              materiallyDiffers: plan.original.amountCents !== amountCents,
            },
          })),
        ),
    },
    {
      name: "a fold whose lines follow the read order",
      law: "read order",
      history: { constructed: LINES_CORRECTED_TWICE },
      corrupt: (trace, plan) => {
        const reads = seenAt(trace, "reads");
        const first: unknown = Array.isArray(reads) ? reads[0] : undefined;
        const result =
          typeof first === "object" &&
          first !== null &&
          "value" in first &&
          typeof first.value === "object" &&
          first.value !== null
            ? first.value
            : {};
        return replaceAt(
          trace,
          "reads",
          plan.entries.map((entry) => ({
            value: { ...result, effectiveDesignationLines: entry.lines },
          })),
        );
      },
    },
  ],
});

const SPLIT_AND_PAYMENT =
  "a corrected split followed by a payment-only correction";

function splitCorrection(
  at: number,
  readKey: number,
  moved: number,
): Correction {
  return {
    ...blank(at, readKey, "allocation_correction"),
    sourceSurface: "donor_crm_record",
    lines: [
      {
        id: "line-1",
        amountCents: moved,
        fundId: "fund-schools",
        missionaryId: null,
        memo: "in memory",
      },
      {
        id: "line-2",
        amountCents: 61,
        fundId: "fund-relief",
        missionaryId: "missionary-b",
        memo: null,
      },
    ],
  };
}

function splitAndPayment(generated: History): History {
  const moved = 40 + (generated.original.amountCents % 1000);
  const amountCents = moved + 61;
  const at = Math.min(firstAt(generated), LAST_MILLISECOND - 2);
  return {
    original: {
      ...generated.original,
      amountCents: amountCents + 2,
      paymentStatus: "pending",
    },
    corrections: [
      { ...blank(at, 0), amountCents },
      splitCorrection(at + 1, 1, moved),
      {
        ...blank(at + 2, 2, "payment_state_correction"),
        paymentStatus: "completed",
      },
    ],
  };
}

function hasSplitAndPayment(plan: Plan) {
  return plan.readOrder.some(
    (entry, index) =>
      entry.lines !== undefined &&
      entry.lines.length > 1 &&
      plan.readOrder
        .slice(index + 1)
        .some(
          (later) =>
            microsOf(later) > microsOf(entry) &&
            later.paymentStatus !== undefined &&
            later.lines === undefined &&
            SCALAR_FIELDS.every(
              (field) => field === "paymentStatus" || !touches(later, field),
            ),
        ),
  );
}

function lineKey(line: Line) {
  return JSON.stringify([
    line.id,
    line.amountCents,
    line.fundId,
    line.missionaryId,
    line.memo,
  ]);
}

const allocationSet = (lines: Array<Line> | null) =>
  Array.isArray(lines)
    ? [...lines].sort((left, right) =>
        lineKey(left).localeCompare(lineKey(right)),
      )
    : lines;

function owedAllocations(plan: Plan) {
  const allocations: Array<Array<Line> | null> = [];
  for (let count = 0; count <= plan.readOrder.length; count++) {
    const sets = plan.readOrder
      .slice(0, count)
      .flatMap((entry) => (entry.lines === undefined ? [] : [entry.lines]));
    if (sets.length > 1) break;
    allocations.push(allocationSet(sets[0] ?? null));
  }
  return allocations;
}

function allocationStates(plan: Plan) {
  return hasSplitAndPayment(plan) ? [SPLIT_AND_PAYMENT] : [];
}

function readAllocations(
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) {
  for (let count = 0; count <= plan.readOrder.length; count++) {
    observe(
      `allocation after ${count}`,
      outcomeOf(() =>
        allocationSet(
          fold(plan, plan.readOrder.slice(0, count)).effectiveDesignationLines,
        ),
      ),
    );
  }
}

function checkAllocations(
  _plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: Array<Array<Line> | null>,
) {
  for (const [count, lines] of owed.entries()) {
    const checkpoint = `allocation after ${count}`;
    const violation = differs(
      checkpoint,
      "effective allocation",
      seenAt(trace, checkpoint),
      { value: lines },
    );
    if (violation) return violation;
  }
  return pass;
}

oracleProperty({
  id: "contribution.effective.single-allocation",
  law: {
    statement:
      "For every read of applied corrections, staged allocations stand until a correction supplies a designation set. When exactly one correction supplies lines, its complete set remains in effect across all scalar-only corrections.",
    authority: [
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "related donor-visible and staff-visible read models derive from the same corrected contribution truth"',
      'docs/features/mission-control/contribution-detail/docs/adr/0008-multiple-designations-first-class-equal.md :: "Contribution detail treats the gift\'s complete designation set as financial truth"',
      'docs/features/mission-control/contribution-detail/docs/adr/0008-multiple-designations-first-class-equal.md :: "Designation corrections operate on the designation/allocation set"',
    ].join("\n"),
    limits:
      "Applied records only. The fold returns null when the staged lines stand. Check zero or one supplied nonempty designation set, including multiplicities, without prescribing its presentation order. Competing line-bearing corrections and explicitly empty arrays have no decided legacy interpretation.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: appliedHistories,
    runs: 100,
    fixedSeeds: [20261204],
    fixed: [
      {
        name: "40 and 61 cents stay allocated after a payment correction",
        history: {
          original: writerOriginal,
          corrections: [
            splitCorrection(0, 0, 40),
            {
              ...blank(1, 1, "payment_state_correction"),
              paymentStatus: "completed",
            },
          ],
        },
      },
    ],
    states: [SPLIT_AND_PAYMENT],
    constructed: [
      {
        name: SPLIT_AND_PAYMENT,
        enters: [SPLIT_AND_PAYMENT],
        build: splitAndPayment,
      },
    ],
  },
  resolve: planReads,
  model: owedAllocations,
  reached: allocationStates,
  driver: readAllocations,
  check: checkAllocations,
  calibrations: [
    {
      name: "a payment-only correction restores the staged split",
      law: "effective allocation",
      history: { constructed: SPLIT_AND_PAYMENT },
      corrupt: (trace) =>
        replaceAt(trace, "allocation after 3", { value: null }),
    },
  ],
});

type Summary = { changed: Array<string>; differs: boolean };

const RESTATED_VALUE = "a correction that restates the original value";
const FIELD_CHANGED = "a field whose effective value differs";

function changedScalars(
  original: OriginalContributionValues,
  effective: OriginalContributionValues,
) {
  return SCALAR_FIELDS.filter(
    (field) => effective[field] !== original[field],
  ).sort();
}

function owedSummary(plan: Plan) {
  return owedEffective(plan).flatMap((effective) => {
    const changed = changedScalars(plan.original, effective);
    const summary: Summary = { changed, differs: changed.length > 0 };
    const allowed = [summary];
    if (carriesLines(plan) && !summary.differs) {
      allowed.push({ changed, differs: true });
    }
    return allowed;
  });
}

function summaryStates(plan: Plan): Array<string> {
  const summaries = owedSummary(plan);
  return [
    ...(hasSplitAndPayment(plan) ? [SPLIT_AND_PAYMENT] : []),
    ...(plan.entries.length === 0 ? [NO_CORRECTIONS] : []),
    ...(SCALAR_FIELDS.some(
      (field) =>
        plan.entries.some((entry) => touches(entry, field)) &&
        summaries.every(({ changed }) => !changed.includes(field)),
    )
      ? [RESTATED_VALUE]
      : []),
    ...(summaries.every(({ changed }) => changed.length > 0)
      ? [FIELD_CHANGED]
      : []),
  ];
}

const summaryHistories = fc.oneof(linelessHistories, appliedHistories);

const carriesLines = (plan: Plan) =>
  plan.entries.some((entry) => entry.lines !== undefined);

const readSummary = (
  plan: Plan,
  observe: (checkpoint: string, value: unknown) => void,
) =>
  observe(
    "summary",
    outcomeOf(() => {
      const result = fold(plan, plan.readOrder);
      observe(
        "changes in returned scalars",
        changedScalars(plan.original, result.effective),
      );
      return {
        changed: (carriesLines(plan)
          ? result.changedFields.filter((name) =>
              SCALAR_FIELDS.some((field) => field === name),
            )
          : [...result.changedFields]
        ).sort(),
        differs: result.materiallyDiffers,
      };
    }),
  );

function checkSummary(
  _plan: Plan,
  trace: ReadonlyArray<Observation>,
  owed: ReturnType<typeof owedSummary>,
) {
  return checkAllowed(
    "summary",
    "before and after",
    {
      changed: seenAt(trace, "changes in returned scalars"),
      summary: seenAt(trace, "summary"),
    },
    owed.map(({ changed, differs: flag }) => ({
      changed,
      summary: { value: { changed, differs: flag } },
    })),
  );
}

oracleProperty({
  id: "contribution.effective.changed-fields-match",
  law: {
    statement:
      "For every list of applied corrections, the summary lists each changed scalar exactly once and reports a difference whenever a scalar differs from the original. With no supplied designation lines, it lists only those scalars and reports a difference exactly when one changes.",
    authority: [
      'docs/features/mission-control/contribution-detail/docs/adr/0004-adjustment-records-for-corrections.md :: "expose original versus effective values when useful"',
      'openspec/specs/contribution-operations/spec.md § Contribution Corrections Preserve Money And Identity Truth :: "the original gift remains explainable through before/after summary"',
    ].join("\n"),
    limits:
      "The fold cannot compare supplied lines with the staged allocation. The line label and the difference flag for a line-only change are open. Field-name order is free.",
  },
  owns: [
    "src/admin/contribution-shared/effective-values.ts#deriveEffectiveContribution",
  ],
  histories: {
    arbitrary: summaryHistories,
    fixed: [
      {
        name: "a 101 to 99 cent correction followed by an allocation",
        history: {
          original: writerOriginal,
          corrections: [
            { ...blank(0, 0), amountCents: 99 },
            splitCorrection(1, 1, 38),
          ],
        },
      },
    ],
    runs: 100,
    fixedSeeds: [20261204],
    states: [NO_CORRECTIONS, RESTATED_VALUE, FIELD_CHANGED, SPLIT_AND_PAYMENT],
    constructed: [
      {
        name: SPLIT_AND_PAYMENT,
        enters: [SPLIT_AND_PAYMENT, FIELD_CHANGED],
        build: splitAndPayment,
      },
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
      name: "an allocation label hides a corrected amount",
      law: "before and after",
      history: { constructed: SPLIT_AND_PAYMENT },
      corrupt: (trace) =>
        replaceAt(trace, "summary", {
          value: { changed: ["paymentStatus"], differs: true },
        }),
    },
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
