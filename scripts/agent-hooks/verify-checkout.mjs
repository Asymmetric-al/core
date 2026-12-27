import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { qualityToolProblems } from "../lib/quality-tools.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

function checkFile(name, mode) {
  const target = path.join(root, name);

  try {
    accessSync(target, mode);
    const file = statSync(target);

    return file.isFile() && file.size > 0;
  } catch {
    return false;
  }
}

function checkoutProblems() {
  const problems = qualityToolProblems();

  const hooks = spawnSync("git", ["rev-parse", "--git-path", "hooks"], {
    cwd: root,
    encoding: "utf-8",
  });

  if (
    hooks.status !== 0 ||
    path.resolve(root, hooks.stdout.trim()) !== path.join(root, ".husky/_")
  ) {
    problems.push(
      "Git must resolve core.hooksPath to this checkout's .husky/_ directory.",
    );
  }

  if (process.env.HUSKY === "0") {
    problems.push("HUSKY=0 disables the Git hooks.");
  }

  for (const name of ["pre-commit", "pre-push"]) {
    if (!checkFile(`.husky/_/${name}`, constants.R_OK | constants.X_OK)) {
      problems.push(`Missing or non-executable .husky/_/${name}.`);
    }

    if (!checkFile(`.husky/${name}`, constants.R_OK)) {
      problems.push(`Missing or unreadable .husky/${name}.`);
    }
  }

  if (!checkFile(".husky/_/h", constants.R_OK)) {
    problems.push("Missing or unreadable Husky dispatcher .husky/_/h.");
  }

  return problems;
}

if (invokedDirectly(import.meta.url)) {
  const problems = checkoutProblems();

  if (problems.length) {
    console.error(problems.join("\n"));
    console.error(
      "Check your Git settings and run bun install --frozen-lockfile in this checkout.",
    );
    process.exitCode = 1;
  } else {
    console.log(
      "Quality tools match package.json. Git resolves .husky/_ and both hook launchers are executable.",
    );
  }

  const mode = process.env.ASYM_EDIT_HOOK;

  if (mode === "off" || mode === "format") {
    console.log(`ASYM_EDIT_HOOK=${mode} disables edit-time lint feedback.`);
  }

  console.log(
    "Check hook delivery in your agent. For edits without feedback run bun run format:check <paths> and, for JS/TS, bun run lint:fast -- <paths>.",
  );
}
