import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const packageRoot = fileURLToPath(new URL("..", import.meta.url));
export const repoRoot = path.resolve(packageRoot, "../../..");
export const changeRoot = path.join(
  repoRoot,
  "openspec/changes/add-web-studio-hybrid-contracts",
);
export const readContract = (name) =>
  JSON.parse(
    fs.readFileSync(path.join(packageRoot, "contracts", name), "utf8"),
  );

const retiredCheckpoints = new Set(["WEB-SOURCE", "WEB-HYBRID"]);

const narrowedPackages = new Map([
  [
    "HA-3.3",
    "The separate isolated origin is dropped; click-to-edit in the visual editor stays.",
  ],
  [
    "HA-6.3",
    "The custom redesign and developer handoff are dropped; the staff proof stays.",
  ],
]);

const narrowedRequirements = new Map([
  [
    "HW-001",
    "code-first and mixed authoring are no longer ordered; visual authoring stays.",
  ],
  [
    "HW-014",
    "a separate isolated origin is no longer ordered; the minimal, validated bridge stays.",
  ],
  [
    "HW-047",
    "custom source changes and the developer handoff are no longer ordered; the staff proof stays.",
  ],
]);

const currentCheckpoints = (task) =>
  Object.keys(task.checkpointDependencies).filter(
    (checkpoint) => !retiredCheckpoints.has(checkpoint),
  );

const isDropped = (task) => currentCheckpoints(task).length === 0;

export function renderSpec(requirements, tasks) {
  const dropped = tasks.filter(isDropped).flatMap((task) => task.requirements);
  let result = `## Purpose\n\nProvide visual website authoring through one canonical CMS and its existing publication, identity and safety owners. ADR-0243 dropped ministry-authored source on 2026-11-30, so ${dropped.toSorted().join(", ")} order no work; they stay below only to keep their IDs. It also narrows ${[...narrowedRequirements.keys()].join(", ")}, as each of them says.\n\n`;
  result +=
    "Generated from docs/prds/web-studio-hybrid/contracts/requirements.json; do not edit independently. Keep IDs and all paired scenarios.\n\n## ADDED Requirements\n\n";
  for (const requirement of requirements) {
    result += `### Requirement: ${requirement.id} ${requirement.title}\n\n${requirement.requirement}\n\n`;
    const narrowed = narrowedRequirements.get(requirement.id);
    if (dropped.includes(requirement.id))
      result +=
        "Dropped by ADR-0243 (2026-11-30): this requirement orders no work.\n\n";
    else if (narrowed)
      result += `Narrowed by ADR-0243 (2026-11-30): ${narrowed}\n\n`;
    for (const scenario of requirement.scenarios) {
      result += `#### Scenario: ${scenario.id} — ${scenario.name}\n\n`;
      for (const field of ["given", "when", "then"])
        result += `- **${field.toUpperCase()}** ${scenario[field]}\n`;
      result += "\n";
    }
  }
  return result;
}

export function renderTasks(tasks) {
  const lines = [
    "# Phase 42 implementation work packages",
    "",
    "<!-- Generated from docs/prds/web-studio-hybrid/contracts/tasks.json. -->",
    "",
    "The 27 HA package identities are preserved. [ADR-0243](../../../docs/adr/0243-declarative-web-studio-and-unified-tenant-brand-theming.md) dropped the WEB-SOURCE and WEB-HYBRID checkpoints on 2026-11-30: a package marked dropped keeps its ID and orders no work. Unified Tenant Brand Theming is tracked in [#2912](https://github.com/Asymmetric-al/core/issues/2912). Each remaining package closes only after its current checkpoint scope passes. The operative blocking graph is `checkpointDependencies`; historical `sourceDependencies` never drive execution. See the [full implementation plan](../../../docs/prds/web-studio-hybrid/implementation-plan.md) and [owner contracts](../../../docs/prds/web-studio-hybrid/owner-contracts.md).",
    "",
    "Use TDD at actual owner seams, focused tests, strict OpenSpec and delta checks, applicable Core gates, real transaction/RLS/concurrency and browser evidence, migration, operational fault/capacity, accessible staff handoff and rollback proof. No product implementation task is completed by this planning update.",
    "",
  ];
  let group;
  for (const task of tasks) {
    const nextGroup = task.id.split(".")[0];
    if (nextGroup !== group) {
      group = nextGroup;
      lines.push(`## ${group}. Work-package group ${group}`, "");
    }
    if (isDropped(task)) {
      lines.push(
        `- ${task.id} ${task.title} (${task.packageId}). Dropped by ADR-0243 (2026-11-30).`,
        "",
      );
      continue;
    }
    const narrowed = narrowedPackages.get(task.packageId);
    lines.push(
      `- [ ] ${task.id} ${task.title} (${task.packageId}). ${narrowed ? `Narrowed by ADR-0243 (2026-11-30): ${narrowed} The original text, valid except for that part: ` : ""}${task.deliverable} Exit proof: ${task.proof} Requirements: ${task.requirements.join(", ")}. Required checkpoint scopes: ${currentCheckpoints(task).join(", ")}.`,
      "",
    );
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderScenarios(requirements) {
  const lines = [
    '<a id="web-test-matrix"></a>',
    "# Acceptance scenarios",
    "",
    "Generated from [requirements.json](contracts/requirements.json). Implementation evidence remains open. Each requirement retains its A and B scenarios; checkpoint closure additionally obeys [the implementation plan](implementation-plan.md).",
    "",
  ];
  for (const requirement of requirements) {
    lines.push(`## ${requirement.id} — ${requirement.title}`, "");
    for (const scenario of requirement.scenarios)
      lines.push(
        `### ${scenario.id} — ${scenario.name}`,
        "",
        `- **Given:** ${scenario.given}`,
        `- **When:** ${scenario.when}`,
        `- **Then:** ${scenario.then}`,
        "",
      );
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderPlan(tasks) {
  const lines = [
    '<a id="web-tasks"></a>',
    "# Implementation plan and checkpoint graph",
    "",
    "Generated from [tasks.json](contracts/tasks.json), with [checkpoints.json](contracts/checkpoints.json). The 27 original HA package IDs, deliverables, proofs and requirement assignments remain intact. `sourceDependencies` records the old research graph only; it MUST NOT drive implementation blocking. `checkpointDependencies` is the operative graph. A node such as `HA-5.3@WEB-VISUAL` is a checkpoint scope of the same package, not a renamed package or extra phase.",
    "",
    "WEB-VISUAL closes the complete standard-renderer product with Git credentials/build services absent. [ADR-0243](../../adr/0243-declarative-web-studio-and-unified-tenant-brand-theming.md) retired WEB-SOURCE and WEB-HYBRID on 2026-11-30; their scopes are marked retired below and order no work. The phase requires WEB-VISUAL and Unified Tenant Brand Theming ([#2912](https://github.com/Asymmetric-al/core/issues/2912)); a limited outline pilot is not WEB-VISUAL.",
    "",
    "All implementation remains unchecked. Use TDD at the actual owner seam, restricted-role database and transaction/race proof, pinned browser/adapter/SSR tests, media custody tests, representative staff evidence and production-shaped load/fault evidence. Scope-specific owner dependencies are in [owner-contracts.md](owner-contracts.md); all [integration cases](integration-scenarios.md) assigned to a WEB-VISUAL scope remain cumulative, and those assigned only to a retired scope order no work. The staff proof in HA-INT-14 stays, under HA-6.3@WEB-VISUAL.",
    "",
  ];
  for (const task of tasks) {
    lines.push(
      `## ${task.packageId} — ${task.title}`,
      "",
      `**Owner:** ${task.owner}`,
      "",
      `**Deliverable:** ${task.deliverable}`,
      "",
      `**Exit proof:** ${task.proof}`,
      "",
      `**Requirements:** ${task.requirements.join(", ")}`,
      "",
    );
    const narrowed = narrowedPackages.get(task.packageId);
    if (narrowed)
      lines.push(`**Narrowed by ADR-0243 (2026-11-30):** ${narrowed}`, "");
    if (isDropped(task)) {
      lines.push("**Dropped by ADR-0243 (2026-11-30).**", "");
      continue;
    }
    for (const [checkpoint, dependencies] of Object.entries(
      task.checkpointDependencies,
    )) {
      if (retiredCheckpoints.has(checkpoint)) {
        lines.push(
          `- ${task.packageId}@${checkpoint}: retired by ADR-0243 (2026-11-30).`,
        );
        continue;
      }
      lines.push(
        `- [ ] ${task.packageId}@${checkpoint}: ${task.checkpointScope[checkpoint]} Dependencies: ${dependencies.length ? dependencies.map((d) => "`" + d + "`").join(", ") : "none"}.`,
      );
    }
    lines.push("", task.closure, "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function projections() {
  const requirements = readContract("requirements.json");
  const tasks = readContract("tasks.json");
  const spec = renderSpec(requirements, tasks);
  const automations = readContract("automations.json");
  const evidence = JSON.parse(
    fs.readFileSync(
      path.join(
        repoRoot,
        "docs/prds/program-roadmap/source-2026-09-22/assets/web/research/sources.json",
      ),
      "utf8",
    ),
  );
  const traceability = {
    change_id: "add-web-studio-hybrid-contracts",
    phase: 42,
    requirements,
    tasks,
    automation_workflow_links: Object.fromEntries(
      automations.map((a) => [a.id, a.workflows]),
    ),
    evidence_ids: evidence.map((s) => s.id),
  };
  return new Map([
    [path.join(changeRoot, "specs/web-studio-hybrid-authoring/spec.md"), spec],
    [path.join(changeRoot, "tasks.md"), renderTasks(tasks)],
    [path.join(packageRoot, "implementation-plan.md"), renderPlan(tasks)],
    [
      path.join(packageRoot, "contracts/traceability.json"),
      JSON.stringify(traceability, null, 2) + "\n",
    ],
    [
      path.join(packageRoot, "acceptance-scenarios.md"),
      renderScenarios(requirements),
    ],
    [
      path.join(packageRoot, "requirements.md"),
      '<a id="web-requirements"></a>\n\n# Phase 42 requirements\n\nCanonical authoring source: [requirements.json](contracts/requirements.json). The [OpenSpec projection](../../../openspec/changes/add-web-studio-hybrid-contracts/specs/web-studio-hybrid-authoring/spec.md) carries every full requirement and all 96 Given/When/Then scenarios. No source scenario is discharged by structural validation.\n\n' +
        spec,
    ],
  ]);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  if (process.argv.length !== 3 || process.argv[2] !== "--write")
    throw new Error(
      "Explicit --write required to regenerate declared planning projections.",
    );
  for (const [file, content] of projections()) fs.writeFileSync(file, content);
  console.log(
    "Regenerated six Web planning projections; no product/runtime evidence is claimed.",
  );
}
