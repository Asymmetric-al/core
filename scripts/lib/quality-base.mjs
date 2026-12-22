import { execFileSync } from "node:child_process";

export const DEFAULT_BASE = "origin/develop";
const PUSHED_REVISION = /^(?!0{40}$)[0-9a-f]{40}$/;
const NEW_BRANCH = /^0{40}$/;
const MAX_BUFFER = 256 * 1024 * 1024;

export function git(root, args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf-8",
    maxBuffer: MAX_BUFFER,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export function parseNameStatus(output) {
  const fields = output.split("\0");
  const changes = [];

  for (let index = 0; index < fields.length - 1;) {
    const status = fields[index] ?? "";

    if (status.startsWith("R") || status.startsWith("C")) {
      changes.push({
        status: status[0],
        from: fields[index + 1],
        file: fields[index + 2],
      });
      index += 3;
    } else {
      changes.push({ status: status[0], file: fields[index + 1] });
      index += 2;
    }
  }

  return changes;
}

function mergeBase(root, ref) {
  return git(root, ["merge-base", "--", ref, "HEAD"]).trim();
}

function resolveBase(root, requested, pushedFrom) {
  if (requested !== undefined) {
    try {
      return mergeBase(root, requested);
    } catch (error) {
      throw new Error(
        `Cannot find a merge base with ${requested}: ${String(error.stderr ?? error.message).trim()}`,
        { cause: error },
      );
    }
  }

  if (PUSHED_REVISION.test(pushedFrom ?? "")) {
    try {
      git(root, ["cat-file", "-e", `${pushedFrom}^{commit}`]);
    } catch (error) {
      throw new Error(
        `Cannot check this push: the revision before it (${pushedFrom}) is not in this checkout.`,
        { cause: error },
      );
    }

    return pushedFrom;
  }

  if (pushedFrom && !NEW_BRANCH.test(pushedFrom)) {
    throw new Error(
      `Cannot check this push: "${pushedFrom}" is not a revision.`,
    );
  }

  let base = null;

  try {
    base = mergeBase(root, DEFAULT_BASE);
  } catch {
    base = null;
  }

  if (
    pushedFrom &&
    (base === null || base === git(root, ["rev-parse", "HEAD"]).trim())
  ) {
    throw new Error(
      `Cannot check this push: it has no revision before it, and ${DEFAULT_BASE} gives no earlier revision to compare with.`,
    );
  }

  return base;
}

export function resolveQualityBase(
  root,
  { requested, pushedFrom, eventSha, requireBase },
) {
  if (eventSha && !PUSHED_REVISION.test(eventSha)) {
    throw new Error(`Invalid comparison revision: ${eventSha}`);
  }

  const base = eventSha
    ? resolveBase(root, undefined, eventSha)
    : resolveBase(root, requested, pushedFrom);

  if (base === null && requireBase) {
    throw new Error(
      `Cannot compare without a base. Fetch ${DEFAULT_BASE} or pass --base <git ref>.`,
    );
  }

  return base;
}
