import { execFileSync, spawnSync } from "node:child_process";

export function partitionTargets(root: string, paths: string[]) {
  const result = spawnSync(
    "git",
    ["check-ignore", "--no-index", "-z", "--stdin"],
    {
      cwd: root,
      encoding: "utf-8",
      input: paths.map((file) => `./${file}\0`).join(""),
      maxBuffer: 64 * 1024 * 1024,
      shell: false,
    },
  );

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0 && result.status !== 1) {
    throw new Error(result.stderr || "Cannot determine Git-ignored paths");
  }

  const matches = new Set(result.stdout.split("\0"));
  const included: string[] = [];
  const ignored: string[] = [];

  for (const file of paths) {
    (matches.has(`./${file}`) ? ignored : included).push(file);
  }

  return { included, ignored };
}

export function partiallyStaged(root: string, paths: string[]) {
  if (!paths.length) {
    return [];
  }

  const changed = execFileSync(
    "git",
    [
      "--literal-pathspecs",
      "--no-optional-locks",
      "status",
      "--porcelain=v1",
      "--no-renames",
      "--untracked-files=no",
      "-z",
      "--",
      ...paths,
    ],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  );

  return changed
    .split("\0")
    .filter(
      (entry) => entry !== "" && !entry.startsWith(" ") && entry[1] !== " ",
    )
    .map((entry) => entry.slice(3));
}
