import { execFileSync } from "node:child_process";
import path from "node:path/posix";
import { parseArgs, TextDecoder } from "node:util";

const policyFile = "docs/ai/rules/review-risk.json";
const utf8 = new TextDecoder("utf-8", { fatal: true });

const git = (...args) =>
  execFileSync("git", args, {
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

const text = (...args) => utf8.decode(git(...args));

const revision = (ref) =>
  text("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();

const words = (source) => source.match(/[\w@.:/-]+/g) ?? [];

function workflowDependencies(base) {
  const files = text("ls-tree", "-rz", "--name-only", base).split("\0");
  const scripts = new Map();
  const tokens = new Set();

  function add(source, directory) {
    for (const word of words(source)) {
      tokens.add(word);

      if (directory) {
        tokens.add(path.join(directory, word));
      }
    }
  }

  for (const file of files) {
    if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(file)) {
      add(text("show", base + ":" + file), "");
    } else if (path.basename(file) === "package.json") {
      const manifest = JSON.parse(text("show", base + ":" + file));

      for (const [name, body] of Object.entries(manifest.scripts ?? {})) {
        if (!scripts.has(name)) {
          scripts.set(name, []);
        }

        scripts.get(name).push({ body, directory: path.dirname(file) });
      }
    }
  }

  for (const name of tokens) {
    if (!scripts.has(name)) {
      continue;
    }

    for (const { body, directory } of scripts.get(name)) {
      add(body, directory);
    }
  }

  return (file) =>
    tokens.has(file) ||
    tokens.has("./" + file) ||
    tokens.has(path.basename(file));
}

function plainProse(body, guarded) {
  return (
    body.trim() && /^[\p{L}\p{N}\s.,’'"!?()-]+$/u.test(body) && !guarded(body)
  );
}

function pngIllustration(id) {
  const data = git("cat-file", "blob", id);

  return (
    data.subarray(0, 16).toString("hex") ===
      "89504e470d0a1a0a0000000d49484452" &&
    data.subarray(-12).toString("hex") === "0000000049454e44ae426082"
  );
}

function classify(file, modes, blobs, policy, dependency) {
  if (file.startsWith(".github/workflows/")) {
    return ["HIGH", "workflow definition"];
  }

  if (dependency(file)) {
    return ["HIGH", "base workflow dependency"];
  }

  const guarded = (value) =>
    policy.guardedTerms.some((term) =>
      value.toLowerCase().includes(term.toLowerCase()),
    );

  if (
    policy.protectedPaths.some((prefix) => file.startsWith(prefix)) ||
    guarded(file)
  ) {
    return ["HIGH", "protected path or term"];
  }

  if (modes.every((mode) => ["000000", "100644"].includes(mode))) {
    if (
      /^docs\/(?:guide|guides\/(?:[a-z0-9-]+\/)*[a-z0-9-]+)\.md$/.test(file) &&
      blobs.every((id) => plainProse(text("cat-file", "blob", id), guarded))
    ) {
      return ["LIGHT", "plain documentation prose"];
    }

    if (
      /^apps\/(?:donor|missionary)\/public\/illustrations\/[a-z0-9-]+\.png$/.test(
        file,
      ) &&
      blobs.every(pngIllustration)
    ) {
      return ["STANDARD", "product illustration"];
    }
  }

  return ["HIGH", "unclassified path or content"];
}

function decide(base, head) {
  const ancestor = text("merge-base", base, head).trim();

  const changes = text(
    "diff",
    "--no-ext-diff",
    "--no-renames",
    "--raw",
    "--no-abbrev",
    "-z",
    ancestor,
    head,
  ).split("\0");

  const policy = JSON.parse(text("show", base + ":" + policyFile));

  for (const list of [policy.protectedPaths, policy.guardedTerms]) {
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.some((entry) => typeof entry !== "string" || !entry)
    ) {
      throw new Error("invalid review policy");
    }
  }

  const dependency = workflowDependencies(base);
  const levels = { HIGH: [], STANDARD: [], LIGHT: [] };

  for (let i = 0; i < changes.length - 1; i += 2) {
    const file = changes[i + 1];

    const [previousMode, nextMode, previous, next] = changes[i]
      .slice(1)
      .split(" ");

    const blobs = [previous, next].filter((id) => !/^0+$/.test(id));

    const [level, reason] = classify(
      file,
      [previousMode, nextMode],
      blobs,
      policy,
      dependency,
    );

    levels[level].push(JSON.stringify(file) + " — " + reason);
  }

  const level = Object.keys(levels).find((key) => levels[key].length) ?? "HIGH";

  return { level, reasons: levels[level] };
}

try {
  const { values } = parseArgs({
    options: {
      base: { type: "string", default: "origin/develop" },
      head: { type: "string", default: "HEAD" },
      "class-only": { type: "boolean", default: false },
    },
  });

  const { level, reasons } = decide(
    revision(values.base),
    revision(values.head),
  );

  console.log(level);

  if (!values["class-only"]) {
    for (const reason of reasons) {
      console.log(reason);
    }
  }
} catch {
  console.log("HIGH");
  console.error(
    "Could not verify the diff against its base policy and workflow sources.",
  );
}
