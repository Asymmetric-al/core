import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path/posix";
import { pipeline } from "node:stream/promises";
import { parseArgs, TextDecoder } from "node:util";

const policyFile = "docs/ai/rules/review-risk.json";
const utf8 = new TextDecoder("utf-8", { fatal: true });
const maxBuffer = 32 * 1024 * 1024;

const git = (...args) =>
  execFileSync("git", args, {
    maxBuffer,
    stdio: ["ignore", "pipe", "pipe"],
  });

const text = (...args) => utf8.decode(git(...args));

const revision = (ref) =>
  text("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();

const words = (source) => source.match(/[\w@.:/-]+/g) ?? [];

function workflowSources(base) {
  const entries = text("ls-tree", "-rz", base).split("\0");
  const sources = [];

  if (entries.pop() !== "" || !entries.length) {
    throw new Error("incomplete base tree");
  }

  for (const entry of entries) {
    const match =
      /^[0-7]{6} (blob|commit) ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t(.+)$/s.exec(
        entry,
      );

    if (!match) {
      throw new Error("invalid base tree entry");
    }

    const [, type, id, file] = match;
    const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file);

    if (workflow || path.basename(file) === "package.json") {
      if (type !== "blob") {
        throw new Error("expected a source blob");
      }

      sources.push({ id, file, workflow });
    }
  }

  return sources;
}

async function readFrames(output, sources, consume) {
  const chunks = output[Symbol.asyncIterator]();
  let pending = Buffer.alloc(0);

  async function fill(length) {
    if (pending.length >= length) {
      return;
    }

    const parts = [pending];
    let bytes = pending.length;

    while (bytes < length) {
      const { done, value } = await chunks.next();

      if (done) {
        throw new Error("incomplete blob batch");
      }

      parts.push(value);
      bytes += value.length;
    }

    pending = Buffer.concat(parts, bytes);
  }

  for (const source of sources) {
    const maxHeader = `${source.id} blob ${maxBuffer}`.length;

    while (!pending.includes("\n")) {
      if (pending.length > maxHeader) {
        throw new Error("unterminated blob header");
      }

      await fill(pending.length + 1);
    }

    const newline = pending.indexOf("\n");
    const header = pending.toString("latin1", 0, newline);
    const match = /^([0-9a-f]+) blob (0|[1-9]\d*)$/.exec(header);

    if (match?.[1] !== source.id || Number(match[2]) > maxBuffer) {
      throw new Error("invalid blob header");
    }

    const start = newline + 1;
    const end = start + Number(match[2]);
    await fill(end + 1);

    if (pending[end] !== 10) {
      throw new Error("invalid blob terminator");
    }

    consume(source, utf8.decode(pending.subarray(start, end)));
    pending = pending.subarray(end + 1);
  }

  if (pending.length || !(await chunks.next()).done) {
    throw new Error("unexpected batch data");
  }
}

async function readSources(sources, consume) {
  if (!sources.length) {
    return;
  }

  const child = spawn("git", ["cat-file", "--batch"], {
    stdio: ["pipe", "pipe", "ignore"],
  });

  try {
    const [[status]] = await Promise.all([
      once(child, "close"),
      pipeline(
        sources.map(({ id }) => `${id}\n`),
        child.stdin,
      ),
      readFrames(child.stdout, sources, consume),
    ]);

    if (status !== 0) {
      throw new Error("could not read base sources");
    }
  } catch (error) {
    child.kill();
    throw error;
  }
}

async function workflowDependencies(base) {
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

  await readSources(workflowSources(base), ({ file, workflow }, source) => {
    if (workflow) {
      add(source, "");
    } else {
      const manifest = JSON.parse(source);

      for (const [name, body] of Object.entries(manifest.scripts ?? {})) {
        if (!scripts.has(name)) {
          scripts.set(name, []);
        }

        scripts.get(name).push({ body, directory: path.dirname(file) });
      }
    }
  });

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
    tokens.has(`./${file}`) ||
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

async function decide(base, head) {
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

  const policy = JSON.parse(text("show", `${base}:${policyFile}`));

  for (const list of [policy.protectedPaths, policy.guardedTerms]) {
    if (
      !Array.isArray(list) ||
      !list.length ||
      list.some((entry) => typeof entry !== "string" || !entry)
    ) {
      throw new Error("invalid review policy");
    }
  }

  const dependency = await workflowDependencies(base);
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

    levels[level].push(`${JSON.stringify(file)} — ${reason}`);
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

  const { level, reasons } = await decide(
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
