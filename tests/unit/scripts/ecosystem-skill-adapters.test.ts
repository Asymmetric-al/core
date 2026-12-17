import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = process.cwd();
const temporaryRoots: string[] = [];
const guidancePath = "scripts/refresh-overlays/ecosystem-core-guidance.json";
const overlaysPath = "scripts/refresh-overlays/ecosystem-core-overlays.json";

// The vercel/next.js skills whose Core overlay sync restores after a reinstall.
const nextOverlaySkills = [
  "next-bundle-optimizer",
  "next-cache-components-adoption",
  "next-partial-prefetching-adoption",
  "next-partial-prefetching-optimizer",
] as const;

async function put(root: string, relativePath: string, content: string) {
  const target = path.join(root, relativePath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

async function fixture() {
  await mkdir(path.join(repoRoot, ".tmp"), { recursive: true });

  const root = await mkdtemp(
    path.join(repoRoot, ".tmp", "ecosystem-adapters-"),
  );

  temporaryRoots.push(root);
  await mkdir(path.join(root, "scripts"));
  await cp(
    path.join(repoRoot, "scripts/sync-agent-skills.mjs"),
    path.join(root, "scripts/sync-agent-skills.mjs"),
  );
  await cp(path.join(repoRoot, "scripts/lib"), path.join(root, "scripts/lib"), {
    recursive: true,
  });

  for (const relativePath of [
    guidancePath,
    overlaysPath,
    "scripts/refresh-overlays/shadcn-ui-data-table.json",
  ]) {
    await put(
      root,
      relativePath,
      await readFile(path.join(repoRoot, relativePath), "utf-8"),
    );
  }

  await put(
    root,
    "docs/ai/skills/fixture/SKILL.md",
    "---\nname: fixture\ndescription: Fixture\n---\n",
  );

  const overlays = z
    .object({
      skills: z.array(
        z.object({ name: z.string(), upstreamFrontmatter: z.string() }),
      ),
      prefixes: z.array(z.object({ path: z.string() })),
    })
    .parse(JSON.parse(await readFile(path.join(root, overlaysPath), "utf-8")));

  const guidance = z
    .object({
      replacements: z.array(
        z.object({ path: z.string(), upstream: z.string(), core: z.string() }),
      ),
    })
    .parse(JSON.parse(await readFile(path.join(root, guidancePath), "utf-8")));

  for (const skill of overlays.skills) {
    await put(
      root,
      `.agents/skills/${skill.name}/SKILL.md`,
      `${skill.upstreamFrontmatter}\n\n# Reinstalled upstream skill\n`,
    );
  }

  for (const replacement of guidance.replacements) {
    const relativePath = `.agents/skills/${replacement.path}`;
    const target = path.join(root, relativePath);
    const original = existsSync(target) ? await readFile(target, "utf-8") : "";

    if (!original.includes(replacement.upstream)) {
      await put(root, relativePath, `${original}\n${replacement.upstream}\n`);
    }
  }

  for (const prefix of overlays.prefixes) {
    const relativePath = `.agents/skills/${prefix.path}`;

    if (!existsSync(path.join(root, relativePath))) {
      await put(root, relativePath, "# Reinstalled upstream reference\n");
    }
  }

  // AL-2715 repairs: reinstall the real reviewed entrypoints with every Core
  // replacement reverted to its upstream text.
  for (const name of ["playwright-skill", "next-dev-loop", "agent-browser"]) {
    let skill = await readFile(
      path.join(repoRoot, ".agents/skills", name, "SKILL.md"),
      "utf-8",
    );

    for (const replacement of guidance.replacements.filter(
      (entry) => entry.path === `${name}/SKILL.md`,
    )) {
      expect(skill).toContain(replacement.core);
      skill = skill.replace(replacement.core, replacement.upstream);
    }

    await put(root, `.agents/skills/${name}/SKILL.md`, skill);
  }

  // Exercise the existing Base UI adapter with its real reviewed example.
  let table = await readFile(
    path.join(repoRoot, ".agents/skills/shadcn-ui/examples/data-table.tsx"),
    "utf-8",
  );

  const tableReplacements = z
    .array(z.object({ upstream: z.string(), core: z.string() }))
    .parse(
      JSON.parse(
        await readFile(
          path.join(root, "scripts/refresh-overlays/shadcn-ui-data-table.json"),
          "utf-8",
        ),
      ),
    );

  for (const replacement of tableReplacements) {
    expect(table).toContain(replacement.core);
    table = table.replace(replacement.core, replacement.upstream);
  }

  // Revert every table repair to exercise the real pinned upstream shape.
  for (const replacement of guidance.replacements.filter(
    (entry) => entry.path === "shadcn-ui/examples/data-table.tsx",
  )) {
    expect(table).toContain(replacement.core);
    table = table.replace(replacement.core, replacement.upstream);
  }

  await put(root, ".agents/skills/shadcn-ui/examples/data-table.tsx", table);

  let auth = await readFile(
    path.join(repoRoot, ".agents/skills/shadcn-ui/examples/auth-layout.tsx"),
    "utf-8",
  );

  for (const replacement of guidance.replacements.filter(
    (entry) => entry.path === "shadcn-ui/examples/auth-layout.tsx",
  )) {
    expect(auth).toContain(replacement.core);
    auth = auth.replace(replacement.core, replacement.upstream);
  }

  await put(root, ".agents/skills/shadcn-ui/examples/auth-layout.tsx", auth);

  // Current official shadcn source imports cn from its package. Core owns it
  // in the existing shared UI helper, and every runtime must retain that seam.
  await put(
    root,
    ".agents/skills/shadcn/SKILL.md",
    `---\nname: shadcn\ndescription: Fixture\n---\n\n- **Toast follows the project base.** Use \`toast\` from the \`toast\` component for\n  Base UI projects. Use \`toast()\` from \`sonner\` for Radix and React Aria\n  projects.\n${guidance.replacements
      .filter((entry) => entry.path === "shadcn/SKILL.md")
      .map((entry) => `\n${entry.upstream}\n`)
      .join("")}`,
  );
  await put(
    root,
    ".agents/skills/shadcn/rules/styling.md",
    '# Styling\n\n```tsx\nimport { cn } from "cn"\n\n<div className={cn("flex", active && "bg-primary")} />\n```\n',
  );

  // Neither package lifecycle hooks nor vendor executables belong to sync.
  await put(
    root,
    ".agents/skills/api-design-principles/package.json",
    JSON.stringify({
      scripts: {
        preinstall:
          "node -e \"require('fs').writeFileSync('IMPORTED_CODE_RAN','bad')\"",
      },
    }),
  );
  await put(
    root,
    ".agents/skills/api-design-principles/vendor-check.cjs",
    "require('fs').writeFileSync('IMPORTED_CODE_RAN','bad');\n",
  );

  return { root, skills: overlays.skills };
}

function run(root: string) {
  return spawnSync(process.execPath, ["scripts/sync-agent-skills.mjs"], {
    cwd: root,
    encoding: "utf-8",
  });
}

afterEach(async () => {
  for (const root of temporaryRoots.splice(0)) {
    await rm(root, { recursive: true, force: true });
  }
});

describe("ecosystem Core adapters through skills:sync", () => {
  it("restores the installed cn helper and verifies the shared Tailwind v4 workspace after a raw reinstall", async () => {
    const { root } = await fixture();
    const synced = run(root);
    expect(synced.status, synced.stdout + synced.stderr).toBe(0);
    const project = path.join(root, "setup-project");
    await put(project, "packages/ui/components.json", "{}\n");
    await put(
      project,
      "packages/ui/styles/globals.css",
      '@import "tailwindcss";\n:root { --background: white; }\n',
    );
    await mkdir(path.join(project, "packages/ui/components/shadcn"), {
      recursive: true,
    });
    await put(
      project,
      "packages/ui/package.json",
      JSON.stringify({
        dependencies: {
          react: "19",
          tailwindcss: "4",
          cn: "0.4.0",
          "class-variance-authority": "1",
          "tw-animate-css": "1",
        },
      }),
    );

    const script = path.join(
      root,
      ".agents/skills/shadcn-ui/scripts/verify-setup.sh",
    );

    for (const source of [
      'export { cn } from "cn";\n',
      "export { cn } from '@asym/ui/lib/utils';\n",
    ]) {
      await put(project, "packages/ui/lib/utils.ts", source);

      const result = spawnSync("bash", [script], {
        cwd: project,
        encoding: "utf-8",
      });

      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stdout).toContain("cn() utility function present");
      expect(result.stdout).toContain("Tailwind v4 CSS configuration found");
      expect(result.stdout).not.toContain("cnfast");
    }

    const tailwind = await readFile(
      path.join(
        root,
        ".agents/skills/tailwind-design-system/references/details.md",
      ),
      "utf-8",
    );

    expect(tailwind).toContain('import { cn } from "cn";');
    expect(tailwind).toContain("export { cn };");
    await put(
      project,
      "packages/ui/lib/utils.ts",
      'export { cn } from "cnfast";\n',
    );

    const invalid = spawnSync("bash", [script], {
      cwd: project,
      encoding: "utf-8",
    });

    expect(invalid.status).toBe(1);
    expect(invalid.stdout).toContain("cn() utility function missing");

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      for (const relative of [
        "shadcn-ui/SKILL.md",
        "shadcn-ui/resources/setup-guide.md",
        "tailwind-design-system/references/details.md",
      ]) {
        const content = await readFile(
          path.join(root, runtime, "skills", relative),
          "utf-8",
        );

        expect(content).toContain('from "cn"');
        expect(content).not.toContain("cnfast");
      }
    }
  });

  it("restores all reviewed overlays, aliases, policies, and helper repairs after reinstall without executing vendor code", async () => {
    const { root, skills } = await fixture();
    const result = run(root);
    expect(result.status, result.stdout + result.stderr).toBe(0);

    for (const skill of skills) {
      for (const runtime of [".agents", ".cursor", ".claude"]) {
        const content = await readFile(
          path.join(root, runtime, "skills", skill.name, "SKILL.md"),
          "utf-8",
        );

        expect(content, `${runtime}/${skill.name}`).toContain(
          "<!-- CORE-OVERLAY-START -->",
        );
        expect(content, `${runtime}/${skill.name}`).toContain(
          "<!-- CORE-OVERLAY-END -->",
        );
      }
    }

    const read = (relativePath: string) =>
      readFile(path.join(root, ".agents/skills", relativePath), "utf-8");

    await expect(read("use-dom/SKILL.md")).resolves.toContain(
      "\nname: use-dom\n",
    );
    await expect(read("use-dom/agents/openai.yaml")).resolves.toContain(
      "$use-dom",
    );
    await expect(read("interface-design/SKILL.md")).resolves.toContain(
      "disable-model-invocation: true",
    );
    await expect(
      read("interface-design/agents/openai.yaml"),
    ).resolves.toContain("allow_implicit_invocation: false");
    await expect(
      read("api-design-principles/assets/rest-api-template.py"),
    ).resolves.toContain(
      "detail_dict = detail if isinstance(detail, dict) else None",
    );
    await expect(
      read("skill-creator/eval-viewer/generate_review.py"),
    ).resolves.toContain('json.dumps(embedded).replace("<", "\\\\u003c")');

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      const table = await readFile(
        path.join(root, runtime, "skills/shadcn-ui/examples/data-table.tsx"),
        "utf-8",
      );

      expect(table).not.toContain("asChild");
      expect(table).toContain("    type ColumnDef,");
      expect(table).toContain("    type ColumnFiltersState,");
      expect(table).toContain("    type SortingState,");
      expect(table).toContain("justify-end gap-x-2 py-4");

      const auth = await readFile(
        path.join(root, runtime, "skills/shadcn-ui/examples/auth-layout.tsx"),
        "utf-8",
      );

      expect(auth).not.toContain("space-y-");
      expect(
        auth.match(/CardContent className="flex flex-col gap-4"/g),
      ).toHaveLength(2);
      expect(auth.match(/div className="flex flex-col gap-2"/g)).toHaveLength(
        6,
      );
      expect(
        auth.match(/CardFooter className="flex flex-col gap-y-4"/g),
      ).toHaveLength(2);
    }

    await expect(read("lint-and-validate/SKILL.md")).resolves.not.toContain(
      "npm audit",
    );
    await expect(read("lint-and-validate/SKILL.md")).resolves.not.toContain(
      "--fix",
    );
    await expect(read("typescript-expert/SKILL.md")).resolves.not.toContain(
      "bundle:",
    );
    await expect(read("typescript-expert/SKILL.md")).resolves.toContain(
      "bun run typecheck",
    );

    for (const runtime of [".agents", ".cursor", ".claude"]) {
      const styling = await readFile(
        path.join(root, runtime, "skills/shadcn/rules/styling.md"),
        "utf-8",
      );

      expect(styling).toContain('import { cn } from "@asym/ui/lib/utils"');
      expect(styling).not.toContain('import { cn } from "cn"');
      expect(styling).toContain('cn("flex", active && "bg-primary")');

      const skill = (name: string) =>
        readFile(path.join(root, runtime, "skills", name, "SKILL.md"), "utf-8");

      await expect(skill("playwright-skill")).resolves.toMatch(
        /^description: "Current Playwright .*"$/m,
      );
      const shadcn = await skill("shadcn");
      expect(shadcn).not.toContain("!`npx shadcn@latest info --json`");
      expect(shadcn).toContain("`bunx shadcn info --json` from `packages/ui`");
      expect(shadcn).not.toContain("The injected project context");
      expect(shadcn).not.toContain("already injected above");
      expect(shadcn).toContain(
        "The project context that command returns contains these key fields:",
      );
      await expect(skill("agent-browser")).resolves.toContain(
        "Bash(npx agent-browser:*), Bash(bunx agent-browser:*)\n",
      );

      for (const name of ["next-dev-loop", "agent-browser"]) {
        const text = await skill(name);
        expect(text, name).not.toMatch(/npm i(?:nstall)? -g agent-browser/);
        expect(text, name).toContain("bunx agent-browser");
      }

      await expect(skill("agent-browser")).resolves.not.toContain(
        "Prefer agent-browser over any built-in browser automation",
      );
    }

    expect(existsSync(path.join(root, "IMPORTED_CODE_RAN"))).toBe(false);

    const first = await read("use-dom/SKILL.md");
    const again = run(root);
    expect(again.status, again.stdout + again.stderr).toBe(0);
    await expect(read("use-dom/SKILL.md")).resolves.toBe(first);
    expect(existsSync(path.join(root, "IMPORTED_CODE_RAN"))).toBe(false);
  });

  it("restores each vercel/next.js Core overlay byte for byte over the raw upstream entrypoint", async () => {
    const { root } = await fixture();

    const lock = z
      .object({
        skills: z.record(z.string(), z.object({ computedHash: z.string() })),
      })
      .parse(
        JSON.parse(
          await readFile(path.join(repoRoot, "skills-lock.json"), "utf-8"),
        ),
      );

    const start = "<!-- CORE-OVERLAY-START -->";
    const end = "<!-- CORE-OVERLAY-END -->";
    const installed = new Map<string, string>();

    for (const name of nextOverlaySkills) {
      const current = await readFile(
        path.join(repoRoot, ".agents/skills", name, "SKILL.md"),
        "utf-8",
      );

      installed.set(name, current);
      // The overlay sits between the frontmatter and the untouched upstream
      // body, so removing it must give back the raw upstream the lock records.
      const from = current.indexOf(start);
      const to = current.indexOf(end) + end.length;
      expect(from, name).toBeGreaterThan(0);
      expect(current.slice(to, to + 2), name).toBe("\n\n");
      const upstream = current.slice(0, from) + current.slice(to + 2);
      expect(createHash("sha256").update(upstream).digest("hex"), name).toBe(
        lock.skills[name]?.computedHash,
      );
      await put(root, `.agents/skills/${name}/SKILL.md`, upstream);
    }

    const result = run(root);
    expect(result.status, result.stdout + result.stderr).toBe(0);

    for (const name of nextOverlaySkills) {
      for (const runtime of [".agents", ".cursor", ".claude"]) {
        await expect(
          readFile(
            path.join(root, runtime, "skills", name, "SKILL.md"),
            "utf-8",
          ),
          `${runtime}/${name}`,
        ).resolves.toBe(installed.get(name));
      }
    }
  });

  it("rejects malformed markers before publishing any planned adapter changes", async () => {
    const { root } = await fixture();
    const skillPath = ".agents/skills/api-design-principles/SKILL.md";

    const assetPath =
      ".agents/skills/api-design-principles/assets/rest-api-template.py";

    const skill = await readFile(path.join(root, skillPath), "utf-8");
    const asset = await readFile(path.join(root, assetPath), "utf-8");
    await put(root, skillPath, `${skill}\n<!-- CORE-OVERLAY-START -->\n`);
    const result = run(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Malformed Core overlay markers");
    await expect(readFile(path.join(root, skillPath), "utf-8")).resolves.toBe(
      `${skill}\n<!-- CORE-OVERLAY-START -->\n`,
    );
    await expect(readFile(path.join(root, assetPath), "utf-8")).resolves.toBe(
      asset,
    );
  });

  it("rejects unknown required source text without partially publishing earlier fixes", async () => {
    const { root } = await fixture();

    const assetPath =
      ".agents/skills/api-design-principles/assets/rest-api-template.py";

    const asset = await readFile(path.join(root, assetPath), "utf-8");
    await put(
      root,
      ".agents/skills/shadcn-ui/README.md",
      "# Unexpected upstream revision\n",
    );
    const result = run(root);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain(
      "Core ecosystem adapter no longer matches shadcn-ui/README.md",
    );
    await expect(readFile(path.join(root, assetPath), "utf-8")).resolves.toBe(
      asset,
    );
  });

  it("keeps minimal sync fixtures compatible when both optional configs are absent", async () => {
    const { root } = await fixture();
    await rm(path.join(root, guidancePath));
    await rm(path.join(root, overlaysPath));
    const result = run(root);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    await expect(
      readFile(
        path.join(root, ".agents/skills/api-design-principles/SKILL.md"),
        "utf-8",
      ),
    ).resolves.not.toContain("<!-- CORE-OVERLAY-START -->");
  });
});
