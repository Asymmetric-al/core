import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import {
  assessEvidence,
  discoveryProblems,
  evidenceFile,
  record,
} from "./browser-evidence-reporter.mjs";

const support = "apps/admin/features/support-hub/components";
const dialogs = ["support-dialog-focus.spec.ts", "support-selects.spec.ts"];

const screens = new Map([
  [
    "apps/missionary/app/profile/profile-primitives.tsx",
    ["profile-save.spec.ts", "shadscan-readiness.spec.ts"],
  ],
  [
    "apps/missionary/app/analytics/page-client.tsx",
    ["analytics-layout.spec.ts"],
  ],
  [
    "apps/missionary/app/donors/donor-tasks.tsx",
    [
      "donor-task-refresh.spec.ts",
      "task-toolbar.spec.ts",
      "task-delete-recovery.spec.ts",
    ],
  ],
  [
    "apps/missionary/app/tasks/page-client.tsx",
    ["task-toolbar.spec.ts", "task-delete-recovery.spec.ts"],
  ],
  [
    "apps/admin/app/(app)/settings/page-client.tsx",
    ["admin-availability.spec.ts"],
  ],
  [
    "apps/admin/app/(app)/settings/eve/page-client.tsx",
    ["admin-shell-layout.spec.ts"],
  ],
  [
    "apps/admin/app/(app)/support/tickets/new/new-ticket-form.tsx",
    ["support-selects.spec.ts"],
  ],
  [`${support}/settings/labels/LabelsSettingsPanel.tsx`, dialogs],
  [`${support}/labels/LabelForm.tsx`, [...dialogs, "composition.spec.ts"]],
  [`${support}/views/SaveViewDialog.tsx`, dialogs],
  [`${support}/views/SavedViewsBar.tsx`, dialogs],
  [
    `${support}/detail/ConversationAssigneeMenu.tsx`,
    ["support-selects.spec.ts"],
  ],
  [
    `${support}/macros/MacroLauncher.tsx`,
    ["support-selects.spec.ts", "support-composer.spec.ts"],
  ],
  [`${support}/reports/ReportFilters.tsx`, ["support-selects.spec.ts"]],
]);

const directSpec =
  /^tests\/fixtures\/base-ui-compliance\/specs\/([a-z0-9-]+\.spec\.ts)$/u;

const unrelated = [
  /^(?:(?:docs|openspec)\/.+\.(?:md|ya?ml)|(?:README|AGENTS|CLAUDE)\.md|supabase\/.+\.sql)$/u,
  /^(?:\.agents|\.claude|\.cursor)\/skills\/.+\.md$/u,
  /^(?:apps\/factory-console|tests\/(?:unit|e2e|integration|setup|fixtures\/quality))\/.+\.[cm]?[jt]sx?$/u,
  /^apps\/(?:admin|donor|missionary)\/app\/api\/.+\/route\.ts$/u,
  /^scripts\/(?:agent-hooks|api-contract|archon-factory|verify)\/.+\.(?:[cm]?[jt]s|md)$/u,
  /^tooling\/eslint-config\//u,
  /^\.github\/workflows\/.+\.ya?ml$/u,
];

function outsideHarness(file) {
  return (
    file !== ".github/workflows/browser-evidence.yml" &&
    file !== "scripts/verify/bun-version.mjs" &&
    unrelated.some((pattern) => pattern.test(file))
  );
}

export function selectFixtures(files) {
  if (!files?.length) {
    return {
      scope: "full",
      reason: "Diff missing, empty, deleted or renamed",
      specs: [],
    };
  }

  const selected = new Set();

  for (const file of files) {
    if (outsideHarness(file)) {
      continue;
    }

    const spec = directSpec.exec(file)?.[1];
    const matches = spec ? [spec] : screens.get(file);

    if (!matches) {
      return { scope: "full", reason: "Shared or unmapped input", specs: [] };
    }

    for (const name of matches) {
      selected.add(name);
    }
  }

  return selected.size > 0
    ? {
        scope: "selected",
        reason: "Mapped screen or spec",
        specs: [...selected].sort(),
      }
    : {
        scope: "unrelated",
        reason: "Only files outside the product fixture harness",
        specs: [],
      };
}

export function changedPaths(output) {
  const fields = output.split("\0");
  const files = [];

  if (fields.pop() !== "" || fields.length % 2 !== 0) {
    return null;
  }

  for (let offset = 0; offset < fields.length; offset += 2) {
    const status = fields[offset];
    const file = fields[offset + 1];

    if (
      !file ||
      !(
        status === "A" ||
        status === "M" ||
        (status === "D" && outsideHarness(file))
      )
    ) {
      return null;
    }

    files.push(file);
  }

  return files;
}

function changedFiles(base, head) {
  const sha = /^[a-f0-9]{40}$/u;

  if (!sha.test(base) || !sha.test(head)) {
    return null;
  }

  try {
    return changedPaths(
      execFileSync(
        "git",
        ["diff", "--name-status", "-z", "--no-renames", base, head, "--"],
        { encoding: "utf-8" },
      ),
    );
  } catch {
    return null;
  }
}

function plan() {
  const { EVIDENCE_BASE: base, GITHUB_SHA: head } = process.env;
  const selection = selectFixtures(changedFiles(base, head));
  record("plan.json", { ...selection, base, head });
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `run=${selection.scope !== "unrelated"}\n`,
  );
}

function read(name, fallback = null) {
  const file = evidenceFile(name);

  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : fallback;
}

function run() {
  const selection = read("plan.json");
  const reporter = "./scripts/github/browser-evidence-reporter.mjs";
  const config = "tests/fixtures/base-ui-compliance/playwright.config.ts";
  execFileSync(
    process.execPath,
    [
      "node_modules/@playwright/test/cli.js",
      "test",
      "--config",
      config,
      "--list",
      `--reporter=${reporter}`,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, BROWSER_EVIDENCE_PHASE: "discover" },
    },
  );

  const filters = selection.specs.map(
    (file) => `/${file.replaceAll(".", "\\.")}$`,
  );

  execFileSync(
    "bun",
    [
      "run",
      "test:e2e:base-ui",
      "--",
      `--reporter=list,${reporter}`,
      ...filters,
    ],
    {
      stdio: "inherit",
      env: { ...process.env, BROWSER_EVIDENCE_PHASE: "run" },
    },
  );
}

function report() {
  const selection = read("plan.json");

  if (selection?.scope === "unrelated") {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `Base UI advisory · Not run. ${selection.reason}.\n`,
    );

    return;
  }

  const discovered = read("discovery.json", []);
  const specs = selection?.specs ?? [];

  const selected = discovered.filter(
    (item) => !specs.length || specs.includes(item.file),
  );

  const file = evidenceFile("attempts.jsonl");

  const attempts = existsSync(file)
    ? readFileSync(file, "utf-8")
        .split("\n")
        .filter(Boolean)
        .map((row) => JSON.parse(row))
    : [];

  const result = assessEvidence(selected, attempts);
  result.problems.push(...discoveryProblems(discovered));

  if (specs.some((spec) => !selected.some((item) => item.file === spec))) {
    result.problems.push("A selected spec was absent from discovery");
  }

  const status = process.env.JOB_STATUS;

  if (
    !selection ||
    status !== "success" ||
    read("discover.json")?.status !== "passed" ||
    read("run.json")?.status !== "passed"
  ) {
    result.problems.push(
      "Missing or unsuccessful planning, discovery or execution",
    );
  }

  const discoveredCount = discovered.length;
  record("summary.json", {
    selection,
    status,
    discovered: discoveredCount,
    ...result,
  });
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      `### Base UI advisory · ${selection?.scope ?? "no plan"} · ${result.problems.length ? "incomplete or failed" : "verified"}`,
      selection?.reason,
      "",
      `Discovered ${discoveredCount}, selected ${result.selected}, executed ${result.executed}, passed ${result.passed}, skipped ${result.skipped}, failed ${result.failed}, retried ${result.retried}, missing ${result.missing}.`,
      ...new Set(result.exclusions.map(({ reason }) => `- ${reason}`)),
      "See the evidence artifact for case identities and discrepancies. Manual screen proof still applies.",
      "",
    ].join("\n"),
  );

  if (result.problems.length) {
    process.exitCode = 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  const command = process.argv[2];

  const action = new Map([
    ["plan", plan],
    ["run", run],
    ["report", report],
  ]).get(command);

  if (!action) {
    throw new Error("Expected plan, run or report");
  }

  action();
}
