import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  compareToBaseline,
  measureComments,
  parseNameStatus,
  runCommentRatchet,
} from "../../../scripts/verify/comment-ratchet.mjs";
import { commentBaselineFile } from "../../../tooling/eslint-config/no-comments.mjs";

const COMMENTED = "// one\nexport const a = 1;\n// two\nexport const b = 2;\n";
const repositories: string[] = [];

function git(root: string, ...args: string[]) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=Comment Ratchet",
      "-c",
      "user.email=comment-ratchet@example.org",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: root, encoding: "utf-8" },
  );
}

function write(root: string, file: string, text: string) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

function repository(files: Record<string, string>) {
  const root = mkdtempSync(path.join(tmpdir(), "comment-ratchet-"));
  repositories.push(root);
  git(root, "init", "--quiet", "--initial-branch=develop");

  for (const [file, text] of Object.entries(files)) {
    write(root, file, text);
  }

  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--message=base");

  return root;
}

function run(root: string, ...args: string[]) {
  const output: string[] = [];

  const status = runCommentRatchet({
    root,
    args: ["--base", "develop", ...args],
    env: {},
    log: (line: string) => {
      output.push(line);
    },
    error: (line: string) => {
      output.push(line);
    },
  });

  return { status, output: output.join("\n") };
}

const baselineOf = (root: string): Record<string, number> =>
  z
    .record(z.string(), z.number())
    .parse(
      JSON.parse(readFileSync(path.join(root, commentBaselineFile), "utf-8")),
    );

afterEach(() => {
  for (const root of repositories.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("measureComments", () => {
  it("counts banned comments and the lines that hold nothing else", () => {
    expect(
      measureComments(
        "/**\n * Explains.\n */\nexport const a = 1; // trailing\n// prettier-ignore\nexport const b = 2;\n",
        "packages/api/src/a.ts",
      ),
    ).toEqual({ count: 2, lines: 3 });
  });

  it("counts a JSX comment line with its braces", () => {
    expect(
      measureComments(
        "export const A = () => (\n  <div>\n    {/* note */}\n  </div>\n);\n",
        "apps/admin/a.tsx",
      ),
    ).toEqual({ count: 1, lines: 1 });
  });

  it("does not take a URL or a shebang for a comment", () => {
    expect(
      measureComments(
        '#!/usr/bin/env node\nexport const url = "https://example.org/a";\n',
        "scripts/a.mjs",
      ),
    ).toEqual({ count: 0, lines: 0 });
  });
});

describe("compareToBaseline", () => {
  it("lists every file whose count differs from its record", () => {
    expect(
      compareToBaseline(
        { "a.ts": 1, "b.ts": 2, "d.ts": 4 },
        { "a.ts": 1, "b.ts": 3, "c.ts": 1 },
      ),
    ).toEqual([
      { file: "b.ts", count: 2, recorded: 3 },
      { file: "c.ts", count: 0, recorded: 1 },
      { file: "d.ts", count: 4, recorded: 0 },
    ]);
  });
});

describe("parseNameStatus", () => {
  it("reads changes and renames from NUL-separated output", () => {
    expect(
      parseNameStatus("M\0a.ts\0R087\0old.ts\0new.ts\0A\0c.ts\0D\0d.ts\0"),
    ).toEqual([
      { status: "M", file: "a.ts" },
      { status: "R", from: "old.ts", file: "new.ts" },
      { status: "A", file: "c.ts" },
      { status: "D", file: "d.ts" },
    ]);
  });
});

describe("the comment ratchet", () => {
  it("compares comments after a .cts comparison in both revisions", () => {
    const file = "scripts/main.cts";
    const root = repository({ [file]: "if (a<!--b) {} // note" });

    write(root, file, "if (a<!--b) return; // note");
    expect(run(root, "--write").status).toBe(0);
    expect(baselineOf(root)).toEqual({ [file]: 1 });

    write(root, file, "if (a<!--b) return; // changed");
    expect(run(root).output).toContain("new or replaced comment");
  });

  it("compares a CommonJS base with an ES module in the current package", () => {
    const file = "scripts/main.js";
    const manifest = "scripts/package.json";

    const root = repository({
      [file]: "if (!module.parent) return; // note",
      [manifest]: '{"type":"commonjs"}',
    });

    write(root, manifest, '{"type":"module"}');
    expect(() => run(root)).toThrow(`Cannot parse ${file}:`);

    write(root, file, "export const ready = true; // note");
    expect(run(root, "--write").status).toBe(0);
    write(root, file, "export const ready = true; // replaced");
    expect(run(root).output).toContain("new or replaced comment");
  });

  it("writes a baseline that mirrors the tree, then passes", () => {
    const root = repository({
      "packages/api/src/a.ts": COMMENTED,
      "packages/api/src/clean.ts": "export const c = 3;\n",
      "docs/tools/render.mjs": "// outside the banned trees\n",
      "tests/fixtures/input.ts": "// fixture data\n",
    });

    expect(run(root).status).toBe(1);
    expect(run(root, "--write").status).toBe(0);
    expect(baselineOf(root)).toEqual({ "packages/api/src/a.ts": 2 });
    expect(run(root)).toEqual({
      status: 0,
      output: "comment ratchet: 1 files, 2 comments, none new.",
    });
  });

  it("refuses a new comment in a file that already has some", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    write(root, "packages/api/src/a.ts", `${COMMENTED}// three\n`);

    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("packages/api/src/a.ts: 2 -> 3");
  });

  it.each([
    ["replacement", COMMENTED.replace("// one", "// changed")],
    ["duplicate", COMMENTED.replace("// one", "// two")],
    ["false exemption", COMMENTED.replace("// one", "// SAFETY: ?")],
    ["lower count", "// new\nexport const a = 1;\n"],
    ["block", COMMENTED.replace("// one", "/* one */")],
  ])("refuses %s even without count growth, including on write", (_, text) => {
    const file = "packages/api/src/a.ts";
    const root = repository({ [file]: COMMENTED });
    expect(run(root, "--write").status).toBe(0);
    write(root, file, text);

    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain(
      `${file}:${text.startsWith("// two") ? 3 : 1}`,
    );
    expect(run(root, "--write").status).toBe(1);
    expect(baselineOf(root)).toEqual({ [file]: 2 });
  });

  it("allows reordered old comments, relocation and preserved directives", () => {
    const file = "scripts/épreuve.mts";
    const root = repository({ [file]: COMMENTED });
    expect(run(root, "--write").status).toBe(0);
    write(
      root,
      file,
      "/*! License */\n// two\n// oxfmt-ignore\nexport const a = 1; // one\r\n",
    );
    expect(run(root).status).toBe(0);
  });

  it("rejects replacing a comment during a rename", () => {
    const file = "scripts/original.ts";
    const moved = "scripts/renamed.ts";
    const root = repository({ [file]: COMMENTED });
    git(root, "mv", file, moved);
    write(root, moved, COMMENTED.replace("// two", "// xxx"));

    expect(run(root, "--write").status).toBe(1);
  });

  it("refuses to silently skip a required comparison", () => {
    const root = repository({ "scripts/tool.ts": COMMENTED });
    expect(() =>
      runCommentRatchet({ root, args: ["--require-base"], env: {} }),
    ).toThrow(/origin\/develop/);
  });

  it("compares against the event SHA even when origin/develop moved", () => {
    const file = "scripts/tool.ts";
    const root = repository({ [file]: COMMENTED });
    const base = git(root, "rev-parse", "HEAD").trim();
    expect(run(root, "--write").status).toBe(0);
    write(root, file, COMMENTED.replace("// two", "// changed"));
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=change");
    git(root, "update-ref", "refs/remotes/origin/develop", "HEAD");

    const status = runCommentRatchet({
      root,
      args: [],
      env: { QUALITY_RATCHET_BASE_SHA: base },
      log: () => {},
      error: () => {},
    });

    expect(status).toBe(1);
  });

  it("refuses a comment in a new file", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    write(root, "scripts/new.mjs", "// new\nexport const n = 1;\n");
    git(root, "add", "--all");

    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("scripts/new.mjs: 0 -> 1");
  });

  it("does not let a hand-edited baseline hide a new comment", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    write(root, "packages/api/src/a.ts", `${COMMENTED}// three\n`);
    write(
      root,
      commentBaselineFile,
      `${JSON.stringify({ "packages/api/src/a.ts": 3 }, null, 2)}\n`,
    );

    expect(run(root).status).toBe(1);
  });

  it("does not write a baseline over a new comment", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    write(root, "packages/api/src/a.ts", `${COMMENTED}// three\n`);

    expect(run(root, "--write").status).toBe(1);
    expect(baselineOf(root)).toEqual({ "packages/api/src/a.ts": 2 });
  });

  it("asks for a rewrite after a deletion, and the rewrite lowers the record", () => {
    const root = repository({
      "packages/api/src/a.ts": COMMENTED,
      "packages/api/src/b.ts": "// only\nexport const b = 1;\n",
    });

    run(root, "--write");
    write(root, "packages/api/src/a.ts", "// one\nexport const a = 1;\n");
    write(root, "packages/api/src/b.ts", "export const b = 1;\n");

    const stale = run(root);
    expect(stale.status).toBe(1);
    expect(stale.output).toContain("packages/api/src/a.ts: baseline 2, now 1");
    expect(stale.output).toContain("packages/api/src/b.ts: baseline 1, now 0");
    expect(stale.output).toContain("bun run verify:comments -- --write");

    expect(run(root, "--write").status).toBe(0);
    expect(baselineOf(root)).toEqual({ "packages/api/src/a.ts": 1 });
    expect(run(root).status).toBe(0);
  });

  it("lets a renamed file keep its comments", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    git(root, "mv", "packages/api/src/a.ts", "packages/api/src/renamed.ts");

    expect(run(root, "--write").status).toBe(0);
    expect(baselineOf(root)).toEqual({ "packages/api/src/renamed.ts": 2 });
    expect(run(root).status).toBe(0);
  });

  it("counts comments that committed work added since the base", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=baseline");
    git(root, "switch", "--quiet", "--create", "feature");
    write(root, "packages/api/src/a.ts", `${COMMENTED}// three\n`);
    git(root, "commit", "--quiet", "--all", "--message=more");

    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.output).toContain("packages/api/src/a.ts: 2 -> 3");
  });

  it("reports comments and comment-only lines by area", () => {
    const root = repository({
      "packages/api/src/a.ts": COMMENTED,
      "scripts/tool.mjs": "export const t = 1; // trailing\n",
    });

    const result = run(root, "--report");
    expect(result.status).toBe(0);
    expect(result.output).toMatch(/packages\/api\s+1\s+1\s+2\s+2/);
    expect(result.output).toMatch(/scripts\s+1\s+1\s+1\s+0/);
    expect(result.output).toMatch(/total\s+2\s+2\s+3\s+2/);
  });

  it("names a base it cannot find", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });

    expect(() =>
      runCommentRatchet({
        root,
        args: ["--base", "missing-branch"],
        env: {},
        log: () => {},
        error: () => {},
      }),
    ).toThrow(/missing-branch/);
  });

  it("checks the mirror alone when the default base is absent", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    const output: string[] = [];

    const options = {
      root,
      env: {},
      log: (line: string) => output.push(line),
      error: (line: string) => output.push(line),
    };

    expect(
      runCommentRatchet({ ...options, args: ["--base", "develop", "--write"] }),
    ).toBe(0);
    expect(runCommentRatchet({ ...options, args: [] })).toBe(0);
    expect(output.join("\n")).toContain("origin/develop is not available");
  });

  it("does not write a baseline without a base to compare with", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    const output: string[] = [];

    expect(
      runCommentRatchet({
        root,
        args: ["--write"],
        env: {},
        log: (line: string) => {
          output.push(line);
        },
        error: (line: string) => {
          output.push(line);
        },
      }),
    ).toBe(1);
    expect(output.join("\n")).toContain("--base");
    expect(existsSync(path.join(root, commentBaselineFile))).toBe(false);
  });

  it("compares a pushed branch with the revision before the push", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=baseline");
    const before = git(root, "rev-parse", "HEAD").trim();
    write(root, "packages/api/src/a.ts", `${COMMENTED}// three\n`);
    write(
      root,
      commentBaselineFile,
      `${JSON.stringify({ "packages/api/src/a.ts": 3 }, null, 2)}\n`,
    );
    git(root, "commit", "--quiet", "--all", "--message=pushed");

    const check = (pushedFrom: string) => {
      const output: string[] = [];

      const status = runCommentRatchet({
        root,
        args: [],
        env: { COMMENT_RATCHET_PUSHED_FROM: pushedFrom },
        log: (line: string) => {
          output.push(line);
        },
        error: (line: string) => {
          output.push(line);
        },
      });

      return { status, output: output.join("\n") };
    };

    const pushed = check(before);
    expect(pushed.status).toBe(1);
    expect(pushed.output).toContain("packages/api/src/a.ts: 2 -> 3");

    git(root, "update-ref", "refs/remotes/origin/develop", before);
    const created = check("0".repeat(40));
    expect(created.status).toBe(1);
    expect(created.output).toContain("packages/api/src/a.ts: 2 -> 3");
  });

  it("compares a force-push with the tip it replaced, not their common ancestor", () => {
    const three = `${COMMENTED}// three\n`;
    const root = repository({ "packages/api/src/a.ts": three });
    run(root, "--write");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=ancestor");
    const ancestor = git(root, "rev-parse", "HEAD").trim();

    const commitWith = (text: string, count: number, message: string) => {
      write(root, "packages/api/src/a.ts", text);
      write(
        root,
        commentBaselineFile,
        `${JSON.stringify({ "packages/api/src/a.ts": count }, null, 2)}\n`,
      );
      git(root, "commit", "--quiet", "--all", `--message=${message}`);

      return git(root, "rev-parse", "HEAD").trim();
    };

    const replaced = commitWith("// one\nexport const a = 1;\n", 1, "tip");
    git(root, "reset", "--quiet", "--hard", ancestor);
    commitWith(COMMENTED, 2, "forced");

    const output: string[] = [];

    const status = runCommentRatchet({
      root,
      args: [],
      env: { COMMENT_RATCHET_PUSHED_FROM: replaced },
      log: (line: string) => {
        output.push(line);
      },
      error: (line: string) => {
        output.push(line);
      },
    });

    expect(status).toBe(1);
    expect(output.join("\n")).toContain("packages/api/src/a.ts: 1 -> 2");
  });

  it("fails when the tip a push replaced is not in the checkout", () => {
    const three = `${COMMENTED}// three\n`;
    const root = repository({ "packages/api/src/a.ts": three });
    run(root, "--write");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=ancestor");
    git(root, "update-ref", "refs/remotes/origin/develop", "HEAD");
    write(root, "packages/api/src/a.ts", COMMENTED);
    write(
      root,
      commentBaselineFile,
      `${JSON.stringify({ "packages/api/src/a.ts": 2 }, null, 2)}\n`,
    );
    git(root, "commit", "--quiet", "--all", "--message=forced");

    const check = (pushedFrom: string) =>
      runCommentRatchet({
        root,
        args: [],
        env: { COMMENT_RATCHET_PUSHED_FROM: pushedFrom },
        log: () => {},
        error: () => {},
      });

    expect(() => check("1".repeat(40))).toThrow(/not in this checkout/);
    expect(() => check("not-a-revision")).toThrow(/not a revision/);
  });

  it("refuses a push it has no earlier revision to compare with", () => {
    const root = repository({ "packages/api/src/a.ts": COMMENTED });
    run(root, "--write");
    git(root, "add", "--all");
    git(root, "commit", "--quiet", "--message=baseline");

    const check = (env: Record<string, string>) =>
      runCommentRatchet({
        root,
        args: [],
        env,
        log: () => {},
        error: () => {},
      });

    const unknown = { COMMENT_RATCHET_PUSHED_FROM: "0".repeat(40) };

    expect(() => check(unknown)).toThrow(/no revision before it/);

    git(root, "update-ref", "refs/remotes/origin/develop", "HEAD");
    expect(() => check(unknown)).toThrow(/no revision before it/);
    expect(check({})).toBe(0);
  });
});
