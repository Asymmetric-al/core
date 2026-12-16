import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { assert, describe, expect, it } from "vitest";
import { z } from "zod";

const repoRoot = process.cwd();

const read = (file: string) =>
  readFileSync(path.join(repoRoot, file), "utf-8").replaceAll("\r\n", "\n");

const installedRoot = "node_modules/@tanstack/oracles";
const routerPath = "docs/ai/skills/oracles/SKILL.md";
const provenancePath = "docs/ai/skills/oracles/references/upstream.md";
const rulebookPath = "docs/ai/rules/oracles.md";
const oraclePackages = ["@tanstack/oracles", "@tanstack/eslint-plugin-oracles"];

const manifest = z
  .object({
    scripts: z.record(z.string(), z.string()),
    devDependencies: z.record(z.string(), z.string()),
  })
  .parse(JSON.parse(read("package.json")));

function installedVersion(name: string) {
  return z
    .object({ version: z.string() })
    .parse(JSON.parse(read(`node_modules/${name}/package.json`))).version;
}

function shippedSkills() {
  const skillsDir = path.join(repoRoot, installedRoot, "skills");

  return readdirSync(skillsDir)
    .filter((name) => existsSync(path.join(skillsDir, name, "SKILL.md")))
    .sort();
}

function routedSkills(router: string) {
  const names = [
    ...router.matchAll(
      /node_modules\/@tanstack\/oracles\/skills\/([a-z0-9-]+)\/SKILL\.md/g,
    ),
  ].map(([, name]) => {
    assert.isDefined(name);

    return name;
  });

  return [...new Set(names)].sort();
}

function installedPathsNamedIn(text: string) {
  return [
    ...new Set(
      [...text.matchAll(/`(node_modules\/@tanstack\/[^`\s<>*]+)`/g)].map(
        (match) => match[1],
      ),
    ),
  ];
}

function rootScriptsNamedIn(text: string) {
  return [
    ...new Set(
      [...text.matchAll(/bun run ([a-z][a-z0-9:-]*)/g)].map(
        (match) => match[1],
      ),
    ),
  ];
}

describe("the oracles skill and the installed @tanstack/oracles release", () => {
  it("pins each oracle package to one exact version, and that version is the one installed", () => {
    for (const name of oraclePackages) {
      const pin = manifest.devDependencies[name];
      expect(pin, `${name} is a root devDependency`).toBeTypeOf("string");
      expect(pin, `${name} is pinned exactly, with no range`).toMatch(
        /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/,
      );
      expect(
        installedVersion(name),
        `${name} installed differs from its pin; run bun install --frozen-lockfile`,
      ).toBe(pin);
    }
  });

  it("records the pinned release as the one its guidance was reviewed against", () => {
    const provenance = read(provenancePath);

    const recorded = /^npm_package: "(@tanstack\/oracles@[^"]+)"$/m.exec(
      provenance,
    )?.[1];

    expect(
      recorded,
      "an upgrade of the pin re-reads the installed skills and updates the provenance in the same change",
    ).toBe(
      `@tanstack/oracles@${manifest.devDependencies["@tanstack/oracles"]}`,
    );
  });

  it("routes to exactly the skills the installed release ships", () => {
    const shipped = shippedSkills();
    expect(
      shipped.length,
      "the installed release ships skills",
    ).toBeGreaterThan(0);
    expect(
      routedSkills(read(routerPath)),
      "the router names a skill the release does not ship, or misses one it ships",
    ).toEqual(shipped);
  });

  it("names only installed files that exist", () => {
    for (const file of [routerPath, rulebookPath]) {
      const named = installedPathsNamedIn(read(file));
      expect(
        named.length,
        `${file} points into the installed package`,
      ).toBeGreaterThan(0);

      for (const installed of named) {
        assert.isDefined(installed);
        expect(
          existsSync(path.join(repoRoot, installed)),
          `${file} names ${installed}`,
        ).toBe(true);
      }
    }
  });

  it("tells a checkout with no installed packages to install with the frozen lockfile before reading the installed guidance", () => {
    const router = read(routerPath);
    const install = router.indexOf("bun install --frozen-lockfile");

    const firstInstalledSkill = router.search(
      /node_modules\/@tanstack\/oracles\/skills\/[a-z0-9-]+\/SKILL\.md/,
    );

    expect(install).toBeGreaterThan(-1);
    expect(firstInstalledSkill).toBeGreaterThan(install);
  });

  it("names only commands the root package.json declares", () => {
    for (const file of [routerPath, rulebookPath]) {
      const named = rootScriptsNamedIn(read(file));
      expect(named, `${file} names the three oracle commands`).toEqual(
        expect.arrayContaining([
          "test:oracles",
          "oracles:gaps",
          "verify:oracles",
        ]),
      );

      for (const script of named) {
        assert.isDefined(script);
        expect(
          Object.hasOwn(manifest.scripts, script),
          `${file} names bun run ${script}`,
        ).toBe(true);
      }
    }
  });

  it("is reachable from the root router, the rulebook and the skill catalog", () => {
    expect(read(routerPath)).toMatch(/^---\nname: oracles\n/);
    expect(read(routerPath)).toContain(rulebookPath);
    expect(read("AGENTS.md")).toContain(`\`${rulebookPath}\``);
    expect(read(rulebookPath)).toContain(routerPath);
    expect(read("docs/ai/rules/agent-skill-routing.md")).toContain(routerPath);
  });
});
