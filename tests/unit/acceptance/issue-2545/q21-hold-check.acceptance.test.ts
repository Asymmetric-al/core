import { describe, expect, it, vi } from "vitest";

import {
  HOLDS,
  runHoldCheck,
} from "../../../../scripts/github/q21-hold-check.mts";
import { read } from "./harness";

const held = [{ number: 2347 }, { number: 2087 }];

interface IssueChange {
  readonly state?: string;
  readonly labels?: readonly { name: string }[];
  readonly assignees?: readonly { login: string }[];
  readonly closedByPullRequestsReferences?: readonly { number: number }[];
}

const issue = (number: number, change: IssueChange = {}) => ({
  number,
  state: "OPEN",
  labels: [{ name: "Ready" }, { name: "type:feature" }],
  assignees: [],
  closedByPullRequestsReferences: [],
  ...change,
});

function check(
  changes: Readonly<Record<number, IssueChange>> = {},
  holds: Parameters<typeof runHoldCheck>[1] = held,
) {
  const gh = vi.fn((args: string[]) =>
    JSON.stringify(issue(Number(args[2]), changes[Number(args[2])])),
  );

  const { exitCode, lines } = runHoldCheck(gh, holds);

  return { gh, exitCode, text: lines.join("\n") };
}

describe("#2545 M-Q21-1 hold check", () => {
  it("reads only state, labels, assignees and linked pull requests", () => {
    const { gh } = check();

    expect(gh.mock.calls).toEqual(
      [2347, 2087].map((number) => [
        [
          "issue",
          "view",
          String(number),
          "--repo",
          "Asymmetric-al/core",
          "--json",
          "number,state,labels,assignees,closedByPullRequestsReferences",
        ],
      ]),
    );
  });

  it("records both issues and raises nothing while neither is touched", () => {
    const { exitCode, text } = check();

    expect(exitCode).toBe(0);
    expect(text).toContain("#2347: OPEN, Ready, held");
    expect(text).toContain("#2087: OPEN, Ready, held");
    expect(text).not.toContain("SIGNAL");
  });

  it.each([
    ["an assignment", { assignees: [{ login: "someone" }] }, "assigned"],
    [
      "a pull request",
      { closedByPullRequestsReferences: [{ number: 9 }] },
      "given a pull request",
    ],
    [
      "the in-flight label",
      { labels: [{ name: "Ready" }, { name: "factory:in-flight" }] },
      "given the in-flight label",
    ],
  ])("signals the founder for %s", (_name, change, reason) => {
    for (const number of [2347, 2087]) {
      const { exitCode, text } = check({ [number]: change });

      expect(exitCode).toBe(1);
      expect(text).toContain(
        `SIGNAL M-Q21-1 for the founder: #${number} is Ready and held under Q21 but was ${reason}. Stop`,
      );
      expect(text).not.toContain("someone");
      expect(text.match(/SIGNAL/g)).toHaveLength(1);
    }
  });

  it("raises nothing for an issue that is not Ready", () => {
    const { exitCode, text } = check({
      2347: {
        labels: [{ name: "factory:in-flight" }],
        assignees: [{ login: "someone" }],
      },
    });

    expect(exitCode).toBe(0);
    expect(text).toContain("#2347: OPEN, not Ready, held");
  });

  it.each([
    ["after its amendment", "2026-11-05T11:51:09Z", 0],
    ["before its amendment", "2026-11-04T09:00:00Z", 1],
  ])("weighs a release recorded %s", (_name, releasedAt, exitCode) => {
    const holds = [
      {
        number: 2347,
        release: {
          amendedAt: "2026-11-05T11:44:32Z",
          releasedAt,
          record: "https://example.org/record",
        },
      },
      { number: 2087 },
    ];

    expect(
      check({ 2347: { assignees: [{ login: "someone" }] } }, holds).exitCode,
    ).toBe(exitCode);
  });

  it("raises nothing for a closed issue the founder released", () => {
    const { exitCode, text } = check(
      {
        2347: {
          state: "CLOSED",
          closedByPullRequestsReferences: [{ number: 3584 }],
        },
      },
      HOLDS,
    );

    expect(HOLDS.map(({ number }) => number)).toEqual([2347, 2087]);
    expect(exitCode).toBe(0);
    expect(text).toContain("#2347: CLOSED, Ready, released 2026-11-05");
  });

  it.each([
    [
      "GitHub does not answer",
      () => {
        throw new Error("token ghp_secret");
      },
    ],
    ["the answer is not an issue", () => "{}"],
    ["the answer is another issue", () => JSON.stringify(issue(1))],
  ])("reports a check it could not make when %s", (_name, gh) => {
    const { exitCode, lines } = runHoldCheck(gh, held);

    expect(exitCode).toBe(2);
    expect(lines.join("\n")).toContain("#2347: could not be checked");
    expect(lines.join("\n")).not.toContain("secret");
  });

  it("is run by a person and never by CI", () => {
    expect(read("package.json")).not.toContain("q21-hold-check");
  });
});
