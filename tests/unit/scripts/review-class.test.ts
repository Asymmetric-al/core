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
import { afterEach, assert, expect, test } from "vitest";
import { z } from "zod";
import { loadWorkflowDocument } from "../helpers/workflow-yaml";

const roots: string[] = [];
const policy = "docs/ai/rules/review-risk.json";
const classifier = "scripts/ci/review-class.mjs";

type Files = Record<string, string | Buffer | null>;

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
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
      { cwd, encoding: "utf-8" },
    ).trim();

  function write(files: Files) {
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(cwd, name);
      mkdirSync(path.dirname(file), { recursive: true });

      if (content === null) {
        rmSync(file, { force: true });
      } else {
        writeFileSync(file, content);
      }
    }
  }

  git("init", "-q");
  const defaults: Files = {};

  if (existsSync(policy)) {
    defaults[policy] = readFileSync(policy);
  }

  write({ ...defaults, ...before });
  git("add", ".");
  git("commit", "--allow-empty", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  write(after);
  git("add", ".");
  git("commit", "--allow-empty", "-qm", "head");

  return { cwd, git, write, base, head: git("rev-parse", "HEAD") };
}

function classify(
  repo: ReturnType<typeof fixture>,
  base = repo.base,
  env: NodeJS.ProcessEnv = {},
) {
  const result = spawnSync(
    process.execPath,
    [path.resolve(classifier), "--base", base, "--head", "HEAD"],
    {
      cwd: repo.cwd,
      encoding: "utf-8",
      env: { ...process.env, ...env },
    },
  );

  expect(result.status).toBe(0);

  return result.stdout.trim().split("\n");
}

test.each([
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
  expect(result.slice(1).join(",")).toContain(file);
});

test("reads the protected terms from the trusted policy and checks removed prose too", () => {
  const file = "docs/guides/guide.md";
  expect(
    classify(
      fixture({ [file]: "A payment guide." }, { [file]: "An overview." }),
    )[0],
  ).toBe("HIGH");

  const source = z
    .looseObject({ guardedTerms: z.array(z.string()) })
    .parse(JSON.parse(readFileSync(policy, "utf-8")));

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

test("reads workflow dependencies through nested workspace scripts at the base even when the head removes the references", () => {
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

test("batches base sources once and keeps nested scripts bound to their exact paths", () => {
  const directory = "packages/café\tline\nbreak";
  const nested = `${directory}/bin/check.mjs`;

  const manifest = JSON.stringify({
    name: "café",
    scripts: { inner: "node ./bin/check.mjs" },
  });

  const repo = fixture(
    {
      ".github/workflows/empty.yml": "",
      ".github/workflows/proof\nsuite.yaml":
        "name: Résumé\nrun: bun run outer\n",
      "package.json": `\uFEFF${" ".repeat(256 * 1024)}{"scripts":{"outer":"bun run inner"}}`,
      [`${directory}/package.json`]: manifest,
      "packages/other/package.json": manifest,
      ...Object.fromEntries(
        Array.from({ length: 35 }, (_, i) => [
          `workspace/${i}/package.json`,
          "{}",
        ]),
      ),
    },
    { [nested]: "changed", "packages/other/bin/check.mjs": "changed" },
  );

  const trace = path.join(repo.cwd, "git-trace");

  expect(classify(repo, repo.base, { GIT_TRACE2_EVENT: trace })).toEqual([
    "HIGH",
    `${JSON.stringify(nested)} — base workflow dependency`,
    '"packages/other/bin/check.mjs" — base workflow dependency',
  ]);

  const record = z.object({
    event: z.string(),
    argv: z.array(z.string()).optional(),
  });

  const calls = readFileSync(trace, "utf-8")
    .trim()
    .split("\n")
    .map((line) => record.parse(JSON.parse(line)))
    .filter(({ event }) => event === "start")
    .map(({ argv }) => argv?.slice(1))
    .filter((args) => args?.[0] === "show" || args?.[0] === "cat-file");

  expect(calls).toEqual([
    ["show", `${repo.base}:${policy}`],
    ["cat-file", "--batch"],
  ]);
});

test.each([
  { file: ".github/workflows/proof.yml", content: Buffer.from([0xff]) },
  { file: "package.json", content: Buffer.from('{"name":"\u00FF"}', "latin1") },
  { file: "package.json", content: "{" },
])("fails high on unreadable base $file (%#)", ({ file, content }) => {
  expect(
    classify(fixture({ [file]: content }, { "docs/guide.md": "Plain prose." })),
  ).toEqual(["HIGH"]);
});

test("rejects missing or malformed batch frames instead of approving prose", () => {
  const workflowPath = ".github/workflows/proof.yml";

  const repo = fixture(
    { [workflowPath]: "ok" },
    { "docs/guide.md": "Plain prose." },
  );

  const id = repo.git("rev-parse", `${repo.base}:${workflowPath}`);

  repo.write({
    git: `#!/bin/sh
if [ "$1" = cat-file ] && [ "$2" = --batch ]; then
  read -r oid
  printf '%s' "$BATCH"
  exit "$STATUS"
else
  PATH="$ORIGINAL_PATH" exec git "$@"
fi
`,
  });

  chmodSync(path.join(repo.cwd, "git"), 0o755);

  const run = (batch: string, status = 0) =>
    classify(repo, repo.base, {
      PATH: `${repo.cwd}${path.delimiter}${process.env.PATH}`,
      ORIGINAL_PATH: process.env.PATH,
      BATCH: batch,
      STATUS: String(status),
    });

  const valid = `${id} blob 2\nok\n`;
  expect(run(valid)[0]).toBe("LIGHT");
  expect(run(valid, 1)).toEqual(["HIGH"]);

  for (const frame of [
    `${id} missing\n`,
    `${repo.base} blob 2\nok\n`,
    `${id} tree 2\nok\n`,
    `${id} blob 2x\nok\n`,
    `${id} blob 33554433\nok\n`,
    `${id} blob 2\nok`,
    `${id} blob 2\nok!`,
    `${valid}extra`,
  ]) {
    expect(run(frame), frame).toEqual(["HIGH"]);
  }
});

test("includes the removed side of renames and treats mode changes as high", () => {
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

test("uses STANDARD only for a recognized product asset and HIGH for disguised code", () => {
  const file = "apps/missionary/public/illustrations/tree.png";

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jh1sAAAAASUVORK5CYII=",
    "base64",
  );

  expect(classify(fixture({}, { [file]: png }))[0]).toBe("STANDARD");
  expect(classify(fixture({}, { [file]: "some text" }))[0]).toBe("HIGH");
});

test("fails high for invalid refs, missing policy and unrecognized material in a prose file", () => {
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

function checkoutForEvent(
  remote: ReturnType<typeof fixture>,
  develop = remote.base,
  head = remote.head,
) {
  remote.git("checkout", "-q", "--detach", develop);
  remote.git("merge", "--no-ff", "-qm", "Test merge into develop", head);
  const merge = remote.git("rev-parse", "HEAD");
  remote.git("update-ref", "refs/pull/1/merge", merge);
  remote.git("update-ref", "refs/heads/submitted", head);
  remote.git("config", "uploadpack.allowReachableSHA1InWant", "true");

  const cwd = mkdtempSync(path.join(tmpdir(), "pr-merge-checkout-"));
  roots.push(cwd);
  remote.git(
    "clone",
    "--quiet",
    "--no-local",
    "--depth=1",
    "--single-branch",
    "--branch",
    "submitted",
    remote.cwd,
    cwd,
  );
  expect(spawnSync("git", ["cat-file", "-e", merge], { cwd }).status).not.toBe(
    0,
  );

  return { cwd, develop, head, merge };
}

type MergeEvent = ReturnType<typeof checkoutForEvent>;

function runReportStep(
  event: MergeEvent,
  {
    baseRef = "develop",
    eventBase = event.develop,
    destination = path.join(event.cwd, "summary"),
  } = {},
) {
  const step = loadWorkflowDocument(
    ".github/workflows/shadscan.yml",
  ).jobs?.report?.steps?.find((item) => item.id === "review-class");

  assert.isDefined(step?.run);

  const result = spawnSync("bash", ["-e", "-o", "pipefail", "-c", step.run], {
    cwd: event.cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      BASE_REF: baseRef,
      BASE_SHA: eventBase,
      HEAD_SHA: event.head,
      MERGE_SHA: event.merge,
      RUNNER_TEMP: event.cwd,
      GITHUB_STEP_SUMMARY: destination,
      GIT_TRACE2_EVENT: path.join(event.cwd, "git-trace"),
    },
  });

  expect(result.status, result.stderr).toBe(0);

  return result.stdout.trim();
}

function reportSummary(
  event: MergeEvent,
  message: string,
  options?: Parameters<typeof runReportStep>[1],
) {
  const notice = runReportStep(event, options);
  const summary = readFileSync(path.join(event.cwd, "summary"), "utf-8");
  const [level, ...reasons] = message.split(" — ");
  const expected = [`### Review class: ${level}`, ...reasons];

  for (const text of expected) {
    expect(summary).toContain(text);
  }

  return notice;
}

test.each(["stack", "production", ""])(
  "does no Git reads, fetches or classifier writes for base %j",
  (baseRef) => {
    const remote = fixture(
      {
        [classifier]:
          'import {writeFileSync} from "node:fs"; writeFileSync("loaded","yes"); console.log("LIGHT");',
      },
      { "docs/guide.md": "Plain prose." },
    );

    const event = checkoutForEvent(remote);
    const message = "HIGH — the base is not develop";
    expect(reportSummary(event, message, { baseRef })).toBe(
      `::notice title=PR review class::${message}`,
    );

    for (const name of ["git-trace", "base-review-class.mjs", "loaded"]) {
      expect(existsSync(path.join(event.cwd, name))).toBe(false);
    }
  },
);

const workflow = ".github/workflows/ci.yml";

function revertedWorkflow() {
  const remote = fixture(
    { [classifier]: readFileSync(classifier), [workflow]: "name: Original\n" },
    { [workflow]: "name: Revised\n" },
  );

  remote.write({
    [workflow]: "name: Original\n",
    "docs/guide.md": "Plain guide.",
  });
  remote.git("add", ".");
  remote.git("commit", "-qm", "Restore the original workflow and add a guide");

  return remote;
}

function workflowRevert(event: MergeEvent, eventBase: string) {
  const notice = reportSummary(event, "HIGH", { eventBase });

  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: event.cwd, encoding: "utf-8" }).trim();

  expect(git("rev-parse", "--is-shallow-repository")).toBe("true");
  expect(git("rev-parse", "FETCH_HEAD")).toBe(event.merge);
  expect(git("rev-parse", `${event.merge}^1`)).toBe(event.develop);
  expect(git("merge-base", event.develop, event.merge)).toBe(event.develop);
  expect(
    git("diff", "--name-only", event.develop, event.merge).split("\n"),
  ).toContain(workflow);

  return notice;
}

test("finds a workflow revert after develop merges the intervening change", () => {
  const remote = revertedWorkflow();
  const head = remote.git("rev-parse", "HEAD");
  remote.git("checkout", "-q", "--detach", remote.base);
  remote.git(
    "merge",
    "--no-ff",
    "-qm",
    "Land the revised workflow on develop",
    remote.head,
  );
  const develop = remote.git("rev-parse", "HEAD");
  expect(
    workflowRevert(checkoutForEvent(remote, develop, head), remote.base),
  ).toBe("::notice title=PR review class::HIGH");
});

test("finds a workflow revert across a 35-commit side and a short path back to the older develop tree", () => {
  const remote = revertedWorkflow();

  for (let i = 1; i < 35; i++) {
    remote.git("commit", "--allow-empty", "-qm", "Continue the long side");
  }

  const side = remote.git("rev-parse", "HEAD");
  remote.git("checkout", "-q", "--detach", remote.base);
  remote.git(
    "commit",
    "--allow-empty",
    "-qm",
    "Branch from the original workflow",
  );
  remote.git(
    "merge",
    "--no-ff",
    "-qm",
    "Merge the long side into the PR",
    side,
  );
  expect(
    workflowRevert(
      checkoutForEvent(remote, remote.head, remote.git("rev-parse", "HEAD")),
      remote.head,
    ),
  ).toBe("::notice title=PR review class::HIGH");
});

test("fetches the test merge by hash and classifies a simple guide LIGHT", () => {
  const event = checkoutForEvent(
    fixture(
      { [classifier]: readFileSync(classifier) },
      { "docs/guide.md": "Plain guide." },
    ),
  );

  expect(reportSummary(event, "LIGHT")).toBe(
    "::notice title=PR review class::LIGHT",
  );
  expect(
    execFileSync("git", ["rev-parse", "FETCH_HEAD"], {
      cwd: event.cwd,
      encoding: "utf-8",
    }).trim(),
  ).toBe(event.merge);
});

test.each(["absent", "one parent", "wrong second parent", "three parents"])(
  "explains an invalid test merge: %s",
  (kind) => {
    const remote = fixture(
      { [classifier]: "console.log('LIGHT')" },
      { "docs/guide.md": "A guide." },
    );

    const event = checkoutForEvent(remote);

    if (kind === "absent") {
      event.merge = "f".repeat(40);
    }

    if (kind === "one parent") {
      event.merge = event.head;
    }

    if (kind === "wrong second parent") {
      event.head = event.develop;
    }

    if (kind === "three parents") {
      const extra = remote.git(
        "commit-tree",
        `${event.head}^{tree}`,
        "-m",
        "Extra parent",
      );

      event.merge = remote.git(
        "commit-tree",
        `${event.merge}^{tree}`,
        "-p",
        event.develop,
        "-p",
        event.head,
        "-p",
        extra,
        "-m",
        "Three parents",
      );
      remote.git("update-ref", "refs/pull/1/merge", event.merge);
    }

    const message = `HIGH — ${
      kind === "absent"
        ? "the test merge was not fetched"
        : "the test merge is not of this head"
    }`;

    expect(reportSummary(event, message)).toBe(
      `::notice title=PR review class::${message}`,
    );
  },
);

test.each([
  ["console.log('LIGHT')", "LIGHT"],
  [
    "console.log('invalid')",
    "HIGH — the classifier returned an unexpected class",
  ],
  ["process.exit(1)", "HIGH — the classifier did not complete"],
  [null, "HIGH — the first parent has no readable classifier"],
])(
  "displays only the first parent's classifier result and tolerates summary failures (%#)",
  (source, expected) => {
    const report = loadWorkflowDocument(".github/workflows/shadscan.yml").jobs
      ?.report;

    assert.isDefined(report);
    expect(report.permissions).toEqual({ contents: "read" });

    const gate = loadWorkflowDocument(".github/workflows/ci.yml").jobs?.[
      "ci-gate"
    ];

    assert.isDefined(gate);
    expect(gate.needs).not.toContain("shadscan-report");

    const event = checkoutForEvent(
      fixture(
        { [classifier]: source },
        { [classifier]: "console.log('STANDARD')" },
      ),
    );

    expect(reportSummary(event, expected)).toBe(
      `::notice title=PR review class::${expected}`,
    );

    for (const destination of ["", event.cwd]) {
      expect(runReportStep(event, { destination })).toContain(
        `::notice title=PR review class::${expected}`,
      );
    }
  },
);
