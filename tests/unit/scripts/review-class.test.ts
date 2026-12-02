import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadWorkflowDocument } from "../helpers/workflow-yaml";

const roots: string[] = [];
const policy = "docs/ai/rules/review-risk.json";
const classifier = "scripts/ci/review-class.mjs";
type Files = Record<string, string | Buffer | null>;

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function fixture(before: Files, after: Files) {
  const cwd = mkdtempSync(path.join(tmpdir(), "classify-diff-"));
  roots.push(cwd);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Review",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd, encoding: "utf8" },
    ).trim();
  function write(files: Files) {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(cwd, name);
      mkdirSync(path.dirname(file), { recursive: true });
      if (content === null) rmSync(file, { force: true });
      else writeFileSync(file, content);
    }
  }
  git("init", "-q");
  write({
    ...(existsSync(policy) ? { [policy]: readFileSync(policy) } : {}),
    ...before,
  });
  git("add", ".");
  git("commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  write(after);
  git("add", ".");
  git("commit", "--allow-empty", "-qm", "head");
  return { cwd, git, base, head: git("rev-parse", "HEAD") };
}

function classify(repo: ReturnType<typeof fixture>, base = repo.base) {
  const result = spawnSync(
    process.execPath,
    [path.resolve(classifier), "--base", base, "--head", "HEAD"],
    {
      cwd: repo.cwd,
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(0);
  return result.stdout.trim().split("\n");
}

it.each([
  ["docs/guide.md", "LIGHT"],
  ["docs/ai/rules/general.md", "HIGH"],
  ["apps/donor/app/page.tsx", "HIGH"],
  ["scripts/new-tool.mjs", "HIGH"],
  [".github/workflows/ci.yml", "HIGH"],
  [".github/workflows/new.yml", "HIGH"],
  ["docs/guides/wallet.md", "HIGH"],
  ["supabase/tests/field_policies_rls.sql", "HIGH"],
  ["playwright.guest-giving.config.ts", "HIGH"],
  ["tests/e2e/helpers/demo-auth.ts", "HIGH"],
  ["tests/unit/unknown-helper.test.ts", "HIGH"],
  ["docs/guides/principal.md", "HIGH"],
  ["docs/security/guide.md", "HIGH"],
  ["new-folder/guide.md", "HIGH"],
])("classifies %s as %s", (file, expected) => {
  const result = classify(
    fixture({ [file]: "Old text." }, { [file]: "New text." }),
  );
  expect(result[0]).toBe(expected);
  expect(result.slice(1).join()).toContain(file);
});

it("reads the protected terms from the trusted policy and checks removed prose too", () => {
  const file = "docs/guides/guide.md";
  expect(
    classify(
      fixture({ [file]: "A payment guide." }, { [file]: "An overview." }),
    )[0],
  ).toBe("HIGH");
  const source = JSON.parse(readFileSync(policy, "utf8"));
  source.guardedTerms.push("newly-protected");
  expect(
    classify(
      fixture(
        { [policy]: JSON.stringify(source), [file]: "Old text." },
        { [file]: "Newly-protected." },
      ),
    )[0],
  ).toBe("HIGH");
});

it("reads workflow dependencies through nested workspace scripts at the base even when the head removes the references", () => {
  const wf = ".github/workflows/proof.yml";
  const manifest = "packages/proof/package.json";
  const direct = "tools/fresh-proof.sh";
  const nested = "packages/proof/bin/deeper.mjs";
  const repo = fixture(
    {
      [wf]: "jobs:\n  first:\n    steps:\n      - run: bash tools/fresh-proof.sh && bun run outer\n",
      "package.json": JSON.stringify({
        scripts: { outer: "bun --filter proof run inner" },
      }),
      [manifest]: JSON.stringify({
        name: "proof",
        scripts: { inner: "node ./bin/deeper.mjs" },
      }),
      [direct]: "old",
      [nested]: "old",
    },
    { [wf]: "jobs: {}", [manifest]: "{}", [direct]: "new", [nested]: "new" },
  );
  const result = classify(repo);
  expect(result[0]).toBe("HIGH");
  for (const file of [direct, nested]) {
    expect(result.find((line) => line.includes(file))).toMatch(
      /workflow dependency/,
    );
  }
});

it("includes the removed side of renames and treats mode changes as high", () => {
  const from = "docs/guides/pledges.md";
  const to = "docs/guides/guide.md";
  const repo = fixture(
    { [from]: "Old text." },
    { [to]: "Old text.", [from]: null },
  );
  expect(classify(repo)[0]).toBe("HIGH");
  const mode = fixture({ [to]: "Plain text." }, {});
  chmodSync(path.join(mode.cwd, to), 0o755);
  mode.git("add", ".");
  mode.git("commit", "-qm", "mode");
  expect(classify(mode)[0]).toBe("HIGH");
});

it("uses STANDARD only for a recognized product asset and HIGH for disguised code", () => {
  const file = "apps/missionary/public/illustrations/tree.png";
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh1sAAAAASUVORK5CYII=",
    "base64",
  );
  expect(classify(fixture({}, { [file]: png }))[0]).toBe("STANDARD");
  expect(classify(fixture({}, { [file]: "some text" }))[0]).toBe("HIGH");
});

it("fails high for invalid refs, missing policy and unrecognized material in a prose file", () => {
  const file = "docs/guide.md";
  expect(
    classify(
      fixture({}, { [file]: "Ordinary description." }),
      "unavailable",
    )[0],
  ).toBe("HIGH");
  expect(
    classify(
      fixture({ [policy]: null }, { [file]: "Ordinary description." }),
    )[0],
  ).toBe("HIGH");
  expect(classify(fixture({}, { [file]: "#!/bin/sh\ntrue" }))[0]).toBe("HIGH");
});

function runReportStep(
  repo: { cwd: string; base: string; head: string },
  baseRef: string,
  destination: string,
) {
  const step = loadWorkflowDocument(
    ".github/workflows/shadscan.yml",
  ).jobs!.report!.steps!.find((item) => item.id === "review-class")!;
  return spawnSync("bash", ["-e", "-o", "pipefail", "-c", String(step.run)], {
    cwd: repo.cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      BASE_REF: baseRef,
      BASE_SHA: repo.base,
      HEAD_SHA: repo.head,
      RUNNER_TEMP: repo.cwd,
      GITHUB_STEP_SUMMARY: destination,
    },
  });
}

it.each(["stack", "production", ""])(
  "prints HIGH before loading the classifier from an untrusted base %j",
  (baseRef) => {
    const repo = fixture(
      {
        [classifier]:
          'import {writeFileSync} from "node:fs"; writeFileSync("loaded","yes"); console.log("LIGHT");',
      },
      { "docs/guide.md": "Plain prose." },
    );
    const summary = path.join(repo.cwd, "summary");
    const result = runReportStep(repo, baseRef, summary);
    expect(result.status).toBe(0);
    for (const output of [result.stdout, readFileSync(summary, "utf8")]) {
      expect(output).toContain("HIGH");
      expect(output).toContain("the base is not develop");
    }
    expect(existsSync(path.join(repo.cwd, "loaded"))).toBe(false);
  },
);

it("explains HIGH when the merge base remains outside the fetched history", () => {
  const repo = fixture(
    { [classifier]: "console.log('LIGHT')" },
    { "docs/guide.md": "A guide." },
  );
  for (let i = 0; i < 34; i++)
    repo.git("commit", "--allow-empty", "-qm", "advance");
  const shallow = mkdtempSync(path.join(tmpdir(), "review-class-shallow-"));
  roots.push(shallow);
  repo.git("clone", "--quiet", "--no-local", "--depth=1", repo.cwd, shallow);
  const summary = path.join(shallow, "summary");
  const result = runReportStep(
    { cwd: shallow, base: repo.base, head: repo.git("rev-parse", "HEAD") },
    "develop",
    summary,
  );
  expect(result.status).toBe(0);
  for (const output of [result.stdout, readFileSync(summary, "utf8")]) {
    expect(output).toContain("HIGH");
    expect(output).toContain("the merge base was not fetched");
  }
});

it.each([
  ["console.log('LIGHT')", "LIGHT"],
  ["console.log('invalid')", "HIGH"],
  ["process.exit(1)", "HIGH"],
  [null, "HIGH"],
])(
  "displays the base classifier's result, including failures, without failing the advisory step",
  (source, expected) => {
    const job = loadWorkflowDocument(".github/workflows/shadscan.yml").jobs!
      .report!;
    expect(job.permissions).toEqual({ contents: "read" });
    const step = job.steps!.find((s) => s.id === "review-class");
    expect(step).toBeDefined();
    const ci = loadWorkflowDocument(".github/workflows/ci.yml").jobs!;
    expect(ci["ci-gate"]!.needs).not.toContain("shadscan-report");
    const repo = fixture(
      { [classifier]: source },
      { [classifier]: "console.log('STANDARD')" },
    );
    const summary = path.join(repo.cwd, "summary");
    for (const destination of [summary, "", repo.cwd]) {
      const run = runReportStep(repo, "develop", destination);
      expect(run.status).toBe(0);
      expect(run.stdout).toContain(
        "::notice title=PR review class::" + expected,
      );
    }
    expect(readFileSync(summary, "utf8")).toContain(String(expected));
  },
);
