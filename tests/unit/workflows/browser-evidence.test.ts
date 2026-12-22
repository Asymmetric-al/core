import { readFileSync } from "node:fs";

import { describe, expect, it, test } from "vitest";

import {
  changedPaths,
  selectFixtures,
} from "../../../scripts/github/browser-evidence.mjs";
import {
  assessEvidence,
  discoveryProblems,
} from "../../../scripts/github/browser-evidence-reporter.mjs";
import {
  evaluateExpression,
  parseExpression,
} from "../helpers/github-expression";
import { isString } from "../helpers/workflow-values";
import {
  loadWorkflowDocument,
  loadWorkflowJobs,
  workflowTriggerEvents,
} from "../helpers/workflow-yaml";

const fixture = "tests/fixtures/base-ui-compliance/specs";
const profile = "apps/missionary/app/profile/profile-primitives.tsx";

const labels =
  "apps/admin/features/support-hub/components/settings/labels/LabelsSettingsPanel.tsx";

describe("Base UI pilot scope", () => {
  it("includes unchanged browser cases for both screens in a combined revision", () => {
    const plan = selectFixtures([profile, labels, "docs/ci.md"]);
    expect(plan.specs).toEqual([
      "profile-save.spec.ts",
      "shadscan-readiness.spec.ts",
      "support-dialog-focus.spec.ts",
      "support-selects.spec.ts",
    ]);
    expect(plan.scope).toBe("selected");
  });

  it("includes the payload and narrow layout consumers of the label form", () => {
    expect(
      selectFixtures([
        "apps/admin/features/support-hub/components/labels/LabelForm.tsx",
      ]).specs,
    ).toEqual([
      "composition.spec.ts",
      "support-dialog-focus.spec.ts",
      "support-selects.spec.ts",
    ]);
  });

  it("takes a changed spec even without an app change", () => {
    expect(
      selectFixtures([`${fixture}/support-selects.spec.ts`]).specs,
    ).toEqual(["support-selects.spec.ts"]);
  });

  it("includes the real composer as well as the narrow popup for shared macros", () => {
    expect(
      selectFixtures([
        "apps/admin/features/support-hub/components/macros/MacroLauncher.tsx",
      ]).specs,
    ).toEqual(["support-composer.spec.ts", "support-selects.spec.ts"]);
  });

  it("avoids installation for changes known to be outside the harness", () => {
    expect(
      selectFixtures([
        "docs/ci.md",
        "supabase/migrations/one.sql",
        "apps/factory-console/app/page.tsx",
        "tests/e2e/fixtures/supabase-stub.mjs",
        "scripts/archon-factory/pack/README.md",
        ".agents/skills/council/SKILL.md",
        "apps/admin/app/api/admin/support/counts/route.ts",
        ".github/workflows/local-supabase.yml",
        "scripts/verify/local-stack.mjs",
        "tooling/eslint-config/index.mjs",
        "tests/fixtures/quality/launcher.ts",
      ]).scope,
    ).toBe("unrelated");
  });

  it.each([
    "apps/admin/app/(app)/new/page.tsx",
    "packages/ui/components/shadcn/button.tsx",
    "packages/ui/styles/globals.css",
    "tests/fixtures/base-ui-compliance/support-layout-stubs.ts",
    "tests/fixtures/base-ui-compliance/server.mjs",
    "tests/fixtures/base-ui-compliance/playwright.config.ts",
    "packages/api/src/admin/contribution-operations/action-availability.ts",
    "scripts/verify/bun-version.mjs",
    ".github/workflows/browser-evidence.yml",
    "bun.lock",
  ])("runs the full harness on %s even alongside a known screen", (file) => {
    expect(selectFixtures([profile, file]).scope).toBe("full");
  });

  it("expands deleted and renamed paths even when a surviving file has a mapping", () => {
    expect(changedPaths(`M\0${profile}\0A\0${labels}\0`)).toEqual([
      profile,
      labels,
    ]);
    expect(changedPaths(`D\0${profile}\0A\0${labels}\0`)).toBeNull();
    expect(selectFixtures(changedPaths("D\0docs/unused.md\0")).scope).toBe(
      "unrelated",
    );
    expect(changedPaths(`R100\0${profile}\0${labels}\0`)).toBeNull();
    expect(changedPaths(`M\0${profile}`)).toBeNull();
  });

  it("falls back on a missing or empty diff", () => {
    expect(selectFixtures(null).scope).toBe("full");
    expect(selectFixtures([]).scope).toBe("full");
  });
});

const projects = [
  "desktop-light",
  "mobile-light",
  "desktop-dark-reduced",
  "mobile-dark-reduced",
];

function casesFor(file: string, count: number) {
  return projects.flatMap((project) =>
    Array.from({ length: count }, (_, index) => ({
      id: `${file}-${project}-${index}`,
      file,
      project,
      title: `test ${index}`,
      status:
        project.startsWith("mobile") && file === "support-dialog-focus.spec.ts"
          ? "skipped"
          : "passed",
      retry: 0,
    })),
  );
}

describe("Base UI pilot evidence", () => {
  const profileCases = casesFor("profile-save.spec.ts", 1);
  const dialogs = casesFor("support-dialog-focus.spec.ts", 5);
  const selected = [...profileCases, ...dialogs];

  it("distinguishes intentional dialog exclusions from real profile executions", () => {
    expect(assessEvidence(selected, selected)).toMatchObject({
      selected: 24,
      executed: 14,
      passed: 14,
      skipped: 10,
      failed: 0,
      retried: 0,
      problems: [],
    });
  });

  it("detects an unrelated passing replacement for a named keyboard control", () => {
    const problems = discoveryProblems(selected);
    expect(problems).toContainEqual(
      expect.stringContaining("giving page Save"),
    );
    expect(problems).toContainEqual(
      expect.stringContaining("Save filter returns focus"),
    );
  });

  it("rejects missing, duplicated and replaced cases even at the same count", () => {
    expect(assessEvidence(selected, []).problems).not.toEqual([]);
    expect(
      assessEvidence(selected, [...dialogs, ...dialogs]).problems,
    ).not.toEqual([]);
    expect(
      assessEvidence(
        selected,
        selected.map((entry) => ({ ...entry, id: `${entry.id}-new` })),
      ).problems,
    ).not.toEqual([]);
    expect(assessEvidence([], []).problems).not.toEqual([]);
  });

  it.each(["skipped", "interrupted", "failed", "timedOut"])(
    "rejects %s profile evidence",
    (status) => {
      const altered = profileCases.map((entry) => ({ ...entry, status }));
      expect(assessEvidence(profileCases, altered).problems).not.toEqual([]);
    },
  );

  it("requires the mobile-only layout case to run in the correct browser", () => {
    const discovery = casesFor("support-selects.spec.ts", 1).map((entry) => ({
      ...entry,
      group: "Support controls at narrow widths",
    }));

    const planned = discovery.map((entry) => ({
      ...entry,
      status: entry.project === "mobile-light" ? "passed" : "skipped",
    }));

    expect(assessEvidence(discovery, planned)).toMatchObject({
      passed: 1,
      skipped: 3,
      problems: [],
    });
    expect(assessEvidence(discovery, discovery).problems).not.toEqual([]);
    expect(
      assessEvidence(casesFor("support-selects.spec.ts", 1), planned).problems,
    ).not.toEqual([]);
  });

  it("allows additional cases while flagging incomplete new matrices and duplicate identities", () => {
    const extra = casesFor("new.spec.ts", 1);

    const expanded = [
      ...casesFor("profile-save.spec.ts", 2),
      ...dialogs,
      ...extra,
    ];

    expect(discoveryProblems(expanded)).toEqual(discoveryProblems(selected));
    expect(discoveryProblems(expanded.slice(0, -1))).not.toEqual(
      discoveryProblems(selected),
    );
    expect(discoveryProblems([...expanded, ...extra])).not.toEqual(
      discoveryProblems(selected),
    );
  });

  it("requires all four projects, fresh results and the reviewed case counts", () => {
    const incomplete = dialogs.slice(1);
    expect(discoveryProblems(incomplete)).toContain(
      "support-dialog-focus.spec.ts · desktop-light expected at least 5 cases, discovered 4",
    );
    expect(
      assessEvidence(profileCases, profileCases.slice(1)).problems,
    ).not.toEqual([]);

    const retries = profileCases.flatMap((entry) => [
      { ...entry, status: "failed" },
      { ...entry, retry: 1 },
    ]);

    expect(assessEvidence(profileCases, retries).retried).toBe(4);
    expect(assessEvidence(profileCases, retries).problems).not.toEqual([]);
  });
});

const workflow = ".github/workflows/browser-evidence.yml";
const jobs = loadWorkflowJobs(workflow);

test("keeps evidence on develop proposals and queue candidates with read-only permissions", () => {
  const source = readFileSync(workflow, "utf-8");
  const doc = loadWorkflowDocument(workflow);
  expect(workflowTriggerEvents(doc).sort()).toEqual([
    "merge_group",
    "pull_request",
  ]);
  expect(doc.permissions).toEqual({ contents: "read" });
  expect(doc.on).toMatchObject({
    pull_request: { branches: ["develop"] },
    merge_group: { types: ["checks_requested"] },
  });
  expect(Object.keys(jobs)).toEqual(["base-ui-evidence"]);
  expect(source).toContain("github.event.merge_group.base_sha");
  expect(source).toContain("persist-credentials: false");
  expect(source).not.toMatch(/secrets\.|continue-on-error|permissions: write/);
  expect(source).toContain("if-no-files-found: error");
});

test.each([
  ["pull_request", "core", "", true],
  ["pull_request", "fork", "", false],
  ["merge_group", "", "refs/heads/develop", true],
  ["merge_group", "", "develop", true],
  ["merge_group", "", "refs/heads/production", false],
  ["merge_group", "", "", false],
] as const)(
  "evaluates the %s guard for %s %s",
  (event, repo, base, allowed) => {
    const guard = jobs["base-ui-evidence"]?.if;

    if (!isString(guard)) {
      throw new Error("Missing browser trial condition");
    }

    const github = {
      event_name: event,
      repository: "core",
      event: {
        pull_request: { head: { repo: { full_name: repo } } },
        merge_group: { base_ref: base },
      },
    };

    const expression = parseExpression(guard);
    expect(
      evaluateExpression(expression, {
        contexts: { github, vars: { CORE_BROWSER_PILOT: "1" } },
      }),
    ).toBe(allowed);
    expect(
      evaluateExpression(expression, {
        contexts: { github, vars: { CORE_BROWSER_PILOT: "" } },
      }),
    ).toBe(false);
    expect(
      evaluateExpression(expression, {
        contexts: { github, vars: { CORE_BROWSER_PILOT: "0" } },
      }),
    ).toBe(false);
  },
);
