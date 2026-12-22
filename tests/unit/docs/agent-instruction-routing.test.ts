import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MAX_ROOT_AGENTS_BYTES = 16_384;
const MAX_ROOT_AGENTS_LINES = 200;
const MAX_ROOT_AGENTS_LINE_LENGTH = 500;

const NESTED_AGENTS_PATHS = [
  "apps/admin/AGENTS.md",
  "apps/donor/AGENTS.md",
  "apps/missionary/AGENTS.md",
  "apps/factory-console/AGENTS.md",
  "packages/api/AGENTS.md",
  "packages/auth/AGENTS.md",
  "packages/database/AGENTS.md",
  "packages/ui/AGENTS.md",
  "packages/eve-runtime/AGENTS.md",
  "scripts/AGENTS.md",
  "supabase/AGENTS.md",
] as const;

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(REPO_ROOT, relativePath), "utf-8");
}

const NON_INSTRUCTION_DIRECTORIES = new Set([
  "node_modules",
  "vendor",
  "dist",
  "coverage",
]);

/**
 * Hidden directories that hold client skill mirrors, version control, build
 * output, vendored documentation or gitignored reference clones. Any other
 * hidden directory, such as `.github`, can hold repository rules.
 */
const NON_INSTRUCTION_DOT_DIRECTORIES = new Set([
  ".agents",
  ".claude",
  ".codex",
  ".cursor",
  ".git",
  ".next",
  ".next-docs",
  ".reference",
  ".turbo",
  ".vercel",
]);

function isNonInstructionPath(relativePath: string): boolean {
  const directories = relativePath.split("/").slice(0, -1);

  return (
    relativePath.startsWith("docs/ai/skills/") ||
    directories.some(
      (name) =>
        NON_INSTRUCTION_DOT_DIRECTORIES.has(name) ||
        NON_INSTRUCTION_DIRECTORIES.has(name),
    )
  );
}

/**
 * Every AGENTS.md that scopes repository rules to a directory. The list comes
 * from git (tracked, staged, or new and not ignored, and still on disk) rather
 * than a walk of the disk, so fixtures that other test files write under the
 * root while this one runs are not counted. Client mirrors and build output
 * are skipped, and skill packages ship their own AGENTS.md files that are not
 * repository rules.
 */
function findScopedAgentsFiles(root: string = REPO_ROOT): string[] {
  const listed = execFileSync(
    "git",
    [
      // --exclude-standard also reads the user's core.excludesFile; an empty
      // value leaves only the repository's .gitignore files and info/exclude.
      "-c",
      "core.excludesFile=",
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ":(glob)**/AGENTS.md",
    ],
    { cwd: root, encoding: "utf-8" },
  );

  return [...new Set(listed.split("\0").filter(Boolean))].filter(
    (relativePath) =>
      !isNonInstructionPath(relativePath) &&
      existsSync(path.join(root, relativePath)),
  );
}

/** Scoped AGENTS.md files whose sibling CLAUDE.md does not import them. */
function findAgentsFilesWithoutClaudeImport(
  root: string,
  scoped: readonly string[],
): string[] {
  return scoped.filter((relativePath) => {
    const claudePath = path.join(
      root,
      relativePath.replace(/AGENTS\.md$/, "CLAUDE.md"),
    );

    return (
      !existsSync(claudePath) ||
      readFileSync(claudePath, "utf-8").replaceAll("\r\n", "\n") !==
        "@AGENTS.md\n"
    );
  });
}

function parseApplyTo(source: string): string | undefined {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(source);

  if (!match?.[1]) {
    return undefined;
  }

  const apply = /^applyTo:\s*(.+)$/m.exec(match[1]);

  if (!apply?.[1]) {
    return undefined;
  }

  return apply[1].trim().replaceAll(/^["']|["']$/g, "");
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const LOCAL_REFERENCE_PREFIXES = [
  ".agents/",
  ".codex/",
  ".next-docs/",
  "apps/",
  "docs/",
  "node_modules/",
  "openspec/",
  "packages/",
  "scripts/",
  "supabase/",
] as const;

function extractDirectLocalReferences(source: string): string[] {
  const exactRootPaths = new Set(["AGENTS.md", "package.json", "turbo.json"]);

  const references = Array.from(
    source.matchAll(/`([^`\n]+)`/g),
    ([, value = ""]) => value.replace(/\/\*\*.*$/, "").replace(/\/$/, ""),
  ).filter(
    (value) =>
      exactRootPaths.has(value) ||
      LOCAL_REFERENCE_PREFIXES.some((prefix) => value.startsWith(prefix)),
  );

  return [...new Set(references)];
}

describe("agent instruction routing fixtures", () => {
  const agents = readRepoFile("AGENTS.md");
  const uiAgents = readRepoFile("packages/ui/AGENTS.md");
  const frontend = readRepoFile("docs/ai/rules/frontend.md");
  const skillRouting = readRepoFile("docs/ai/rules/agent-skill-routing.md");

  const tanstackGuide = readRepoFile(
    "docs/guides/development/tanstack-integration.md",
  );

  const packageManifestPaths = [
    "package.json",
    "apps/admin/package.json",
    "apps/donor/package.json",
    "apps/missionary/package.json",
    "packages/database/package.json",
    "packages/ui/package.json",
  ];

  const packageManifests = packageManifestPaths.map(readRepoFile).join("\n");
  const tddSkill = readRepoFile("docs/ai/skills/tdd/SKILL.md");
  const moaiSkill = readRepoFile("docs/ai/skills/moai-library-shadcn/SKILL.md");
  const copilotRoot = readRepoFile(".github/copilot-instructions.md");

  const copilotStudio = readRepoFile(
    ".github/instructions/shadcn-studio-mcp.instructions.md",
  );

  const copilotUi = readRepoFile(
    ".github/instructions/packages-ui.instructions.md",
  );

  const copilotAppsUi = readRepoFile(
    ".github/instructions/apps-ui.instructions.md",
  );

  const componentsJson = readRepoFile("packages/ui/components.json");

  it("keeps root AGENTS.md inside the measured Codex instruction budget", () => {
    const bytes = Buffer.byteLength(agents, "utf-8");
    const lines = agents.split(/\r?\n/);
    expect(bytes).toBeGreaterThan(5000);
    expect(bytes).toBeLessThanOrEqual(MAX_ROOT_AGENTS_BYTES);
    expect(lines.length).toBeLessThanOrEqual(MAX_ROOT_AGENTS_LINES);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(
      MAX_ROOT_AGENTS_LINE_LENGTH,
    );
    expect(countOccurrences(agents, "<!-- NEXT-AGENTS-MD-START -->")).toBe(0);
    expect(countOccurrences(agents, "<!-- NEXT-AGENTS-MD-END -->")).toBe(0);
    expect(countOccurrences(agents, "<!-- BEGIN:nextjs-agent-rules -->")).toBe(
      1,
    );
    expect(countOccurrences(agents, "<!-- END:nextjs-agent-rules -->")).toBe(1);
    const beginMarker = agents.indexOf("<!-- BEGIN:nextjs-agent-rules -->");
    const endMarker = agents.indexOf("<!-- END:nextjs-agent-rules -->");
    expect(beginMarker).toBe(0);
    expect(endMarker).toBeGreaterThan(beginMarker);
    expect(agents).toContain("base-maia");
    expect(agents).toContain("red-green-refactor");
    expect(agents).toContain("openspec/project.md");
    expect(agents).toContain("## Code review rules");
    expect(agents).not.toContain("## Cursor Cloud");
    expect(agents).not.toContain("## Required skills");
  });

  it("keeps every direct local reference in root AGENTS.md resolvable", () => {
    const managedBlockEnd = agents.indexOf("<!-- END:nextjs-agent-rules -->");
    const authoredInstructions = agents.slice(managedBlockEnd);
    const references = extractDirectLocalReferences(authoredInstructions);
    expect(references.length).toBeGreaterThan(30);

    for (const relativePath of references) {
      expect(
        () => statSync(path.join(REPO_ROOT, relativePath)),
        relativePath,
      ).not.toThrow();
    }
  });

  it("keeps task-specific catalogs out of the always-on root", () => {
    expect(agents).toContain("docs/ai/rules/agent-skill-routing.md");
    expect(agents).toContain("Codex discovers repository skills");
    expect(agents).not.toMatch(/docs\/ai\/skills\/[^`\s]+\/SKILL\.md/);
    expect(agents).not.toContain("Inngest MCP");
    expect(agents).not.toContain("TanStack Charts");
    expect(agents).not.toContain("REUI_LICENSE_KEY");
  });

  it("routes shell and Copilot edits to executable quality checks", () => {
    const guide = readRepoFile("docs/ai/rules/code-quality.md");
    const ultracite = readRepoFile("docs/ai/skills/ultracite/SKILL.md");

    for (const router of [
      agents,
      readRepoFile(".github/copilot-instructions.md"),
    ]) {
      expect(router).toContain("docs/ai/rules/code-quality.md");
      expect(router).toContain("Core Ultracite skill");
      expect(router).toContain("shell");
    }

    for (const instructions of [guide, ultracite]) {
      expect(instructions).toContain("bun run format:check <paths>");
      expect(instructions).toContain("bun run lint:fast -- <paths>");
      expect(instructions).toContain("`bun run lint`");
      expect(instructions).toContain("bun run typecheck");
    }

    for (const doc of [
      guide,
      readRepoFile("README.md"),
      readRepoFile("CONTRIBUTING.md"),
    ]) {
      expect(doc).toContain("bun run verify:runtime");
      expect(doc).toContain("node scripts/agent-hooks/verify-checkout.mjs");
    }

    expect(guide).toContain(
      "anti-slop/require-safety-comment-for-type-assertion",
    );
    expect(guide).not.toContain("Fast preflight and CI both run root");
    expect(agents).toContain("bun install --frozen-lockfile");
  });

  it("keeps app navigation decisions out of source comments and tests off module namespaces", () => {
    for (const file of [
      "apps/admin/AGENTS.md",
      "apps/donor/AGENTS.md",
      "apps/missionary/AGENTS.md",
      "docs/ai/skills/cache-components/SKILL.md",
      "docs/ai/skills/nextjs-app-router/SKILL.md",
    ]) {
      const text = readRepoFile(file);

      expect(text, file).toMatch(/instant = false[^\n]*docs\/adr\//);
      expect(text, file).not.toMatch(/instant = false[^\n]*comment/i);
    }

    const vitest = readRepoFile("docs/ai/skills/vitest/SKILL.md");

    expect(vitest).toContain("bun run verify:module-mocks");
    expect(vitest).not.toContain('import("./subject")');
    expect(vitest).not.toContain("`vi.spyOn` the real export");
  });

  it("keeps nested AGENTS.md scoped and locally structured", () => {
    const nextjsAppAgents = new Set([
      "apps/admin/AGENTS.md",
      "apps/donor/AGENTS.md",
      "apps/missionary/AGENTS.md",
      "apps/factory-console/AGENTS.md",
    ]);

    for (const relativePath of NESTED_AGENTS_PATHS) {
      const content = readRepoFile(relativePath);
      expect(content, relativePath).toContain("## Triggers");
      expect(content, relativePath).toMatch(/## Workflow( Steps)?/);
      expect(content, relativePath).toMatch(/## Checklist/);
      expect(content, relativePath).not.toContain("Source-of-truth order");
    }

    for (const relativePath of nextjsAppAgents) {
      const content = readRepoFile(relativePath);
      expect(content, relativePath).toContain(
        "<!-- BEGIN:nextjs-agent-rules -->",
      );
      expect(content, relativePath).toContain(
        "<!-- END:nextjs-agent-rules -->",
      );
    }

    for (const relativePath of NESTED_AGENTS_PATHS.filter(
      (item) => !nextjsAppAgents.has(item),
    )) {
      const content = readRepoFile(relativePath);
      expect(content, relativePath).not.toContain(
        "<!-- BEGIN:nextjs-agent-rules -->",
      );
    }

    expect(readRepoFile("apps/admin/AGENTS.md")).toContain("3030");
    expect(readRepoFile("apps/admin/AGENTS.md")).toContain("Mission Control");
    expect(readRepoFile("apps/donor/AGENTS.md")).toContain("3000");
    expect(readRepoFile("apps/missionary/AGENTS.md")).toContain("4000");
  });

  // `next dev` appends the managed block to an app's AGENTS.md whenever the
  // installed generator's text is missing or differs, so every committed copy
  // must equal it. A Next.js upgrade that changes the text fails here, in the
  // upgrade pull request.
  it.each([
    ".",
    "apps/admin",
    "apps/donor",
    "apps/missionary",
    "apps/factory-console",
  ])(
    "keeps the Next.js managed block in %s identical to the installed generator's",
    (directory) => {
      const appRequire = createRequire(
        path.join(REPO_ROOT, directory, "package.json"),
      );

      const { hasCurrentAgentRules } = z
        .object({
          hasCurrentAgentRules: z.function({
            input: [z.string()],
            output: z.boolean(),
          }),
        })
        .parse(appRequire("next/dist/server/lib/generate-agent-files.js"));

      expect(hasCurrentAgentRules(path.join(REPO_ROOT, directory))).toBe(true);
    },
  );

  it.each(["apps/admin", "apps/donor", "apps/missionary"])(
    "keeps the configured Next.js upgrade reminders current in %s",
    (directory) => {
      const appRequire = createRequire(
        path.join(REPO_ROOT, directory, "package.json"),
      );

      const { hasCurrentAgentUpgrade } = z
        .object({
          hasCurrentAgentUpgrade: z.function({
            input: [z.string()],
            output: z.boolean(),
          }),
        })
        .parse(appRequire("next/dist/server/lib/generate-agent-files.js"));

      expect(hasCurrentAgentUpgrade(path.join(REPO_ROOT, directory))).toBe(
        true,
      );
    },
  );

  it.each(["apps/admin", "apps/donor", "apps/missionary"])(
    "tells %s agents to verify route and UI changes against the running dev server",
    (app) => {
      const content = readRepoFile(`${app}/AGENTS.md`);

      const workflow = content.slice(
        content.indexOf("## Workflow"),
        content.indexOf("## Checklist"),
      );

      for (const required of [
        "`next-dev-loop`",
        `\`${app}/.next/dev/lock\``,
        "`get_compilation_issues`",
        "`compile_route`",
        "`get_errors`",
        "`agent-browser`",
        "Don't run `next build` to check compilation while editing",
      ]) {
        expect(workflow, `${app}: ${required}`).toContain(required);
      }
    },
  );

  it("imports every scoped AGENTS.md through a sibling CLAUDE.md", () => {
    // Claude Code loads CLAUDE.md, not AGENTS.md. Without the sibling import a
    // scoped instruction file is only read if the agent goes looking for it.
    const scoped = findScopedAgentsFiles().sort();
    // A scoped file missing from the list would skip every nested check here.
    expect(scoped).toEqual(["AGENTS.md", ...NESTED_AGENTS_PATHS].sort());
    expect(findAgentsFilesWithoutClaudeImport(REPO_ROOT, scoped)).toEqual([]);
  });

  it("discovers scoped AGENTS.md files in operational dot-directories", () => {
    // A hidden operational tree such as .github can hold repository rules, so
    // only client mirrors, version control and build output are skipped.
    const root = mkdtempSync(path.join(tmpdir(), "agents-discovery-"));

    try {
      const write = (relativePath: string, content: string) => {
        mkdirSync(path.dirname(path.join(root, relativePath)), {
          recursive: true,
        });
        writeFileSync(path.join(root, relativePath), content);
      };

      execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
      write("AGENTS.md", "# Root\n");
      write("CLAUDE.md", "@AGENTS.md\n");
      write(".github/AGENTS.md", "# Workflows\n");
      write(".claude/skills/example/AGENTS.md", "# Client mirror\n");
      write("node_modules/example/AGENTS.md", "# Dependency\n");

      const scoped = findScopedAgentsFiles(root).sort();
      expect(scoped).toEqual([".github/AGENTS.md", "AGENTS.md"]);
      expect(findAgentsFilesWithoutClaudeImport(root, scoped)).toEqual([
        ".github/AGENTS.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lists AGENTS.md files whatever the user's own git excludes say", () => {
    // A developer's global excludes file (core.excludesFile) must not hide
    // instruction files; the repository's .gitignore and info/exclude still
    // apply.
    const root = mkdtempSync(path.join(tmpdir(), "agents-user-excludes-"));
    const previous = process.env.GIT_CONFIG_GLOBAL;

    try {
      const write = (relativePath: string, content: string) => {
        mkdirSync(path.dirname(path.join(root, relativePath)), {
          recursive: true,
        });
        writeFileSync(path.join(root, relativePath), content);
      };

      execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
      write("AGENTS.md", "# Root\n");
      write("apps/example/AGENTS.md", "# New, not yet added\n");
      write(".gitignore", "ignored-by-repo/\n");
      write("ignored-by-repo/AGENTS.md", "# Ignored by the repository\n");
      write(".git/info/exclude", "excluded-locally/\n");
      write("excluded-locally/AGENTS.md", "# Excluded by info/exclude\n");
      write("user/ignore", "AGENTS.md\nCLAUDE.md\n");
      write(
        "user/gitconfig",
        `[core]\n\texcludesFile = ${path.join(root, "user", "ignore").replaceAll("\\", "/")}\n`,
      );
      process.env.GIT_CONFIG_GLOBAL = path.join(root, "user", "gitconfig");

      expect(findScopedAgentsFiles(root).sort()).toEqual([
        "AGENTS.md",
        "apps/example/AGENTS.md",
      ]);
    } finally {
      if (previous === undefined) {
        delete process.env.GIT_CONFIG_GLOBAL;
      } else {
        process.env.GIT_CONFIG_GLOBAL = previous;
      }

      rmSync(root, { recursive: true, force: true });
    }
  });

  it("counts only the AGENTS.md files git sees, not scratch fixtures under the root", () => {
    // tests/unit/scripts/factory-hosted-startup.test.ts writes fixtures, each
    // with a workspace/AGENTS.md, inside the checkout while other files run.
    const root = mkdtempSync(path.join(tmpdir(), "agents-git-view-"));

    try {
      const write = (relativePath: string, content: string) => {
        mkdirSync(path.dirname(path.join(root, relativePath)), {
          recursive: true,
        });
        writeFileSync(path.join(root, relativePath), content);
      };

      execFileSync("git", ["init", "-q"], { cwd: root, stdio: "ignore" });
      write(".gitignore", readRepoFile(".gitignore"));
      write("AGENTS.md", "# Root\n");
      write("apps/example/AGENTS.md", "# Tracked\n");
      write("apps/removed/AGENTS.md", "# Deleted, deletion not staged\n");
      execFileSync("git", ["add", "-A"], { cwd: root, stdio: "ignore" });
      rmSync(path.join(root, "apps/removed/AGENTS.md"));
      write("packages/new/AGENTS.md", "# New, not yet added\n");
      write(".factory-hosted-test-abc123/workspace/AGENTS.md", "# Fixture\n");

      expect(findScopedAgentsFiles(root).sort()).toEqual([
        "AGENTS.md",
        "apps/example/AGENTS.md",
        "packages/new/AGENTS.md",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps compiled skill guides out of Cursor's always-applied rules", () => {
    // Cursor applies an AGENTS.md found inside a skill directory to every
    // session, and falls back to the next skill root when one is ignored. Each
    // root that ships such a file therefore needs its own ignore pattern.
    const ignored = readRepoFile(".cursorignore").split(/\r?\n/);

    const rootsWithGuides = [".cursor", ".claude", ".agents"].filter((root) => {
      const skillsRoot = path.join(REPO_ROOT, root, "skills");

      return readdirSync(skillsRoot, {
        withFileTypes: true,
      }).some(
        (entry) =>
          entry.isDirectory() &&
          statSync(path.join(skillsRoot, entry.name, "AGENTS.md"), {
            throwIfNoEntry: false,
          }) !== undefined,
      );
    });

    for (const root of rootsWithGuides) {
      expect(ignored, root).toContain(`${root}/skills/*/AGENTS.md`);
    }
  });

  it("routes UI, dashboard, form, registry, Base UI, and theme work through exact base-maia", () => {
    expect(JSON.parse(componentsJson)).toMatchObject({
      style: "base-maia",
      tailwind: {
        baseColor: "zinc",
        cssVariables: true,
      },
    });
    expect(agents).toContain("exact `base-maia`");
    expect(agents).toContain("packages/ui");
    expect(skillRouting).toContain(
      "docs/ai/skills/moai-library-shadcn/SKILL.md",
    );
    expect(uiAgents).toContain("base-maia");
    expect(uiAgents).toContain("Never run `shadcn init`");
    expect(uiAgents).toContain(".agents/skills/shadcn/");
    expect(uiAgents).toContain("bg-background");
    expect(uiAgents).toContain("text-foreground");
    expect(uiAgents).toContain("render");
    expect(uiAgents).toContain("not Radix `asChild`");
    expect(frontend).toContain("packages/ui/AGENTS.md");
    expect(moaiSkill).toContain("base-maia");
    expect(moaiSkill).toContain("Never run `shadcn init`");
    expect(copilotRoot).toContain("base-maia");
    expect(copilotUi).toContain("base-maia");
    expect(copilotAppsUi).toContain("packages/ui/AGENTS.md");
    expect(parseApplyTo(copilotUi)).toBe("packages/ui/**");
    expect(parseApplyTo(copilotAppsUi)).toBe("apps/**/*.{tsx,jsx,css}");
  });

  it("routes UI lint through one scoped Core overlay reference", () => {
    const referencePath =
      "docs/ai/skills/moai-library-shadcn/references/design-system-lint.md";

    const reference = readRepoFile(referencePath);

    for (const [name, content] of [
      ["shared UI", uiAgents],
      ["frontend rulebook", frontend],
      ["Copilot app UI", copilotAppsUi],
      ["Copilot shared UI", copilotUi],
      ...[
        ".cursor/agents/qa-foreman.md",
        ".cursor/agents/ci-watcher.md",
        ".cursor/agents/openspec-guardian.md",
        ".cursor/agents/thermo-nuclear-code-quality-review.md",
        ".cursor/commands/4-close-project.md",
      ].map((file) => [file, readRepoFile(file)]),
    ]) {
      expect(content, name).toContain(referencePath);
    }

    expect(moaiSkill).toContain(
      "[Core design-system lint](references/design-system-lint.md)",
    );
    expect(agents).not.toContain(referencePath);
    expect(reference).toContain("tooling/eslint-config/design-system.mjs");
    expect(reference).toContain("explicit-only");
    expect(reference).toContain(
      "Per-file/per-rule counts are not identity-level",
    );
    expect(reference).toContain("Unrelated");
    expect(reference).toContain("prose-only");
    expect(reference).toContain("hovr:flex");
    expect(reference).toContain("Do not exempt all of");

    for (const rule of [
      "no-restyle",
      "no-raw-colors",
      "no-arbitrary-values",
      "no-inline-styles",
      "no-unknown-classes",
      "require-static-classes",
    ]) {
      expect(reference).toContain(`shadcn/${rule}`);
    }
  });

  it("exposes identical UI lint guidance through generated client mirrors", () => {
    const source =
      "docs/ai/skills/moai-library-shadcn/references/design-system-lint.md";

    for (const client of [".agents", ".cursor", ".claude"]) {
      expect(
        readRepoFile(
          `${client}/skills/moai-library-shadcn/references/design-system-lint.md`,
        ),
      ).toBe(readRepoFile(source));
    }

    for (const relativePath of [
      "agents/qa-foreman.md",
      "agents/ci-watcher.md",
      "agents/openspec-guardian.md",
      "agents/thermo-nuclear-code-quality-review.md",
      "commands/4-close-project.md",
    ]) {
      expect(readRepoFile(`.claude/${relativePath}`)).toBe(
        readRepoFile(`.cursor/${relativePath}`),
      );
    }
  });

  it("rejects alternate shadcn styles and conflicting registry islands in UI guidance", () => {
    expect(uiAgents).toMatch(/Another shadcn style \(`base-nova`/);
    expect(uiAgents).toContain("Do not keep the original visual system");
    expect(moaiSkill).toContain("base-nova");
    expect(agents).not.toMatch(/choose another shadcn style/i);
  });

  it("routes TDD for substantive work and exempts documentation-only edits", () => {
    expect(agents).toContain("red-green-refactor");
    expect(skillRouting).toContain("docs/ai/skills/tdd/SKILL.md");
    expect(tddSkill).toContain("/tdd");
    expect(tddSkill).toContain("/TDD");
    expect(tddSkill).toContain("Do not wait for the user to type `/tdd`");
    expect(tddSkill).toContain("documentation-only");
    expect(tddSkill).toContain("exact generated-mirror updates");
    expect(tddSkill).toContain("non-operative in Core");
  });

  it("routes Next.js work through explore-first, bundled docs, MCP, and agent-browser", () => {
    expect(agents).toContain("## Start every task");
    expect(agents).toContain("node_modules/next/dist/docs/");
    expect(agents).toContain(".next-docs/");
    expect(agents).toContain("live Next.js diagnostics");
    expect(agents).toContain("Cache Components");
    expect(agents).toContain("partial prefetching");
    expect(copilotRoot).toContain("apps/<app>/node_modules/next/dist/docs/");
  });

  it("routes TanStack work from installed packages only", () => {
    expect(packageManifests).toContain("@tanstack/react-query");
    expect(packageManifests).toContain("@tanstack/db");
    expect(packageManifests).toContain("@tanstack/react-form");
    expect(packageManifests).toContain("@tanstack/react-table");

    const versions = z.record(z.string(), z.string());

    const packageSchema = z.object({
      dependencies: versions.optional(),
      devDependencies: versions.optional(),
    });

    const uiManifest = z
      .object({ dependencies: versions })
      .parse(JSON.parse(readRepoFile("packages/ui/package.json")));

    const tableVersion = uiManifest.dependencies["@tanstack/react-table"];
    expect(tableVersion).toMatch(/^\d+\.\d+\.\d+$/);

    for (const packageName of [
      "@tanstack/react-table",
      "@tanstack/react-table-devtools",
    ]) {
      const documentedRow = tanstackGuide
        .split("\n")
        .find((line) => line.startsWith(`| \`${packageName}\``));

      const documentedVersion = documentedRow
        ?.split("|")[2]
        ?.trim()
        .match(/^`([^`]+)`(?: \(exact\))?$/)?.[1];

      expect(documentedVersion).toBe(tableVersion);

      const declaredVersions = packageManifestPaths.map((manifestPath) => {
        const manifest = packageSchema.parse(
          JSON.parse(readRepoFile(manifestPath)),
        );

        return (
          manifest.dependencies?.[packageName] ??
          manifest.devDependencies?.[packageName]
        );
      });

      for (const declared of declaredVersions.filter(Boolean)) {
        expect(declared).toBe(tableVersion);
      }
    }

    expect(tanstackGuide).toContain(`@tanstack/react-table@${tableVersion}`);
    expect(packageManifests).toContain("@tanstack/react-virtual");
    expect(packageManifests).not.toContain("@tanstack/react-charts");
    expect(packageManifests).not.toContain("@tanstack/react-hotkeys");
    expect(packageManifests).not.toContain("@tanstack/react-pacer");
    expect(tanstackGuide).toContain(
      "packages/ui/components/shadcn/data-table/tanstack.ts",
    );
  });

  it("routes Supabase, Payload, Stripe, Resend, Eve, and OpenSpec work without bloating root catalogs", () => {
    expect(skillRouting).toContain("docs/ai/skills/supabase/SKILL.md");
    expect(skillRouting).toContain("docs/ai/skills/payload/SKILL.md");
    expect(skillRouting).toContain("docs/ai/skills/cms-migration/SKILL.md");
    expect(skillRouting).not.toContain("docs/ai/skills/payloadcms-payload/");
    expect(skillRouting).not.toContain(
      "docs/ai/skills/payloadcms-cms-migration/",
    );
    expect(skillRouting).toContain(
      "docs/ai/skills/idempotency-handling/SKILL.md",
    );
    expect(skillRouting).toContain(
      "docs/ai/skills/nextjs-app-architecture/SKILL.md",
    );
    expect(skillRouting).toContain("docs/ai/skills/resend-cli/SKILL.md");
    expect(skillRouting).toContain("docs/ai/skills/eve/SKILL.md");
    expect(agents).toContain("openspec/project.md");
    expect(agents).toContain(
      "non-trivial behavior, workflow, or durable-convention changes",
    );
    expect(skillRouting).toContain(
      "**Resend CLI** (`docs/ai/skills/resend-cli/`)",
    );
    expect(
      readRepoFile("packages/eve-runtime/AGENTS.md").replaceAll(/\s+/g, " "),
    ).toContain("Do not expose the full repository development skill library");
    expect(readRepoFile("supabase/AGENTS.md")).toContain(
      "docs/ai/skills/supabase/SKILL.md",
    );
  });

  it("keeps Cursor Cloud supabase workaround unique and seed-safe", () => {
    const cloud = readRepoFile("docs/guides/development/cursor-cloud.md");
    expect(cloud).toContain("docker info");
    expect(cloud).toContain('STAGING="$(mktemp -d)"');
    expect(cloud).toContain("$STAGING/seed.sql");
    expect(cloud).not.toContain("/tmp/supabase_mig_staging");
    expect(cloud).toContain("```bash");
  });

  it("keeps Copilot shadcn/studio instructions path-scoped", () => {
    expect(parseApplyTo(copilotStudio)).not.toBe("**");
    expect(parseApplyTo(copilotStudio)).toContain(
      "docs/ai/rules/shadcn-studio-mcp.md",
    );
    expect(copilotRoot).not.toContain("Skip for now");
  });
});

describe("agent instruction file inventory", () => {
  it("does not leave AGENTS.body.md as a second root source", () => {
    expect(() => statSync(path.join(REPO_ROOT, "AGENTS.body.md"))).toThrow(
      /ENOENT/,
    );
  });

  it("keeps generated skill mirrors under the canonical trio", () => {
    const generatedRoots = [
      ".agents/skills",
      ".claude/skills",
      ".cursor/skills",
    ];

    for (const root of generatedRoots) {
      expect(readdirSync(path.join(REPO_ROOT, root)).length).toBeGreaterThan(0);
    }
  });
});
