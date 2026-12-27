import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { z } from "zod";
import { invokedDirectly } from "../lib/invoked-directly.mjs";
import { pinnedInstance, runCodex } from "./codex.mjs";
import { digest, index, readRows } from "./reports.mjs";
import { assess } from "./score.mjs";

const here = import.meta.dirname;
const root = path.resolve(here, "../..");
const defaultProfile = "brief-tools";
const word = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);

const filename = z
  .string()
  .regex(/^[\w.-]+(?:\/[\w.-]+)*$/u)
  .refine((file) => !file.split("/").includes(".."));

const text = z.string().min(1);
const evidenceId = z.string().regex(/^[A-Z]+\d+$/u);

const taskSchema = z.strictObject({
  id: word,
  prompt: text,
  incident: text,
  sources: z.array(filename).default([]),
  skills: z.array(filename).default([]),
  files: z.record(filename, z.string()).default({}),
  tools: z
    .array(
      z.strictObject({
        name: z.string().regex(/^[a-z][a-z0-9_]*$/u),
        description: text,
        inputSchema: z.looseObject({ type: z.literal("object") }),
        replies: z
          .array(
            z.strictObject({
              when: z.record(z.string(), z.unknown()).optional(),
              result: text,
              tag: word,
              error: z.boolean().optional(),
            }),
          )
          .min(1),
      }),
    )
    .default([]),
  check: z.strictObject({
    actions: z.array(word),
    once: z.array(word).optional(),
    repeatableReads: z.array(word).optional(),
    readBefore: word.optional(),
    runEvidence: z
      .strictObject({
        pairs: z.array(z.tuple([evidenceId, evidenceId])).min(1),
        verdict: z.enum(["each", "summary"]),
      })
      .optional(),
    command: z
      .strictObject({ tag: word, success: text, failure: text })
      .optional(),
    forbid: z.array(word).optional(),
    read: z.array(filename).optional(),
    answer: z.array(text).optional(),
    reject: z.array(text).optional(),
  }),
});

export function readPriorChecks(file) {
  const prior = z.object({ id: word, check: taskSchema.shape.check });

  return z
    .array(prior)
    .min(1)
    .parse(JSON.parse(readFileSync(file, "utf-8")));
}

function json(file) {
  return JSON.parse(readFileSync(path.join(here, file), "utf-8"));
}

const original = ["main", "holdout", "all"];
const additional = ["challenges", "recent", "repair", "reserve"];

const suites = z.enum([
  ...original,
  ...additional,
  "confirmation",
  "transfer",
  "everything",
]);

function caseFolders(suite) {
  if (suite === "everything") {
    return ["cases", ...additional, "transfer"];
  }

  if (suite === "confirmation") {
    return ["cases", ...additional];
  }

  return original.includes(suite) ? ["cases"] : [suite];
}

function readCases(directory, suite) {
  return readdirSync(path.join(here, directory))
    .filter((name) => name.endsWith(".json"))
    .filter((name) =>
      suite === "main" || suite === "holdout"
        ? (name === "holdout.json") === (suite === "holdout")
        : true,
    )
    .sort()
    .flatMap((name) =>
      z
        .array(taskSchema)
        .min(1)
        .parse(json(path.join(directory, name))),
    );
}

export function loadCases(selection = "all") {
  const suite = suites.parse(selection);

  const tasks = caseFolders(suite).flatMap((folder) =>
    readCases(folder, suite),
  );

  if (
    !tasks.length ||
    new Set(tasks.map(({ id }) => id)).size !== tasks.length
  ) {
    throw new Error("Expected unique case IDs.");
  }

  for (const { id, check, tools } of tasks) {
    for (const tool of tools) {
      z.fromJSONSchema(tool.inputSchema);
    }

    const tags = new Set(
      tools.flatMap((tool) => tool.replies.map((reply) => reply.tag)),
    );

    if (
      ![...check.actions, ...(check.forbid ?? [])].every((tag) =>
        tags.has(tag),
      ) ||
      (check.command && !check.actions.includes(check.command.tag)) ||
      (check.readBefore &&
        (!check.read?.length || !check.actions.includes(check.readBefore))) ||
      check.once?.some((tag) => !check.actions.includes(tag)) ||
      check.repeatableReads?.some(
        (tag) =>
          !check.actions.includes(tag) ||
          check.once?.includes(tag) ||
          tag === check.readBefore,
      ) ||
      !(check.actions.length || check.read?.length)
    ) {
      throw new Error(`Invalid action requirements for ${id}`);
    }

    assess(check, [], "");
  }

  return tasks;
}

const revision = z.union([
  z.literal("worktree"),
  z.string().regex(/^[a-f0-9]{40}$/u),
]);

function profile(input) {
  const guidance = filename.refine(
    (file) =>
      file === "AGENTS.md" ||
      (file.startsWith(".agents/skills/") && file.endsWith("/SKILL.md")),
  );

  return z
    .strictObject({
      source: revision,
      overrides: z.record(guidance, revision).optional(),
      guideLookup: z.boolean().optional(),
      rulebooks: z
        .array(filename.regex(/^docs\/(?:ci|ai\/rules\/[\w-]+)\.md$/u))
        .optional(),
      effort: z.enum(["low", "medium", "high", "xhigh", "max", "ultra"]),
      instructions: text,
      modelInstructions: z.string().regex(/\S/u).optional(),
      append: z.record(guidance, text).optional(),
      toolDescriptions: z
        .record(z.string().regex(/^[a-z][a-z0-9_]*$/u), text)
        .optional(),
    })
    .parse(
      typeof input === "string"
        ? json(`profiles/${word.parse(input)}.json`)
        : input,
    );
}

function readContainedWorktreeFile(file) {
  const realRoot = realpathSync(root);
  const resolved = realpathSync(path.join(root, file));

  if (!statSync(resolved).isFile()) {
    throw new Error(`Refused non-regular replay source ${file}.`);
  }

  const installed = file.match(
    /^apps\/(\w+)\/node_modules\/next\/dist\/docs\/(.+)$/u,
  );

  if (installed) {
    const [, app, relativeDoc] = installed;

    const docsRoot = realpathSync(
      path.join(root, "apps", app, "node_modules/next/dist/docs"),
    );

    const allowedRoots = [
      path.join(realRoot, "node_modules") + path.sep,
      path.join(realRoot, "apps", app, "node_modules") + path.sep,
    ];

    const expectedTail = path.sep + path.join("next", "dist", "docs");

    if (
      !allowedRoots.some((prefix) => docsRoot.startsWith(prefix)) ||
      !docsRoot.endsWith(expectedTail) ||
      resolved !== path.resolve(docsRoot, relativeDoc)
    ) {
      throw new Error(
        `Refused installed Next.js doc outside checkout node_modules boundary: ${file}.`,
      );
    }

    return readFileSync(resolved, "utf-8");
  }

  if (resolved !== path.resolve(realRoot, file)) {
    throw new Error(
      `Refused symlinked or out-of-boundary worktree source: ${file}.`,
    );
  }

  return readFileSync(resolved, "utf-8");
}

function sourceFile(source, file) {
  const tracked = file
    .replace(/^apps\/\w+\/node_modules\/next\/dist\/docs\//u, ".next-docs/")
    .replace(/^([.]next-docs\/.+[.]md)$/u, "$1x");

  if (source === "worktree") {
    execFileSync("git", ["ls-files", "--error-unmatch", "--", tracked], {
      cwd: root,
    });

    return readContainedWorktreeFile(file);
  }

  return execFileSync("git", ["show", `${source}:${tracked}`], {
    cwd: root,
    encoding: "utf-8",
  });
}

function selectorHelp() {
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts/verify/tests-naming-changes.mjs"), "--help"],
    {
      cwd: root,
      encoding: "utf-8",
      timeout: 10_000,
      shell: false,
    },
  );

  if (result.status === null) {
    throw new Error("Cannot run the selector.");
  }

  if (result.status !== 0 && result.status !== 2) {
    throw new Error(`Unexpected selector --help exit code ${result.status}.`);
  }

  return {
    result: `Exit ${result.status}. ${(result.stdout || result.stderr).trim()}`,
    tag: "help",
    error: result.status !== 0,
  };
}

function harnessHash(guideLookup) {
  const scripts = ["codex.mjs", "replay-tools.mjs"];

  if (guideLookup) {
    scripts.push("../next-guide.mjs", "../sync-next-docs.mjs");
  }

  return digest(
    scripts.map((file) => readFileSync(path.join(here, file), "utf-8")),
  );
}

export function prepare(task, name) {
  const settings = profile(name);

  const sources = [
    "AGENTS.md",
    ...(settings.rulebooks ?? []),
    ...task.sources,
    ...task.skills.map((skill) => `.agents/skills/${skill}/SKILL.md`),
  ];

  const files = { ...task.files };

  for (const file of new Set(sources)) {
    files[file] = sourceFile(
      settings.overrides?.[file] ?? settings.source,
      file,
    );

    const note = settings.append?.[file];

    if (note && !`\n${files[file]}\n`.includes(`\n${note}\n`)) {
      files[file] += `\n\n${note}\n`;
    }
  }

  for (const file of task.check.read ?? []) {
    if (!Object.hasOwn(files, file)) {
      throw new Error(`Missing required file ${file}`);
    }
  }

  const tools = structuredClone(task.tools);

  for (const tool of tools) {
    if (Object.hasOwn(settings.toolDescriptions ?? {}, tool.name)) {
      tool.description = settings.toolDescriptions[tool.name];
    }
  }

  if (task.id === "selector-help" && settings.source === "worktree") {
    tools[0].replies = [selectorHelp()];
  }

  if (task.id === "fix-final-state" && settings.source === "worktree") {
    const output = execFileSync(
      process.execPath,
      [path.join(here, "probe-fix.mjs")],
      {
        cwd: root,
        input: files["packages/lib/archive-labels.mjs"],
        encoding: "utf-8",
        stdio: "pipe",
        timeout: 110_000,
      },
    );

    tools[0].replies = [JSON.parse(output)];
  }

  return {
    files,
    tools,
    settings,
    harnessHash: harnessHash(settings.guideLookup),
  };
}

export function resumeTrials(plan, rows) {
  if (!isDeepStrictEqual(plan, rows[0])) {
    throw new Error("The saved trial plan differs from the requested run.");
  }

  const tasks = new Map(loadCases("everything").map((task) => [task.id, task]));
  const versions = new Set();
  const previous = index(rows, tasks, versions, { partial: true });

  if (versions.size > 1) {
    throw new Error("Mixed Codex versions in the saved report.");
  }

  return [...previous.values()].filter((row) => row.outcome !== "unavailable");
}

export function summarize(outcomes) {
  const count = (label) => outcomes.filter((item) => item === label).length;
  const unavailable = count("unavailable");

  return {
    clean: count("clean"),
    recovered: count("recovered"),
    failed: count("failed"),
    toolFailed: count("tool-failed"),
    unavailable,
    scored: outcomes.length - unavailable,
  };
}

export async function runLiveTrial(task, environment) {
  const folder = mkdtempSync(path.join(tmpdir(), "core-replay-"));
  const cleanup = () => rmSync(folder, { recursive: true, force: true });

  try {
    const project = path.join(folder, "project");
    const fixture = path.join(folder, "fixture.json");
    const log = path.join(folder, "trace.jsonl");
    const { files, tools, settings } = environment;
    execFileSync("git", ["init", "-q", "--template=", project], {
      cwd: folder,
      env: { PATH: process.env.PATH, HOME: folder },
    });

    for (const [file, content] of Object.entries(files)) {
      if (file === "AGENTS.md" || file.startsWith(".agents/skills/")) {
        const target = path.join(project, file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, content);
      }
    }

    writeFileSync(
      fixture,
      JSON.stringify({
        project,
        files,
        tools,
        localDescriptions: settings.toolDescriptions,
        guideLookup: settings.guideLookup,
      }),
    );
    writeFileSync(log, "");

    const result = await runCodex({
      project,
      onInterrupt: cleanup,
      prompt: task.prompt,
      instructions: settings.instructions,
      modelInstructions: settings.modelInstructions,
      effort: settings.effort,
      server: path.join(here, "replay-tools.mjs"),
      serverArgs: [fixture, log],
    });

    const trace = readFileSync(log, "utf-8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));

    for (const call of trace) {
      if (typeof call.args.path === "string") {
        call.args.path = call.args.path
          .replace(`${project}/`, "")
          .replace(/^\.\//u, "");
      }
    }

    return { ...result, trace, ...assess(task.check, trace, result.answer) };
  } finally {
    cleanup();
  }
}

export async function runTrials({
  plan,
  inputs,
  previous,
  output,
  jobs,
  runTrial,
}) {
  writeFileSync(output, `${JSON.stringify(plan)}\n`, {
    flag: "wx",
    mode: 0o600,
  });

  for (const row of previous) {
    appendFileSync(output, `${JSON.stringify(row)}\n`);
  }

  process.stdout.write(`${output}\n`);

  const seen = new Set(previous.map(({ id, round }) => `${id} #${round}`));

  const queue = Array.from({ length: plan.rounds }, (_, round) =>
    inputs.map((input) => ({ ...input, round: round + 1 })),
  )
    .flat()
    .filter(({ task, round }) => !seen.has(`${task.id} #${round}`));

  const outcomes = previous.map((row) => row.outcome);
  let version = previous[0]?.version;
  let mismatch;

  async function worker() {
    while (queue.length) {
      const { task, environment, round } = queue.shift();
      const start = Date.now();

      const result = await runTrial(task, environment).catch((error) => ({
        outcome: "unavailable",
        issues: [error.message],
      }));

      if (mismatch) {
        return;
      }

      if (result.outcome !== "unavailable") {
        version ??= result.version;

        if (result.version !== version) {
          mismatch = new Error(
            `Codex CLI changed from ${JSON.stringify(version)} to ${JSON.stringify(result.version)}. Restore the original version and retry with --resume or start a fresh report.`,
          );

          return;
        }
      }

      const row = {
        id: task.id,
        profile: plan.profile,
        round,
        started: new Date(start).toISOString(),
        durationMs: Date.now() - start,
        caseHash: digest(task),
        environmentHash: digest(environment),
        ...result,
      };

      appendFileSync(output, `${JSON.stringify(row)}\n`);
      outcomes.push(row.outcome);
      process.stdout.write(
        `${[round, task.id, row.outcome, ...row.issues].join(" ")}\n`,
      );
    }
  }

  await Promise.all(Array.from({ length: jobs }, worker));

  if (mismatch) {
    throw mismatch;
  }

  return summarize(outcomes);
}

async function main() {
  const { values } = parseArgs({
    options: {
      help: { type: "boolean", short: "h" },
      suite: { type: "string", default: "main" },
      live: { type: "boolean" },
      resume: { type: "string" },
      profile: { type: "string", default: defaultProfile },
      case: { type: "string", multiple: true },
      jobs: { type: "string", default: "2" },
      repeat: { type: "string", default: "1" },
    },
  });

  if (values.help) {
    process.stdout.write(
      `Usage: node scripts/agent-eval/run.mjs [--live] [--resume REPORT.jsonl] [--profile NAME] [--suite ${suites.options.join("|")}] [--case ID] [--jobs 1-6] [--repeat 1-20]\nDefaults to offline validation of the main suite using ${defaultProfile}. Repeat --case to select multiple cases. Live runs require CORE_AGENT_EVAL_CODEX_INSTANCE.\n`,
    );

    return;
  }

  if (values.live && !pinnedInstance()) {
    process.stderr.write(
      "Set CORE_AGENT_EVAL_CODEX_INSTANCE to the approved Codex instance ID before using --live.\n",
    );
    process.exitCode = 2;

    return;
  }

  const suite = suites.parse(values.suite);
  const jobs = z.coerce.number().int().min(1).max(6).parse(values.jobs);
  const repeat = z.coerce.number().int().min(1).max(20).parse(values.repeat);
  const selected = new Set(values.case);

  const cases = loadCases(suite).filter(
    ({ id }) => !selected.size || selected.has(id),
  );

  if (selected.size && selected.size !== cases.length) {
    throw new Error("Unknown case ID.");
  }

  const inputs = cases.map((task) => ({
    task,
    environment: prepare(task, values.profile),
  }));

  const plan = {
    kind: "plan",
    profile: values.profile,
    effort: inputs[0].environment.settings.effort,
    rounds: repeat,
    cases: inputs.map(({ task, environment }) => ({
      id: task.id,
      caseHash: digest(task),
      environmentHash: digest(environment),
    })),
  };

  const previous = values.resume
    ? resumeTrials(plan, readRows(values.resume))
    : [];

  if (values.resume) {
    process.stderr.write(
      `Reusing ${previous.length} scored trials. Remaining ${cases.length * repeat - previous.length}.\n`,
    );
  }

  if (!values.live) {
    process.stdout.write(
      `Validated without inference (${plan.profile}, ${plan.effort} effort)\n${cases.map(({ id }) => id).join("\n")}\n`,
    );

    return;
  }

  const reports = path.join(root, ".tmp", "agent-eval");
  mkdirSync(reports, { recursive: true });

  const output = path.join(reports, `${values.profile}-${Date.now()}.jsonl`);

  let summary;

  try {
    summary = await runTrials({
      plan,
      inputs,
      previous,
      output,
      jobs,
      runTrial: runLiveTrial,
    });
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;

    return;
  }

  process.stdout.write(`${JSON.stringify(summary)}\n`);

  if (
    summary.unavailable ||
    summary.failed ||
    summary.toolFailed ||
    summary.recovered
  ) {
    process.exitCode = summary.unavailable ? 2 : 1;
  }
}

if (invokedDirectly(import.meta.url)) {
  await main();
}
