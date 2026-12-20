import { describe, expect, it } from "vitest";

import { harness } from "./fixtures/harness";
import { editDocument } from "./state-documents";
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

  it("counts a settled issue whose cleanup is unconfirmed", () => {
    const settled = issue({ status: "PR_READY", lease: null });

    expect(
      countsAgainstCapacity({ ...settled, cleanupUnconfirmed: true }),
    ).toBe(true);
    expect(countsAgainstCapacity(settled)).toBe(false);
  });
});

const RECEIPT_PATH = "/srv/core-factory/runs/run-cleanup/receipt.json";

function labels(issueNumber: number) {
  return {
    "core.archon.executor": "candidate-check",
    "core.archon.attempt": "1",
    "core.archon.run": "run-cleanup",
    "core.archon.issue": String(issueNumber),
  };
}

function cleanup(issueNumber: number) {
  return {
    runId: "run-cleanup",
    issue: issueNumber,
    receipt: { path: RECEIPT_PATH, labels: labels(issueNumber) },
  };
}

function reconciled(issueNumber: number) {
  return {
    confirmed: true,
    evidence: {
      ok: true,
      cleanupConfirmed: true,
      reusable: true,
      remaining: [],
      labels: labels(issueNumber),
    },
  };
}

describe("the snapshot derives cleanupUnconfirmed from the raw work item", () => {
  it("applies the pack's cleanup rule and sends only the boolean", async () => {
    const { factory, state } = harness();
    editDocument(state, "core/issues/103", (value) => ({
      ...value,
      cleanup: cleanup(103),
      cleanupReconciliation: { confirmed: false },
    }));
    editDocument(state, "core/issues/104", (value) => ({
      ...value,
      cleanup: cleanup(104),
      cleanupReconciliation: reconciled(104),
    }));
    editDocument(state, "core/issues/105", (value) => ({
      ...value,
      blocker: { code: "cleanup-unconfirmed", detail: "Cleanup unconfirmed" },
    }));

    const snapshot = await factory.snapshot();

    if (snapshot.factory.state !== "available") {
      throw new Error("expected factory state");
    }

    const flags = Object.fromEntries(
      snapshot.factory.data.issues.map((summary) => [
        summary.issue,
        summary.cleanupUnconfirmed ?? false,
      ]),
    );

    expect(flags).toEqual({
      101: false,
      102: false,
      103: true,
      104: false,
      105: true,
      106: false,
      107: false,
    });

    const counted = snapshot.factory.data.issues
      .filter((summary) => countsAgainstCapacity(summary))
      .map((summary) => summary.issue);

    expect(counted).toEqual([101, 102, 103, 105, 107]);

    const text = JSON.stringify(snapshot);
    expect(text).not.toContain(RECEIPT_PATH);
    expect(text).not.toContain("core.archon.executor");
    expect(text).not.toContain("cleanupReconciliation");
    expect(text).not.toContain('"cleanup"');
  });
});
