import { assert, expect, test } from "vitest";
import { deliverySnapshot } from "../../../scripts/ci/delivery-snapshot.mjs";
import { REQUIRED_CHECKS } from "../helpers/required-ci-checks";

const checks = Object.entries(REQUIRED_CHECKS).flatMap(([path, names]) =>
  names.map((name: string) => ({
    name,
    checkSuite: {
      app: { databaseId: 15_368 },
      workflowRun: {
        databaseId: 123,
        event: "pull_request",
        file: { path },
        runAttempt: 1,
      },
    },
    status: "COMPLETED",
    conclusion: "SUCCESS",
  })),
);

function proposal(number: number, nodes = checks, totalCount = nodes.length) {
  return {
    number,
    author: { login: "owner" },
    baseRefOid: "base",
    headRefName: "work/issue",
    headRefOid: "head",
    createdAt: "2026-12-21T01:00:00Z",
    commits: {
      nodes: [
        {
          commit: {
            oid: "head",
            statusCheckRollup: {
              contexts: { nodes, totalCount },
            },
          },
        },
      ],
    },
  };
}

test("separates queue ownership from the submitted version and counts active work exactly once", () => {
  const running = checks.map((check) => ({
    ...check,
    status: "QUEUED",
    conclusion: "",
  }));

  const entry = {
    position: 1,
    state: "AWAITING_CHECKS",
    enqueuedAt: "2026-12-21T03:00:00Z",
  };

  const report = deliverySnapshot([
    { ...proposal(1, running), mergeQueueEntry: entry },
    { ...proposal(2), mergeQueueEntry: { ...entry, position: 2 } },
    proposal(3, running),
    { ...proposal(4, running), mergeable: "CONFLICTING" },
    proposal(5),
  ]);

  expect(report.githubActive).toBe(4);
  expect(report.items.map((row: { action: string }) => row.action)).toEqual([
    "observe queue",
    "observe queue",
    "observe checks",
    "repair conflict",
    "verify reviews and base",
  ]);
  expect(report.items[0]?.queue).toEqual(entry);
  expect(report.items[4]?.head).toBe("head");
  expect(report.items[4]?.prBase).toBe("base");
  expect(report.items[4]?.branch).toBe("work/issue");
  expect(report.items[4]?.githubActive).toBe(false);
});

test("refuses to infer a pass from incomplete, stale or unrelated check evidence", () => {
  const [first, ...others] = checks;
  assert.isDefined(first);

  const suite = first.checkSuite;
  const run = suite.workflowRun;

  const wrongRuns = [
    { ...run, event: "push" },
    { ...run, file: { path: ".github/workflows/different.yml" } },
  ];

  const wrongSuites = [
    ...wrongRuns.map((workflowRun) => ({ ...suite, workflowRun })),
    { ...suite, app: { databaseId: 0 } },
  ];

  const items = [
    ...wrongSuites.map((checkSuite, i) =>
      proposal(i, [{ ...first, checkSuite }, ...others]),
    ),
    proposal(4, [...checks, first]),
    proposal(5, [{ ...first, conclusion: "SKIPPED" }, ...others]),
    proposal(6, [{ ...first, conclusion: "CANCELLED" }, ...others]),
    { ...proposal(7), headRefOid: "updated" },
    { ...proposal(8), commits: { nodes: [] } },
  ];

  const incomplete = proposal(9, checks, checks.length + 1);
  expect(
    deliverySnapshot([...items, incomplete]).items.every(
      (row: { action: string }) => row.action === "investigate evidence",
    ),
  ).toBe(true);
});

test("surfaces a real failure even when another check is missing and refuses repeated PRs", () => {
  const [first] = checks;
  assert.isDefined(first);

  const failed = proposal(10, [{ ...first, conclusion: "FAILURE" }]);
  expect(deliverySnapshot([failed]).items[0]?.action).toBe("diagnose failure");
  expect(() => deliverySnapshot([failed, failed])).toThrow(/duplicate/i);
});

test("tracks optional jobs as demand without making them a review prerequisite", () => {
  const [first] = checks;
  assert.isDefined(first);

  const advisory = {
    ...first,
    name: "browser-evidence",
    status: "IN_PROGRESS",
    conclusion: "",
  };

  const report = deliverySnapshot([proposal(11, [...checks, advisory])]);

  expect(report.githubActive).toBe(1);
  expect(report.items[0]?.action).toBe("verify reviews and base");
});

test.each([{ runAttempt: 2 }, { databaseId: 124 }])(
  "does not mix successes across workflow runs or attempts (%j)",
  (identity) => {
    const changed = checks.map((check) => {
      if (check.name !== "migrate") {
        return check;
      }

      return {
        ...check,
        checkSuite: {
          ...check.checkSuite,
          workflowRun: { ...check.checkSuite.workflowRun, ...identity },
        },
      };
    });

    expect(deliverySnapshot([proposal(12, changed)]).items[0]?.action).toBe(
      "investigate evidence",
    );
  },
);

const deferred = checks.map((check) =>
  check.name === "ci-gate" ? check : { ...check, conclusion: "SKIPPED" },
);

test("accepts the long tests left to the merge queue", () => {
  const [row] = deliverySnapshot([
    { ...proposal(13, deferred), isCrossRepository: false },
  ]).items;

  expect(row?.action).toBe("verify reviews and base");
});

test("investigates any skip that is not the whole queue pattern", () => {
  const partial = deferred.map((check) =>
    check.name === "smoke" ? { ...check, conclusion: "SUCCESS" } : check,
  );

  const all = checks.map((check) => ({ ...check, conclusion: "SKIPPED" }));

  const retried = deferred.map((check) => ({
    ...check,
    checkSuite: {
      ...check.checkSuite,
      workflowRun: { ...check.checkSuite.workflowRun, runAttempt: 2 },
    },
  }));

  const report = deliverySnapshot([
    { ...proposal(14, deferred), isCrossRepository: true },
    proposal(15, deferred),
    { ...proposal(16, partial), isCrossRepository: false },
    { ...proposal(17, all), isCrossRepository: false },
    { ...proposal(18, retried), isCrossRepository: false },
  ]);

  expect(report.items.map((row: { action: string }) => row.action)).toEqual(
    report.items.map(() => "investigate evidence"),
  );
});
