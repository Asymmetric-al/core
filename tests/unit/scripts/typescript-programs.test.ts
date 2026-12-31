import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  checkListedPrograms,
  checkProgramCoverage,
  checkWorkspaceTypecheck,
  classify,
  classifyFile,
  classifyTree,
  discoverPrograms,
  listMembers,
  listProgramInputs,
  listRoots,
  noProgramRules,
  programPolicyProblems,
  programsScriptConfigs,
  readCompilerOptions,
  rollUp,
  root,
  typecheckOptionProblems,
} from "../../../scripts/verify/typescript-programs.mts";
import type {
  FileEntry,
  Program,
} from "../../../scripts/verify/typescript-programs.mts";

const program = (config: string): Program => ({
  config,
  role: "typecheck",
  gate: "test",
  reason: "test",
});

const entry = (
  file: string,
  roots = "a/tsconfig.json",
  fileClass: FileEntry["class"] = "compiled",
): FileEntry => ({ file, class: fileClass, roots, kind: "" });

describe("program inventory", () => {
  it("reads indexed and new paths without Git quoting or line splitting", () => {
    const cwd = mkdtempSync(path.join(tmpdir(), "compiler-inventory-"));

    try {
      execFileSync("git", ["init", "--quiet"], { cwd });
      const names = ["français.ts", "文件.mts", "tsconfig.á.json"];

      if (process.platform !== "win32") {
        names.push("line\nbreak.tsx", "tab\tfile.cts", 'quoted"name.ts');
      }

      for (const name of names) {
        writeFileSync(path.join(cwd, name), "");
      }

      execFileSync("git", ["add", "--force", "--", "français.ts"], { cwd });
      expect(listProgramInputs(cwd).sort()).toEqual(names.sort());
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("limits parallelism within each native listing and propagates compiler failures", async () => {
    const config = "missing-program/tsconfig.json";
    const spawned = channel("tracing:child_process.spawn:end");
    const launches: unknown[] = [];

    const observe = (message: unknown) => {
      launches.push(message);
    };

    spawned.subscribe(observe);

    try {
      await expect(listMembers(config, [])).rejects.toThrow(
        `tsc --listFilesOnly -p ${config} exited`,
      );
    } finally {
      spawned.unsubscribe(observe);
    }

    expect(launches).toHaveLength(1);
    expect(launches[0]).toHaveProperty(
      "process.spawnargs",
      expect.arrayContaining([config, "--listFilesOnly", "--singleThreaded"]),
    );
  });

  it("discovers a workspace config and members with unusual names", async () => {
    const output = path.join(root, "test-results");
    mkdirSync(output, { recursive: true });
    const cwd = mkdtempSync(path.join(output, "compiler-paths-"));

    try {
      const workspace =
        process.platform === "win32" ? "français" : 'français\t"\né';

      const dir = path.posix.join("packages", workspace);
      const config = path.posix.join(dir, "tsconfig.json");
      const file = path.posix.join(dir, "文件.ts");
      const conventional = "node ../../tooling/quality/typecheck.mts --noEmit";

      mkdirSync(path.join(cwd, dir), { recursive: true });
      execFileSync("git", ["init", "--quiet"], { cwd });
      writeFileSync(
        path.join(cwd, "package.json"),
        JSON.stringify({
          scripts: {
            "typecheck:programs":
              "node tooling/quality/typecheck.mts -p tsconfig.root.json",
          },
        }),
      );
      writeFileSync(
        path.join(cwd, dir, "package.json"),
        JSON.stringify({ scripts: { typecheck: conventional } }),
      );
      writeFileSync(
        path.join(cwd, config),
        JSON.stringify({ compilerOptions: { types: [] }, include: ["*.ts"] }),
      );
      writeFileSync(path.join(cwd, file), "export const ready = true;");

      const inputs = listProgramInputs(cwd);

      const configs = discoverPrograms(inputs, cwd).map(
        ({ config: name }) => name,
      );

      expect(configs).toContain(config);
      const base = path.relative(root, cwd).split(path.sep).join("/");
      const names = inputs.map((name) => path.posix.join(base, name));
      const members = await listMembers(path.posix.join(base, config), names);
      expect(members).toEqual([path.posix.join(base, file)]);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it("gives every active central test exactly one checked root", () => {
    const memberships = new Map<string, string[]>();
    const inputs = listProgramInputs();

    for (const { config, role } of discoverPrograms(inputs)) {
      if (!config.startsWith("tests/") || role !== "typecheck") {
        continue;
      }

      for (const file of listRoots(config)) {
        const roots = memberships.get(file) ?? [];
        roots.push(config);
        memberships.set(file, roots);
      }
    }

    const active = inputs.filter(
      (file) =>
        /^tests\/.*\.(?:ts|tsx|cts|mts)$/s.test(file) &&
        !file.startsWith("tests/fixtures/capability-registry/"),
    );

    expect(active.length).toBeGreaterThan(0);
    expect(
      active.filter((file) => memberships.get(file)?.length !== 1),
    ).toEqual([]);
  });

  it("reads each config of the typecheck:programs script in order", () => {
    expect(
      programsScriptConfigs(
        "node tooling/quality/typecheck.mts -p tsconfig.root.json && node tooling/quality/typecheck.mts -p scripts/tsconfig.json",
      ),
    ).toEqual(["tsconfig.root.json", "scripts/tsconfig.json"]);
  });

  it.each([
    "",
    "node tooling/quality/typecheck.mts --noEmit",
    "node tooling/quality/typecheck.mts -p a.json && node other.mjs",
    "tsc -p tsconfig.root.json",
    "node tooling/quality/typecheck.mts -p a.json --noCheck && node tooling/quality/typecheck.mts -p b.json",
    "exit 0 && node tooling/quality/typecheck.mts -p a.json",
    "node tooling/quality/typecheck.mts -p a.json || true",
  ])(
    "refuses a typecheck:programs script it cannot read in full: %j",
    (script) => {
      expect(() => programsScriptConfigs(script)).toThrow(
        "Unexpected typecheck:programs script",
      );
    },
  );

  const plain = "node ../../tooling/quality/typecheck.mts --noEmit";

  const routeTypes =
    "next typegen && node ../../tooling/quality/typecheck.mts --noEmit";

  it("accepts each workspace's type-check script only in the form in use today", () => {
    expect(() =>
      checkWorkspaceTypecheck("packages/lib/package.json", plain, false),
    ).not.toThrow();
    expect(() =>
      checkWorkspaceTypecheck("apps/admin/package.json", routeTypes, true),
    ).not.toThrow();
  });

  it.each([
    ["packages/lib/package.json", `exit 0 && ${plain}`, false],
    ["packages/lib/package.json", `true; ${plain}`, false],
    ["packages/lib/package.json", `${plain} || true`, false],
    ["packages/lib/package.json", `${plain} --noCheck`, false],
    ["packages/lib/package.json", routeTypes, false],
    ["apps/admin/package.json", plain, true],
    ["apps/admin/package.json", `exit 0 && ${routeTypes}`, true],
    ["apps/admin/package.json", `${routeTypes} && exit 0`, true],
  ])("refuses the type-check script of %s: %j", (file, script, nextApp) => {
    expect(() => checkWorkspaceTypecheck(file, script, nextApp)).toThrow(
      `${file}: script typecheck must be exactly "${nextApp ? routeTypes : plain}"`,
    );
  });

  it("refuses a listed program with the typecheck role, since no gate runs a listed config", () => {
    expect(() =>
      checkListedPrograms([
        { ...program("zzdir/tsconfig.json"), role: "lint-context" },
      ]),
    ).not.toThrow();
    expect(() => checkListedPrograms([program("zzdir/tsconfig.json")])).toThrow(
      "zzdir/tsconfig.json: a listed program cannot have the typecheck role",
    );
  });

  it("refuses a type-check program whose options switch checking off", () => {
    expect(typecheckOptionProblems("packages/lib/tsconfig.json", {})).toEqual(
      [],
    );
    expect(
      typecheckOptionProblems("packages/lib/tsconfig.json", { noCheck: true }),
    ).toEqual([
      "packages/lib/tsconfig.json: noCheck is true, so bun run typecheck reads its files without checking them",
    ]);
  });

  it("reads a program's options through its extends chain", () => {
    expect(readCompilerOptions("packages/lib/tsconfig.json")).toMatchObject({
      strict: true,
    });
  });

  it("says what to do about a file in no program and under no rule", () => {
    expect(() => classifyTree(["zz/orphan.ts"], new Map(), new Map())).toThrow(
      "Tracked TypeScript in no program and no named reason: zz/orphan.ts. Add each file to the include of the program that should type-check it (a product file belongs in its workspace's tsconfig.json), or name why it is in no program with a rule in noProgramRules (scripts/verify/typescript-programs.mts) for review.",
    );
  });

  it("classes a file by the strongest program it is in", () => {
    expect(classify(["lint-context", "typecheck"])).toBe("compiled");
    expect(classify(["lint-context", "other-gate"])).toBe("compiled-elsewhere");
    expect(classify(["lint-context"])).toBe("lint-context");
    expect(classify([])).toBe("none");
  });

  it("refuses an unclassified, duplicate or missing program config", () => {
    expect(() =>
      checkProgramCoverage([program("a/tsconfig.json")], ["a/tsconfig.json"]),
    ).not.toThrow();
    expect(() =>
      checkProgramCoverage(
        [program("a/tsconfig.json")],
        ["a/tsconfig.json", "b/tsconfig.json"],
      ),
    ).toThrow("Unclassified tsconfig files");
    expect(() =>
      checkProgramCoverage(
        [program("a/tsconfig.json"), program("a/tsconfig.json")],
        ["a/tsconfig.json"],
      ),
    ).toThrow("Programs listed twice");
    expect(() =>
      checkProgramCoverage([program("a/tsconfig.json")], []),
    ).toThrow("Programs without a tracked config");
  });

  it("states a directory's default once and lists only the exceptions", () => {
    expect(
      rollUp([
        entry("a/one.ts"),
        entry("a/two.ts"),
        entry("a/sub/three.ts"),
        entry("a/sub/odd.ts", "b/tsconfig.json"),
        entry("a/other/four.ts", "", "none"),
        entry("a/other/five.ts", "", "none"),
      ]),
    ).toEqual([
      {
        path: "a/**",
        files: 3,
        class: "compiled",
        roots: "a/tsconfig.json",
        kind: "",
      },
      {
        path: "a/other/**",
        files: 2,
        class: "none",
        roots: "",
        kind: "",
        members: ["a/other/five.ts", "a/other/four.ts"],
      },
      {
        path: "a/sub/odd.ts",
        files: 1,
        class: "compiled",
        roots: "b/tsconfig.json",
        kind: "",
      },
    ]);
  });

  it("does not give a directory the program of one of its subdirectories", () => {
    expect(
      rollUp([
        entry("p/x/one.ts", "p/x/tsconfig.json"),
        entry("p/x/two.ts", "p/x/tsconfig.json"),
        entry("p/y/three.ts", "p/y/tsconfig.json"),
        entry("root.ts", "tsconfig.root.json"),
      ]).map((scope) => [scope.path, scope.files, scope.roots]),
    ).toEqual([
      ["**", 1, "tsconfig.root.json"],
      ["p/x/**", 2, "p/x/tsconfig.json"],
      ["p/y/**", 1, "p/y/tsconfig.json"],
    ]);
  });
});

describe("file classes", () => {
  it("keeps the lint-context class of a file that no rule names", () => {
    expect(
      classifyFile("tests/fixtures/base-ui-compliance/main.tsx", [
        "lint-context",
      ]),
    ).toEqual({ class: "lint-context", kind: "" });
    expect(classifyFile("apps/admin/lib/orphan.ts", ["lint-context"])).toEqual({
      class: "lint-context",
      kind: "",
    });
  });

  it("names the rule of a file that a gate does not compile, and none for a compiled one", () => {
    expect(
      classifyFile("docs/qa/admin-workspaces-hillclimb/fixtures/probe.ts", [
        "evidence",
      ]),
    ).toEqual({ class: "evidence", kind: "evidence" });
    expect(
      classifyFile("docs/qa/admin-workspaces-hillclimb/fixtures/probe.ts", [
        "evidence",
        "typecheck",
      ]),
    ).toEqual({ class: "compiled", kind: "" });
    expect(classifyFile("vendor/pkg/index.ts", [])).toEqual({
      class: "none",
      kind: "vendored",
    });
    expect(classifyFile("apps/admin/lib/lost.ts", [])).toEqual({
      class: "none",
      kind: "",
    });
  });
});

describe("program record policy", () => {
  const scope = (
    scopePath: string,
    scopeClass: FileEntry["class"] = "compiled",
    kind = "",
    files = 1,
  ) => ({ path: scopePath, class: scopeClass, kind, files });

  const file = (
    filePath: string,
    fileClass: FileEntry["class"] = "compiled",
    kind = "",
  ): FileEntry => ({ file: filePath, class: fileClass, roots: "", kind });

  const record = [
    scope("**"),
    scope("tests/**", "lint-context"),
    scope("vendor/**", "none", "vendored"),
  ];

  it("accepts a record whose scopes describe every file with its class and kind, whatever the counts", () => {
    expect(
      programPolicyProblems(record, [
        file("apps/admin/page.tsx"),
        file("apps/admin/new-page.tsx"),
        file("tests/unit/a.test.ts", "lint-context"),
        file("vendor/pkg/index.ts", "none", "vendored"),
      ]),
    ).toEqual([]);
  });

  it("rejects a same-count replacement inside an uncompiled scope", () => {
    const first = file("vendor/foo.ts", "none", "vendored");
    const next = file("vendor/bar.ts", "none", "vendored");
    const old = rollUp([file("apps/admin/page.tsx"), first]);
    expect(
      programPolicyProblems(old, [file("apps/admin/page.tsx"), first]),
    ).toEqual([]);
    expect(
      programPolicyProblems(old, [file("apps/admin/page.tsx"), next]).join(
        "\n",
      ),
    ).toContain("vendor/bar.ts");
  });

  it("refuses a file that no scope describes", () => {
    expect(
      programPolicyProblems(
        [scope("apps/**"), scope("tests/**", "lint-context")],
        [
          file("apps/admin/page.tsx"),
          file("tests/unit/a.test.ts", "lint-context"),
          file("packages/new/index.ts"),
        ],
      ),
    ).toEqual([
      "packages/new/index.ts: no scope of tooling/quality/program-inventory.json describes it",
    ]);
  });

  it("refuses a scope that describes no file", () => {
    expect(
      programPolicyProblems(
        [...record, scope("packages/gone/**"), scope("apps/old.ts")],
        [
          file("apps/admin/page.tsx"),
          file("tests/unit/a.test.ts", "lint-context"),
          file("vendor/pkg/index.ts", "none", "vendored"),
        ],
      ),
    ).toEqual([
      "packages/gone/**: describes no tracked TypeScript file",
      "apps/old.ts: describes no tracked TypeScript file",
    ]);
  });

  it("refuses a scope listed twice", () => {
    expect(
      programPolicyProblems(
        [...record, scope("tests/**", "lint-context")],
        [
          file("apps/admin/page.tsx"),
          file("tests/unit/a.test.ts", "lint-context"),
          file("vendor/pkg/index.ts", "none", "vendored"),
        ],
      ),
    ).toEqual(["tests/**: listed twice"]);
  });

  it("refuses a file whose class or kind disagrees with its scope", () => {
    expect(
      programPolicyProblems(record, [
        file("apps/admin/page.tsx"),
        file("tests/unit/a.test.ts"),
        file("vendor/pkg/index.ts", "none", "managed-copy"),
      ]),
    ).toEqual([
      "tests/unit/a.test.ts: tests/** says lint-context, the programs say compiled",
      "vendor/pkg/index.ts: vendor/** says none (vendored), the programs say none (managed-copy)",
    ]);
  });

  it("refuses a product file that only a lint-context program holds, even when its scope says so", () => {
    expect(
      programPolicyProblems(
        [...record, scope("apps/admin/lib/orphan.ts", "lint-context")],
        [
          file("apps/admin/page.tsx"),
          file("apps/admin/lib/orphan.ts", "lint-context"),
          file("tests/unit/a.test.ts", "lint-context"),
          file("vendor/pkg/index.ts", "none", "vendored"),
        ],
      ),
    ).toEqual([
      "apps/admin/lib/orphan.ts: outside tests/ it is in no typecheck program (lint-context) and no rule names why",
    ]);
  });

  const uncompiled: FileEntry["class"][] = [
    "negative-fixture",
    "evidence",
    "compiled-elsewhere",
  ];

  it.each(uncompiled)(
    "refuses a product file that only a %s program holds",
    (fileClass) => {
      expect(
        programPolicyProblems(
          [scope("**", fileClass)],
          [file("packages/api/src/lost.ts", fileClass)],
        ),
      ).toEqual([
        `packages/api/src/lost.ts: outside tests/ it is in no typecheck program (${fileClass}) and no rule names why`,
      ]);
    },
  );

  it("refuses an uncompiled scope outside tests/ whose file count differs from the tree", () => {
    expect(
      programPolicyProblems(record, [
        file("apps/admin/page.tsx"),
        file("tests/unit/a.test.ts", "lint-context"),
        file("vendor/pkg/index.ts", "none", "vendored"),
        file("vendor/pkg/new.ts", "none", "vendored"),
      ]),
    ).toEqual([
      "vendor/**: the record counts 1 file in this uncompiled scope, the tree has 2. Run node scripts/verify/typescript-programs.mts --write and have the reason for each new file, none (vendored), reviewed.",
    ]);
    expect(
      programPolicyProblems(
        [scope("**"), scope("vendor/**", "none", "vendored", 2)],
        [
          file("apps/admin/page.tsx"),
          file("vendor/pkg/index.ts", "none", "vendored"),
        ],
      ),
    ).toEqual([
      "vendor/**: the record counts 2 files in this uncompiled scope, the tree has 1. Run node scripts/verify/typescript-programs.mts --write and have the reason for each new file, none (vendored), reviewed.",
    ]);
  });

  it("does not compare the count of a compiled scope or of a scope under tests/", () => {
    expect(
      programPolicyProblems(
        [
          scope("**", "compiled", "", 9),
          scope("tests/**", "lint-context", "", 9),
          scope("tests/fixtures/x/**", "none", "fixture", 9),
        ],
        [
          file("apps/admin/page.tsx"),
          file("tests/unit/a.test.ts", "lint-context"),
          file("tests/fixtures/x/a.ts", "none", "fixture"),
        ],
      ),
    ).toEqual([]);
  });

  it("refuses a tree with no TypeScript file", () => {
    expect(programPolicyProblems([scope("**")], [])).toEqual([
      "**: describes no tracked TypeScript file",
      "The program policy read no tracked TypeScript file, so it cannot show that every file is classed.",
    ]);
  });
});

describe("root, scripts and tooling programs", () => {
  const tracked = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf-8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => /\.(?:ts|tsx|mts|cts)$/.test(file));

  it("runs typecheck:programs whenever Turbo selects a workspace typecheck", () => {
    const manifest: unknown = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf-8"),
    );

    expect(manifest).toMatchObject({
      scripts: {
        typecheck: "turbo run typecheck",
      },
    });

    const turbo: unknown = JSON.parse(
      readFileSync(path.join(root, "turbo.json"), "utf-8"),
    );

    expect(turbo).toMatchObject({
      tasks: {
        "//#typecheck:programs": { outputs: [] },
      },
    });

    expect(turbo).toHaveProperty(
      ["tasks", "typecheck", "dependsOn"],
      expect.arrayContaining(["//#typecheck:programs"]),
    );

    const workflow = readFileSync(
      path.join(root, ".github/workflows/ci.yml"),
      "utf-8",
    );

    // The same-repository unit matrix also covers changes that select no workspace.
    expect(workflow).toContain(
      "\n          bunx turbo run typecheck //#typecheck:programs --affected",
    );
  });

  it("keeps code and compiler inputs in the root task without hashing manuals or deployment SHAs", () => {
    const result = execFileSync(
      process.execPath,
      [
        "node_modules/turbo/bin/turbo",
        "run",
        "typecheck:programs",
        "--dry=json",
        "--cache=local:rw",
      ],
      { cwd: root, encoding: "utf-8", maxBuffer: 16 * 1024 * 1024 },
    );

    const { globalCacheInputs, tasks } = z
      .object({
        globalCacheInputs: z.object({
          environmentVariables: z.object({
            specified: z.object({ env: z.array(z.string()) }),
          }),
        }),
        tasks: z.tuple([
          z.object({
            taskId: z.literal("//#typecheck:programs"),
            inputs: z.record(z.string(), z.string()),
          }),
        ]),
      })
      .parse(JSON.parse(result));

    expect(globalCacheInputs.environmentVariables.specified.env).not.toContain(
      "VERCEL_GIT_COMMIT_SHA",
    );

    const inputs = new Set(Object.keys(tasks[0].inputs));

    for (const file of [
      "tests/unit/scripts/typescript-programs.test.ts",
      "apps/donor/AGENTS.md",
      "apps/donor/CLAUDE.md",
      "apps/donor/README.md",
      "apps/donor/next.config.ts",
      "scripts/verify/ci-preflight.mjs",
      "tooling/quality/typecheck.mts",
      "tooling/typescript-config/base.json",
      "tsconfig.root.json",
      "bun.lock",
    ]) {
      expect(inputs.has(file), file).toBe(true);
    }

    for (const file of [
      "AGENTS.md",
      "CLAUDE.md",
      "README.md",
      "docs/ci.md",
      "openspec/project.md",
      ".agents/skills/tdd/SKILL.md",
    ]) {
      expect(inputs.has(file), file).toBe(false);
    }
  });

  it("compiles the Base UI browser fixture program in bun run typecheck, not only before its Playwright run", () => {
    expect(
      discoverPrograms().filter(
        ({ config }) =>
          config === "tests/fixtures/base-ui-compliance/tsconfig.json",
      ),
    ).toEqual([
      expect.objectContaining({
        role: "typecheck",
        gate: "bun run typecheck (typecheck:programs)",
      }),
    ]);
  });

  it("checks every type-check program: none sets noCheck", () => {
    const configs = discoverPrograms()
      .filter(({ role }) => role === "typecheck")
      .map(({ config }) => config);

    expect(configs.length).toBeGreaterThan(15);
    expect(
      configs.flatMap((config) =>
        typecheckOptionProblems(config, readCompilerOptions(config)),
      ),
    ).toEqual([]);
  });

  it("lists every tracked tsconfig as a program or a named non-program", () => {
    const configs = execFileSync(
      "git",
      [
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
        "--",
        "*tsconfig*.json",
      ],
      { cwd: root, encoding: "utf-8" },
    )
      .split("\0")
      .filter((file) => /(?:^|\/)tsconfig[^/]*\.json$/.test(file));

    expect(() =>
      checkProgramCoverage(discoverPrograms(), configs),
    ).not.toThrow();
  });

  it("accounts for every tracked TypeScript file by program or named exception", async () => {
    const programs = discoverPrograms();
    const roots = new Set(programs.flatMap(({ config }) => listRoots(config)));

    const files = execFileSync(
      "git",
      ["ls-files", "-z", "--", "*.ts", "*.tsx", "*.mts", "*.cts"],
      { cwd: root, encoding: "utf-8" },
    )
      .split("\0")
      .filter(Boolean);

    const unowned = new Set(
      files.filter(
        (file) =>
          !roots.has(file) &&
          !noProgramRules.some(({ prefix }) => file.startsWith(prefix)),
      ),
    );

    for (const { config } of programs) {
      if (unowned.size === 0) {
        break;
      }

      for (const member of await listMembers(config)) {
        unowned.delete(member);
      }
    }

    expect(files.length).toBeGreaterThan(0);
    expect([...unowned]).toEqual([]);
  });

  it.each([
    {
      config: "tsconfig.root.json",
      scope: (file: string) => !file.includes("/"),
    },
    {
      config: "scripts/tsconfig.json",
      scope: (file: string) => file.startsWith("scripts/"),
    },
    {
      config: "tooling/tsconfig.json",
      scope: (file: string) => file.startsWith("tooling/"),
    },
  ])(
    "$config compiles every tracked TypeScript file in its scope",
    async ({ config, scope }) => {
      const members = new Set(await listMembers(config));
      const inScope = tracked.filter(scope);
      expect(inScope.length).toBeGreaterThan(0);
      expect(inScope.filter((file) => !members.has(file))).toEqual([]);
    },
    60_000,
  );
});
