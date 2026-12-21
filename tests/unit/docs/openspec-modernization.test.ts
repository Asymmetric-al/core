import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

function section(text: string, start: string, end: string) {
  const after = text.split(start)[1];
  assert.isDefined(after);
  assert.include(after, end);
  const part = after.split(end)[0];
  assert.isDefined(part);

  return part;
}

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const PINNED_OPENSPEC_VERSION = "2.3.0";
const PINNED_OPENSPEC_COMMIT = "1cd87c4e811dbfe6f3bd380fe111aafa2fee017e";
const PINNED_OPENSPEC_TAG = "@fission-ai/openspec@2.3.0";

const SELECTED_OPENSPEC_SKILLS = [
  "openspec",
  "openspec-explore",
  "openspec-propose",
  "openspec-update-change",
  "openspec-apply-change",
  "openspec-verify-change",
  "openspec-sync-specs",
  "openspec-archive-change",
] as const;

const OPENSPEC_ROUTER_REFERENCES = [
  "references/answers.md",
  "references/where-things-stand.md",
] as const;

const FORBIDDEN_OPENSPEC_SKILLS = [
  "openspec-new-change",
  "openspec-continue-change",
  "openspec-ff-change",
  "openspec-bulk-archive-change",
  "openspec-onboard",
] as const;

const GENERATED_SKILL_ROOTS = [
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
] as const;

const LIVE_INSTRUCTION_GLOBS = [
  "AGENTS.md",
  "CLAUDE.md",
  "apps/admin/AGENTS.md",
  "apps/donor/AGENTS.md",
  "apps/missionary/AGENTS.md",
  "packages/api/AGENTS.md",
  "packages/auth/AGENTS.md",
  "packages/database/AGENTS.md",
  "packages/ui/AGENTS.md",
  "packages/eve-runtime/AGENTS.md",
  "scripts/AGENTS.md",
  "supabase/AGENTS.md",
  "docs/ai/rules/openspec.md",
  "docs/ai/rules/general.md",
  "docs/ai/rules/backend.md",
  "docs/ai/rules/testing.md",
  "docs/ai/rules/agent-skill-routing.md",
  "docs/AI_AGENT_PLAYBOOK.md",
  "docs/ci.md",
  "openspec/project.md",
  "openspec/config.yaml",
  ".cursor/commands/1-start-project.md",
  ".cursor/commands/2-implement-project.md",
  ".cursor/commands/3-commit-project.md",
  ".cursor/commands/4-close-project.md",
  ".cursor/agents/openspec-guardian.md",
] as const;

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf-8");
}

function walkMarkdownFiles(relativeDir: string): string[] {
  const absoluteDir = path.join(REPO_ROOT, relativeDir);

  if (!existsSync(absoluteDir)) {
    return [];
  }

  const files: string[] = [];

  const visit = (current: string, relative: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const nextAbsolute = path.join(current, entry.name);
      const nextRelative = relative ? `${relative}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        visit(nextAbsolute, nextRelative);
        continue;
      }

      if (entry.name.endsWith(".md") || entry.name.endsWith(".yaml")) {
        files.push(`${relativeDir}/${nextRelative}`);
      }
    }
  };

  visit(absoluteDir, "");

  return files.sort();
}

describe("OpenSpec pin and local CLI", () => {
  it("pins @fission-ai/openspec exactly at the reviewed stable version", () => {
    const packageJson = z
      .object({
        scripts: z.record(z.string(), z.string()),
        devDependencies: z.record(z.string(), z.string()),
      })
      .parse(JSON.parse(readRepoFile("package.json")));

    expect(packageJson.devDependencies["@fission-ai/openspec"]).toBe(
      PINNED_OPENSPEC_VERSION,
    );
    expect(packageJson.scripts.openspec).toBe(
      "bunx --no-install --package @fission-ai/openspec openspec",
    );
    expect(packageJson.scripts["openspec:version"]).toBe(
      "bun run openspec -- --version",
    );
    expect(packageJson.scripts["openspec:validate"]).toBe(
      "bun run openspec -- validate --all --strict",
    );
    expect(packageJson.scripts["openspec:audit-archive"]).toBe(
      "bun run openspec -- validate --archived",
    );
  });

  it("records the exact official tag and commit in the refresh group", () => {
    const refreshScript = readRepoFile("scripts/refresh-upstream-skills.mjs");
    expect(refreshScript).toContain('source: "Fission-AI/OpenSpec"');
    expect(refreshScript).toContain(`ref: "${PINNED_OPENSPEC_TAG}"`);
    expect(refreshScript).toContain(
      `reviewedCommit: "${PINNED_OPENSPEC_COMMIT}"`,
    );

    const selected = /const openspecSkillNames = \[([\s\S]*?)\];/.exec(
      refreshScript,
    );

    expect(selected).not.toBeNull();
    assert.isDefined(selected?.[1]);
    expect(
      [...selected[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    ).toEqual(SELECTED_OPENSPEC_SKILLS);
  });
});

describe("OpenSpec current-instruction hygiene", () => {
  it("does not use @fission-ai/openspec@latest in live instructions or active workflow commands", () => {
    const livePaths = [
      ...LIVE_INSTRUCTION_GLOBS,
      ...walkMarkdownFiles("docs/ai/skills").filter(
        (entry) =>
          entry.startsWith("docs/ai/skills/openspec/") ||
          entry.includes("openspec-"),
      ),
      ...walkMarkdownFiles("openspec/changes").filter(
        (entry) => !entry.includes("/archive/"),
      ),
    ];

    const offenders: string[] = [];

    for (const relativePath of livePaths) {
      if (!existsSync(path.join(REPO_ROOT, relativePath))) {
        continue;
      }

      const source = readRepoFile(relativePath);

      if (source.includes("@fission-ai/openspec@latest")) {
        offenders.push(relativePath);
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe("OpenSpec skill provenance", () => {
  it("keeps the router and seven selected skills canonical, pinned, overlayed, and mirrored", () => {
    for (const skillName of SELECTED_OPENSPEC_SKILLS) {
      const canonicalRoot = `docs/ai/skills/${skillName}`;
      const skill = readRepoFile(`${canonicalRoot}/SKILL.md`);

      const provenance = readRepoFile(
        `${canonicalRoot}/references/upstream.md`,
      );

      expect(skill).toContain("## This repository (Asymmetric-al/core)");
      const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "").trimStart();
      expect(body.startsWith("<!-- CORE-OVERLAY-START -->")).toBe(true);
      expect(skill).toContain("### Triggers");
      expect(skill).toContain("### Workflow");
      expect(skill).toContain("### Checklist");
      expect(skill).toContain("before running `bun run skills:sync`");
      expect(skill).toContain("bun run openspec --");
      expect(skill).not.toContain("openspec Stores");
      expect(provenance).toContain(`**Ref:** \`${PINNED_OPENSPEC_TAG}\``);
      expect(provenance).toContain(
        `**Commit reviewed:** \`${PINNED_OPENSPEC_COMMIT}\``,
      );

      for (const generatedRoot of GENERATED_SKILL_ROOTS) {
        expect(readRepoFile(`${generatedRoot}/${skillName}/SKILL.md`)).toBe(
          skill,
        );
        expect(
          readRepoFile(`${generatedRoot}/${skillName}/references/upstream.md`),
        ).toBe(provenance);
      }
    }

    const routerSkill = readRepoFile("docs/ai/skills/openspec/SKILL.md");
    expect(routerSkill).toContain("resume or update it rather than recreating");
    expect(routerSkill).not.toContain(
      "install it with `openspec config profile`",
    );
    expect(routerSkill).not.toContain(
      "offer to set it up with `openspec init`",
    );

    for (const referencePath of OPENSPEC_ROUTER_REFERENCES) {
      const canonical = readRepoFile(
        `docs/ai/skills/openspec/${referencePath}`,
      );

      expect(canonical, referencePath).toContain("bun run openspec --");
      expect(canonical, referencePath).not.toContain("--store");
      expect(canonical, referencePath).not.toContain("openspec store list");
      expect(canonical, referencePath).not.toContain(
        "install the skill instead with `openspec config profile`",
      );

      for (const generatedRoot of GENERATED_SKILL_ROOTS) {
        expect(
          readRepoFile(`${generatedRoot}/openspec/${referencePath}`),
          `${generatedRoot}/openspec/${referencePath}`,
        ).toBe(canonical);
      }
    }

    expect(
      readRepoFile("docs/ai/skills/openspec/references/where-things-stand.md"),
    ).toContain("Do not start it until they say so.");

    for (const root of ["docs/ai/skills", ...GENERATED_SKILL_ROOTS]) {
      expect(
        existsSync(
          path.join(REPO_ROOT, root, "openspec/references/without-skills.md"),
        ),
      ).toBe(false);
    }

    expect(routerSkill).not.toContain("without-skills.md");
    expect(
      readRepoFile("docs/ai/skills/openspec/references/answers.md"),
    ).toContain("bun run openspec -- lifecycle actions");
  });

  it("advertises only the seven curated workflow destinations", () => {
    const router = readRepoFile("docs/ai/skills/openspec/SKILL.md");
    expect(router).not.toContain("verify (optional)");
    expect(router).toContain("independent whole-change verification");

    const operative = section(
      router,
      "**Pick the skill**",
      "**Several steps at once**",
    );

    const routes = [
      ...operative.matchAll(/^\|[^\n]*?`(openspec-[a-z-]+)`\s*\|$/gm),
    ].map((row) => {
      assert.isDefined(row[1]);

      return row[1];
    });

    const compare = (a: string, b: string) => {
      if (a === b) {
        return 0;
      }

      return a < b ? -1 : 1;
    };

    expect(routes.sort(compare)).toEqual(
      SELECTED_OPENSPEC_SKILLS.filter((name) => name !== "openspec").sort(
        compare,
      ),
    );
    expect(operative).toContain("one artifact at a time");
    expect(operative).toContain("archive one named, accepted change at a time");
    expect(operative).toContain(
      "only if a skill listed in the table is missing",
    );
  });

  it("requires a valid current Apply read before handling an already-complete or newly-completed change", () => {
    const apply = readRepoFile("docs/ai/skills/openspec-apply-change/SKILL.md");

    const states = section(apply, "**Handle states:**", "Treat `context`");

    expect(states.indexOf("`lifecycleError`")).toBeGreaterThanOrEqual(0);
    expect(states.indexOf("`lifecycleError`")).toBeLessThan(
      states.indexOf('`state: "all_done"`'),
    );
    expect(states).toContain("stop before any lifecycle action");
    expect(apply).not.toContain(
      "Ignore `lifecycle` and `lifecycleError` on these reruns",
    );

    const final = section(
      apply,
      "**On completion or pause, show status**",
      "**Output During Implementation**",
    );

    expect(final).toContain("fresh Apply instructions for the same change");
    expect(
      final.indexOf("stop without handling completed actions"),
    ).toBeGreaterThanOrEqual(0);
    expect(
      final.indexOf("stop without handling completed actions"),
    ).toBeLessThan(final.indexOf("handle `lifecycle.completed`"));
  });

  it("preserves lifecycle boundaries and Core's merge and task-scope rules", () => {
    const apply = readRepoFile("docs/ai/skills/openspec-apply-change/SKILL.md");

    const verify = readRepoFile(
      "docs/ai/skills/openspec-verify-change/SKILL.md",
    );

    const archive = readRepoFile(
      "docs/ai/skills/openspec-archive-change/SKILL.md",
    );

    expect(apply).toContain("assigned task IDs");
    expect(apply).toContain("independent review with its task IDs");
    expect(apply).toContain(
      "test or runtime evidence, and remaining unchecked IDs",
    );
    expect(apply).toContain("Do not handle `lifecycle.completed`");
    expect(verify).toContain("Verify does not run Apply lifecycle actions");
    expect(archive).toContain("bun run openspec -- instructions archive");
    expect(archive).not.toContain("a failed lookup must never block archiving");
    expect(archive).not.toContain("Proceed if user confirms");
    expect(archive).not.toContain("Archive without syncing");
    expect(archive).not.toContain("Archived with 2 incomplete tasks");
    expect(archive).not.toContain("merge inline yourself");
  });

  it("scores the assigned Verify scope and leaves merge acceptance to Archive", () => {
    const skill = readRepoFile(
      "docs/ai/skills/openspec-verify-change/SKILL.md",
    );

    expect(skill).toContain(
      "only the named task IDs and their necessary dependencies",
    );
    expect(skill).toContain(
      "unrelated unchecked tasks as remaining parent work",
    );
    expect(skill).toContain("For a whole-change review, every remaining task");
    expect(skill).not.toContain("If `progress.remaining` is greater than 0:");
    expect(skill).toContain(
      "Retain only the requirements and scenarios mapped to the verification scope",
    );
    expect(skill).toContain("For each in-scope scenario");
    expect(skill).toContain("Missing or ambiguous scope mappings");
    expect(skill).toContain(
      "Technical verification passed for the assigned slice",
    );
    expect(skill).toContain(
      "Technical verification passed for the whole change",
    );
    expect(skill).toContain(
      "Archive evaluates merge and acceptance separately",
    );
    expect(skill).not.toContain("Ready for archive");
  });

  it("requires whole-change evidence before a standalone Sync can publish any selected path", () => {
    const skill = readRepoFile(
      "docs/ai/skills/openspec-sync-specs/SKILL.md",
    ).replaceAll(/\s+/g, " ");

    expect(skill).toContain(
      "whole-change acceptance even when the user selects only some capability paths",
    );
    expect(skill).toContain(
      "accepted target branch contains the full implementation",
    );
    expect(skill).toContain("task counts and required artifact status");
    expect(skill).toContain(
      "strict validation, independent whole-change Verify evidence",
    );
    expect(skill).toContain(
      "If any lookup fails or evidence is missing, stop before writing",
    );
    expect(skill).toContain(
      "reuse its successful whole-change acceptance assessment",
    );
  });

  it.each(["openspec-archive-change", "openspec-sync-specs"])(
    "%s checks tracking state before treating task totals as acceptance evidence",
    (name) => {
      const skill = readRepoFile(`docs/ai/skills/${name}/SKILL.md`);
      expect(skill).toContain(
        'bun run openspec -- instructions apply --change "<name>" --json',
      );
      expect(skill).toContain(
        'require `state: "all_done"`, a nonempty task list',
      );
      expect(skill).toContain("no unavailable tracking files");
      expect(skill).toContain("Ignore Apply lifecycle fields");
      expect(skill).not.toContain("Proceed without a task-related warning");
    },
  );

  it("records the pinned source review for the eight OpenSpec skills in the source audit", () => {
    const audit = z
      .object({
        skills: z.array(
          z.object({
            name: z.string(),
            examinedRef: z.string().nullish(),
            lockHash: z.string().nullish(),
            adaptations: z.array(z.string()),
            reviewEvidence: z.array(
              z.object({ examinedRef: z.string().nullish() }),
            ),
          }),
        ),
      })
      .parse(JSON.parse(readRepoFile("docs/ai/skill-source-audit.json")));

    const lock = z
      .object({
        skills: z.record(z.string(), z.object({ computedHash: z.string() })),
      })
      .parse(JSON.parse(readRepoFile("skills-lock.json")));

    for (const skillName of SELECTED_OPENSPEC_SKILLS) {
      const record = audit.skills.find((skill) => skill.name === skillName);
      expect(record, skillName).toBeDefined();
      expect(record?.examinedRef, skillName).toBe(PINNED_OPENSPEC_COMMIT);
      expect(
        record?.reviewEvidence.map((evidence) => evidence.examinedRef),
        skillName,
      ).toEqual([PINNED_OPENSPEC_COMMIT]);
      expect(record?.adaptations.join("\n"), skillName).toContain(
        `OpenSpec ${PINNED_OPENSPEC_TAG} source`,
      );
      expect(record?.lockHash, skillName).toBe(
        lock.skills[skillName]?.computedHash,
      );
    }
  });

  it("does not import the rejected OpenSpec workflows", () => {
    for (const skillName of FORBIDDEN_OPENSPEC_SKILLS) {
      expect(
        existsSync(path.join(REPO_ROOT, `docs/ai/skills/${skillName}`)),
      ).toBe(false);

      for (const generatedRoot of GENERATED_SKILL_ROOTS) {
        expect(existsSync(path.join(REPO_ROOT, generatedRoot, skillName))).toBe(
          false,
        );
      }
    }
  });
});

describe("OpenSpec injected context", () => {
  it("keeps spec-driven schema and retired Twenty CRM authority in config.yaml", () => {
    const config = readRepoFile("openspec/config.yaml");
    expect(config).toMatch(/^schema:\s*spec-driven/m);
    expect(config).toContain("Asym Postgres owns application and CRM truth");
    expect(config).toContain("Twenty CRM is retired");
    expect(config).toContain("githubCopilot:");
    expect(config).toContain("cloudAgent: false");
    expect(config).toContain("operations:");
    expect(config).toContain("apply:");
    expect(config).toContain("archive:");
    expect(config).not.toContain("Twenty (CRM");
    expect(config).toMatch(/^skillsScope:\s*project$/m);
    expect(config).not.toContain("store:");
    expect(config).not.toContain("stores:");
  });

  it("keeps project.md as a concise index without @latest or Twenty backing", () => {
    const project = readRepoFile("openspec/project.md");
    expect(project).toContain("openspec/config.yaml");
    expect(project).toContain("bun run openspec");
    expect(project).not.toContain("@fission-ai/openspec@latest");
    expect(project.toLowerCase()).not.toContain("twenty is the crm");
    expect(project.toLowerCase()).not.toContain("twenty (crm backing");
  });
});
