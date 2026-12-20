// Freeze: stop writers, commit through Core's normal hooks inside the
// credential-free executor, verify the actual post-hook candidate, reinstall
// its dependencies from its own lockfile and build separate exact views for
// the two independent reviewers. A review-only round freezes the recorded
// head again without a build or a commit. Bezalel's oracle requests go back
// to Ezra as an acceptance repair.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { prepareCandidateView } from "../../.shared/candidate-view.mjs";
import { READ_ONLY_CHECKS, TRUSTED_GATES } from "../../.shared/views.mjs";
import { trustIssueRepo } from "../../.shared/git.mjs";
import {
  clipText,
  emit,
  nodeModulesMounts,
  scratchTargets,
  openRound,
  renderAssignment,
} from "../../.shared/round.mjs";
import { candidateDiff } from "./freeze-logic.mjs";
import { freezeRound } from "./freeze-operation.ts";

const posix = path.posix;
const round = openRound();
const {
  repo,
  route,
  candidate,
  previousHead,
  hooks,
  verified,
  changedFiles,
  report,
  value,
  install,
} = await freezeRound(round);

const diff = await candidateDiff({
  git: round.git,
  repo,
  base: value.base,
  candidate,
});
const viewsRoot = posix.join(round.paths.views, round.runId);
mkdirSync(viewsRoot, { recursive: true, mode: 0o750 });
const views: Record<string, string> = {};
trustIssueRepo(round.where);
for (const role of ["micaiah", "luke"]) {
  const view = await prepareCandidateView({
    repositoryDirectory: repo,
    disposableRoot: viewsRoot,
    candidateSha: candidate,
    baseSha: value.base,
    role,
    assignmentId: round.assignment.toLowerCase(),
    attemptId: round.runId.toLowerCase(),
    gitExecutable: round.config.git.executable,
  });
  views[role] = view.workspaceDirectory;
  const dir = round.materials(role);
  writeFileSync(posix.join(dir, "candidate.diff"), diff);
  writeFileSync(
    posix.join(dir, "acceptance.json"),
    JSON.stringify(value.acceptance, null, 2),
  );
  writeFileSync(posix.join(dir, "view.json"), JSON.stringify(view, null, 2));
}
const mounts = nodeModulesMounts(repo, "/candidate");
const scratch = scratchTargets(repo, "/candidate");
const context = round.context.read();
for (const role of ["micaiah", "luke"])
  context.nodes[role] = {
    role,
    read: [views[role], round.materials(role)],
    check: {
      workspaceRoot: viewsRoot,
      workspaceDirectory: views[role],
      workspaceTarget: "/candidate",
      mounts,
      scratch,
    },
  };
round.context.write(context);

const reviewer = (role: string, focus: string) => {
  const materials = round.materials(role);
  return renderAssignment({
    title: `Independent ${focus} review of issue #${round.issue}`,
    identity: {
      assignment_id: round.assignment,
      run_id: round.runId,
      candidate_sha: candidate,
      base_sha: value.base,
      acceptance_revision: value.acceptance.revision,
      candidate_files: views[role],
      materials,
    },
    sections: [
      [
        "Original request",
        clipText(
          readFileSync(posix.join(materials, "request.md"), "utf8"),
          30_000,
        ),
      ],
      [
        "Constraints and scope",
        `${value.brief.summary}\n\nOut of scope: ${value.brief.out_of_scope.join("; ") || "none stated"}`,
      ],
      ["Acceptance", JSON.stringify(value.acceptance.criteria, null, 2)],
      [
        "Change",
        [
          `Files changed from base: ${changedFiles.join(", ")}`,
          `Full diff: ${posix.join(materials, "candidate.diff")}`,
          `Governing documents: ${posix.join(materials, "governing.md")}`,
        ].join("\n"),
      ],
      [
        "How to work",
        [
          `Your exact copy of the committed candidate is ${views[role]} (no Git metadata). Read it with absolute paths.`,
          "run_check executes there with dependencies freshly installed from the candidate's lockfile, mounted read-only; network is unavailable.",
          READ_ONLY_CHECKS,
          TRUSTED_GATES,
          "Echo candidate_sha and acceptance_revision exactly as given above.",
        ].join("\n"),
      ],
    ],
    contract:
      "Return task_status, decision (CLEAR, FINDINGS or INCONCLUSIVE), candidate_sha, acceptance_revision, scope, findings with severity P0-P3 and owner (implementation or acceptance), checks run and limitations.",
  });
};
round.ledger.write("freeze", {
  review: true,
  prepared: true,
  route,
  candidate,
  previousHead,
  changedFiles,
  views,
  hooks,
  install,
  hookRewrites: verified.rewritten,
  build: report,
});
emit({
  review: "yes",
  candidate,
  micaiah_assignment: reviewer("micaiah", "correctness and completeness"),
  luke_assignment: reviewer("luke", "systems and failure-case"),
  reason:
    route === "review"
      ? `Recorded candidate ${candidate.slice(0, 12)} frozen again for review`
      : `Candidate ${candidate.slice(0, 12)} frozen through normal hooks`,
});
