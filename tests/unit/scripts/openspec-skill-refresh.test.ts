import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { assert, afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = process.cwd();
const roots: string[] = [];

const names = [
  "openspec",
  "openspec-explore",
  "openspec-propose",
  "openspec-update-change",
  "openspec-apply-change",
  "openspec-verify-change",
  "openspec-sync-specs",
  "openspec-archive-change",
];

function git(cwd: string, args: string[]) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf-8",
    env: Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
    ),
  });

  expect(result.status, result.stderr).toBe(0);

  return result.stdout.trim();
}

async function fixture(unreconciledVerify = false) {
  const temporaryRoot = path.join(repoRoot, ".tmp");
  await mkdir(temporaryRoot, { recursive: true });
  const root = await mkdtemp(path.join(temporaryRoot, "openspec-refresh-"));
  roots.push(root);
  const upstream = path.join(root, "upstream");
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await cp(
    path.join(repoRoot, "scripts/refresh-upstream-skills.mjs"),
    path.join(root, "scripts/refresh-upstream-skills.mjs"),
  );
  await cp(path.join(repoRoot, "scripts/lib"), path.join(root, "scripts/lib"), {
    recursive: true,
  });

  const manifest = z
    .object({ devDependencies: z.record(z.string(), z.string()) })
    .parse(
      JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf-8")),
    );

  const version = manifest.devDependencies["@fission-ai/openspec"];
  const entries: Record<string, { source: string; computedHash: string }> = {};

  for (const name of names) {
    const source = path.join(upstream, "skills", name);
    const canonical = path.join(root, "docs/ai/skills", name);
    await mkdir(source, { recursive: true });
    await mkdir(canonical, { recursive: true });
    await writeFile(
      path.join(source, "SKILL.md"),
      name === "openspec"
        ? `---
name: openspec
description: Starting point for OpenSpec fixture
allowed-tools: Bash(openspec:*), Bash(other:*)
license: MIT
---

Upstream workflow prose without a title.

Keep the upstream workflow body.

| The user wants to | Use |
| --- | --- |
| Plan a change | \`openspec-propose\` |
| Start one artifact | \`openspec-new-change\` |
| Bulk archive | \`openspec-bulk-archive-change\` |

- If the required skill is unavailable, stop at that step and tell the user which skill to add using \`openspec config profile\`, then \`openspec update\`. Do not substitute another workflow unless the user explicitly requests an alternative.

**If this project does not use OpenSpec**

If you picked this skill yourself and \`openspec list --json\` reports \`"root": null\`, set OpenSpec aside and answer the request normally. If the user asked for OpenSpec, offer to set it up with \`openspec init\`.
`
        : `---
name: ${name}
description: ${name === "openspec-update-change" ? "Update planning artifacts. If the user means the openspec update CLI command, which refreshes generated files, run that command instead. Never edits code." : "Refresh permission regression fixture"}
allowed-tools: Bash(openspec:*), Bash(other:*)
license: MIT
---

Upstream workflow prose without a title.

Keep the upstream workflow body.

**Store selection:** Discover a named store with \`openspec store list --json\` and keep \`--store <id>\` on commands.

**Project check:** Run \`openspec list --json\` with the selected store before writing. If no root exists, offer \`openspec init\` or an external store.

In both branches, never create the root as a side effect: do not run \`openspec init\` until the user asks for it, do not hand-create \`openspec/\` files, and do not let a command create it.

**Input**: A change name.

${unreconciledVerify && name === "openspec-verify-change" ? "Alternate verdict: Ready for archive." : ""}
${name === "openspec-update-change" ? 'Revise existing artifacts. If an artifact is missing, identify it and show the next ready artifact from `openspec status --change "<name>" --json`.\n\n- If the request changes the change\'s _intent_ rather than refining it, ask for a distinct unused name and recommend `openspec new change "<new-change-name>"`.\n- Everything done and implemented -> Review the completed work, then ask to archive this change.\n' : ""}
${name === "openspec-apply-change" ? "- If `missingArtifacts` is non-empty: show the missing artifacts and the recovery step from the CLI’s `instruction` field. Keep the selected store on any follow-up command.\n" : ""}

\`\`\`markdown
# Example spec title
\`\`\`
`,
    );

    if (name === "openspec") {
      await mkdir(path.join(source, "references"), { recursive: true });
      await writeFile(
        path.join(source, "references", "answers.md"),
        `# Answers to common questions

Check help (\`openspec <command> --help\`).

## Where things live

- \`openspec/config.yaml\`: the project's schema, \`context\` lines every agent reads, and per-artifact \`rules\`.

## Checking things

- What is in progress: \`openspec list\`.

## Setting things up

- Set up a project, or add an agent to it: \`openspec init\`.
- Refresh the skills after upgrading OpenSpec: \`openspec update\`.

### Set up checks and actions

Validate it with \`openspec lifecycle actions\`, adding \`--store <id>\` for a selected store.

## Stores

Run \`openspec store --help\` and pass \`--store <id>\`.

## Something is wrong

- Run \`openspec doctor\` and read what it reports.
- To tell the maintainers, use \`openspec feedback "<message>"\`.
`,
      );
      await writeFile(
        path.join(source, "references", "where-things-stand.md"),
        `# Where things stand

- \`openspec list --json\` lists the changes in progress.
- If the user names a store, add \`--store <id>\` to each of these. \`openspec store list --json\` lists the stores.

Say where things stand in a sentence or two, name the next step and the skill that does it, and offer to do it. Do not start it until they say so.
`,
      );
      await mkdir(path.join(canonical, "references"), { recursive: true });
      await writeFile(
        path.join(canonical, "references", "without-skills.md"),
        "old fallback",
      );
    }

    await writeFile(
      path.join(canonical, "SKILL.md"),
      `---
name: ${name}
allowed-tools: Bash(openspec:*), Bash(bun:*)
---

# Core workflow

<!-- CORE-OVERLAY-START -->

Use the repository's bun run openspec wrapper.

<!-- CORE-OVERLAY-END -->
`,
    );
    entries[name] = { source: "Fission-AI/OpenSpec", computedHash: "old" };
  }

  await writeFile(path.join(upstream, "LICENSE"), "MIT fixture license\n");
  git(upstream, ["init", "-b", "main"]);
  git(upstream, ["add", "."]);
  git(upstream, [
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-m",
    "Synthetic upstream fixture",
  ]);
  git(upstream, ["tag", `@fission-ai/openspec@${version}`]);
  const fixtureCommit = git(upstream, ["rev-parse", "HEAD"]);
  const scriptPath = path.join(root, "scripts/refresh-upstream-skills.mjs");
  const script = await readFile(scriptPath, "utf-8");
  const sourceRepo = 'repo: "https://github.com/Fission-AI/OpenSpec.git"';
  expect(script).toContain(sourceRepo);
  await writeFile(
    scriptPath,
    script
      .replace(sourceRepo, `repo: ${JSON.stringify(upstream)}`)
      .replace(
        /(ref: "@fission-ai\/openspec@[^"]+",\s*reviewedCommit: ")[a-f0-9]{40}"/,
        (_match, before: string) => `${before}${fixtureCommit}"`,
      ),
  );
  await writeFile(
    path.join(root, "skills-lock.json"),
    JSON.stringify({ version: 1, skills: entries }),
  );

  return root;
}

function refresh(root: string, expectedStatus = 0) {
  const result = spawnSync(
    process.execPath,
    ["scripts/refresh-upstream-skills.mjs", "--only=Fission-AI/OpenSpec"],
    {
      cwd: root,
      encoding: "utf-8",
      timeout: 30_000,
      env: Object.fromEntries(
        Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
      ),
    },
  );

  expect(result.status, result.stdout + result.stderr).toBe(expectedStatus);

  return result;
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

describe("OpenSpec skill refresh", () => {
  it("rejects an upstream archive verdict that bypasses Core's verification scope", async () => {
    const root = await fixture(true);
    const lock = path.join(root, "skills-lock.json");
    const before = await readFile(lock, "utf-8");
    const result = refresh(root, 1);
    expect(result.stderr).toContain(
      "Unsupported OpenSpec completion guidance in openspec-verify-change",
    );
    await expect(readFile(lock, "utf-8")).resolves.toBe(before);
  });

  it("retains Core wrapper permission, upstream permissions, overlays and final-byte hashes on repeated refresh", async () => {
    const root = await fixture();
    refresh(root);
    const first: string[] = [];
    const contents = new Map<string, string>();

    const lock = z
      .object({
        skills: z.record(z.string(), z.object({ computedHash: z.string() })),
      })
      .parse(
        JSON.parse(
          await readFile(path.join(root, "skills-lock.json"), "utf-8"),
        ),
      );

    for (const name of names) {
      const content = await readFile(
        path.join(root, "docs/ai/skills", name, "SKILL.md"),
        "utf-8",
      );

      first.push(content);
      contents.set(name, content);
      const allowed = /^allowed-tools:\s*(.+)$/m.exec(content)?.[1];
      expect(allowed).toContain("Bash(bun:*)");
      expect(allowed).toContain("Bash(openspec:*)");
      expect(allowed).toContain("Bash(other:*)");
      expect(content).toContain(
        "Use the repository's bun run openspec wrapper.",
      );
      expect(content).toContain("Keep the upstream workflow body.");
      expect(content).not.toContain("--store");
      expect(content).not.toContain("openspec store list");

      expect(content).not.toMatch(/\/openspec-(?:continue|new)-change/);
      const endOfFrontmatter = content.indexOf("\n---\n", 4) + 5;
      expect(content.indexOf("<!-- CORE-OVERLAY-START -->")).toBeLessThan(
        content.indexOf("Upstream workflow prose"),
      );
      expect(
        content
          .slice(endOfFrontmatter)
          .trimStart()
          .startsWith("<!-- CORE-OVERLAY-START -->"),
      ).toBe(true);
      expect(lock.skills[name]?.computedHash).toBe(
        createHash("sha256").update(content).digest("hex"),
      );
    }

    {
      const content = contents.get("openspec");
      assert.isDefined(content);
      expect(content).toContain("resume or update it rather than recreating");
      expect(content).toMatch(/^\| Plan a change\s*\| `openspec-propose`/m);
      expect(content).not.toMatch(
        /^\|.*`openspec-(?:new-change|bulk-archive-change)`/m,
      );
      expect(content).toContain(
        "only if a skill listed in the table is missing",
      );
      expect(content).not.toContain(
        "install it with `openspec config profile`",
      );
      expect(content).not.toContain("offer to set it up with `openspec init`");

      for (const refName of ["answers.md", "where-things-stand.md"]) {
        const refContent = await readFile(
          path.join(root, "docs/ai/skills/openspec/references", refName),
          "utf-8",
        );

        expect(refContent, refName).toContain("bun run openspec --");
        expect(refContent, refName).not.toContain("--store");
        expect(refContent, refName).not.toContain("openspec store list");
      }

      await expect(
        readFile(
          path.join(
            root,
            "docs/ai/skills/openspec/references/without-skills.md",
          ),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }

    for (const name of names.filter((skill) => skill !== "openspec")) {
      expect(contents.get(name)).toContain(
        "Core checkout containing its local",
      );
    }

    {
      const content = contents.get("openspec-update-change");
      assert.isDefined(content);
      const description = /^description: (.+)$/m.exec(content)?.[1];
      expect(description).not.toContain("run that command instead");
      expect(description).toContain("repository-safe");
      expect(content).toContain(
        'bun run openspec -- status --change "<name>" --json',
      );
      expect(content).toContain(
        'recommend `bun run openspec -- new change "<new-change-name>"`',
      );
      // Core archives only merged, accepted work, through its workflow.
      expect(content).toContain(
        "Once merged and accepted, use `openspec-archive-change`",
      );
      expect(content).not.toContain("suggest archiving with `openspec archive");
    }

    {
      const content = contents.get("openspec-apply-change");
      assert.isDefined(content);
      expect(content).toContain(
        "show the missing artifacts and the recovery step from the CLI’s `instruction` field.",
      );
      expect(content).not.toContain("selected store");
    }

    refresh(root);

    const second = await Promise.all(
      names.map((name) =>
        readFile(path.join(root, "docs/ai/skills", name, "SKILL.md"), "utf-8"),
      ),
    );

    expect(second).toEqual(first);
  }, 90_000);
});
