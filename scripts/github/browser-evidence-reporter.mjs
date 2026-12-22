import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const projects = [
  "desktop-light",
  "mobile-light",
  "desktop-dark-reduced",
  "mobile-dark-reduced",
];

const keyboardControls = new Map([
  [
    "profile-save.spec.ts",
    [
      "giving page Save adds one native stop per enabled copy and submits once from the keyboard",
    ],
  ],
  [
    "support-dialog-focus.spec.ts",
    [
      "New label returns focus to its opener after Escape and Cancel",
      "Edit returns focus to the row's Edit button",
      "discarding unsaved changes returns focus to New label",
      "Save filter returns focus to its opener after Escape and Cancel",
      "Rename returns focus to the saved view's actions button",
    ],
  ],
]);

const casesPerProject = new Map([
  ["admin-availability", 1],
  ["admin-shadscan", 4],
  ["admin-shell-layout", 4],
  ["analytics-layout", 1],
  ["composition", 5],
  ["controls", 3],
  ["donor-task-refresh", 2],
  ["inputs", 1],
  ["kanban", 12],
  ["menu-filtering", 2],
  ["modernization-controls", 2],
  ["overlays", 10],
  ["page-header", 2],
  ["pdf-modernization", 4],
  ["profile-save", 1],
  ["shadscan-readiness", 3],
  ["support-composer", 4],
  ["support-dialog-focus", 5],
  ["support-selects", 6],
  ["support-suggestions", 3],
  ["task-delete-recovery", 2],
  ["task-toolbar", 2],
  ["toolbar", 2],
  ["ui-utilities", 5],
  ["workspace-navigation", 6],
]);

export function evidenceFile(name) {
  const directory = path.join(process.env.RUNNER_TEMP, "browser-evidence");
  mkdirSync(directory, { recursive: true });

  return path.join(directory, name);
}

export function record(name, value) {
  writeFileSync(evidenceFile(name), JSON.stringify(value, null, 2));
}

export default class BrowserEvidenceReporter {
  onBegin(_config, suite) {
    if (process.env.BROWSER_EVIDENCE_PHASE === "discover") {
      record(
        "discovery.json",
        suite.allTests().map((item) => ({
          id: item.id,
          project: item.parent.project().name,
          file: path.relative(
            "tests/fixtures/base-ui-compliance/specs",
            item.location.file,
          ),
          title: item.title,
          group: item.parent.title,
        })),
      );
    }
  }

  onTestEnd(test, result) {
    const row = { id: test.id, status: result.status, retry: result.retry };
    appendFileSync(evidenceFile("attempts.jsonl"), `${JSON.stringify(row)}\n`);
  }

  onEnd(result) {
    record(`${process.env.BROWSER_EVIDENCE_PHASE}.json`, {
      status: result.status,
      duration: result.duration,
    });
  }
}

export function discoveryProblems(discovery) {
  const problems = [];

  const files = new Set([
    ...[...casesPerProject.keys()].map((name) => `${name}.spec.ts`),
    ...discovery.map((item) => item.file),
  ]);

  for (const file of files) {
    const minimum = casesPerProject.get(file.replace(/\.spec\.ts$/u, "")) ?? 1;
    const entries = discovery.filter((item) => item.file === file);

    for (const project of projects) {
      const cases = entries.filter((item) => item.project === project);
      const found = cases.length;

      for (const title of keyboardControls.get(file) ?? []) {
        if (!cases.some((item) => item.title === title)) {
          problems.push(`${file} · ${project} missing control: ${title}`);
        }
      }

      if (found < minimum) {
        problems.push(
          `${file} · ${project} expected at least ${minimum} cases, discovered ${found}`,
        );
      } else if (found * projects.length !== entries.length) {
        problems.push(`${file} · ${project} has an uneven project matrix`);
      }
    }
  }

  if (new Set(discovery.map((item) => item.id)).size !== discovery.length) {
    problems.push("Discovered duplicate test identities");
  }

  return problems;
}

function exclusion({ file, project, title, group }) {
  if (
    file === "support-dialog-focus.spec.ts" &&
    project.startsWith("mobile-")
  ) {
    return "Dialog focus contract is desktop-only";
  }

  if (
    file === "shadscan-readiness.spec.ts" &&
    title ===
      "mobile public navigation traps focus, dismisses on Escape and restores its trigger" &&
    project.startsWith("desktop-")
  ) {
    return "Public mobile navigation is hidden on desktop";
  }

  if (file === "support-selects.spec.ts") {
    if (title === "support intake validation/reset and server GET FormData") {
      return project === "desktop-light"
        ? null
        : "Native form contract runs on desktop-light";
    }

    if (
      group === "Support controls at narrow widths" &&
      project !== "mobile-light"
    ) {
      return "320px layout contract runs on mobile-light";
    }
  }

  return null;
}

export function assessEvidence(selected, attempts) {
  const problems = [];
  const exclusions = [];
  const expected = new Set(selected.map((entry) => entry.id));
  const failed = [];
  const missing = [];
  let passed = 0;
  let skipped = 0;
  let retried = 0;

  for (const item of selected) {
    const results = attempts.filter((attempt) => attempt.id === item.id);

    if (results.length === 0) {
      missing.push(item.id);
      continue;
    }

    if (results.length > 1 || results.some((result) => result.retry !== 0)) {
      retried += 1;
    }

    const reason = exclusion(item);
    const status = results.at(-1).status;

    if (status === "skipped") {
      skipped += 1;
      exclusions.push({ id: item.id, reason: reason ?? "Unexpected skip" });
    } else if (status === "passed") {
      passed += 1;
    } else {
      failed.push(item.id);
    }

    if (reason ? status !== "skipped" : status !== "passed") {
      problems.push(
        `${item.file} · ${item.project} · ${item.title}: ${status}, expected ${reason ?? "pass"}`,
      );
    }
  }

  if (
    expected.size !== selected.length ||
    passed === 0 ||
    missing.length > 0 ||
    retried > 0 ||
    attempts.some((attempt) => !expected.has(attempt.id))
  ) {
    problems.push("Missing, duplicate, retried, empty or unselected evidence");
  }

  return {
    selected: selected.length,
    executed: selected.length - skipped - missing.length,
    passed,
    skipped,
    retried,
    failed: failed.length,
    missing: missing.length,
    missingIds: missing,
    failedIds: failed,
    exclusions,
    problems,
  };
}
