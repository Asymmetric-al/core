import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createCleanupReconciler } from "../../.shared/cleanup-reconciliation.mjs";
import { hasUnconfirmedCleanup } from "../../.shared/cleanup-state.mjs";
import { readNativeFaults } from "../../.shared/native-faults.mjs";
import { emit, type openRound } from "../../.shared/round.mjs";
import { fireRound } from "../../.shared/webhook.mjs";
import { settleRound } from "./record-logic.mjs";

type Round = ReturnType<typeof openRound>;
type RecordRound = Pick<
  Round,
  | "issue"
  | "runId"
  | "assignment"
  | "config"
  | "artifacts"
  | "runDir"
  | "now"
  | "limits"
> & {
  ledger: Pick<Round["ledger"], "write" | "all">;
  archon: Pick<Round["archon"], "get">;
  paths: Pick<Round["paths"], "views">;
};

type Settlement = {
  outcome: string;
  next: string;
  reason: string;
  reservations: string;
  marked?: boolean;
  successor?: unknown;
  cleanupPending?: boolean;
  nativePending?: boolean;
};

export async function recordRound(
  round: RecordRound,
  dependencies = {
    createCleanupReconciler,
    readNativeFaults,
    settleRound,
    emit,
  },
) {
  const outcomes = (() => {
    try {
      return JSON.parse(readFileSync(process.env.NODE_OUTCOMES_FILE!, "utf8"));
    } catch {
      return { nodes: [] };
    }
  })();
  const nativeFaults = await dependencies.readNativeFaults({
    archon: round.archon,
    runId: round.runId,
    outcomes,
  });

  const result: Settlement = await dependencies.settleRound({
    archon: round.archon,
    issue: round.issue,
    runId: round.runId,
    assignment: round.assignment,
    ledger: round.ledger.all(),
    nodes: Array.isArray(outcomes?.nodes) ? outcomes.nodes : [],
    nativeFaults,
    now: round.now(),
    limits: round.limits,
    artifactsDir: round.artifacts,
    reconcileCleanup: dependencies.createCleanupReconciler({
      dockerExecutable: round.config.executor.docker,
      artifactsDir: round.artifacts,
      runId: round.runId,
      assignment: round.assignment,
      issue: round.issue,
    }),
    fire: ({ value, revision }: { value: unknown; revision: number }) =>
      fireRound({ config: round.config, value, revision }),
  });
  if (result.successor)
    writeFileSync(
      path.posix.join(round.runDir, "successor.json"),
      JSON.stringify(result.successor, null, 2),
    );
  round.ledger.write("record", {
    outcome: result.outcome,
    next: result.next,
    reservations: result.reservations,
    marked: result.marked ?? null,
  });
  let viewsReusable =
    result.cleanupPending !== true && result.nativePending !== true;
  if (viewsReusable) {
    try {
      const document = await round.archon.get(`core/issues/${round.issue}`);
      viewsReusable = !hasUnconfirmedCleanup(document.value);
    } catch {
      viewsReusable = false;
    }
  }
  if (viewsReusable) {
    try {
      rmSync(path.posix.join(round.paths.views, round.runId), {
        recursive: true,
        force: true,
      });
    } catch {}
  }
  dependencies.emit({
    outcome: result.outcome,
    next: result.next,
    reason: String(result.reason ?? "").slice(0, 1500),
  });
}
