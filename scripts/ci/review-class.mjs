import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    base: { type: "string", default: "origin/develop" },
    head: { type: "string", default: "HEAD" },
    github: { type: "boolean", default: false },
  },
});
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const commit = (ref) =>
  git("rev-parse", "--verify", "--end-of-options", ref + "^{commit}").trim();
const head = commit(values.head);
const base = git("merge-base", commit(values.base), head).trim();
const paths = git("diff", "--name-only", "--no-renames", "-z", base, head)
  .split("\0")
  .filter(Boolean);
const snapshot = (ref, file) => git("show", ref + ":" + file);
const changedLines = (file) =>
  git(
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--unified=0",
    base,
    head,
    "--",
    file,
  );

const sensitive = [
  [
    "review policy",
    /^(?:\.github\/CODEOWNERS|docs\/ai\/rules\/general\.md|scripts\/ci\/review-class\.mjs|tests\/unit\/scripts\/review-class\.test\.ts)$/,
  ],
  [
    "production or local gate",
    /^(?:scripts\/(?:release\/|git\/pre-push|vercel\/|platform\/|supabase-cli\.mjs|sql\/hosted-default-privileges\.sql|github\/(?:install-postgresql-client|install-canvas-deps|prepare-apt|canvas-prebuild|install-chromium)\.sh|verify\/(?:deployment-discipline|ci-preflight|ci-build-policy|supabase-migrations)\.mjs)|\.husky\/|apps\/[^/]+\/vercel\.json|\.github\/workflows\/(?:release|release-source|mirror-ci-images|configure-resend-production-webhook|sync-vercel-production-env|qa-smoke-preview-deploy)\.ya?ml$)/,
  ],
  [
    "money, identity or permissions",
    /^(?:docs\/security\/|supabase\/(?:migrations\/|seed\.sql)|apps\/admin\/src\/migrations\/|packages\/(?:auth\/|database\/supabase\/)|apps\/[^/]+\/proxy\.ts|tests\/unit\/acceptance\/issue-2277\/)/,
  ],
];
const guardedTerms =
  /stripe|payment|webhook|donat|checkout|refund|payout|money|contribution|receipt|projection|guest-giving|(?:^|\W)(?:funds?|gifts?|auth|rls|roles?|permissions?|totp|identity|invitations?|operator|sessions?|cookies?)(?:\W|$)|tenant[-/]|field-polic|release[-/]|pre-push|ci-preflight|ci-build-policy|deployment-discipline|required-ci-checks|workflow-yaml|github-apt|\.(?:realstack|postgrest|localstack)\./i;
const gateJob =
  /^(?:ci-gate|integration-gate|e2e-gate|e2e-smoke-gate|migrate|smoke|test-e2e-smoke|release-source-gate)$/;
const light =
  /\.md$|^(?:docs\/|openspec\/|\.github\/workflows\/|scripts\/(?:ci|github|verify|e2e)\/|tests\/unit\/(?:workflows|docs|scripts)\/)/;

function workflowScopes(source) {
  let inJobs = false;
  let job = "";
  let permissionIndent;
  return source.split("\n").map((line) => {
    const indent = line.search(/\S/);
    if (indent === 0) {
      inJobs = /^jobs:\s*(?:#.*)?$/.test(line);
      job = "";
    }
    if (inJobs && indent === 2)
      job = /^  ([\w-]+):\s*(?:#.*)?$/.exec(line)?.[1] ?? "";
    if (indent >= 0 && indent <= permissionIndent) permissionIndent = undefined;
    if (/^\s*permissions\s*:/.test(line)) permissionIndent = indent;
    return (
      !inJobs ||
      !job ||
      gateJob.test(job) ||
      permissionIndent !== undefined ||
      /(?:^\s*(?:-\s*)?uses\s*:|\bsecrets\s*[.\[])/i.test(line)
    );
  });
}

function workflowRisk(file, patch) {
  if (/^(?:new file mode|deleted file mode|old mode|Binary files)/m.test(patch))
    return true;
  const scopes = [
    workflowScopes(snapshot(base, file)),
    workflowScopes(snapshot(head, file)),
  ];
  for (const hunk of patch.matchAll(
    /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm,
  )) {
    for (const [i, offset] of [1, 3].entries()) {
      const start = Number(hunk[offset]) - 1;
      const count = Number(hunk[offset + 1] ?? 1);
      if (scopes[i].slice(start, start + count).some(Boolean)) return true;
    }
  }
  return false;
}

function classify(file) {
  for (const [reason, re] of sensitive)
    if (re.test(file)) return ["HIGH", reason];
  if (
    file.startsWith(".github/workflows/") &&
    workflowRisk(file, changedLines(file))
  )
    return ["HIGH", "workflow trigger, permission, action or gate"];
  if (
    /^(?:apps|packages|scripts|tests)\//.test(file) &&
    guardedTerms.test(file)
  )
    return ["HIGH", "protected behavior or its tests"];
  if (/^(?:tests\/|(?:apps|packages)\/.*(?:\.test\.|\/tests\/))/.test(file)) {
    if (/\.(?:[cm]?[jt]sx?|py|sh|sql)$/.test(file)) {
      for (const ref of [base, head]) {
        if (
          git("ls-tree", "-z", ref, "--", file) &&
          guardedTerms.test(snapshot(ref, file))
        )
          return ["HIGH", "changed test guards protected behavior"];
      }
    }
  }
  return light.test(file)
    ? ["LIGHT", "documentation or CI tooling"]
    : ["STANDARD", "product or operational change"];
}

const byClass = { HIGH: [], STANDARD: [], LIGHT: [] };
for (const file of paths) {
  const [level, reason] = classify(file);
  byClass[level].push({ file, reason });
}
const level = byClass.HIGH.length
  ? "HIGH"
  : byClass.STANDARD.length
    ? "STANDARD"
    : "LIGHT";
console.log(level);
for (const { file, reason } of byClass[level])
  console.log(JSON.stringify(file) + " — " + reason);
if (values.github) {
  const message =
    "Review class: " +
    level +
    ". Compare this recommendation with the behavior changed; escalate when needed.";
  console.log("::notice title=PR review class::" + message);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, "### " + message + "\n");
}
