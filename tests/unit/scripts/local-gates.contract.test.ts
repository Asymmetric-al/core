import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

const PACKAGE_JSON_PATH = "package.json";

const manifestSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  devDependencies: z.record(z.string(), z.string()).optional(),
  workspaces: z.array(z.string()).optional(),
});

type Manifest = z.infer<typeof manifestSchema>;

function readManifest(directory: string) {
  return manifestSchema.parse(
    JSON.parse(
      readFileSync(path.posix.join(directory, PACKAGE_JSON_PATH), "utf-8"),
    ),
  );
}

function manifestDirectories(patterns: string[]) {
  const directories = patterns.flatMap((pattern) => {
    if (!pattern.endsWith("/*")) {
      return [pattern];
    }

    const parent = pattern.slice(0, -2);

    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`);
  });

  return [".", ...new Set(directories)].filter((directory) =>
    existsSync(path.posix.join(directory, PACKAGE_JSON_PATH)),
  );
}

function commands(script: string) {
  return script.split(/&&|\|\||;|\|/u).map((segment) =>
    segment
      .trim()
      .split(/\s+/u)
      .filter((token) => !/^[A-Z][A-Z0-9_]*=/u.test(token)),
  );
}

function bunRunTarget(directory: string, tokens: string[]) {
  const start = tokens.findIndex(
    (token, index) => token === "bun" && tokens[index + 1] === "run",
  );

  if (start === -1) {
    return null;
  }

  let cwd = directory;
  let index = start + 2;

  while (tokens[index]?.startsWith("-")) {
    if (tokens[index] === "--cwd") {
      cwd = path.posix.join(directory, tokens[index + 1] ?? "");
      index += 2;
    } else {
      index += 1;
    }
  }

  return { cwd, name: tokens[index] ?? "" };
}

function startedFile(tokens: string[]) {
  const [program, ...rest] = tokens;

  if (program !== "node" && program !== "bun" && program !== "bash") {
    return null;
  }

  const target = rest.find((token) => !token.startsWith("-"));

  return target?.includes("/") ? target : null;
}

function providesTool(manifest: Manifest, name: string) {
  return (
    manifest.dependencies?.[name] !== undefined ||
    manifest.devDependencies?.[name] !== undefined
  );
}

describe("local gates contract", () => {
  const packageJson = z
    .object({ scripts: z.record(z.string(), z.string()) })
    .parse(JSON.parse(readFileSync(PACKAGE_JSON_PATH, "utf-8")));

  const manifests = new Map(
    manifestDirectories(readManifest(".").workspaces ?? []).map((directory) => [
      directory,
      readManifest(directory),
    ]),
  );

  const scripts = [...manifests].flatMap(([directory, manifest]) =>
    Object.entries(manifest.scripts ?? {}).map(([name, script]) => ({
      directory,
      name,
      script,
    })),
  );

  it("keeps bun run check as lint, typecheck, test:unit, then verify:down-sql-ownership", () => {
    expect(packageJson.scripts.check).toBe(
      "bun run lint && bun run typecheck && bun run test:unit && bun run verify:down-sql-ownership",
    );
  });

  it("wires ci:preflight to the preflight verifier script", () => {
    expect(packageJson.scripts["ci:preflight"]).toBe(
      "node scripts/verify/ci-preflight.mjs",
    );
  });

  it("exposes per-app lint and typecheck scripts for donor and missionary", () => {
    expect(packageJson.scripts["lint:donor"]).toContain("@asym/donor");
    expect(packageJson.scripts["lint:missionary"]).toContain(
      "@asym/missionary-app",
    );
    expect(packageJson.scripts["typecheck:donor"]).toContain("@asym/donor");
    expect(packageJson.scripts["typecheck:missionary"]).toContain(
      "@asym/missionary-app",
    );
  });

  it("reads the root and every workspace manifest", () => {
    expect(manifests.size).toBeGreaterThan(10);
    expect([...manifests.keys()]).toEqual(
      expect.arrayContaining([".", "apps/admin", "packages/missionary"]),
    );
  });

  it("names, in every bun run of a root or workspace script, a script of that manifest or a tool it declares", () => {
    const dangling = scripts.flatMap(({ directory, name, script }) =>
      commands(script).flatMap((tokens) => {
        const target = bunRunTarget(directory, tokens);

        if (target === null) {
          return [];
        }

        const owner = manifests.get(target.cwd);

        return owner?.scripts?.[target.name] !== undefined ||
          (owner !== undefined && providesTool(owner, target.name))
          ? []
          : [`${directory} ${name}: bun run ${target.name} in ${target.cwd}`];
      }),
    );

    expect(dangling).toEqual([]);
  });

  it("starts only files that exist when a root or workspace script runs node, bun or bash on a path", () => {
    const missing = scripts.flatMap(({ directory, name, script }) =>
      commands(script).flatMap((tokens) => {
        const file = startedFile(tokens);

        return file === null || existsSync(path.posix.join(directory, file))
          ? []
          : [`${directory} ${name}: ${file}`];
      }),
    );

    expect(missing).toEqual([]);
  });
});
