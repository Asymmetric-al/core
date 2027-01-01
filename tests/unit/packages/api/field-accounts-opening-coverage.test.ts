import * as fc from "fast-check";
import { expect, test } from "vitest";

import { proveOpeningCoverage } from "../../../../packages/api/src/field-accounts/opening/coverage";

import type {
  OpeningFact,
  OpeningGroup,
  OpeningPackage,
  OpeningPosition,
} from "../../../../packages/api/src/field-accounts/opening/coverage";

const ANA = "0a000000-0000-4000-8000-00000000000a";
const BO = "0b000000-0000-4000-8000-00000000000b";
const CLEO = "0c000000-0000-4000-8000-00000000000c";
const THROUGH = 1_790_000_000_000_000n;
const DAY = 86_400_000_000n;
const LARGEST = 9_223_372_036_854_775_807n;

const position = (
  accountId: string,
  minor = 0n,
  changes: Partial<OpeningPosition> = {},
): OpeningPosition => ({
  accountId,
  reportedMinor: minor,
  authorizedMinor: minor,
  residualMinor: minor,
  resolvedBy: null,
  ...changes,
});

const fact = (
  id: string,
  accountId: string | null,
  amountMinor: bigint,
  changes: Partial<OpeningFact> = {},
): OpeningFact => ({
  family: "gifts",
  id,
  groupId: null,
  accountId,
  amountMinor,
  occurredAtMicros: THROUGH - DAY,
  sequence: 0,
  disposition: "exact_history",
  notBalanceBearing: null,
  ...changes,
});

const packageOf = (changes: Partial<OpeningPackage> = {}): OpeningPackage => {
  const positions = changes.positions ?? [position(ANA), position(BO)];
  const facts = changes.facts ?? [];

  return {
    tenantId: "0e000000-0000-4000-8000-00000000000e",
    legalEntityId: "0f000000-0000-4000-8000-00000000000f",
    currency: "usd",
    throughMicros: THROUGH,
    accountIds: [ANA, BO],
    positions,
    families: [
      { name: "gifts", completeThroughMicros: THROUGH, assessments: false },
      { name: "fees", completeThroughMicros: THROUGH, assessments: true },
    ],
    groups: [],
    facts,
    control: {
      accounts: positions.length,
      facts: facts.length,
      reportedMinor: positions.reduce(
        (total, item) => total + item.reportedMinor,
        0n,
      ),
    },
    ...changes,
  };
};

const causesOf = (input: OpeningPackage) => {
  const result = proveOpeningCoverage(input);

  return result.outcome === "blocked"
    ? result.causes.map((cause) => cause.code)
    : [];
};

test("writes a zero for every account when nothing came before", () => {
  expect(proveOpeningCoverage(packageOf())).toMatchObject({
    outcome: "complete",
    accounts: [
      {
        accountId: ANA,
        exactHistoryMinor: 0n,
        residualMinor: 0n,
        positionMinor: 0n,
      },
      {
        accountId: BO,
        exactHistoryMinor: 0n,
        residualMinor: 0n,
        positionMinor: 0n,
      },
    ],
    totals: { exactHistoryMinor: 0n, residualMinor: 0n, positionMinor: 0n },
  });
});

test("adds certified history and the residual to the reconciled position, for each account and in total", () => {
  const result = proveOpeningCoverage(
    packageOf({
      positions: [
        position(ANA, 140_000n, { residualMinor: 34_975n }),
        position(BO, 7013n, { residualMinor: 7013n }),
      ],
      facts: [
        fact("gift-1", ANA, 125_035n, { occurredAtMicros: THROUGH - 3n * DAY }),
        fact("gift-1-refund", ANA, -20_010n),
        fact("gift-2", BO, 7013n, { disposition: "opening_residual" }),
        fact("gift-3", BO, 99_999n, { disposition: "reference_only" }),
        fact("gift-4", null, 88_888n, {
          disposition: "intentional_exclusion",
          notBalanceBearing: "not_linked",
        }),
      ],
    }),
  );

  expect(result).toMatchObject({
    outcome: "complete",
    accounts: [
      {
        accountId: ANA,
        exactHistoryMinor: 105_025n,
        residualMinor: 34_975n,
        positionMinor: 140_000n,
      },
      {
        accountId: BO,
        exactHistoryMinor: 0n,
        residualMinor: 7013n,
        positionMinor: 7013n,
      },
    ],
    totals: {
      exactHistoryMinor: 105_025n,
      residualMinor: 41_988n,
      positionMinor: 147_013n,
    },
    dispositions: {
      exact_history: 2,
      opening_residual: 1,
      reference_only: 1,
      intentional_exclusion: 1,
      unresolved: 0,
    },
  });
});

test("one unresolved fact holds the whole cohort and shows no position of anybody", () => {
  const result = proveOpeningCoverage(
    packageOf({
      facts: [fact("gift-9", ANA, 1201n, { disposition: "unresolved" })],
    }),
  );

  expect(result).toEqual({
    outcome: "blocked",
    causes: [{ code: "fact_unresolved", ids: ["gifts/gift-9"] }],
  });
});

test.for<[string, Partial<OpeningPackage>, string[]]>([
  [
    "a cohort without an account",
    { accountIds: [], positions: [] },
    ["accounts_missing"],
  ],
  [
    "an account without a position",
    { positions: [position(ANA)] },
    ["position_count"],
  ],
  [
    "an account with two positions",
    { positions: [position(ANA), position(BO), position(BO)] },
    ["position_count"],
  ],
  [
    "a cohort that names an account twice",
    { accountIds: [ANA, BO, BO] },
    ["position_count"],
  ],
  [
    "a position of an account that is not in the cohort",
    { positions: [position(ANA), position(BO), position(CLEO)] },
    ["position_count"],
  ],
  [
    "one source fact used twice",
    {
      facts: [
        fact("gift-1", ANA, 1301n, { disposition: "reference_only" }),
        fact("gift-1", ANA, 1301n, { disposition: "opening_residual" }),
      ],
    },
    ["fact_repeated"],
  ],
  [
    "a fact of an account that is not in the cohort",
    {
      facts: [fact("gift-1", CLEO, 1401n, { disposition: "reference_only" })],
    },
    ["fact_unplaced"],
  ],
  [
    "history that belongs to no account",
    { facts: [fact("gift-1", null, 0n)] },
    ["fact_unplaced"],
  ],
  [
    "a fact from a source that nobody listed",
    {
      facts: [
        fact("row-1", ANA, 1501n, {
          family: "workbook",
          disposition: "reference_only",
        }),
      ],
    },
    ["fact_unplaced"],
  ],
  [
    "a source that stops before the boundary",
    {
      families: [
        {
          name: "gifts",
          completeThroughMicros: THROUGH - 1n,
          assessments: false,
        },
      ],
    },
    ["family_incomplete"],
  ],
  [
    "a fact at the boundary itself",
    {
      facts: [
        fact("gift-1", ANA, 1601n, {
          occurredAtMicros: THROUGH,
          disposition: "reference_only",
        }),
      ],
    },
    ["fact_after_boundary"],
  ],
  [
    "an exclusion without a proof",
    {
      facts: [
        fact("gift-1", null, 1701n, { disposition: "intentional_exclusion" }),
      ],
    },
    ["exclusion_unproved"],
  ],
  [
    "a negative position",
    { positions: [position(ANA, -1801n), position(BO, 1801n)] },
    ["position_negative", "position_not_conserved"],
  ],
  [
    "a negative position that was set to zero",
    {
      positions: [
        position(ANA, 0n, { reportedMinor: -1901n }),
        position(BO, 1901n),
      ],
    },
    ["position_unexplained"],
  ],
  [
    "history that is larger than the position",
    {
      positions: [position(ANA, 2001n, { residualMinor: -1n }), position(BO)],
      facts: [fact("gift-1", ANA, 2002n)],
    },
    ["position_not_conserved"],
  ],
  [
    "a residual that is one cent off",
    {
      positions: [position(ANA, 2101n, { residualMinor: 1099n }), position(BO)],
      facts: [fact("gift-1", ANA, 1001n)],
    },
    ["position_not_conserved"],
  ],
  [
    "a control total that differs from the accounts",
    {
      positions: [position(ANA, 2201n), position(BO, 2202n)],
      control: { accounts: 2, facts: 0, reportedMinor: 4404n },
    },
    ["control_total_differs"],
  ],
  [
    "a control count that differs from the facts",
    { control: { accounts: 2, facts: 1, reportedMinor: 0n } },
    ["control_total_differs"],
  ],
  [
    "a control count that differs from the accounts",
    { control: { accounts: 3, facts: 0, reportedMinor: 0n } },
    ["control_total_differs"],
  ],
  [
    "a balance that was below zero for a moment",
    {
      facts: [
        fact("spent", ANA, -2301n, { occurredAtMicros: THROUGH - 2n * DAY }),
        fact("given", ANA, 2301n),
      ],
    },
    ["history_negative"],
  ],
  [
    "two events of one moment that nobody put in order",
    {
      positions: [position(ANA), position(BO)],
      facts: [fact("given", ANA, 2401n), fact("spent", ANA, -2401n)],
    },
    ["history_order_unclear"],
  ],
  [
    "an amount that the books can't hold",
    { positions: [position(ANA, LARGEST + 1n), position(BO)] },
    ["amount_out_of_range"],
  ],
  [
    "a fact that the books can't hold",
    {
      facts: [
        fact("gift-1", ANA, LARGEST + 1n, { disposition: "reference_only" }),
      ],
    },
    ["amount_out_of_range"],
  ],
  [
    "a balance that was larger than the books can hold for a moment",
    {
      positions: [position(ANA, LARGEST, { residualMinor: 0n }), position(BO)],
      facts: [
        fact("given", ANA, LARGEST, { sequence: 1 }),
        fact("given-too", ANA, 1n, { sequence: 2 }),
        fact("spent", ANA, -1n, { sequence: 3 }),
      ],
    },
    ["amount_out_of_range"],
  ],
  [
    "a group that nobody declared",
    { facts: [fact("gift-1", ANA, 0n, { groupId: "move" })] },
    ["group_split"],
  ],
])("%s holds the cohort", ([, changes, codes]) => {
  expect(causesOf(packageOf(changes))).toEqual(codes);
});

test("a negative position is only settled by the owner of the debt or of the exit", () => {
  for (const owner of [
    "external_obligation",
    "lifecycle_disposition",
  ] as const) {
    expect(
      proveOpeningCoverage(
        packageOf({
          positions: [
            position(ANA, 0n, {
              reportedMinor: -2501n,
              resolvedBy: { owner, reference: "obligation-7" },
            }),
            position(BO, 2502n),
          ],
        }),
      ),
    ).toMatchObject({
      outcome: "complete",
      totals: { positionMinor: 2502n },
    });
  }

  expect(
    causesOf(
      packageOf({
        positions: [
          position(ANA, 0n, {
            reportedMinor: -2501n,
            resolvedBy: { owner: "external_obligation", reference: " " },
          }),
          position(BO),
        ],
      }),
    ),
  ).toEqual(["position_unexplained"]);
});

test("a group stays whole, in one disposition and in one currency", () => {
  const moved = (changes: Partial<OpeningFact> = {}) => [
    fact("move-out", ANA, -2601n, { groupId: "move", sequence: 1 }),
    fact("move-in", BO, 2601n, { groupId: "move", sequence: 1, ...changes }),
  ];

  const move: OpeningPackage["groups"][number] = {
    family: "gifts",
    id: "move",
    factIds: ["move-out", "move-in"],
    currencies: ["usd"],
    determination: null,
  };

  const input = (facts: OpeningFact[], groups = [move]) =>
    packageOf({
      positions: [
        position(ANA, 1000n, { residualMinor: 0n }),
        position(BO, 2601n, { residualMinor: 0n }),
      ],
      facts: [
        fact("gift", ANA, 3601n, { occurredAtMicros: THROUGH - 2n * DAY }),
        ...facts,
      ],
      groups,
    });

  expect(proveOpeningCoverage(input(moved()))).toMatchObject({
    outcome: "complete",
    totals: { exactHistoryMinor: 3601n, positionMinor: 3601n },
  });

  expect(causesOf(input(moved({ disposition: "reference_only" })))).toContain(
    "group_split",
  );

  expect(causesOf(input(moved().slice(0, 1)))).toContain("group_split");
  expect(causesOf(input(moved({ groupId: null })))).toContain("group_split");

  expect(causesOf(input(moved(), [move, move]))).toEqual(["group_split"]);

  expect(
    causesOf(input(moved(), [{ ...move, factIds: ["move-out", "other"] }])),
  ).toEqual(["group_split"]);

  expect(
    causesOf(input(moved(), [{ ...move, currencies: ["eur", "usd"] }])),
  ).toEqual(["group_crosses_currencies"]);

  expect(
    proveOpeningCoverage(
      packageOf({
        facts: moved({ disposition: "reference_only" }).map((item) => ({
          ...item,
          disposition: "reference_only" as const,
        })),
        groups: [
          {
            ...move,
            factIds: ["move-out", "move-in", "the-euro-part"],
            currencies: ["eur", "usd"],
          },
        ],
      }),
    ),
  ).toMatchObject({ outcome: "complete", totals: { positionMinor: 0n } });
});

test("a group counts as one step, so its order inside can't put a balance below zero", () => {
  const swap = [
    fact("spent", ANA, -2801n, { groupId: "swap" }),
    fact("given", ANA, 2803n, { groupId: "swap" }),
  ];

  const input = (facts: OpeningFact[]) =>
    packageOf({
      positions: [position(ANA, 2n, { residualMinor: 0n }), position(BO)],
      facts,
      groups: [
        {
          family: "gifts",
          id: "swap",
          factIds: facts.map(({ id }) => id),
          currencies: ["usd"],
          determination: null,
        },
      ],
    });

  expect(proveOpeningCoverage(input(swap))).toMatchObject({
    outcome: "complete",
    totals: { exactHistoryMinor: 2n },
  });

  expect(proveOpeningCoverage(input([...swap].reverse()))).toEqual(
    proveOpeningCoverage(input(swap)),
  );
});

test("an assessment is history only as one whole determination that overlaps no other", () => {
  const days = (first: bigint, end: bigint, accountId = ANA) => ({
    accountId,
    startsAtMicros: THROUGH - 100n * DAY + first * DAY,
    endsAtMicros: THROUGH - 100n * DAY + end * DAY,
    partialPeriodPolicy: "by_days@1",
  });

  const assessed = (
    changes: Partial<OpeningPackage["groups"][number]>[],
    accountId = ANA,
  ) =>
    packageOf({
      positions: [position(ANA, 9000n, { residualMinor: 0n }), position(BO)],
      facts: [
        fact("gift", ANA, 10_000n, { occurredAtMicros: THROUGH - 9n * DAY }),
        ...changes.map((_, index) =>
          fact(`fee-${index}`, accountId, -1000n / BigInt(changes.length), {
            family: "fees",
            groupId: `month-${index}`,
            occurredAtMicros: THROUGH - BigInt(8 - index) * DAY,
          }),
        ),
      ],
      groups: changes.map((change, index) => ({
        family: "fees",
        id: `month-${index}`,
        factIds: [`fee-${index}`],
        currencies: ["usd"],
        determination: null,
        ...change,
      })),
    });

  expect(
    proveOpeningCoverage(
      assessed([
        { determination: days(1n, 31n) },
        { determination: days(31n, 61n) },
      ]),
    ),
  ).toMatchObject({
    outcome: "complete",
    totals: { exactHistoryMinor: 9000n },
  });

  expect(causesOf(assessed([{ determination: null }]))).toEqual([
    "assessment_incomplete",
  ]);

  expect(causesOf(assessed([{ determination: days(1n, 1n) }]))).toEqual([
    "assessment_incomplete",
  ]);

  expect(causesOf(assessed([{ determination: days(1n, 31n, BO) }]))).toEqual([
    "assessment_incomplete",
  ]);

  expect(
    causesOf(
      assessed([
        {
          determination: {
            ...days(1n, 31n),
            partialPeriodPolicy: "",
          },
        },
      ]),
    ),
  ).toEqual(["assessment_incomplete"]);

  const overlapping = assessed([
    { determination: days(1n, 90n) },
    { determination: days(2n, 3n) },
    { determination: days(50n, 60n) },
    { determination: days(90n, 95n) },
  ]);

  const answer = {
    outcome: "blocked",
    causes: [
      {
        code: "assessment_incomplete",
        ids: ["fees/month-0", "fees/month-1", "fees/month-2"],
      },
    ],
  };

  expect(proveOpeningCoverage(overlapping)).toEqual(answer);

  expect(
    proveOpeningCoverage({
      ...overlapping,
      facts: [...overlapping.facts].reverse(),
      groups: [...overlapping.groups].reverse(),
    }),
  ).toEqual(answer);
});

test("the source says what came first in one moment, not the names", () => {
  const input = (given: number, spent: number) =>
    packageOf({
      facts: [
        fact("a-spent", ANA, -2901n, { sequence: spent }),
        fact("b-given", ANA, 2901n, { sequence: given }),
      ],
      positions: [position(ANA), position(BO)],
    });

  expect(causesOf(input(1, 2))).toEqual([]);
  expect(causesOf(input(2, 1))).toEqual(["history_negative"]);
});

test("each account has its own assessment of the same month, in any order", () => {
  const month = packageOf({
    positions: [ANA, BO].map((id) => position(id, 900n, { residualMinor: 0n })),
    facts: [ANA, BO].flatMap((id) => [
      fact(`gift-${id}`, id, 1000n, { occurredAtMicros: THROUGH - 2n * DAY }),
      fact(`fee-${id}`, id, -100n, { family: "fees", groupId: `month-${id}` }),
    ]),
    groups: [ANA, BO].map((accountId) => ({
      family: "fees",
      id: `month-${accountId}`,
      factIds: [`fee-${accountId}`],
      currencies: ["usd"],
      determination: {
        accountId,
        startsAtMicros: THROUGH - 30n * DAY,
        endsAtMicros: THROUGH,
        partialPeriodPolicy: "by_days@1",
      },
    })),
  });

  const answer = proveOpeningCoverage(month);

  expect(answer).toMatchObject({
    outcome: "complete",
    totals: { exactHistoryMinor: 1800n, positionMinor: 1800n },
  });

  expect(
    proveOpeningCoverage({ ...month, groups: [...month.groups].reverse() }),
  ).toEqual(answer);
});

test("an assessment that is only kept as reference needs no determination", () => {
  expect(
    causesOf(
      packageOf({
        facts: [
          fact("fee", ANA, -3001n, {
            family: "fees",
            disposition: "reference_only",
          }),
        ],
      }),
    ),
  ).toEqual([]);
});

test("reference history and exclusions never move a balance, whatever they say", () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          amount: fc.bigInt({ min: -(10n ** 15n), max: 10n ** 15n }),
          excluded: fc.boolean(),
        }),
        { maxLength: 12 },
      ),
      (rows) => {
        const result = proveOpeningCoverage(
          packageOf({
            positions: [position(ANA, 31_007n), position(BO, 4003n)],
            facts: rows.map((row, index) =>
              fact(`row-${index}`, ANA, row.amount, {
                disposition: row.excluded
                  ? "intentional_exclusion"
                  : "reference_only",
                notBalanceBearing: row.excluded ? "test_payment" : null,
              }),
            ),
          }),
        );

        expect(result).toMatchObject({
          outcome: "complete",
          totals: {
            exactHistoryMinor: 0n,
            residualMinor: 35_010n,
            positionMinor: 35_010n,
          },
        });
      },
    ),
    { seed: 1218, numRuns: 100 },
  );
});

const cohorts = fc
  .array(
    fc.record({
      steps: fc.array(
        fc.record({
          give: fc.bigInt({ min: 0n, max: 10n ** 12n }),
          spendShare: fc.integer({ min: 0, max: 100 }),
        }),
        { maxLength: 6 },
      ),
      residual: fc.bigInt({ min: 0n, max: 10n ** 12n }),
    }),
    { minLength: 1, maxLength: 5 },
  )
  .map((drawn) => {
    const accounts = drawn.map(({ steps, residual }, index) => {
      const id = `0d000000-0000-4000-8000-0000000000${10 + index}`;
      const facts: OpeningFact[] = [];
      let balance = 0n;

      for (const [step, { give, spendShare }] of steps.entries()) {
        const at = THROUGH - DAY * BigInt(100 - step);
        const spent = ((balance + give) * BigInt(spendShare)) / 100n;

        facts.push(
          fact(`give-${index}-${step}`, id, give, {
            occurredAtMicros: at,
            sequence: 1,
          }),
          fact(`spend-${index}-${step}`, id, -spent, {
            occurredAtMicros: at,
            sequence: 2,
          }),
        );
        balance += give - spent;
      }

      return { id, facts, balance, residual };
    });

    return {
      balances: accounts.map(({ balance }) => balance),
      residuals: accounts.map(({ residual }) => residual),
      input: packageOf({
        accountIds: accounts.map(({ id }) => id),
        facts: accounts.flatMap(({ facts }) => facts),
        positions: accounts.map(({ id, balance, residual }) =>
          position(id, balance + residual, { residualMinor: residual }),
        ),
      }),
    };
  });

test("the same package gives the same answer in any order, and its positions add up", () => {
  fc.assert(
    fc.property(
      cohorts,
      fc.array(fc.nat(), { minLength: 1, maxLength: 9 }),
      ({ input, balances, residuals }, picks) => {
        const shuffled = <Item>(items: Item[]) =>
          items
            .map((item, index) => ({
              item,
              at: picks[index % picks.length] ?? 0,
            }))
            .sort((left, right) => left.at - right.at)
            .map(({ item }) => item)
            .reverse();

        const result = proveOpeningCoverage(input);

        expect(result).toMatchObject({
          outcome: "complete",
          accounts: input.accountIds.map((accountId, index) => ({
            accountId,
            exactHistoryMinor: balances[index],
            residualMinor: residuals[index],
          })),
        });

        expect(
          proveOpeningCoverage({
            ...input,
            accountIds: shuffled(input.accountIds),
            positions: shuffled(input.positions),
            facts: shuffled(input.facts),
            families: shuffled(input.families),
          }),
        ).toEqual(result);
      },
    ),
    { seed: 1218, numRuns: 100 },
  );
});

test("a residual that is one cent off holds the cohort, whatever the history", () => {
  fc.assert(
    fc.property(
      cohorts,
      fc.nat(),
      fc.constantFrom(-1n, 1n),
      ({ input }, pick, cent) => {
        const at = pick % input.positions.length;

        expect(
          proveOpeningCoverage({
            ...input,
            positions: input.positions.map((item, index) =>
              index === at
                ? { ...item, residualMinor: item.residualMinor + cent }
                : item,
            ),
          }),
        ).toEqual({
          outcome: "blocked",
          causes: [
            { code: "position_not_conserved", ids: [input.accountIds[at]] },
          ],
        });
      },
    ),
    { seed: 1218, numRuns: 100 },
  );
});

test("a package that differs in anything has another digest", () => {
  const first = fact("gift-1", ANA, 2701n, { disposition: "reference_only" });

  const second = fact("gift-2", null, 2702n, {
    disposition: "intentional_exclusion",
    notBalanceBearing: "not_linked",
  });

  const debt = {
    owner: "external_obligation" as const,
    reference: "obligation-7",
  };

  const settled = (
    accountId: string,
    reportedMinor: bigint,
    changes: Partial<OpeningPosition> = {},
  ) => position(accountId, 0n, { reportedMinor, resolvedBy: debt, ...changes });

  const period = {
    accountId: ANA,
    startsAtMicros: 1n,
    endsAtMicros: 2n,
    partialPeriodPolicy: "by_days@1",
  };

  const elsewhere = {
    family: "gifts",
    id: "swap",
    factIds: ["gift-8"],
    currencies: ["eur"],
    determination: period,
  };

  const base = packageOf({
    positions: [settled(ANA, -1n), settled(BO, -2n)],
    groups: [elsewhere],
    facts: [first, second],
  });

  const withFees = (changes: Partial<OpeningPackage["families"][number]>) => ({
    families: base.families.map((family) =>
      family.name === "fees" ? { ...family, ...changes } : family,
    ),
  });

  const withGroup = (changes: Partial<OpeningGroup>) => ({
    groups: [{ ...elsewhere, ...changes }],
  });

  const withFirst = (changes: Partial<OpeningFact>) => ({
    facts: [{ ...first, ...changes }, second],
  });

  const variants: Partial<OpeningPackage>[] = [
    {},
    { tenantId: CLEO },
    { legalEntityId: CLEO },
    { currency: "chf" },
    { throughMicros: THROUGH - 1n },
    { positions: [settled(ANA, -2n), settled(BO, -1n)] },
    ...[
      { authorizedMinor: 1n, residualMinor: 1n },
      { resolvedBy: { ...debt, owner: "lifecycle_disposition" as const } },
      { resolvedBy: { ...debt, reference: "obligation-8" } },
    ].map((changes) => ({
      positions: [settled(ANA, -1n, changes), settled(BO, -2n)],
    })),
    withFees({ name: "charges" }),
    withFees({ completeThroughMicros: THROUGH + 1n }),
    withFees({ assessments: false }),
    withGroup({ family: "fees" }),
    withGroup({ id: "swap-2" }),
    withGroup({ factIds: ["gift-9"] }),
    withGroup({ currencies: ["chf"] }),
    withGroup({ determination: null }),
    withGroup({ determination: { ...period, accountId: BO } }),
    withGroup({ determination: { ...period, startsAtMicros: 0n } }),
    withGroup({ determination: { ...period, endsAtMicros: 3n } }),
    withGroup({ determination: { ...period, partialPeriodPolicy: "whole@1" } }),
    withFirst({ family: "fees" }),
    withFirst({ id: "gift-0" }),
    withFirst({ groupId: "swap" }),
    withFirst({ accountId: BO }),
    withFirst({ amountMinor: 2703n }),
    withFirst({ occurredAtMicros: 1n }),
    withFirst({ sequence: 1 }),
    withFirst({ disposition: "opening_residual" }),
    { facts: [first, { ...second, notBalanceBearing: "link_stopped" }] },
  ];

  const digests = variants.map((changes) => {
    const result = proveOpeningCoverage({ ...base, ...changes });

    return result.outcome === "complete" ? result.packageSha256 : null;
  });

  expect(digests).not.toContain(null);
  expect(new Set(digests).size).toBe(variants.length);
});
