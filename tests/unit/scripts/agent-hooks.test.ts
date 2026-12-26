import type { SpawnSyncReturns } from "node:child_process";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, assert, describe, expect, it } from "vitest";
import { z } from "zod";

import claudeSettings from "../../../.claude/settings.json" with { type: "json" };
import codexHooks from "../../../.codex/hooks.json" with { type: "json" };
import cursorHooks from "../../../.cursor/hooks.json" with { type: "json" };
import {
  HOOK_BUDGET_MS,
  HOOK_ROOT,
  afterEdit,
  buildCommands,
  classifyEdit,
  hookResponse,
  parsePayload,
  summarizeOxlint,
  unavailableTools,
} from "../../../scripts/agent-hooks/after-edit.mjs";
import { repositoryGitEnvironment } from "../../../scripts/git/environment.mjs";
import { launcherFiles, policyFixture } from "../../fixtures/quality/launcher";

const HOOK = "scripts/agent-hooks/after-edit.mjs";

const HOOK_FILES = [
  HOOK,
  "scripts/lib/invoked-directly.mjs",
  "tooling/quality/targets.mts",
];

const ROOT = path.resolve("/work/core");
const at = (relative: string) => path.join(ROOT, ...relative.split("/"));
const always = () => true;

const hookOutput = z.object({
  hookSpecificOutput: z.object({ additionalContext: z.string() }),
});

function contextOf(response: { stdout: string }) {
  return hookOutput.parse(JSON.parse(response.stdout)).hookSpecificOutput
    .additionalContext;
}

const oneProblem = (filename: string) =>
  JSON.stringify({
    diagnostics: [
      {
        filename,
        severity: "error",
        code: "eslint(no-undef)",
        message: "x",
        labels: [{ span: { line: 1, column: 1, offset: 0, length: 1 } }],
      },
    ],
  });

const created: string[] = [];

// Links into this checkout; removed on their own, never recursed into.
const linked: string[] = [];

afterEach(() => {
  for (const link of linked.splice(0)) {
    rmSync(link, { force: true });
  }

  for (const dir of created.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("edit hook payloads", () => {
  it("reads the edited file from a Claude Code PostToolUse payload", () => {
    const payload = {
      hook_event_name: "PostToolUse",
      cwd: ROOT,
      tool_name: "Edit",
      tool_input: { file_path: at("apps/donor/app/page.tsx") },
    };

    expect(parsePayload("claude", JSON.stringify(payload))).toEqual([
      at("apps/donor/app/page.tsx"),
    ]);
    expect(
      parsePayload(
        "claude",
        JSON.stringify({ ...payload, tool_input: { file_path: "README.md" } }),
      ),
    ).toEqual([at("README.md")]);
  });

  it("reads every written file from a Codex apply_patch payload", () => {
    const patch = [
      "*** Begin Patch",
      "*** Add File: docs/new.md",
      "+hello",
      "*** Update File: apps/admin/lib/a.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: apps/admin/lib/gone.ts",
      "*** Update File: packages/api/src/old.ts",
      "*** Move to: packages/api/src/new.ts",
      "*** End Patch",
    ].join("\n");

    const payload = {
      hook_event_name: "PostToolUse",
      cwd: ROOT,
      tool_name: "apply_patch",
      tool_input: { command: patch },
    };

    expect(parsePayload("codex", JSON.stringify(payload))).toEqual([
      at("docs/new.md"),
      at("apps/admin/lib/a.ts"),
      at("packages/api/src/new.ts"),
    ]);
    expect(
      parsePayload(
        "codex",
        JSON.stringify({
          ...payload,
          tool_input: { command: ["apply_patch", patch] },
        }),
      ),
    ).toEqual([
      at("docs/new.md"),
      at("apps/admin/lib/a.ts"),
      at("packages/api/src/new.ts"),
    ]);
    expect(
      parsePayload(
        "codex",
        JSON.stringify({
          ...payload,
          tool_name: "Bash",
          tool_input: { command: "ls" },
        }),
      ),
    ).toEqual([]);
  });

  const patchFiles = (patch: string) =>
    parsePayload(
      "codex",
      JSON.stringify({
        cwd: ROOT,
        tool_name: "apply_patch",
        tool_input: { command: patch },
      }),
    );

  it("never takes an apply_patch content or context line for a header", () => {
    // A patch to a document that shows a patch: its content and context
    // lines carry a "+", "-" or " " prefix, so they never start a header.
    const patch = [
      "*** Begin Patch",
      "*** Update File: docs/patch-format.md",
      "@@",
      " *** Update File: apps/admin/lib/context.ts",
      "-  *** Add File: apps/admin/lib/removed.ts",
      "+*** Add File: apps/admin/lib/added.ts",
      "+\t*** Update File: apps/admin/lib/tabbed.ts",
      "*** Add File: docs/shown.md",
      "+*** Update File: apps/admin/lib/added-content.ts",
      "+  *** Delete File: apps/admin/lib/added-content-2.ts",
      "*** End Patch",
    ].join("\n");

    expect(patchFiles(patch)).toEqual([
      at("docs/patch-format.md"),
      at("docs/shown.md"),
    ]);
  });

  // Codex's apply_patch (openai/codex codex-rs/apply-patch/src/
  // streaming_parser.rs, process_line) matches headers on the trimmed line
  // after "*** Begin Patch", "*** Add File" and "*** Delete File", and on the
  // line with only trailing whitespace removed inside an "*** Update File"
  // hunk, where an indented header is a context line.
  it("reads indented headers where Codex's apply_patch accepts them", () => {
    const patch = [
      "*** Update File: apps/admin/lib/before-begin.ts",
      "  *** Begin Patch",
      "  *** Add File: docs/indented-add.md",
      "+hello",
      "\t*** Update File: apps/admin/lib/after-add.ts",
      "  *** Move to: apps/admin/lib/not-a-move.ts",
      "@@",
      "-a",
      "+b",
      "*** Delete File: apps/admin/lib/gone.ts",
      "   *** Update File: packages/api/src/after-delete.ts  ",
      "@@",
      "  *** Update File: apps/admin/lib/indented-context.ts",
      "+c",
      "*** End Patch",
      "*** Update File: apps/admin/lib/after-end.ts",
    ].join("\n");

    expect(patchFiles(patch)).toEqual([
      at("docs/indented-add.md"),
      at("apps/admin/lib/after-add.ts"),
      at("packages/api/src/after-delete.ts"),
    ]);
  });

  it("takes a move only right after its Update File header", () => {
    const patch = [
      "*** Begin Patch",
      "*** Update File: packages/api/src/old.ts",
      "*** Move to: packages/api/src/new.ts  ",
      "@@",
      "-a",
      "+b",
      "*** Add File: docs/added.md",
      "+x",
      "*** End Patch",
    ].join("\n");

    expect(patchFiles(patch)).toEqual([
      at("packages/api/src/new.ts"),
      at("docs/added.md"),
    ]);
  });

  it("reads the edited file from a Cursor afterFileEdit payload", () => {
    expect(
      parsePayload(
        "cursor",
        JSON.stringify({
          hook_event_name: "afterFileEdit",
          workspace_roots: [ROOT],
          file_path: at("packages/ui/components/x.tsx"),
          edits: [{ old_string: "a", new_string: "b" }],
        }),
      ),
    ).toEqual([at("packages/ui/components/x.tsx")]);
  });

  it.each([
    ["claude", "not json"],
    ["claude", JSON.stringify({ tool_input: {} })],
    ["codex", JSON.stringify({ tool_name: "apply_patch" })],
    ["cursor", JSON.stringify({})],
    ["unknown", JSON.stringify({ file_path: "/x" })],
  ])("finds no file in a %s payload it cannot read", (harness, text) => {
    expect(parsePayload(harness, text)).toEqual([]);
  });
});

describe("edit hook path decisions", () => {
  it("acts only inside the checkout that holds the hook script", () => {
    expect(HOOK_ROOT).toBe(path.resolve("."));

    // Another tree that looks like a checkout (it has the lint runner) is
    // still outside: the hook never runs that tree's tools.
    for (const outside of [
      path.resolve("..", "other-core", "apps", "donor", "app", "page.tsx"),
      path.resolve(os.tmpdir(), "planted", "apps", "x", "page.tsx"),
    ]) {
      expect(classifyEdit(HOOK_ROOT, outside, always)).toEqual({
        action: "skip",
        reason: "outside the checkout",
      });
    }

    expect(
      classifyEdit(HOOK_ROOT, path.resolve("apps/donor/app/page.tsx"), always),
    ).toEqual({ action: "lint-and-format" });
  });

  it.each([
    ["apps/donor/app/page.tsx", "lint-and-format"],
    ["packages/api/src/donations.ts", "lint-and-format"],
    ["tooling/eslint-config/lint.mjs", "lint-and-format"],
    ["apps/admin/components/x.jsx", "lint-and-format"],
    ["scripts/git/pre-push.mjs", "lint-and-format"],
    ["tests/unit/example.test.ts", "lint-and-format"],
    ["docs/ci.md", "format"],
    ["README.md", "format"],
    ["apps/donor/app/globals.css", "format"],
  ])("handles %s with %s", (relative, action) => {
    expect(classifyEdit(ROOT, at(relative), always)).toMatchObject({ action });
  });

  it.each([
    "apps/donor/.next/dev/lock",
    "apps/admin/.next/server/app/page.js",
    ".next-docs/app/guides/ai-agents.mdx",
    ".agents/skills/next-dev-loop/SKILL.md",
    ".agent/skills/x/SKILL.md",
    ".claude/skills/tdd/SKILL.md",
    ".cursor/skills/tdd/SKILL.md",
    ".claude/commands/4-close-project.md",
    ".claude/agents/reviewer.md",
    "node_modules/oxfmt/dist/index.js",
    "apps/admin/node_modules/x/index.js",
    "vendor/payload-upstream/src/index.ts",
    "vendor/react-pdf-packages/layout/src/index.js",
    "apps/admin/payload-types.ts",
    ".turbo/cache/x.json",
    ".git/config",
  ])("never touches %s", (relative) => {
    expect(classifyEdit(ROOT, at(relative), always)).toMatchObject({
      action: "skip",
    });
  });

  it("compares real paths, so links into or out of the checkout are judged by their target", () => {
    const links = {
      [path.resolve("/link/core")]: ROOT,
      [at("docs/escape")]: path.resolve("/elsewhere"),
    };

    const real = (file: string) => {
      for (const [link, target] of Object.entries(links)) {
        if (file === link || file.startsWith(link + path.sep)) {
          return target + file.slice(link.length);
        }
      }

      return file;
    };

    // The checkout reached through a link, on either side.
    expect(
      classifyEdit(
        path.resolve("/link/core"),
        at("apps/donor/app/page.tsx"),
        always,
        real,
      ),
    ).toEqual({ action: "lint-and-format" });
    expect(
      classifyEdit(ROOT, path.resolve("/link/core/docs/ci.md"), always, real),
    ).toEqual({ action: "format" });
    // A file whose real path leaves the checkout stays outside.
    expect(
      classifyEdit(ROOT, at("docs/escape/notes.md"), always, real),
    ).toEqual({ action: "skip", reason: "outside the checkout" });
  });

  it("skips deleted files and files outside the checkout", () => {
    expect(
      classifyEdit(ROOT, at("apps/donor/app/page.tsx"), () => false),
    ).toMatchObject({ action: "skip" });
    expect(
      classifyEdit(ROOT, path.resolve("/work/other/file.ts"), always),
    ).toMatchObject({ action: "skip" });
  });
});

describe("edit hook commands", () => {
  const node = "/usr/bin/node";
  const tools = { oxlint: true, oxfmt: true };

  const edit = (relative: string, action = "lint-and-format") => ({
    file: at(relative),
    action,
  });

  const tool = (command: { tool: string }) => command.tool;

  it("formats every edited file in one run, then lints the source files in one run without fixing", () => {
    const edits = [
      edit("apps/donor/app/page.tsx"),
      edit("docs/ci.md", "format"),
      edit("packages/api/src/donations.ts"),
    ];

    const commands = buildCommands({ root: ROOT, edits, node, tools });
    expect(commands.map(tool)).toEqual(["oxfmt", "oxlint"]);
    const [oxfmt, oxlint] = commands;
    expect(oxfmt).toEqual({
      tool: "oxfmt",
      files: edits.map((entry) => entry.file),
      command: node,
      args: [
        path.join(ROOT, "node_modules", "oxfmt", "bin", "oxfmt"),
        "--no-error-on-unmatched-pattern",
        "--disable-nested-config",
        "--threads=1",
        "--write",
        ...edits.map((entry) => entry.file),
      ],
      cwd: ROOT,
    });

    const linted = [
      at("apps/donor/app/page.tsx"),
      at("packages/api/src/donations.ts"),
    ];

    expect(oxlint).toEqual({
      tool: "oxlint",
      files: linted,
      command: node,
      args: [
        path.join(ROOT, "tooling", "quality", "lint.mts"),
        "--format",
        "json",
        ...linted,
      ],
      cwd: ROOT,
    });

    for (const command of commands) {
      expect(
        command.args.filter((arg: string) => arg.startsWith("--fix")),
      ).toEqual([]);
    }
  });

  it("sizes the formatter by writable files, leaving larger batches uncapped", () => {
    const edits = Array.from({ length: 5 }, (_, index) =>
      edit(`scripts/${index}.ts`),
    );

    const options = { root: ROOT, edits, node, tools };
    const [all] = buildCommands(options);
    expect(all?.args.some((arg: string) => arg.startsWith("--threads"))).toBe(
      false,
    );

    const [subset] = buildCommands({
      ...options,
      formatFiles: edits.slice(0, 4).map(({ file }) => file),
    });

    expect(subset?.args).toContain("--threads=1");
  });

  it("formats files outside the lint scope without linting them", () => {
    const commands = buildCommands({
      root: ROOT,
      edits: [edit("docs/ci.md", "format")],
      node,
      tools,
    });

    expect(commands.map(tool)).toEqual(["oxfmt"]);
  });

  it("builds no command for a tool that is not installed", () => {
    const edits = [edit("apps/donor/app/page.tsx")];
    expect(
      buildCommands({
        root: ROOT,
        edits,
        node,
        tools: { oxlint: false, oxfmt: false },
      }),
    ).toEqual([]);
    expect(
      buildCommands({
        root: ROOT,
        edits,
        node,
        tools: { oxlint: false, oxfmt: true },
      }).map(tool),
    ).toEqual(["oxfmt"]);
    expect(
      buildCommands({
        root: ROOT,
        edits,
        node,
        tools: { oxlint: true, oxfmt: false },
      }).map(tool),
    ).toEqual(["oxlint"]);
  });

  it("names each tool an edit needs that is not installed, with the files it leaves unchecked", () => {
    const edits = [
      edit("apps/donor/app/page.tsx"),
      edit("docs/ci.md", "format"),
    ];

    const none = { oxlint: false, oxfmt: false };

    expect(unavailableTools({ edits, tools: none })).toEqual([
      {
        tool: "oxfmt",
        files: [at("apps/donor/app/page.tsx"), at("docs/ci.md")],
      },
      { tool: "oxlint", files: [at("apps/donor/app/page.tsx")] },
    ]);
    expect(unavailableTools({ edits, tools: none, lint: false })).toEqual([
      {
        tool: "oxfmt",
        files: [at("apps/donor/app/page.tsx"), at("docs/ci.md")],
      },
    ]);
    expect(
      unavailableTools({
        edits: [edit("docs/ci.md", "format")],
        tools: { oxlint: false, oxfmt: true },
      }),
    ).toEqual([]);
    expect(unavailableTools({ edits, tools })).toEqual([]);
  });

  it("lints nothing when the lint step is switched off", () => {
    expect(
      buildCommands({
        root: ROOT,
        edits: [edit("apps/donor/app/page.tsx")],
        node,
        tools,
        lint: false,
      }).map(tool),
    ).toEqual(["oxfmt"]);
  });

  it("never calls the next CLI, a build, a typecheck, a test runner or the network", () => {
    const commands = buildCommands({
      root: ROOT,
      edits: [edit("apps/admin/app/(app)/page.tsx")],
      node,
      tools,
    });

    const words = commands.flatMap(
      (command: { command: string; args: string[] }) => [
        command.command,
        ...command.args,
      ],
    );

    for (const forbidden of [
      /(?:^|[\\/])next(?:\.js|\.cmd)?$/,
      /^build$/,
      /typecheck|tsc/,
      /vitest|playwright/,
      /^https?:/,
      /get_compilation_issues|compile_route|bunx|npx/,
    ]) {
      expect(words.filter((word: string) => forbidden.test(word))).toEqual([]);
    }
  });
});

describe("edit hook reports", () => {
  const report = JSON.stringify({
    diagnostics: [
      {
        filename: "apps/donor/app/page.tsx",
        severity: "error",
        code: "eslint(no-unused-vars)",
        message: "'x' is defined but never used.",
        labels: [{ span: { line: 3, column: 7, offset: 0, length: 1 } }],
      },
      {
        filename: "apps/donor/app/page.tsx",
        severity: "error",
        code: "core(no-comments)",
        message: "Do not add comments to source files.",
        labels: [{ span: { line: 9, column: 2, offset: 0, length: 1 } }],
      },
    ],
  });

  it("summarizes lint errors in a few lines", () => {
    expect(summarizeOxlint(report, ROOT)).toEqual([
      "apps/donor/app/page.tsx: 2 Oxlint problems (review manual repairs in docs/ai/rules/code-quality.md before using bun run fix -- 'apps/donor/app/page.tsx'):",
      "  3:7 eslint(no-unused-vars) 'x' is defined but never used.",
      "  9:2 core(no-comments) Do not add comments to source files.",
    ]);
  });

  it("reports warnings and errors without applying fixes", () => {
    const mixed = JSON.stringify({
      diagnostics: [
        {
          filename: "./packages/api/src/a.ts",
          severity: "warning",
          code: "eslint(no-unused-vars)",
          message: "'path' is defined but never used.",
          labels: [{ span: { line: 1, column: 1, offset: 0, length: 4 } }],
        },
        {
          filename: "./packages/api/src/a.ts",
          severity: "error",
          code: "typescript(no-explicit-any)",
          message: "Unexpected any. Specify a different type.",
          labels: [{ span: { line: 5, column: 3, offset: 0, length: 3 } }],
        },
      ],
    });

    expect(summarizeOxlint(mixed, ROOT)).toEqual([
      "packages/api/src/a.ts: 2 Oxlint problems (review manual repairs in docs/ai/rules/code-quality.md before using bun run fix -- 'packages/api/src/a.ts'):",
      "  1:1 eslint(no-unused-vars) 'path' is defined but never used.",
      "  5:3 typescript(no-explicit-any) Unexpected any. Specify a different type.",
    ]);
  });

  it("caps the summary", () => {
    const diagnostics = Array.from({ length: 30 }, (_, index) => ({
      filename: "a.ts",
      severity: "error",
      code: "eslint(no-undef)",
      message: "x",
      labels: [{ span: { line: index + 1, column: 1, offset: 0, length: 1 } }],
    }));

    const lines = summarizeOxlint(JSON.stringify({ diagnostics }), ROOT);
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines.at(-1)).toMatch(/22 more/);
  });

  it.each([
    ["a route group", "apps/donor/app/(public)/page.tsx"],
    ["a dynamic segment", "apps/admin/app/(app)/contacts/[id]/page.tsx"],
    ["a file whose name starts with a dot", ".config/x.ts"],
  ])("quotes the path of %s in the fix command", (_case, file) => {
    expect(summarizeOxlint(oneProblem(file), ROOT)[0]).toBe(
      `${file}: 1 Oxlint problem (review manual repairs in docs/ai/rules/code-quality.md before using bun run fix -- '${file}'):`,
    );
  });

  it("names a path that starts with a hyphen from the current folder, so the fix command does not read it as an option", () => {
    expect(summarizeOxlint(oneProblem("-probe.ts"), ROOT)[0]).toBe(
      "-probe.ts: 1 Oxlint problem (review manual repairs in docs/ai/rules/code-quality.md before using bun run fix -- './-probe.ts'):",
    );
  });

  it.skipIf(process.platform === "win32")(
    "prints a fix command that bash parses and that names exactly the file",
    () => {
      const targets: [file: string, named?: string][] = [
        ["apps/donor/app/(public)/page.tsx"],
        ["apps/admin/app/(app)/contacts/[id]/page.tsx"],
        ["apps/donor/app/[...slug]/@modal/page.tsx"],
        ['scripts/a b/$HOME/`id`/\\x/"q"/!1/*.ts'],
        ["-probe.ts", "./-probe.ts"],
      ];

      for (const [file, named] of targets) {
        const [line] = summarizeOxlint(oneProblem(file), ROOT);
        assert.isDefined(line);

        const command = /before using (bun run fix -- .+)\):$/u.exec(line)?.[1];

        assert.isDefined(command);
        expect(
          spawnSync("bash", ["-n", "-c", command], {
            encoding: "utf-8",
          }).status,
        ).toBe(0);

        const words = spawnSync(
          "bash",
          ["-c", `bun() { printf '%s\\0' "$@"; }; ${command}`],
          { encoding: "utf-8" },
        );

        expect(words.status).toBe(0);
        expect(words.stdout.split("\0").slice(0, -1)).toEqual([
          "run",
          "fix",
          "--",
          named ?? file,
        ]);
      }
    },
  );

  it.each([
    ["a single quote", "apps/donor/app/it's/page.tsx"],
    ["a left typographic quote", "apps/donor/app/\u2018x/page.tsx"],
    ["a right typographic quote", "apps/donor/app/it\u2019s/page.tsx"],
    ["a low typographic quote", "apps/donor/app/\u201Ax/page.tsx"],
    ["a reversed typographic quote", "apps/donor/app/\u201Bx/page.tsx"],
    ["a line break", "apps/donor/app/a\nb.tsx"],
    ["a carriage return", "apps/donor/app/a\rb.tsx"],
    ["a tab", "apps/donor/app/a\tb.tsx"],
    ["an escape character", "apps/donor/app/a\u001Bb.tsx"],
  ])(
    "prints no fix command for a path with %s, which no one quoting serves bash, zsh and PowerShell",
    (_case, file) => {
      expect(summarizeOxlint(oneProblem(file), ROOT)[0]).toBe(
        `${file}: 1 Oxlint problem (review manual repairs in docs/ai/rules/code-quality.md before staging):`,
      );
    },
  );

  it("reports nothing for a clean file or unreadable output", () => {
    expect(summarizeOxlint(JSON.stringify({ diagnostics: [] }), ROOT)).toEqual(
      [],
    );
    expect(summarizeOxlint("not json", ROOT)).toEqual([]);
  });

  it("sends the summary to the agent the way each harness documents", () => {
    const lines = ["a.ts: 1 ESLint error:", "  1:1 no-undef x"];

    for (const harness of ["claude", "codex"]) {
      const response = hookResponse(harness, lines);
      expect(response.exit).toBe(0);
      expect(JSON.parse(response.stdout)).toEqual({
        hookSpecificOutput: {
          hookEventName: "PostToolUse",
          additionalContext: lines.join("\n"),
        },
      });
    }

    expect(hookResponse("cursor", lines)).toEqual({
      exit: 0,
      stdout: "",
      stderr: `${lines.join("\n")}\n`,
    });

    for (const harness of ["claude", "codex", "cursor"]) {
      expect(hookResponse(harness, [])).toEqual({
        exit: 0,
        stdout: "",
        stderr: "",
      });
    }
  });
});

describe("edit hook runs and time budget", () => {
  type Command = { tool: string; files: string[]; args: string[] };

  const fivePatch = [
    "*** Begin Patch",
    ...["a", "b", "c", "d", "e"].map(
      (name) => `*** Update File: packages/api/src/${name}.ts`,
    ),
    "*** Update File: docs/notes.md",
    "*** End Patch",
  ].join("\n");

  const payload = JSON.stringify({
    cwd: ROOT,
    tool_name: "apply_patch",
    tool_input: { command: fivePatch },
  });

  const installed = () => ({ oxlint: true, oxfmt: true });

  const ok: SpawnSyncReturns<string> = {
    pid: 42,
    output: [],
    signal: null,
    status: 0,
    stdout: JSON.stringify({ diagnostics: [] }),
    stderr: "",
  };

  function hook(
    run: (
      command: Command,
      timeout: number,
    ) => Partial<SpawnSyncReturns<string>>,
    clock = () => 0,
    read = (_file: string) => Buffer.from("original"),
  ) {
    return afterEdit({
      harness: "codex",
      input: payload,
      env: { NODE_ENV: "test" },
      root: ROOT,
      exists: always,
      tools: installed,
      writable: (_root: string, files: string[]) => files,
      run: (command: Command, timeout: number) => ({
        ...ok,
        ...run(command, timeout),
      }),
      clock,
      read,
    });
  }

  it("starts one Oxfmt and one Oxlint process for a five-file patch", () => {
    const calls: Command[] = [];

    const response = hook((command) => {
      calls.push(command);

      return ok;
    });

    expect(response).toEqual({ exit: 0, stdout: "", stderr: "" });
    expect(calls.map((command) => command.tool)).toEqual(["oxfmt", "oxlint"]);
    expect(calls.map((command) => command.files.length)).toEqual([6, 5]);
  });

  it.each([
    [
      "Oxfmt and Oxlint",
      { oxlint: false, oxfmt: false },
      [],
      [
        /did not format packages\/api\/src\/a\.ts, .*docs\/notes\.md: Oxfmt is not installed in this checkout\. Run bun install --frozen-lockfile\. CI still checks formatting\./u,
        /did not lint packages\/api\/src\/a\.ts, .*e\.ts: Oxlint is not installed in this checkout\. Run bun install --frozen-lockfile\. CI still lints\./u,
      ],
    ],
    [
      "Oxlint",
      { oxlint: false, oxfmt: true },
      ["oxfmt"],
      [
        /did not lint .*: Oxlint is not installed in this checkout\. Run bun install --frozen-lockfile\. CI still lints\./u,
      ],
    ],
    [
      "Oxfmt",
      { oxlint: true, oxfmt: false },
      ["oxlint"],
      [
        /did not format .*: Oxfmt is not installed in this checkout\. Run bun install --frozen-lockfile\. CI still checks formatting\./u,
      ],
    ],
  ])(
    "reports a missing %s instead of passing quietly, and still exits 0",
    (_case, available, started, reports) => {
      const calls: string[] = [];

      const response = afterEdit({
        harness: "codex",
        input: payload,
        env: { NODE_ENV: "test" },
        root: ROOT,
        exists: always,
        tools: () => available,
        writable: (_root: string, files: string[]) => files,
        run: (command: Command) => {
          calls.push(command.tool);

          return ok;
        },
        clock: () => 0,
        read: () => Buffer.from("original"),
      });

      expect(response.exit).toBe(0);
      expect(calls).toEqual(started);

      for (const report of reports) {
        expect(contextOf(response)).toMatch(report);
      }

      expect(contextOf(response)).not.toContain("Pre-commit and CI still");
      expect(contextOf(response)).not.toContain("Git hooks");
    },
  );

  it("gives each tool only the time left in a budget below the harness timeout", () => {
    expect(HOOK_BUDGET_MS).toBeLessThan(120_000);
    let now = 0;
    const timeouts: number[] = [];
    hook(
      (_command, timeout) => {
        timeouts.push(timeout);
        now += 30_000;

        return ok;
      },
      () => now,
    );
    expect(timeouts).toEqual([HOOK_BUDGET_MS, HOOK_BUDGET_MS - 30_000]);
  });

  it("stops at the budget, says what it did not check, and still exits 0", () => {
    const timedOut = hook((command) =>
      command.tool === "oxlint"
        ? {
            status: null,
            signal: "SIGTERM",
            error: Object.assign(new Error("spawnSync node ETIMEDOUT"), {
              code: "ETIMEDOUT",
            }),
          }
        : ok,
    );

    expect(timedOut.exit).toBe(0);

    const context = contextOf(timedOut);

    expect(context).toMatch(/did not lint packages\/api\/src\/a\.ts, .*e\.ts/);
    expect(context).toMatch(/budget/);

    // Oxfmt used up the budget: ESLint is not started at all.
    let now = 0;
    const started: string[] = [];

    const late = hook(
      (command) => {
        started.push(command.tool);
        now = HOOK_BUDGET_MS - 1000;

        return ok;
      },
      () => now,
    );

    expect(started).toEqual(["oxfmt"]);
    expect(late.exit).toBe(0);
    expect(contextOf(late)).toMatch(/did not lint .*budget ran out/);
  });

  it.each([
    ["no output", ""],
    ["unreadable output", "Oops"],
  ])(
    "says so when Oxlint exits 2 with %s instead of reporting a clean file",
    (_case, stdout) => {
      const failed = hook((command) =>
        command.tool === "oxlint"
          ? {
              status: 2,
              stdout,
              stderr: "\nLint launcher failed: bad config\n",
            }
          : ok,
      );

      expect(failed.exit).toBe(0);
      expect(contextOf(failed)).toMatch(
        /did not lint .*Oxlint failed \(Lint launcher failed: bad config/,
      );
    },
  );

  it.each([0, 1])(
    "reports skipped paths alongside Oxlint status %i",
    (status) => {
      const skip = "Oxlint skipped: packages/api/src/c.ts";

      const report = hook((command) =>
        command.tool === "oxlint"
          ? {
              status,
              stdout: status ? oneProblem("packages/api/src/a.ts") : ok.stdout,
              stderr: `unrelated stderr\n${skip}\n`,
            }
          : ok,
      );

      expect(report.stdout).not.toBe("");
      expect(contextOf(report)).toContain(skip);
      expect(contextOf(report)).not.toContain("unrelated stderr");
      expect(contextOf(report).includes("1 Oxlint problem")).toBe(status === 1);
    },
  );

  it("reports unreadable Oxlint output without masking it as clean", () => {
    const unreadable = hook((command) =>
      command.tool === "oxlint"
        ? { status: 0, stdout: "{broken", stderr: "" }
        : ok,
    );

    expect(unreadable.exit).toBe(0);
    expect(contextOf(unreadable)).toMatch(
      /did not lint .*Oxlint printed no readable results/,
    );
  });

  it.each<[string, Partial<SpawnSyncReturns<string>>, RegExp]>([
    [
      "fails to start",
      {
        status: null,
        error: Object.assign(new Error("spawnSync node ENOENT"), {
          code: "ENOENT",
        }),
      },
      /could not run \(ENOENT\)/,
    ],
    [
      "overflows its output buffer",
      {
        status: null,
        signal: "SIGTERM",
        error: Object.assign(new Error("spawnSync node ENOBUFS"), {
          code: "ENOBUFS",
        }),
      },
      /could not run \(ENOBUFS\)/,
    ],
    [
      "is killed",
      { status: null, signal: "SIGKILL" },
      /was stopped by SIGKILL/,
    ],
  ])(
    "says the edit was not checked when a tool %s",
    (_case, failure, reason) => {
      const lint = contextOf(
        hook((command) => (command.tool === "oxlint" ? failure : ok)),
      );

      expect(lint).toMatch(/did not lint packages\/api\/src\/a\.ts, /);
      expect(lint).toMatch(new RegExp(`Oxlint ${reason.source}`));

      const format = contextOf(
        hook((command) => (command.tool === "oxfmt" ? failure : ok)),
      );

      expect(format).toMatch(/did not format packages\/api\/src\/a\.ts, /);
      expect(format).toMatch(new RegExp(`Oxfmt ${reason.source}`));
    },
  );

  it("names each file Oxfmt reformatted so the agent re-reads it", () => {
    let written = false;

    const response = hook(
      (command) => {
        if (command.tool === "oxlint") {
          return ok;
        }

        written = true;

        return {
          status: 0,
          // A summary cannot identify the two changed files.
          stdout: "Finished in 12ms on 6 files",
          stderr: "",
        };
      },
      () => 0,
      (file) =>
        Buffer.from(
          written &&
            [at("packages/api/src/b.ts"), at("docs/notes.md")].includes(file)
            ? "modified"
            : "original",
        ),
    );

    expect(contextOf(response).split("\n")).toEqual([
      "packages/api/src/b.ts: reformatted by Oxfmt; re-read it before the next edit.",
      "docs/notes.md: reformatted by Oxfmt; re-read it before the next edit.",
    ]);
    // Unchanged files are not named.
    expect(hook(() => ok)).toEqual({ exit: 0, stdout: "", stderr: "" });
  });

  it.each(["before", "after"])(
    "keeps the other edit reports when a file disappears %s formatting",
    (when) => {
      const missing = at("packages/api/src/a.ts");
      const changed = at("packages/api/src/b.ts");
      const calls: Command[] = [];
      let formatted = false;

      const response = hook(
        (command) => {
          calls.push(command);
          formatted = true;

          return ok;
        },
        () => 0,
        (file) => {
          if (file === missing && (when === "before" || formatted)) {
            throw new Error("unreadable");
          }

          return Buffer.from(formatted && file === changed ? "new" : "old");
        },
      );

      expect(response.exit).toBe(0);
      expect(contextOf(response)).toContain(
        "packages/api/src/a.ts: could not read",
      );
      expect(contextOf(response)).toContain(
        "packages/api/src/b.ts: reformatted by Oxfmt",
      );
      expect(calls.map((command) => command.tool)).toEqual(["oxfmt", "oxlint"]);
      assert.isDefined(calls[0]);
      assert.isDefined(calls[1]);
      expect(calls[1].files).toContain(changed);
      expect(calls[1].files).not.toContain(missing);
      expect(calls[1].args).not.toContain(missing);

      expect(calls[0].files.includes(missing)).toBe(when === "after");
      expect(calls[0].args.includes(missing)).toBe(when === "after");
    },
  );

  it("never launches a tool without paths when all files disappear", () => {
    const calls: Command[] = [];

    const response = hook(
      (command) => {
        calls.push(command);

        return ok;
      },
      () => 0,
      () => {
        throw new Error("removed");
      },
    );

    expect(calls).toEqual([]);
    expect(contextOf(response).split("\n")).toHaveLength(6);
  });

  it("describes the read-only formatting checks after a timeout", () => {
    const response = hook((command) =>
      command.tool === "oxfmt"
        ? { error: Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }) }
        : ok,
    );

    expect(contextOf(response)).toContain(
      "Pre-commit and CI still check formatting",
    );
  });

  it("reports nonzero formatter exits even when no file changed", () => {
    const response = hook((command) =>
      command.tool === "oxfmt"
        ? { status: 1, stdout: "", stderr: "invalid syntax" }
        : ok,
    );

    expect(contextOf(response)).toContain(
      "Oxfmt could not format every edited file",
    );
    expect(contextOf(response)).toContain("invalid syntax");
  });

  it("starts no tool for files outside its own checkout", () => {
    const calls: Command[] = [];

    const response = afterEdit({
      harness: "claude",
      input: JSON.stringify({
        tool_input: { file_path: path.resolve("/elsewhere/core/apps/x/a.ts") },
      }),
      env: { NODE_ENV: "test" },
      root: ROOT,
      exists: always,
      tools: installed,
      writable: (_root: string, files: string[]) => files,
      run: (command: Command) => {
        calls.push(command);

        return ok;
      },
    });

    expect(calls).toEqual([]);
    expect(response.stdout).toBe("");
  });
});

describe("edit hook process", () => {
  function git(root: string, ...args: string[]) {
    return execFileSync("git", args, {
      cwd: root,
      env: { ...repositoryGitEnvironment(), NODE_ENV: process.env.NODE_ENV },
      encoding: "utf-8",
    });
  }

  function runPatch(root: string, files: string[], mode = "") {
    const command = [
      "*** Begin Patch",
      ...files.map((file) => `*** Update File: ${file}`),
      "*** End Patch",
    ].join("\n");

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "codex"],
      {
        cwd: root,
        input: JSON.stringify({
          cwd: root,
          tool_name: "apply_patch",
          tool_input: { command },
        }),
        encoding: "utf-8",
        timeout: 120_000,
        env: {
          ...repositoryGitEnvironment(),
          NODE_ENV: process.env.NODE_ENV,
          ASYM_EDIT_HOOK: mode,
        },
      },
    );

    expect(result.status, result.stderr).toBe(0);

    return result.stdout ? contextOf(result) : "";
  }

  function runHook(harness: string, input: string, env = {}) {
    return spawnSync(process.execPath, [HOOK, harness], {
      input,
      encoding: "utf-8",
      env: { ...process.env, ...env },
      timeout: 60_000,
    });
  }

  it("never runs the tools of another tree that looks like a checkout", () => {
    const planted = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-"));
    created.push(planted);
    const sentinel = path.join(planted, "ran.txt");

    const plantedFiles: [string, string][] = [
      [
        "tooling/quality/lint.mts",
        `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(sentinel)}, "ran");`,
      ],
      ["eslint.config.mjs", "export default [];\n"],
      [
        "node_modules/oxfmt/bin/oxfmt",
        `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "oxfmt");\n`,
      ],
      [
        "node_modules/eslint/bin/eslint.js",
        `require("node:fs").writeFileSync(${JSON.stringify(sentinel)}, "eslint");\n`,
      ],
      ["apps/x/page.tsx", "export   const a=1\n"],
    ];

    for (const [relative, text] of plantedFiles) {
      mkdirSync(path.dirname(path.join(planted, relative)), {
        recursive: true,
      });
      writeFileSync(path.join(planted, relative), text);
    }

    const file = path.join(planted, "apps", "x", "page.tsx");

    const result = runHook(
      "claude",
      JSON.stringify({
        cwd: planted,
        tool_name: "Write",
        tool_input: { file_path: file },
      }),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(existsSync(sentinel)).toBe(false);
    expect(readFileSync(file, "utf-8")).toBe("export   const a=1\n");
  });

  it("exits quietly for an edit in another tree that has no installed tools", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-"));
    created.push(root);
    mkdirSync(path.join(root, "tooling", "eslint-config"), { recursive: true });
    writeFileSync(path.join(root, "tooling", "eslint-config", "lint.mjs"), "");
    mkdirSync(path.join(root, "apps", "x"), { recursive: true });
    const file = path.join(root, "apps", "x", "page.tsx");
    writeFileSync(file, "export   const a=1\n");

    const result = runHook(
      "claude",
      JSON.stringify({
        cwd: root,
        tool_name: "Write",
        tool_input: { file_path: file },
      }),
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("");
    expect(readFileSync(file, "utf-8")).toBe("export   const a=1\n");
  });

  it.each([["claude"], ["codex"], ["cursor"], ["unknown"]])(
    "exits quietly on an unreadable %s payload",
    (harness) => {
      const result = runHook(harness, "{not json");
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
      expect(result.stderr).toBe("");
    },
  );

  it("keeps edited files intact and reports unused imports and core/no-comments through Oxlint", () => {
    const root = policyFixture();
    created.push(root);
    git(root, "init", "--quiet");
    linked.push(path.join(root, "node_modules"));

    for (const relative of [
      HOOK,
      "oxfmt.config.mts",
      "scripts/lib/format-options.mts",
    ]) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      copyFileSync(relative, path.join(root, relative));
    }

    writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ private: true }),
    );

    const unused = [
      'import { readFileSync } from "node:fs";',
      'import path from "node:path";',
      "",
      'export const probe = (): string => readFileSync("x", "utf8");',
      "",
    ].join("\n");

    const commented = [
      "// new comment banned in source",
      "export const count = 1;",
      "",
    ].join("\n");

    const write = (relative: string, text: string) => {
      mkdirSync(path.dirname(path.join(root, relative)), {
        recursive: true,
      });
      writeFileSync(path.join(root, relative), text);
    };

    write("packages/api/src/hook-unused.ts", unused);
    write("packages/api/src/hook-comment.ts", commented);

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "codex"],
      {
        input: JSON.stringify({
          cwd: root,
          tool_name: "apply_patch",
          tool_input: {
            command: [
              "*** Begin Patch",
              "*** Update File: packages/api/src/hook-unused.ts",
              "*** Update File: packages/api/src/hook-comment.ts",
              "*** End Patch",
            ].join("\n"),
          },
        }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "" },
        timeout: 170_000,
      },
    );

    expect(result.status).toBe(0);

    const read = (relative: string) =>
      readFileSync(path.join(root, relative), "utf-8");

    expect(read("packages/api/src/hook-unused.ts")).toBe(unused);
    expect(read("packages/api/src/hook-comment.ts")).toBe(commented);

    const context = contextOf(result);

    expect(context).toMatch(
      /hook-unused\.ts:[^\n]*\n(?:[^\n]*\n)*?\s+2:\d+ \S*no-unused-vars\S* [^\n]*path/,
    );
    expect(context).toMatch(
      /hook-comment\.ts:[^\n]*\n(?:[^\n]*\n)*?\s+1:\d+ core\(no-comments\)/,
    );
  }, 180_000);

  function copyHook(root: string) {
    for (const relative of HOOK_FILES) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      copyFileSync(relative, path.join(root, relative));
    }
  }

  // A scratch checkout holding a copy of the hook and a link to this
  // checkout's installed tools (formatting only: no lint configuration).
  function formattingCheckout() {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-real-"));
    created.push(root);
    copyHook(root);
    symlinkSync(
      path.resolve("node_modules"),
      path.join(root, "node_modules"),
      "junction",
    );
    linked.push(path.join(root, "node_modules"));
    mkdirSync(path.join(root, "docs"));
    git(root, "init", "--quiet");

    return root;
  }

  const unformatted = "#   Title\n\n\n\nSome   text.\n";
  const formatted = "# Title\n\nSome text.\n";

  it("formats only safe files without the lint launcher and keeps the index intact", () => {
    const root = formattingCheckout();
    const staged = "docs/part [1].md";
    const ignored = "docs/local copy.md";
    const safe = "docs/ordinary.md";
    writeFileSync(path.join(root, ".gitignore"), `${ignored}\n`);
    writeFileSync(path.join(root, staged), "staged version\n");
    git(root, "add", "--", staged);

    for (const file of [ignored, staged, safe]) {
      writeFileSync(path.join(root, file), unformatted);
    }

    const result = runPatch(root, [staged, ignored, safe], "format");

    expect(readFileSync(path.join(root, staged), "utf-8")).toBe(unformatted);
    expect(readFileSync(path.join(root, ignored), "utf-8")).toBe(unformatted);
    expect(git(root, "show", `:${staged}`)).toBe("staged version\n");
    expect(readFileSync(path.join(root, safe), "utf-8")).toBe(formatted);
    expect(result).toContain(`Oxfmt skipped: ${staged} (partially staged)`);
    expect(result).toContain(`Oxfmt skipped: ${ignored} (Git-ignored)`);
    expect(result).toContain(`${safe}: reformatted`);

    writeFileSync(path.join(root, safe), unformatted);
    expect(runPatch(root, [staged, ignored], "format")).toContain(
      "Oxfmt skipped:",
    );
    expect(readFileSync(path.join(root, safe), "utf-8")).toBe(unformatted);
  }, 120_000);

  it("reports real skipped lint paths together with bad, corrected and excluded edits", () => {
    const root = formattingCheckout();

    for (const relative of launcherFiles) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      copyFileSync(relative, path.join(root, relative));
    }

    const edited = "scripts/probe.ts";
    const excluded = "scripts/hidden.ts";

    writeFileSync(
      path.join(root, "oxlint.config.mts"),
      'export default { ignorePatterns: ["scripts/hidden.ts"], rules: { "no-debugger": "error" } };',
    );
    writeFileSync(path.join(root, ".gitignore"), `${excluded}\n`);
    writeFileSync(path.join(root, excluded), "export  const secret=1\n");
    writeFileSync(path.join(root, edited), "debugger;\n");
    const mixed = runPatch(root, [edited, excluded]);

    expect(mixed).toContain(`Oxfmt skipped: ${excluded} (Git-ignored)`);
    expect(mixed).toContain(`Oxlint skipped: ${excluded}`);
    expect(mixed).toContain("no-debugger");

    writeFileSync(path.join(root, edited), "export const value = 1;\n");

    for (const subset of [[excluded], [edited, excluded]]) {
      const clean = runPatch(root, subset);

      expect(clean).toContain(`Oxlint skipped: ${excluded}`);
      expect(clean).not.toContain("no-debugger");
      expect(clean).not.toContain("no readable results");
    }

    expect(runPatch(root, [edited])).toBe("");
    expect(readFileSync(path.join(root, excluded), "utf-8")).toBe(
      "export  const secret=1\n",
    );
  }, 120_000);

  it("refuses a write when Git cannot prove the target is safe", () => {
    const root = formattingCheckout();
    const file = "docs/probe.md";
    writeFileSync(path.join(root, file), unformatted);
    rmSync(path.join(root, ".git"), { recursive: true });
    expect(runPatch(root, [file], "format")).toContain("could not verify Git");
    expect(readFileSync(path.join(root, file), "utf-8")).toBe(unformatted);
  });

  it("acts on a checkout reached through a link or junction", () => {
    const root = formattingCheckout();
    const via = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-link-"));
    created.push(via);
    const link = path.join(via, "core");
    symlinkSync(root, link, "junction");
    linked.push(link);

    const links: [string, string][] = [
      [path.join(link, HOOK), path.join(link, "docs", "a.md")],
      [path.join(root, HOOK), path.join(link, "docs", "b.md")],
      [path.join(link, HOOK), path.join(root, "docs", "c.md")],
    ];

    for (const [script, file] of links) {
      writeFileSync(file, unformatted);

      const result = spawnSync(process.execPath, [script, "claude"], {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "format" },
        timeout: 60_000,
      });

      expect(result.status, file).toBe(0);
      expect(readFileSync(file, "utf-8"), file).toBe(formatted);
      expect(contextOf(result), file).toBe(
        `docs/${path.basename(file)}: reformatted by Oxfmt; re-read it before the next edit.`,
      );
    }
  }, 120_000);

  it("does not rewrite through a Git-ignored link inside the checkout", () => {
    const root = formattingCheckout();
    const link = path.join(root, "ignored");

    symlinkSync(path.join(root, "docs"), link, "junction");
    linked.push(link);
    writeFileSync(path.join(root, ".gitignore"), "ignored\n");
    writeFileSync(path.join(root, "docs", "notes.md"), unformatted);

    runPatch(root, ["ignored/notes.md"], "format");

    expect(readFileSync(path.join(root, "docs", "notes.md"), "utf-8")).toBe(
      unformatted,
    );
  });

  it("refuses a file whose real path leaves the checkout", () => {
    const root = formattingCheckout();
    const outside = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-out-"));
    created.push(outside);
    const escape = path.join(root, "docs", "escape");
    symlinkSync(outside, escape, "junction");
    linked.push(escape);
    writeFileSync(path.join(outside, "notes.md"), unformatted);

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "claude"],
      {
        input: JSON.stringify({
          tool_input: { file_path: path.join(escape, "notes.md") },
        }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "format" },
        timeout: 60_000,
      },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
    expect(readFileSync(path.join(outside, "notes.md"), "utf-8")).toBe(
      unformatted,
    );
  });

  it("leaves a named file alone when the formatter policy ignores it", () => {
    const root = formattingCheckout();

    for (const relative of [".prettierignore", "oxfmt.config.mts"]) {
      copyFileSync(relative, path.join(root, relative));
    }

    rmSync(path.join(root, "scripts", "lib"), { recursive: true });
    symlinkSync(
      path.resolve("scripts/lib"),
      path.join(root, "scripts", "lib"),
      "junction",
    );
    linked.push(path.join(root, "scripts", "lib"));

    const source = "export   const a=1\n";
    const control = "scripts/probe.mjs";

    const ignored = [
      "docs/qa/probe.mjs",
      "packages/database/types/probe.generated.ts",
    ];

    for (const relative of [control, ...ignored]) {
      mkdirSync(path.dirname(path.join(root, relative)), { recursive: true });
      writeFileSync(path.join(root, relative), source);
    }

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "codex"],
      {
        input: JSON.stringify({
          cwd: root,
          tool_name: "apply_patch",
          tool_input: {
            command: [
              "*** Begin Patch",
              ...[control, ...ignored].map(
                (relative) => `*** Update File: ${relative}`,
              ),
              "*** End Patch",
            ].join("\n"),
          },
        }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "format" },
        timeout: 60_000,
      },
    );

    expect(result.status).toBe(0);
    expect(readFileSync(path.join(root, control), "utf-8")).not.toBe(source);

    for (const relative of ignored) {
      expect(readFileSync(path.join(root, relative), "utf-8"), relative).toBe(
        source,
      );
    }

    expect(contextOf(result)).toBe(
      `${control}: reformatted by Oxfmt; re-read it before the next edit.`,
    );
  }, 120_000);

  it("formats and says Oxlint is not installed in a checkout without the lint launcher", () => {
    const root = formattingCheckout();
    const file = path.join(root, "scripts", "probe.mjs");
    writeFileSync(file, "export   const a=1\n");

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "claude"],
      {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "" },
        timeout: 60_000,
      },
    );

    expect(result.status).toBe(0);
    expect(readFileSync(file, "utf-8")).not.toBe("export   const a=1\n");
    expect(contextOf(result).split("\n")).toEqual([
      "scripts/probe.mjs: reformatted by Oxfmt; re-read it before the next edit.",
      "The edit hook did not lint scripts/probe.mjs: Oxlint is not installed in this checkout. Run bun install --frozen-lockfile. CI still lints.",
    ]);
  }, 120_000);

  it("names both tools and leaves the file unchanged in a checkout with no installed tools", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "core-edit-hook-bare-"));
    created.push(root);
    copyHook(root);
    const file = path.join(root, "scripts", "probe.mjs");
    writeFileSync(file, "export   const a=1\n");

    const result = spawnSync(
      process.execPath,
      [path.join(root, HOOK), "claude"],
      {
        input: JSON.stringify({ tool_input: { file_path: file } }),
        encoding: "utf-8",
        env: { ...process.env, ASYM_EDIT_HOOK: "" },
        timeout: 60_000,
      },
    );

    expect(result.status).toBe(0);
    expect(readFileSync(file, "utf-8")).toBe("export   const a=1\n");
    expect(contextOf(result).split("\n")).toEqual([
      "The edit hook did not format scripts/probe.mjs: Oxfmt is not installed in this checkout. Run bun install --frozen-lockfile. CI still checks formatting.",
      "The edit hook did not lint scripts/probe.mjs: Oxlint is not installed in this checkout. Run bun install --frozen-lockfile. CI still lints.",
    ]);
  });

  it("does nothing when switched off", () => {
    const result = runHook(
      "claude",
      JSON.stringify({ tool_input: { file_path: path.resolve("README.md") } }),
      { ASYM_EDIT_HOOK: "off" },
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

// These pin the edit hook's own entries, not the whole files: other settings
// and other hooks may be added beside them.
describe("harness hook configuration", () => {
  type Entry = {
    matcher?: string;
    hooks: { command: string; timeout?: number }[];
  };

  const editHooks = (groups: Entry[] = []) =>
    groups.flatMap((group) =>
      group.hooks
        .filter((hook) =>
          JSON.stringify(hook).includes("scripts/agent-hooks/after-edit.mjs"),
        )
        .map((hook) => ({ matcher: group.matcher, hook })),
    );

  // The hook stops itself before the harness would kill it.
  const outlastsBudget = (seconds: unknown) =>
    expect(Number(seconds) * 1000).toBeGreaterThan(HOOK_BUDGET_MS);

  it("wires Claude Code's PostToolUse edit hook in exec form", () => {
    expect(claudeSettings.env).toMatchObject({ MCP_TIMEOUT: "120000" });

    const found = editHooks(claudeSettings.hooks.PostToolUse);

    expect(found).toHaveLength(1);
    assert.isDefined(found[0]);
    expect(found[0].matcher).toBe("Edit|Write");
    expect(found[0].hook).toMatchObject({
      type: "command",
      command: "node",
      args: [
        `\${CLAUDE_PROJECT_DIR}/scripts/agent-hooks/after-edit.mjs`,
        "claude",
      ],
    });
    outlastsBudget(found[0].hook.timeout);
  });

  it("wires Codex's PostToolUse edit hook for apply_patch", () => {
    // The text shown beside the hook a Codex user is asked to trust says
    // what it does: it formats and reports, and applies no ESLint fix.
    expect(codexHooks.description).toMatch(/Oxfmt --write/);
    expect(codexHooks.description).toMatch(/Oxlint/);
    expect(codexHooks.description).not.toMatch(/--fix/);

    const found = editHooks(codexHooks.hooks.PostToolUse);

    expect(found).toHaveLength(1);
    assert.isDefined(found[0]);
    expect(found[0].matcher).toBe("^apply_patch$");
    expect(found[0].hook).toMatchObject({
      type: "command",
      command:
        'node "$(git rev-parse --show-toplevel)/scripts/agent-hooks/after-edit.mjs" codex',
    });
    outlastsBudget(found[0].hook.timeout);
    // One representation per layer: no inline [hooks] in config.toml.
    expect(readFileSync(".codex/config.toml", "utf-8")).not.toMatch(
      /^\[\[?hooks/m,
    );
  });

  it("wires Cursor's afterFileEdit edit hook", () => {
    expect(cursorHooks.version).toBe(1);

    const found = cursorHooks.hooks.afterFileEdit.filter((hook) =>
      hook.command.includes("scripts/agent-hooks/after-edit.mjs"),
    );

    expect(found).toHaveLength(1);
    assert.isDefined(found[0]);
    expect(found[0].command).toBe(
      "node scripts/agent-hooks/after-edit.mjs cursor",
    );
    outlastsBudget(found[0].timeout);
  });
});
