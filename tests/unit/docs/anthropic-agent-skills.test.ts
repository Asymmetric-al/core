import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const canonicalRoot = "docs/ai/skills";
const runtimeRoots = [
  ".agents/skills",
  ".cursor/skills",
  ".claude/skills",
] as const;

const launchers = {
  "prompt-audit": "shared/prompt-audit.md",
  "harness-audit": "shared/harness-audit.md",
  "cost-optimize": "shared/cost-optimization.md",
  "latency-optimize": "shared/latency-optimization.md",
  "build-eval": "shared/evals/build-eval.md",
  hillclimb: "shared/evals/eval-hillclimb.md",
} as const;

const vendoredPackages = [
  {
    name: "claude-api",
    source: "anthropics/skills",
    commit: "c82f95bc9d46711013adb11f692bcd915f559ce0",
    license: "LICENSE.txt",
    explicitOnly: false,
  },
  {
    name: "single-agent-loop",
    source: "anthropics/single-agent-loop-kit",
    commit: "c43796287b83bec847db923f07131d1cc8de750d",
    license: "LICENSE",
    explicitOnly: true,
  },
  {
    name: "session-report",
    source: "anthropics/claude-plugins-official",
    commit: "4e594c24ccc40b701c7e2966896132f353cb8503",
    license: "LICENSE",
    explicitOnly: true,
  },
] as const;

const allSkills = [
  ...vendoredPackages.map((pkg) => pkg.name),
  ...Object.keys(launchers),
];

function read(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function filesUnder(relativeDir: string, prefix = ""): string[] {
  return readdirSync(path.join(repoRoot, relativeDir, prefix), {
    withFileTypes: true,
  })
    .flatMap((entry) => {
      const child = prefix ? `${prefix}/${entry.name}` : entry.name;
      return entry.isDirectory() ? filesUnder(relativeDir, child) : [child];
    })
    .sort();
}

function sha256(relativePath: string): string {
  return createHash("sha256")
    .update(readFileSync(path.join(repoRoot, relativePath)))
    .digest("hex");
}

function frontmatter(source: string): string {
  return /^---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1] ?? "";
}

function isExplicitOnly(skill: string): boolean {
  const skillFile = read(`${canonicalRoot}/${skill}/SKILL.md`);
  const policyPath = `${canonicalRoot}/${skill}/agents/openai.yaml`;
  return (
    /^disable-model-invocation:\s*true\s*$/m.test(frontmatter(skillFile)) &&
    existsSync(path.join(repoRoot, policyPath)) &&
    /^policy:\s*\n\s+allow_implicit_invocation:\s*false\s*$/m.test(
      read(policyPath),
    )
  );
}

type Manifest = {
  source: string;
  reviewedCommit: string;
  files: Record<string, string>;
  modifiedFiles: Record<string, string>;
};

const SCANNER_COMMENT =
  / (?:# |\/\/ |-- )pragma: allowlist secret$| <!-- pragma: allowlist secret -->$/gm;
const MODIFIED_NOTICE =
  /\n(?:<!-- |# )Modified by Asymmetric-al\/core: appended secret-scanner allowlist comments[^\n]*\n$/;

function withoutScannerAdaptation(source: string): string {
  return source.replace(MODIFIED_NOTICE, "").replace(SCANNER_COMMENT, "");
}

function manifest(skill: string): Manifest {
  return JSON.parse(
    read(`${canonicalRoot}/${skill}/references/upstream-manifest.json`),
  ) as Manifest;
}

describe("Anthropic agent-development skills", () => {
  it.each(vendoredPackages)(
    "pins $name to a reviewed $source commit with its license",
    (pkg) => {
      const record = manifest(pkg.name);
      expect(record.source).toBe(pkg.source);
      expect(record.reviewedCommit).toBe(pkg.commit);

      const provenance = read(
        `${canonicalRoot}/${pkg.name}/references/upstream.md`,
      );
      expect(provenance).toContain(`reviewed_commit: ${pkg.commit}`);
      expect(provenance).toContain("license: Apache-2.0");
      expect(provenance).toContain("## Refresh workflow");
      expect(read(`${canonicalRoot}/${pkg.name}/${pkg.license}`)).toContain(
        "Apache License",
      );
    },
  );

  it.each(vendoredPackages)(
    "keeps every unmodified upstream file of $name byte-identical",
    (pkg) => {
      const record = manifest(pkg.name);
      expect(Object.keys(record.files).length).toBeGreaterThan(0);
      for (const [file, expected] of Object.entries(record.files)) {
        expect(sha256(`${canonicalRoot}/${pkg.name}/${file}`), file).toBe(
          expected,
        );
      }

      for (const [file, expected] of Object.entries(record.modifiedFiles)) {
        if (file === "SKILL.md") continue;
        const restored = withoutScannerAdaptation(
          read(`${canonicalRoot}/${pkg.name}/${file}`),
        );
        expect(createHash("sha256").update(restored).digest("hex"), file).toBe(
          expected,
        );
      }

      const local = new Set([
        "references/upstream.md",
        "references/upstream-manifest.json",
        "agents/openai.yaml",
        "SKILL.md",
      ]);
      const unaccounted = filesUnder(`${canonicalRoot}/${pkg.name}`).filter(
        (file) =>
          !local.has(file) &&
          !Object.hasOwn(record.files, file) &&
          !Object.hasOwn(record.modifiedFiles, file),
      );
      expect(unaccounted).toEqual([]);
    },
  );

  it("names every scanner-adapted file in its provenance", () => {
    for (const pkg of vendoredPackages) {
      const provenance = read(
        `${canonicalRoot}/${pkg.name}/references/upstream.md`,
      );
      for (const file of Object.keys(manifest(pkg.name).modifiedFiles)) {
        expect(provenance, `${pkg.name}: ${file}`).toContain(`\`${file}\``);
      }
    }
  });

  it("vendors claude-api's entrypoint unchanged so it matches Claude Code's bundled skill", () => {
    const record = manifest("claude-api");
    expect(record.files["SKILL.md"]).toBe(
      sha256(`${canonicalRoot}/claude-api/SKILL.md`),
    );
    expect(frontmatter(read(`${canonicalRoot}/claude-api/SKILL.md`))).toMatch(
      /^name: claude-api$/m,
    );
    expect(
      existsSync(path.join(repoRoot, canonicalRoot, "claude-api/agents")),
    ).toBe(false);
  });

  it.each(Object.entries(launchers))(
    "routes %s to the claude-api subcommand guide it names",
    (skill, guide) => {
      const source = read(`${canonicalRoot}/${skill}/SKILL.md`);
      expect(frontmatter(source)).toMatch(new RegExp(`^name: ${skill}$`, "m"));
      expect(isExplicitOnly(skill), skill).toBe(true);
      expect(source).toContain(`../claude-api/${guide}`);
      expect(source).toContain(`/claude-api ${skill}`);
      expect(source).toContain("## Workflow");
      expect(source).toContain("## Checklist");

      const upstreamSkill = read(`${canonicalRoot}/claude-api/SKILL.md`);
      expect(upstreamSkill).toContain(`| \`${skill}\` |`);
      expect(upstreamSkill).toContain(guide);

      for (const root of [canonicalRoot, ...runtimeRoots]) {
        expect(
          existsSync(path.join(repoRoot, root, "claude-api", guide)),
          `${root}/claude-api/${guide}`,
        ).toBe(true);
      }
    },
  );

  it("keeps the adapted Anthropic packages explicit-only with marked, attributed overlays", () => {
    for (const pkg of vendoredPackages.filter((p) => p.explicitOnly)) {
      expect(isExplicitOnly(pkg.name), pkg.name).toBe(true);
      const source = read(`${canonicalRoot}/${pkg.name}/SKILL.md`);
      expect(source).toContain("<!-- CORE-OVERLAY-START -->");
      expect(source).toContain("<!-- CORE-OVERLAY-END -->");
      expect(source).toContain("## This repository (Asymmetric-al/core)");
      expect(source).toContain("Modified by Asymmetric-al/core");
      expect(source).toContain("### Checklist");
    }
  });

  it("keeps session-report output out of the repository and off fixed temp paths", () => {
    const overlay = read(`${canonicalRoot}/session-report/SKILL.md`).split(
      "<!-- CORE-OVERLAY-START -->",
    )[1]!;
    expect(overlay).toContain("CLAUDE_CONFIG_DIR");
    expect(overlay).toContain("scratch");
    expect(overlay).toMatch(/never commit/i);
  });

  it("publishes every skill unchanged to each client mirror", () => {
    for (const skill of allSkills) {
      const canonicalFiles = filesUnder(`${canonicalRoot}/${skill}`);
      for (const root of runtimeRoots) {
        expect(filesUnder(`${root}/${skill}`), `${root}/${skill}`).toEqual(
          canonicalFiles,
        );
        for (const file of canonicalFiles) {
          expect(
            sha256(`${root}/${skill}/${file}`),
            `${root}/${skill}/${file}`,
          ).toBe(sha256(`${canonicalRoot}/${skill}/${file}`));
        }
      }
    }
  });

  it("routes every skill from the catalog", () => {
    const routing = read("docs/ai/rules/agent-skill-routing.md");
    for (const skill of allSkills) {
      expect(routing, skill).toContain(`docs/ai/skills/${skill}/SKILL.md`);
    }
  });
});
