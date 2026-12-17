// After scope: validate Samson's scope, reserve its shared areas, persist the
// brief, narrow each writer's paths in the trusted run context and render
// Ezra's assignment. A review-only round passes through without AI stages; a
// context change there waits in brief.repair for Ezra.
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  clipText,
  emit,
  input,
  openRound,
  renderAssignment,
  workItem,
  writeWorkItem,
} from "../../.shared/round.mjs";
import { FINAL_EVIDENCE } from "../../.shared/views.mjs";
import { ezraCorrections } from "./repair-logic.mjs";
import { acceptanceOnly, ezraPaths } from "./scope-logic.mjs";
import { afterScope } from "./after-scope-operation.mjs";

const round = openRound();
await afterScope(round, {
  input,
  emit,
  workItem,
  writeWorkItem,
  assignment(
    value: {
      base: string;
      head?: string | null;
      acceptance?: { revision: string; criteria: unknown } | null;
    },
    brief: {
      summary: string;
      repair: unknown;
      docs_only: boolean;
      source_paths: string[];
      test_paths: string[];
    },
    stage: string,
  ) {
    const materials = round.materials("ezra");
    const request = readFileSync(
      path.posix.join(materials, "request.md"),
      "utf8",
    );
    const corrections = ezraCorrections(brief.repair);
    return renderAssignment({
      title: `Acceptance ${stage} for issue #${round.issue}`,
      identity: {
        assignment_id: round.assignment,
        run_id: round.runId,
        stage,
        workspace: round.where.repo,
        materials,
        base_sha: value.base,
        candidate_sha: value.head ?? "not yet created",
        acceptance_revision: value.acceptance?.revision ?? "not yet created",
      },
      sections: [
        ["Original request", clipText(request, 30_000)],
        ["Coordinator brief", brief.summary],
        ["Paths", ezraPaths(brief)],
        ...(corrections.length
          ? [
              [
                "Acceptance corrections requested",
                corrections.map((item: string) => `- ${item}`).join("\n"),
              ] as [string, string],
            ]
          : []),
        [
          "Previous criteria",
          value.acceptance
            ? JSON.stringify(value.acceptance.criteria, null, 2)
            : "None yet.",
        ],
        [
          "How to work",
          [
            `Use absolute paths under ${round.where.repo} with Read, Grep and Glob; read governing documents in ${materials}.`,
            acceptanceOnly(brief)
              ? "Make the test change itself and confirm with run_check that the tests pass against the unchanged code."
              : "Write meaningful tests that fail before the change where behavior is substantive (red), using run_check to confirm.",
            brief.docs_only
              ? "This is documentation-only work: define deterministic structural checks rather than artificial failing product tests."
              : "",
            FINAL_EVIDENCE,
          ]
            .filter(Boolean)
            .join("\n"),
        ],
      ],
      contract:
        "Return task_status, criteria (stable ids such as C1, C2), the test files you wrote (test_paths), checks actually run with outcomes, gaps and questions.",
    });
  },
});
