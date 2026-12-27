import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = process.cwd();

function readRepoFile(relativePath: string) {
  return readFileSync(path.join(repoRoot, relativePath), "utf-8");
}

function readLock() {
  return z
    .object({
      skills: z.record(
        z.string(),
        z.looseObject({
          source: z.string().optional(),
          skillPath: z.string().optional(),
          computedHash: z.string().optional(),
        }),
      ),
    })
    .parse(JSON.parse(readRepoFile("skills-lock.json")));
}

describe("skills lock current upstream paths", () => {
  it("keeps the current lockfile skill names", () => {
    expect(Object.keys(readLock().skills)).toHaveLength(232);
  });

  it("pins the reviewed macintog chart-integrity skill", () => {
    expect(readLock().skills["chart-integrity"]).toEqual({
      source: "macintog/skills",
      sourceType: "github",
      skillPath: "skills/chart-integrity/SKILL.md",
      computedHash:
        "87433e9c02762b139b7b2e2382f00ca06f9105696604ef66c7dd96c2264e8a44",
    });

    const provenance = readRepoFile(
      "docs/ai/skills/chart-integrity/references/upstream.md",
    );

    expect(provenance).toContain(
      "reviewed_commit: 70303b27587a1ab33de45e270b34fbb12e5096aa",
    );

    expect(
      createHash("sha256")
        .update(readRepoFile("docs/ai/skills/chart-integrity/LICENSE"))
        .digest("hex"),
    ).toBe("40ed983682990c3764939ac6b0245a09fe3ae5e9cff2cf9176552440bd98c211");
  });

  it("pins the reviewed vercel-labs/ui ui-sdk skill and its explicit-only companion skills", () => {
    const { skills } = readLock();

    const provenance = readRepoFile(
      "docs/ai/skills/ui-sdk/references/upstream.md",
    );

    const reviewedLockHash =
      "3823077bab44eeb1a26c14cf9a39381fdcd75e7c04fe85d2ecc0b2200fd75e0e";

    const reviewedLicenseHash =
      "85dc930b9f77edd477ceddd7658dd3a4bb4411186718d19e137a7a5724ee7007";

    expect(skills["ui-sdk"]).toMatchObject({
      source: "vercel-labs/ui",
      sourceType: "github",
      skillPath: "packages/core/skills/ui-sdk/SKILL.md",
      computedHash: reviewedLockHash,
    });

    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(
      provenance,
    )?.[1];

    expect(frontmatter).toBeDefined();
    const metadata = frontmatter?.split(/\r?\n/u) ?? [];

    for (const [key, value] of [
      ["reviewed_commit", "d850982bd8aed202e07009825c3d9daf643fa24e"],
      [
        "upstream_skill_md_sha256",
        "ae96d59e4f575dbd28eb86b94a272adad34cd92271b4a8da2dd8cced1bbbf479",
      ],
      ["skills_lock_hash", reviewedLockHash],
      ["upstream_license_sha256", reviewedLicenseHash],
    ]) {
      expect(metadata.filter((line) => line.startsWith(`${key}:`))).toEqual([
        `${key}: ${value}`,
      ]);
    }

    const license = readFileSync(
      path.join(repoRoot, "docs/ai/skills/ui-sdk/LICENSE"),
    );

    expect(createHash("sha256").update(license).digest("hex")).toBe(
      reviewedLicenseHash,
    );

    for (const companion of [
      "ui-sdk-expert-review",
      "ui-sdk-unslop",
      "ui-sdk-write-code",
      "ui-sdk-write-docs",
    ]) {
      expect(skills[companion], companion).toMatchObject({
        source: "vercel-labs/ui",
        sourceType: "github",
        skillPath: `.agents/skills/${companion}/SKILL.md`,
      });
      expect(
        existsSync(
          path.join(repoRoot, "docs/ai/skills", companion, "SKILL.md"),
        ),
        companion,
      ).toBe(true);
      expect(
        readRepoFile(`docs/ai/skills/${companion}/SKILL.md`),
        companion,
      ).toContain("disable-model-invocation: true");
    }
  });

  it("pins the reviewed tstack council source without the rest of the pack", () => {
    const { skills } = readLock();

    const provenance = readRepoFile(
      "docs/ai/skills/council/references/upstream.md",
    );

    const reviewedLockHash =
      "3a914b86431aa5ac8c0a57ef732a714ad3445a713fda96f4dd7c6f6625db4c3c";

    const reviewedLicenseHash =
      "8095f9a9f97d074131f6a2ce09b952d12c18b36f09f4e5df0517c4e64e82c851";

    expect(skills.council).toMatchObject({
      source: "t3dotgg/tstack",
      sourceType: "github",
      skillPath: "skills/council/SKILL.md",
      computedHash: reviewedLockHash,
    });

    const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(
      provenance,
    )?.[1];

    expect(frontmatter).toBeDefined();
    const metadata = frontmatter?.split(/\r?\n/u) ?? [];

    for (const [key, value] of [
      ["reviewed_commit", "11e37a74d0a6868c121cd0910ab2b3bd9873b92a"],
      [
        "upstream_skill_md_sha256",
        "91cab56e85ca2ce2920961b50931573890e0513adbc5a60b33969b1e2501251c",
      ],
      ["skills_lock_hash", reviewedLockHash],
      ["upstream_license_sha256", reviewedLicenseHash],
    ]) {
      expect(metadata.filter((line) => line.startsWith(`${key}:`))).toEqual([
        `${key}: ${value}`,
      ]);
    }

    const license = readFileSync(
      path.join(repoRoot, "docs/ai/skills/council/LICENSE"),
    );

    expect(createHash("sha256").update(license).digest("hex")).toBe(
      reviewedLicenseHash,
    );

    for (const excluded of [
      "full-send",
      "full-stop",
      "sol-loop",
      "file-pr",
      "takeover",
      "babysit-pr",
      "modernize",
      "leaving-pr-comments",
    ]) {
      expect(Object.hasOwn(skills, excluded), excluded).toBe(false);
    }
  });

  it("pins moved GitHub skill paths and the Resend CLI source", () => {
    const { skills } = readLock();

    expect(skills.eve).toMatchObject({
      source: "vercel/eve",
      skillPath: "skills/eve/SKILL.md",
    });
    expect(skills["playwright-best-practices"]).toMatchObject({
      source: "currents-dev/playwright-best-practices-skill",
      skillPath: "playwright-best-practices/SKILL.md",
    });
    expect(skills["nestjs-best-practices"]).toMatchObject({
      source: "Kadajett/agent-nestjs-skills",
      skillPath: "skills/nestjs-best-practices/SKILL.md",
    });
    expect(skills["resend-cli"]).toMatchObject({
      source: "resend/resend-cli",
      skillPath: "skills/resend-cli/SKILL.md",
    });
    expect(skills["playwright-skill"]).toMatchObject({
      source: "testdino-hq/playwright-skill",
      skillPath: "SKILL.md",
    });
    expect(skills["create-agent"]).toMatchObject({
      source: "ikindacodes/ship-eve",
      skillPath: "skills/create-agent/SKILL.md",
    });
  });

  it("keeps promoted canonical copies and Core overlays without pack bloat", () => {
    expect(readRepoFile("docs/ai/skills/eve/SKILL.md")).toContain(
      "filesystem-first framework",
    );
    expect(readRepoFile("docs/ai/skills/eve/references/upstream.md")).toContain(
      "upstream_path: skills/eve/SKILL.md",
    );

    expect(
      readRepoFile(
        "docs/ai/skills/playwright-best-practices/references/upstream.md",
      ),
    ).toContain("upstream_path: playwright-best-practices/SKILL.md");

    expect(
      readRepoFile("docs/ai/skills/nestjs-best-practices/SKILL.md"),
    ).toContain("## This repository (Asymmetric-al/core)");
    expect(
      readRepoFile("docs/ai/skills/nestjs-best-practices/SKILL.md"),
    ).toContain("not a NestJS application");
    expect(
      existsSync(
        path.join(
          repoRoot,
          "docs/ai/skills/nestjs-best-practices/rules/_sections.md",
        ),
      ),
    ).toBe(true);
    expect(
      existsSync(
        path.join(repoRoot, "docs/ai/skills/nestjs-best-practices/.github"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(repoRoot, "docs/ai/skills/nestjs-best-practices/scripts"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(repoRoot, ".agents/skills/nestjs-best-practices/.github"),
      ),
    ).toBe(false);
    expect(
      existsSync(
        path.join(repoRoot, ".agents/skills/nestjs-best-practices/scripts"),
      ),
    ).toBe(false);

    const resendCli = readRepoFile("docs/ai/skills/resend-cli/SKILL.md");
    expect(resendCli).toContain("## This repository (Asymmetric-al/core)");
    expect(resendCli).toContain("### Triggers");
    expect(
      readRepoFile("docs/ai/skills/resend-cli/references/upstream.md"),
    ).toContain("198a52f10974ab7b45f58bde8a2c7bcaf993fce2");
    expect(
      readRepoFile("docs/ai/skills/resend-cli/references/upstream.md"),
    ).toContain("source_url: https://github.com/resend/resend-cli");

    expect(
      existsSync(path.join(repoRoot, "docs/ai/skills/playwright-skill")),
    ).toBe(false);
  });

  it("records the create-agent snapshot and NestJS routing", () => {
    const createAgentUpstream = readRepoFile(
      "docs/ai/skills/create-agent/references/upstream.md",
    );

    expect(createAgentUpstream).toContain("kept snapshot");
    expect(createAgentUpstream).toContain("no longer publishes");

    const routing = readRepoFile("docs/ai/rules/agent-skill-routing.md");
    expect(routing).toContain("docs/ai/skills/nestjs-best-practices/SKILL.md");
    expect(routing).toContain("kept snapshot");
  });

  it("keeps the bendc README wrapper current", () => {
    const upstream = readRepoFile(
      "docs/ai/skills/bendc-frontend-guidelines/references/upstream.md",
    );

    expect(upstream).toContain("last_reviewed: 2026-09-16");
  });

  it("keeps the Matt Pocock skill-authoring snapshot and drops the retired ones", () => {
    const snapshots = ["writing-great-skills"] as const;

    const retired = [
      "design-an-interface",
      "edit-article",
      "obsidian-vault",
      "qa",
      "request-refactor-plan",
      "ubiquitous-language",
    ] as const;

    const { skills } = readLock();
    const routing = readRepoFile("docs/ai/rules/agent-skill-routing.md");

    for (const name of snapshots) {
      const entry = skills[name];
      assert.isDefined(entry, name);
      expect(
        existsSync(path.join(repoRoot, "docs/ai/skills", name, "SKILL.md")),
        name,
      ).toBe(true);

      const upstream = readRepoFile(
        `docs/ai/skills/${name}/references/upstream.md`,
      );

      expect(upstream, name).toContain("kept snapshot");
      expect(upstream, name).toContain(entry.computedHash);
      expect(routing, name).toContain(`docs/ai/skills/${name}/SKILL.md`);
    }

    for (const name of retired) {
      expect(skills[name], name).toBeUndefined();
      expect(
        existsSync(path.join(repoRoot, "docs/ai/skills", name)),
        name,
      ).toBe(false);
      expect(routing, name).not.toContain(`docs/ai/skills/${name}/SKILL.md`);
    }

    expect(
      existsSync(
        path.join(repoRoot, "docs/ai/skills/writing-great-skills/GLOSSARY.md"),
      ),
    ).toBe(true);
    expect(skills["writing-for-agents"]).toBeUndefined();
    expect(
      existsSync(path.join(repoRoot, "docs/ai/skills/writing-for-agents")),
    ).toBe(false);
    expect(routing).toContain("writing-for-agents");
    expect(routing).toContain("not lockfile-managed");
  });
});
