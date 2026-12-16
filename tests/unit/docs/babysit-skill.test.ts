import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import versions from "../../../docs/ai/skills/babysit/versions.json" with { type: "json" };
import lock from "../../../skills-lock.json" with { type: "json" };

const repoRoot = process.cwd();
const canonicalSkillRoot = path.join(repoRoot, "docs/ai/skills/babysit");
const skillPath = path.join(canonicalSkillRoot, "SKILL.md");

const upstreamMetadataPath = path.join(
  canonicalSkillRoot,
  "references/upstream.md",
);

const refreshScriptPath = path.join(
  repoRoot,
  "scripts/refresh-upstream-skills.mjs",
);

function extractDependencyBlock(skill: string) {
  const match = /### Babysitter SDK and CLI\n\n([\s\S]*?)\n\n### jq/.exec(
    skill,
  );

  expect(match, "Babysitter dependency section").not.toBeNull();

  return match?.[1] ?? "";
}

function extractInstructionsBlock(skill: string) {
  const match = /## Instructions\n\n([\s\S]*?)\n?$/.exec(skill);
  expect(match, "Babysitter instructions section").not.toBeNull();

  return match?.[1] ?? "";
}

function extractDependencyShell(dependencyBlock: string) {
  const match = /```bash\n([\s\S]*?)\n```/.exec(dependencyBlock);
  expect(match, "Babysitter dependency shell block").not.toBeNull();

  return match?.[1] ?? "";
}

function runDocumentedResolver(
  dependencyShell: string,
  setupVersions: (skillRoot: string) => void,
) {
  const tempRoot = mkdtempSync(path.join(os.tmpdir(), "babysit-version-test-"));
  const skillRoot = path.join(tempRoot, "docs/ai/skills/babysit");
  mkdirSync(skillRoot, { recursive: true });
  setupVersions(skillRoot);

  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );

  delete env.PLUGIN_ROOT;

  const gitInit = spawnSync("git", ["init", "--quiet"], {
    cwd: tempRoot,
    encoding: "utf-8",
    env,
  });

  expect(gitInit.status, gitInit.stderr).toBe(0);

  const result = spawnSync(
    "bash",
    ["-c", `${dependencyShell}\nprintf '%s' "$SDK_VERSION"`],
    {
      cwd: tempRoot,
      encoding: "utf-8",
      env,
    },
  );

  rmSync(tempRoot, { recursive: true, force: true });

  return result;
}

function listFilesRecursively(root: string, current = root): string[] {
  return readdirSync(current, { withFileTypes: true }).flatMap((entry) => {
    const absolutePath = path.join(current, entry.name);

    if (entry.isDirectory()) {
      return listFilesRecursively(root, absolutePath);
    }

    if (!entry.isFile()) {
      return [];
    }

    return [path.relative(root, absolutePath).split(path.sep).join("/")];
  });
}

function computeVendoredTreeHash(root: string) {
  const relativePaths = listFilesRecursively(root)
    .filter((relativePath) => relativePath !== "references/upstream.md")
    .sort();

  const hash = createHash("sha256");

  for (const relativePath of relativePaths) {
    hash.update(relativePath);
    hash.update("\0");
    hash.update(readFileSync(path.join(root, relativePath)));
    hash.update("\0");
  }

  return hash.digest("hex");
}

function encodeForTemplateLiteral(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll("`", "\\`")
    .replaceAll("${", "\\${");
}

const failClosedCases: [string, (skillRoot: string) => void][] = [
  ["missing", () => undefined],
  [
    "unreadable",
    (skillRoot) => {
      mkdirSync(path.join(skillRoot, "versions.json"), { recursive: true });
    },
  ],
  [
    "malformed",
    (skillRoot) =>
      writeFileSync(path.join(skillRoot, "versions.json"), "{not-json"),
  ],
  [
    "empty",
    (skillRoot) =>
      writeFileSync(
        path.join(skillRoot, "versions.json"),
        JSON.stringify({ sdkVersion: "" }),
      ),
  ],
  [
    "unsafe",
    (skillRoot) =>
      writeFileSync(
        path.join(skillRoot, "versions.json"),
        JSON.stringify({ sdkVersion: "latest" }),
      ),
  ],
];

describe("babysit skill", () => {
  const skill = readFileSync(skillPath, "utf-8");
  const dependencyBlock = extractDependencyBlock(skill);
  const instructionsBlock = extractInstructionsBlock(skill);
  const dependencyShell = extractDependencyShell(dependencyBlock);

  it("resolves exactly the reviewed SDK pin with PLUGIN_ROOT unset", () => {
    const result = runDocumentedResolver(dependencyShell, (skillRoot) => {
      writeFileSync(
        path.join(skillRoot, "versions.json"),
        JSON.stringify(versions),
      );
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe(versions.sdkVersion);
  });

  it.each(failClosedCases)(
    "fails closed for %s version data",
    (_caseName, setupVersions) => {
      const result = runDocumentedResolver(dependencyShell, setupVersions);

      expect(result.status).not.toBe(0);
      expect(result.stdout.trim()).not.toBe("latest");
    },
  );

  it("uses only the exact validated pin through npm exec", () => {
    expect(skill).not.toContain("PLUGIN_ROOT");
    expect(skill).not.toContain("CURSOR_PLUGIN_ROOT");
    expect(skill).not.toMatch(/\blatest\b/i);
    expect(skill).not.toMatch(/npm\s+(?:i|install)\s+(?:-g|--global)\b/);
    expect(dependencyShell).toContain(
      'CLI="npm exec --yes --package @a5c-ai/babysitter-sdk@$SDK_VERSION -- babysitter"',
    );
    expect(
      skill.match(
        /npm exec --yes --package @a5c-ai\/babysitter-sdk@\$SDK_VERSION -- babysitter/g,
      ),
    ).toHaveLength(1);
    expect(dependencyShell).toContain("exactVersionPattern.test(sdkVersion)");
    expect(dependencyShell).toContain(") || exit 1");
    expect(skill).toContain("<!-- CORE-OVERLAY-START -->");
    expect(skill).toContain("in-turn iteration");
  });

  it("refreshes babysit from a5c-ai/babysitter-cursor main", () => {
    const refreshScript = readFileSync(refreshScriptPath, "utf-8");

    const babysitterGroup =
      /\{\n {4}name: "Babysitter Cursor",\n([\s\S]*?)\n {4}skillExtraCopies:/.exec(
        refreshScript,
      );

    expect(babysitterGroup, "Babysitter Cursor GitHub group").not.toBeNull();
    expect(babysitterGroup?.[1]).toContain('ref: "main"');
    expect(babysitterGroup?.[1]).not.toContain('ref: "develop"');
    expect(babysitterGroup?.[1]).toContain(
      `https://github.com/a5c-ai/babysitter-cursor/tree/main/skills/\${skillName}`,
    );
  });

  it("requires the reviewed post-refresh adaptation and rejects drift", () => {
    const refreshScript = readFileSync(refreshScriptPath, "utf-8");

    const upstreamBlockMatch =
      /const BABYSIT_UPSTREAM_DEPENDENCY_BLOCK = `([\s\S]*?)`;\n\nconst BABYSIT_CORE_DEPENDENCY_BLOCK/.exec(
        refreshScript,
      );

    const coreBlockMatch =
      /const BABYSIT_CORE_DEPENDENCY_BLOCK = `([\s\S]*?)`;\n\nconst BABYSIT_UPSTREAM_INSTRUCTIONS_BLOCK/.exec(
        refreshScript,
      );

    const upstreamInstructionsBlockMatch =
      /const BABYSIT_UPSTREAM_INSTRUCTIONS_BLOCK = `([\s\S]*?)`;\n\nconst BABYSIT_CORE_INSTRUCTIONS_BLOCK/.exec(
        refreshScript,
      );

    const coreInstructionsBlockMatch =
      /const BABYSIT_CORE_INSTRUCTIONS_BLOCK = `([\s\S]*?)`;\n\nconst POST_REFRESH_REPLACEMENTS/.exec(
        refreshScript,
      );

    expect(
      upstreamBlockMatch,
      "reviewed Babysitter upstream block",
    ).not.toBeNull();
    expect(upstreamBlockMatch?.[1]).toContain(
      `\\\${CURSOR_PLUGIN_ROOT}/versions.json`,
    );
    expect(upstreamBlockMatch?.[1]).toContain("||'latest'");
    expect(upstreamBlockMatch?.[1]).toContain(
      "npm i -g @a5c-ai/babysitter-sdk@$SDK_VERSION || npm i -g @a5c-ai/babysitter-sdk@latest",
    );
    expect(upstreamBlockMatch?.[1]).toContain(
      "the fallback installs \\`latest\\`",
    );
    expect(coreBlockMatch, "Babysitter Core refresh block").not.toBeNull();
    expect(coreBlockMatch?.[1]).toBe(encodeForTemplateLiteral(dependencyBlock));
    expect(
      upstreamInstructionsBlockMatch,
      "reviewed Babysitter upstream instructions block",
    ).not.toBeNull();
    expect(upstreamInstructionsBlockMatch?.[1]).toContain(
      "instructions:babysit-skill --harness cursor --interactive",
    );
    expect(upstreamInstructionsBlockMatch?.[1]).toContain(
      "instructions:babysit-skill --harness cursor --no-interactive",
    );
    expect(
      coreInstructionsBlockMatch,
      "Babysitter Core instructions refresh block",
    ).not.toBeNull();
    expect(coreInstructionsBlockMatch?.[1]).toBe(
      encodeForTemplateLiteral(instructionsBlock),
    );

    const babysitReplacements =
      /const POST_REFRESH_REPLACEMENTS = \[\n([\s\S]*?)\n {2}\{\n {4}skillName: "animation-vocabulary"/.exec(
        refreshScript,
      );

    expect(
      babysitReplacements,
      "Babysitter refresh replacements",
    ).not.toBeNull();
    expect(babysitReplacements?.[1]).toContain(
      "search: BABYSIT_UPSTREAM_DEPENDENCY_BLOCK",
    );
    expect(babysitReplacements?.[1]).toContain(
      "replace: BABYSIT_CORE_DEPENDENCY_BLOCK",
    );
    expect(babysitReplacements?.[1]).toContain(
      "search: BABYSIT_UPSTREAM_INSTRUCTIONS_BLOCK",
    );
    expect(babysitReplacements?.[1]).toContain(
      "replace: BABYSIT_CORE_INSTRUCTIONS_BLOCK",
    );
    expect(babysitReplacements?.[1]).toContain(
      "search: BABYSIT_UPSTREAM_DESCRIPTION",
    );
    expect(babysitReplacements?.[1]).toContain(
      "replace: BABYSIT_CORE_DISCOVERY",
    );
    expect(babysitReplacements?.[1]?.match(/required: true/g)).toHaveLength(3);
    expect(refreshScript).toContain(
      "Required Core compatibility replacement is missing",
    );
    expect(refreshScript).toContain(
      "review upstream drift before refreshing canonical skills",
    );
  });

  it("loads only on an explicit request in every client", () => {
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(skill)?.[1] ?? "";
    const description = /^description: (.*)$/m.exec(frontmatter)?.[1] ?? "";

    expect(frontmatter).toMatch(/^disable-model-invocation: true$/m);
    expect(description).toContain("explicitly");

    for (const broadTrigger of [
      "process-driven",
      "workflow",
      "orchestrate",
      "loop until",
    ]) {
      expect(description, broadTrigger).not.toContain(broadTrigger);
    }

    expect(
      readFileSync(
        path.join(canonicalSkillRoot, "agents/openai.yaml"),
        "utf-8",
      ),
    ).toBe("policy:\n  allow_implicit_invocation: false\n");

    const refreshScript = readFileSync(refreshScriptPath, "utf-8");

    const upstreamDescription =
      /const BABYSIT_UPSTREAM_DESCRIPTION =\n {2}"([^"]*)";/.exec(
        refreshScript,
      );

    const coreDiscovery = /const BABYSIT_CORE_DISCOVERY =\n {2}"([^"]*)";/.exec(
      refreshScript,
    );

    expect(upstreamDescription, "reviewed upstream description").not.toBeNull();
    expect(upstreamDescription?.[1]).toContain("orchestrate");
    expect(coreDiscovery, "Core discovery metadata").not.toBeNull();
    expect(frontmatter).toContain(
      coreDiscovery?.[1]?.replaceAll("\\n", "\n") ?? "<missing>",
    );
  });

  it("keeps lock and provenance hashes aligned with canonical bytes", () => {
    const computedHash = createHash("sha256")
      .update(readFileSync(skillPath))
      .digest("hex");

    const treeHash = computeVendoredTreeHash(canonicalSkillRoot);
    const upstreamMetadata = readFileSync(upstreamMetadataPath, "utf-8");

    expect(lock.skills.babysit?.computedHash).toBe(computedHash);
    expect(lock.skills.babysit?.treeHash).toBe(treeHash);
    expect(upstreamMetadata).toContain(`skills_lock_hash: ${computedHash}`);
    expect(upstreamMetadata).toContain(
      `- **Computed hash:** \`${computedHash}\``,
    );
  });

  it("keeps the changed runtime mirror files byte-identical", () => {
    const relativePaths = [
      "SKILL.md",
      "agents/openai.yaml",
      "references/upstream.md",
    ] as const;

    const runtimeRoots = [
      ".agents/skills/babysit",
      ".cursor/skills/babysit",
      ".claude/skills/babysit",
    ] as const;

    for (const runtimeRoot of runtimeRoots) {
      for (const relativePath of relativePaths) {
        expect(
          readFileSync(path.join(repoRoot, runtimeRoot, relativePath)),
          `${runtimeRoot}/${relativePath}`,
        ).toEqual(readFileSync(path.join(canonicalSkillRoot, relativePath)));
      }
    }
  });
});
