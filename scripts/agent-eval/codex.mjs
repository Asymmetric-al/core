import { execFile } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";

const model = "gpt-6.3-astra";
const execute = promisify(execFile);
const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
const children = new Set();
const trials = new Set();
let interrupted;

function interrupt(signal) {
  if (interrupted) {
    return;
  }

  interrupted = signal;

  for (const child of children) {
    child.kill(signal);
    setTimeout(() => child.kill("SIGKILL"), 1000).unref();
  }
}

const codexArgs = [
  "exec",
  "--strict-config",
  "--model",
  model,
  "--sandbox",
  "read-only",
  "--no-subagents",
  "--no-read-memories",
  "--web-search",
  "disabled",
  "--json",
  "-",
];

async function command(file, args, cwd, env, input = "") {
  const execution = execute(file, args, {
    cwd,
    env,
    shell: false,
    timeout: input ? 180_000 : 15_000,
    killSignal: "SIGKILL",
    maxBuffer: 16 * 1024 * 1024,
  });

  const { child } = execution;
  children.add(child);

  try {
    child.stdin.on("error", () => child.kill("SIGKILL"));
    child.stdin.end(input);

    const { stdout } = await execution;

    if (interrupted) {
      throw new Error("Trial interrupted.");
    }

    return stdout;
  } finally {
    children.delete(child);
  }
}

export function pinnedInstance() {
  const id = process.env.CORE_AGENT_EVAL_CODEX_INSTANCE;

  return id && /^codex_[a-zA-Z0-9_-]+$/u.test(id) ? id : undefined;
}

async function requireSubscription(project, searchPath) {
  const instanceId = pinnedInstance();

  if (!instanceId) {
    throw new Error("Missing Codex subscription pin.");
  }

  const result = JSON.parse(
    await command("provider-usage", ["--model", model, "--json"], project, {
      HOME: os.homedir(),
      PATH: searchPath,
    }),
  );

  const accounts = result.instances.filter(
    (entry) =>
      entry.driver === "codex" &&
      entry.name === "ChatGPT - Personal" &&
      entry.model === model,
  );

  if (
    result.model !== model ||
    accounts.length !== 1 ||
    accounts[0].instanceId !== instanceId ||
    accounts[0].status !== "available"
  ) {
    throw new Error("ChatGPT - Personal is not available for Astra.");
  }

  const snapshot = JSON.parse(
    readFileSync(
      path.join(os.homedir(), ".t3/caches", `${instanceId}.json`),
      "utf-8",
    ),
  );

  if (
    snapshot.instanceId !== instanceId ||
    snapshot.auth?.type !== "chatgpt" ||
    snapshot.auth.status !== "authenticated" ||
    !snapshot.auth.workspaceId
  ) {
    throw new Error("Unverified subscription.");
  }

  return snapshot.auth.workspaceId;
}

function openLogin(config, workspace) {
  const auth = JSON.parse(
    readFileSync(path.join(os.homedir(), ".codex/auth.json"), "utf-8"),
  );

  if (
    auth.auth_mode !== "chatgpt" ||
    auth.OPENAI_API_KEY ||
    !auth.tokens?.access_token ||
    auth.tokens.account_id !== workspace
  ) {
    throw new Error("Subscription login required.");
  }

  const file = path.join(config, "login");
  const descriptor = openSync(file, "wx+", 0o600);

  try {
    unlinkSync(file);
    writeFileSync(
      descriptor,
      JSON.stringify({
        auth_mode: "chatgpt",
        tokens: auth.tokens,
        last_refresh: auth.last_refresh,
      }),
    );
    symlinkSync(
      `/proc/${process.pid}/fd/${descriptor}`,
      path.join(config, "auth.json"),
    );

    return descriptor;
  } catch (error) {
    closeSync(descriptor);
    throw error;
  }
}

function setUp(
  home,
  { project, instructions, modelInstructions, effort, server, serverArgs },
) {
  const config = path.join(home, ".codex");
  mkdirSync(path.join(home, "tmp"), { mode: 0o700 });
  mkdirSync(config, { mode: 0o700 });
  let base = "";

  if (modelInstructions) {
    const file = path.join(config, "base.md");
    writeFileSync(file, modelInstructions, { mode: 0o600 });
    base = `model_instructions_file = ${JSON.stringify(file)}\n`;
  }

  writeFileSync(
    path.join(config, "config.toml"),
    `model = "${model}"
model_provider = "openai"
forced_login_method = "chatgpt"
approval_policy = "never"
sandbox_mode = "read-only"
${base}developer_instructions = ${JSON.stringify(instructions)}
[features]
apps = false
plugins = false
multi_agent = false
multi_agent_v2 = false
shell_tool = false
[agents]
enabled = false
[projects.${JSON.stringify(project)}]
trust_level = "trusted"
`,
  );
  mkdirSync(path.join(project, ".codex"));
  writeFileSync(
    path.join(project, ".codex/config.toml"),
    `model_reasoning_effort = ${JSON.stringify(effort)}
[mcp_servers.fixture]
command = ${JSON.stringify(process.execPath)}
args = ${JSON.stringify([server, ...serverArgs])}
required = true
`,
  );

  return config;
}

function parseTurn(output) {
  const events = output
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

  const thread = events.find((event) => event.type === "thread.started");

  const answer = events.findLast(
    (event) =>
      event.type === "item.completed" && event.item?.type === "agent_message",
  )?.item.text;

  if (
    !thread?.thread_id ||
    !answer?.trim() ||
    events.some(
      (event) =>
        event.type === "turn.failed" ||
        (event.item?.type === "mcp_tool_call" &&
          event.item.error &&
          !event.item.result),
    ) ||
    events.at(-1)?.type !== "turn.completed"
  ) {
    throw new Error("Incomplete trial.");
  }

  const counts = events.at(-1).usage;

  const usage = counts && {
    inputTokens: counts.input_tokens,
    cachedInputTokens: counts.cached_input_tokens,
    outputTokens: counts.output_tokens,
  };

  const valid =
    usage &&
    Object.values(usage).every(
      (count) => Number.isSafeInteger(count) && count >= 0,
    );

  return { answer, id: thread.thread_id, usage: valid ? usage : undefined };
}

function verifyIdentity(config, id, effort) {
  const db = new DatabaseSync(path.join(config, "state_5.sqlite"), {
    readOnly: true,
  });

  try {
    const rows = db
      .prepare(
        "SELECT id, source, model_provider, model, reasoning_effort, cli_version, approval_mode, sandbox_policy FROM threads",
      )
      .all();

    const [row] = rows;

    if (
      rows.length !== 1 ||
      row.id !== id ||
      row.source !== "exec" ||
      row.model_provider !== "openai" ||
      row.model !== model ||
      row.reasoning_effort !== effort ||
      !row.cli_version ||
      row.approval_mode !== "never"
    ) {
      throw new Error("Unexpected identity.");
    }

    const policy = JSON.parse(row.sandbox_policy);

    if (
      policy.network !== "restricted" ||
      policy.file_system?.type !== "restricted" ||
      !policy.file_system.entries.every((entry) => entry.access === "read")
    ) {
      throw new Error("Unexpected permissions.");
    }

    return { model, effort, version: row.cli_version };
  } finally {
    db.close();
  }
}

async function runTrial(trial) {
  const { project, prompt, effort } = trial;

  const searchPath = [path.dirname(process.execPath), process.env.PATH].join(
    path.delimiter,
  );

  let stage =
    "ChatGPT - Personal usage check for CORE_AGENT_EVAL_CODEX_INSTANCE";

  let home;
  let login;

  try {
    const workspace = await requireSubscription(project, searchPath);
    stage = "subscription login or fixture setup";
    home = mkdtempSync(path.join(os.tmpdir(), "astra-"));
    const config = setUp(home, trial);
    login = openLogin(config, workspace);
    stage = "Codex execution";

    const output = await command(
      "codex",
      codexArgs,
      project,
      {
        CODEX_HOME: config,
        HOME: home,
        TMPDIR: path.join(home, "tmp"),
        PATH: searchPath,
        LANG: "C.UTF-8",
      },
      prompt,
    );

    stage = "completed turn verification";
    const { answer, id, usage } = parseTurn(output);
    stage = "Astra identity or permissions verification";

    return { answer, usage, ...verifyIdentity(config, id, effort) };
  } catch {
    throw new Error(`Live trial failed during ${stage}.`);
  } finally {
    if (login !== undefined) {
      closeSync(login);
    }

    if (home) {
      rmSync(home, { recursive: true, force: true });
    }
  }
}

export async function runCodex(trial) {
  if (trials.size === 0) {
    for (const signal of signals) {
      process.on(signal, interrupt);
    }
  }

  const task = runTrial(trial).finally(() => {
    if (interrupted) {
      trial.onInterrupt?.();
    }
  });

  trials.add(task);

  try {
    return await task;
  } finally {
    trials.delete(task);

    if (trials.size === 0) {
      for (const signal of signals) {
        process.off(signal, interrupt);
      }

      if (interrupted) {
        process.kill(process.pid, interrupted);
      }
    } else if (interrupted) {
      await Promise.allSettled(trials);
    }
  }
}
