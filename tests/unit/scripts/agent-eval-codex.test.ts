import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runCodex } from "../../../scripts/agent-eval/codex.mjs";

const model = "gpt-6.3-astra";
const roots: string[] = [];

afterEach(() => {
  vi.unstubAllEnvs();

  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function fixture(status: string, script = "") {
  const root = mkdtempSync(path.join(os.tmpdir(), "codex-trial-test-"));
  roots.push(root);
  const project = path.join(root, "case");
  mkdirSync(project);
  vi.stubEnv("HOME", root);
  vi.stubEnv("TMPDIR", root);
  vi.stubEnv("CORE_AGENT_EVAL_CODEX_INSTANCE", "codex_test");
  vi.stubEnv("OPENAI_API_KEY", "must-not-leak");
  vi.stubEnv("OTHER_SECRET", "must-not-leak");
  vi.stubEnv(
    "PATH",
    [root, path.dirname(process.execPath)].join(path.delimiter),
  );

  const usage = {
    model,
    instances: [
      { driver: "cursor", name: "Grok Build", model, status: "available" },
      {
        instanceId: "codex_test",
        driver: "codex",
        name: "ChatGPT - Personal",
        model,
        status,
      },
    ],
  };

  mkdirSync(path.join(root, ".t3/caches"), { recursive: true });
  writeFileSync(
    path.join(root, ".t3/caches/codex_test.json"),
    JSON.stringify({
      instanceId: "codex_test",
      auth: {
        type: "chatgpt",
        status: "authenticated",
        workspaceId: "personal",
      },
    }),
  );
  mkdirSync(path.join(root, ".codex"));
  writeFileSync(
    path.join(root, ".codex/auth.json"),
    JSON.stringify({
      auth_mode: "chatgpt",
      tokens: { access_token: "fake", account_id: "personal" },
    }),
  );
  writeFileSync(
    path.join(root, "provider-usage"),
    `#!/usr/bin/env node
if (process.argv.slice(2).join(" ") !== "--model gpt-6.3-astra --json") process.exit(1);
console.log(JSON.stringify(${JSON.stringify(usage)}));`,
    { mode: 0o700 },
  );
  writeFileSync(
    path.join(root, "codex"),
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync("launched", process.env.CODEX_HOME);
${script}`,
    { mode: 0o700 },
  );

  return {
    project,
    server: path.join(root, "replay-tools.mjs"),
    serverArgs: ["example"],
    instructions: "Answer briefly.",
    effort: "low",
    prompt: "Run the fixture.",
  };
}

describe.skipIf(process.platform === "win32")(
  "Codex executable fixtures",
  () => {
    it.each(["limited", "untracked", "low", "unknown"])(
      "rejects %s subscription usage even when a different driver is available",
      async (status) => {
        const trial = fixture(status);
        await expect(runCodex(trial)).rejects.toThrow(/ChatGPT - Personal/u);
        expect(existsSync(path.join(trial.project, "launched"))).toBe(false);
      },
    );

    const completed = `
const { CODEX_HOME, OPENAI_API_KEY, OTHER_SECRET, TMPDIR } = process.env;
if (OPENAI_API_KEY || OTHER_SECRET || process.env.CORE_AGENT_EVAL_CODEX_INSTANCE) process.exit(2);
if (fs.readFileSync(0, "utf-8") !== "Run the fixture.") process.exit(3);
if (!fs.existsSync(TMPDIR) || CODEX_HOME.startsWith(TMPDIR + "/")) process.exit(4);
fs.writeFileSync("args", process.argv.slice(2).join(" "));
fs.copyFileSync(CODEX_HOME + "/config.toml", "trial-config");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(CODEX_HOME + "/state_5.sqlite");
db.exec("CREATE TABLE threads (id, source, model_provider, model, reasoning_effort, cli_version, approval_mode, sandbox_policy)");
db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
  "test", "exec", "openai", "gpt-6.3-astra", "low", "0.180.0", "never",
  JSON.stringify({network:"restricted",file_system:{type:"restricted",entries:[{access:"read"}]}}),
);
db.close();
for (const event of [
  { type: "thread.started", thread_id: "test" },
  { type: "turn.started" },
  { type: "item.completed", item: {type: "agent_message", text: "Starting."} },
  { type: "item.completed", item: {type: "agent_message", text: "Done."} },
  { type: "turn.completed", usage: { input_tokens: 250, cached_input_tokens: 80, output_tokens: 21, extra: "omit" } },
]) console.log(JSON.stringify(event));
`;

    it.each([undefined, "codex_another"])(
      "refuses the available Personal login when the subscription pin is %s",
      async (pin) => {
        const trial = fixture("available", completed);
        vi.stubEnv("CORE_AGENT_EVAL_CODEX_INSTANCE", pin);

        await expect(runCodex(trial)).rejects.toThrow(
          /CORE_AGENT_EVAL_CODEX_INSTANCE/u,
        );
        expect(existsSync(path.join(trial.project, "launched"))).toBe(false);
      },
    );

    it("isolates each Codex run and returns the verified final response", async () => {
      const trial = fixture("available", completed);
      await expect(runCodex(trial)).resolves.toMatchObject({
        answer: "Done.",
        usage: { inputTokens: 250, cachedInputTokens: 80, outputTokens: 21 },
        model,
        effort: "low",
        version: "0.180.0",
      });

      const read = (file: string) =>
        readFileSync(path.join(trial.project, file), "utf-8");

      const args = read("args");
      expect(args).toContain("--model gpt-6.3-astra");
      expect(args).toContain("--sandbox read-only");
      expect(args).toContain("--no-subagents");
      expect(args).toContain("--web-search disabled");
      expect(read("trial-config")).toContain('forced_login_method = "chatgpt"');
      expect(read("trial-config")).toContain("shell_tool = false");
      expect(read("trial-config")).toContain("Answer briefly.");
      expect(read("trial-config")).not.toContain("model_instructions_file");
      expect(read(".codex/config.toml")).toContain("[mcp_servers.fixture]");
      expect(read(".codex/config.toml")).toContain(trial.server);
      expect(existsSync(read("launched"))).toBe(false);
    });

    it("isolates a custom base prompt from the developer prompt and checkout", async () => {
      const trial = fixture(
        "available",
        `fs.copyFileSync(process.env.CODEX_HOME + "/base.md", "loaded-base");
${completed}`,
      );

      const modelInstructions = "Check available tools.\nUse verified results.";
      await expect(
        runCodex({ ...trial, modelInstructions }),
      ).resolves.toMatchObject({
        model,
      });

      const read = (file: string) =>
        readFileSync(path.join(trial.project, file), "utf-8");

      const config = read("trial-config");
      expect(config).toContain(
        `model_instructions_file = "${read("launched")}/base.md"`,
      );
      expect(config).toContain('developer_instructions = "Answer briefly."');
      expect(read("loaded-base")).toBe(modelInstructions);
      expect(existsSync(read("launched"))).toBe(false);
    });

    it.runIf(process.platform === "linux")(
      "keeps the temporary login readable only for the lifetime of the runner",
      async () => {
        const trial = fixture(
          "available",
          `const login = process.env.CODEX_HOME + "/auth.json";
if (fs.statSync(login).nlink !== 0 || JSON.parse(fs.readFileSync(login)).tokens.account_id !== "personal") process.exit(7);
fs.writeFileSync("backing-file", fs.readlinkSync(login));
${completed}`,
        );

        await expect(runCodex(trial)).resolves.toMatchObject({ model });

        const backing = readFileSync(
          path.join(trial.project, "backing-file"),
          "utf-8",
        );

        expect(existsSync(backing)).toBe(false);
      },
    );

    it("rejects a mismatched model even when the CLI reports success", async () => {
      const trial = fixture(
        "available",
        completed.replace(model, "different-model"),
      );

      await expect(runCodex(trial)).rejects.toThrow(/identity/u);
      expect(
        existsSync(readFileSync(path.join(trial.project, "launched"), "utf-8")),
      ).toBe(false);
    });

    it("rejects a default login that differs from the available subscription", async () => {
      const trial = fixture("available", completed);
      writeFileSync(
        path.join(trial.project, "../.codex/auth.json"),
        JSON.stringify({
          auth_mode: "chatgpt",
          tokens: { access_token: "fake", account_id: "other" },
        }),
      );
      await expect(runCodex(trial)).rejects.toThrow(/login/u);
      expect(existsSync(path.join(trial.project, "launched"))).toBe(false);
    });

    it("rejects ambiguous login credentials before starting Codex", async () => {
      const trial = fixture("available");
      writeFileSync(
        path.join(trial.project, "../.codex/auth.json"),
        JSON.stringify({
          auth_mode: "chatgpt",
          OPENAI_API_KEY: "must-not-leak",
          tokens: { access_token: "fake", account_id: "personal" },
        }),
      );
      await expect(runCodex(trial)).rejects.toThrow(/login/u);
      expect(existsSync(path.join(trial.project, "launched"))).toBe(false);
    });

    it("rejects an aborted turn even if the CLI subsequently reports completion", async () => {
      const trial = fixture(
        "available",
        completed.replace(
          '{ type: "turn.started" }',
          '{ type: "turn.started" }, { type: "turn.failed" }',
        ),
      );

      await expect(runCodex(trial)).rejects.toThrow(/completed turn/u);
    });

    it("omits CLI stderr and removes credentials on a failed invocation", async () => {
      const trial = fixture(
        "available",
        'console.error("private diagnostic"); process.exit(1);',
      );

      await expect(runCodex(trial)).rejects.toThrow(
        /^Live trial failed during Codex execution\.$/u,
      );
      expect(
        existsSync(readFileSync(path.join(trial.project, "launched"), "utf-8")),
      ).toBe(false);
    });

    it.each(["SIGINT", "SIGTERM", "SIGHUP"])(
      "stops parallel children and removes their private homes on %s",
      (signal) => {
        const trial = fixture(
          "available",
          `process.on("${signal}", () => {
  if ("${signal}" === "SIGTERM" && process.cwd().endsWith("/second")) return;
  setTimeout(() => {
    fs.writeFileSync("stopped", String(fs.existsSync(process.env.CODEX_HOME)));
    process.exit(0);
  }, 10);
});
fs.writeFileSync("pid", String(process.pid));
setTimeout(() => process.exit(1), 20_000);`,
        );

        const root = path.dirname(trial.project);
        const login = path.join(root, ".codex/auth.json");
        const original = readFileSync(login, "utf-8");
        const projects = [trial.project, path.join(root, "second")] as const;
        mkdirSync(projects[1]);

        const result = spawnSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import { existsSync } from "node:fs";
import { runCodex } from "./scripts/agent-eval/codex.mjs";
const projects = ${JSON.stringify(projects)};
const ready = setInterval(() => {
  if (projects.every(project => existsSync(project + "/pid"))) {
    clearInterval(ready);
    process.kill(process.pid, "${signal}");
  }
}, 10);
await Promise.all(projects.map(project => runCodex({ ...${JSON.stringify(trial)}, project })));`,
          ],
          {
            encoding: "utf-8",
            env: {
              CORE_AGENT_EVAL_CODEX_INSTANCE: "codex_test",
              HOME: root,
              TMPDIR: root,
              PATH: process.env.PATH,
            },
            timeout: 15_000,
            killSignal: "SIGKILL",
          },
        );

        expect(result.signal, result.stderr).toBe(signal);
        expect(readFileSync(login, "utf-8")).toBe(original);
        expect(readFileSync(path.join(trial.project, "stopped"), "utf-8")).toBe(
          "true",
        );

        for (const project of projects) {
          const config = readFileSync(path.join(project, "launched"), "utf-8");
          const pid = Number(readFileSync(path.join(project, "pid"), "utf-8"));
          expect(existsSync(path.dirname(config))).toBe(false);
          expect(() => process.kill(pid, 0)).toThrow(
            expect.objectContaining({ code: "ESRCH" }),
          );
        }
      },
    );

    it("rejects a tool denial that would otherwise look like a completed attempt", async () => {
      const trial = fixture(
        "available",
        completed.replace(
          '{ type: "turn.started" }',
          '{ type: "turn.started" }, {type:"item.completed",item:{type:"mcp_tool_call",status:"failed",error:{message:"approval denied"}}}',
        ),
      );

      await expect(runCodex(trial)).rejects.toThrow(/completed turn/u);
    });
  },
);
