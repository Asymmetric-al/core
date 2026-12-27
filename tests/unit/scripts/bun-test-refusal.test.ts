import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const roots: string[] = [];

async function checkout() {
  await mkdir(path.join(repoRoot, ".tmp"), { recursive: true });
  const root = await mkdtemp(path.join(repoRoot, ".tmp/bun-test-refusal-"));
  roots.push(root);
  await mkdir(path.join(root, "tests/setup"), { recursive: true });

  for (const file of ["bunfig.toml", "tests/setup/refuse-bun-test.mjs"]) {
    if (existsSync(path.join(repoRoot, file))) {
      await cp(path.join(repoRoot, file), path.join(root, file));
    }
  }

  await writeFile(path.join(root, "package.json"), '{"name":"refusal"}\n');

  for (const file of ["one.test.ts", "two.test.ts"]) {
    await writeFile(
      path.join(root, "tests", file),
      'import { writeFileSync } from "node:fs";\nwriteFileSync("STARTED", "");\ntest("a", () => {});\n',
    );
  }

  await writeFile(path.join(root, "ordinary.ts"), 'console.log("ran");\n');

  return root;
}

function bun(root: string, args: string[]) {
  return spawnSync("bun", args, {
    cwd: root,
    encoding: "utf-8",
    timeout: 20_000,
  });
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  );
});

describe("bun test", () => {
  it.each([
    { args: ["test"], asked: "everything" },
    { args: ["test", "--version"], asked: "its version" },
    { args: ["test", "tests/one.test.ts"], asked: "one file" },
  ])("starts no test when asked for $asked", async ({ args }) => {
    const root = await checkout();

    const result = bun(root, args);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("bun run test:unit");
    expect(existsSync(path.join(root, "STARTED"))).toBe(false);
  });

  it("leaves bun's other commands alone", async () => {
    const root = await checkout();

    const result = bun(root, ["run", "ordinary.ts"]);

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("ran\n");
  });
});
