import { describe, expect, it } from "vitest";

import { TERMINAL_STATUSES, countsAgainstCapacity } from "../src/lib/factory";
import type { IssueSummary } from "../src/lib/factory";

function issue(overrides: Partial<IssueSummary>): IssueSummary {
  return {
    issue: 101,
    admitted: true,
    assignedAt: null,
    status: "active",
    control: "run",
    controlReason: null,
    round: 1,
    route: "initial",
    run: null,
    lease: null,
    branch: null,
    head: null,
    pr: null,
    blocker: null,
    priority: null,
    endState: null,
    owner: null,
    inScope: true,
    repair: null,
    parked: null,
    mergedOutside: null,
    history: [],
    reviews: null,
    finalDecision: null,
    updatedAt: null,
    ...overrides,
  };
}

describe("countsAgainstCapacity mirrors the selector's admission count", () => {
  it("uses the pack's settled statuses", async () => {
    const pack =
      await import("../../../scripts/archon-factory/pack/.shared/workitem.mjs");

    expect([...TERMINAL_STATUSES].sort()).toEqual([...pack.TERMINAL].sort());
  });

  it.each(["pending", "active", "waiting"] as const)(
    "counts an unsettled %s issue under any control",
    (status) => {
      for (const control of ["run", "hold", "stop"] as const) {
        expect(countsAgainstCapacity(issue({ status, control }))).toBe(true);
      }
    },
  );

  it("counts a settled issue only while its run still holds the lease", () => {
    for (const status of [
      "PR_READY",
      "MERGED",
      "BLOCKED",
      "stopped",
    ] as const) {
      const settled = issue({ status });

      expect(
        countsAgainstCapacity({
          ...settled,
          lease: { runId: "run-1", live: true },
        }),
      ).toBe(true);
      expect(
        countsAgainstCapacity({
          ...settled,
          lease: { runId: "run-1", live: false },
        }),
      ).toBe(false);
      expect(countsAgainstCapacity(settled)).toBe(false);
    }
  });

  it("never counts an issue the selector has not admitted", () => {
    expect(
      countsAgainstCapacity(
        issue({
          admitted: false,
          status: "queued",
          control: null,
          lease: { runId: "run-1", live: true },
        }),
      ),
    ).toBe(false);
  });
});
