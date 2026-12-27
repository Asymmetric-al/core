import { execFileSync } from "node:child_process";
import { invokedDirectly } from "../lib/invoked-directly.mjs";

const workflows = {
  "ci.yml": ["ci-gate"],
  "ci-integration.yml": ["e2e-smoke-gate", "migrate", "smoke"],
  "local-supabase.yml": [
    "local-supabase",
    "local-supabase-auth-mail-a",
    "local-supabase-auth-mail-b",
  ],
  "api-contract.yml": ["api-contract"],
};

const query = `query($cursor: String) {
  repository(owner: "Asymmetric-al", name: "core") {
    ref(qualifiedName: "refs/heads/develop") { target { oid } }
    pullRequests(first: 25, after: $cursor, states: OPEN, baseRefName: "develop",
                 orderBy: {field: CREATED_AT, direction: ASC}) {
      totalCount pageInfo { hasNextPage endCursor }
      nodes {
        number createdAt author { login } headRefName headRefOid baseRefOid isDraft isCrossRepository mergeable
        mergeQueueEntry { position state enqueuedAt }
        commits(last: 1) { nodes { commit {
          oid statusCheckRollup { contexts(first: 100) {
            totalCount nodes { ... on CheckRun {
              name status conclusion
              checkSuite { app { databaseId } workflowRun {
                databaseId runAttempt event file { path }
              } }
            } }
          } }
        } } }
      }
    }
  }
}`;

function collect() {
  const items = [];
  let cursor;
  let total;
  let develop;

  do {
    const args = ["api", "graphql", "-f", `query=${query}`];

    if (cursor) {
      args.push("-f", `cursor=${cursor}`);
    }

    const response = JSON.parse(
      execFileSync("gh", args, {
        encoding: "utf-8",
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60_000,
      }),
    );

    const page = response.data?.repository?.pullRequests;
    const tip = response.data?.repository?.ref?.target?.oid;

    if (response.errors?.length || !page || !tip) {
      throw new Error("Incomplete delivery query");
    }

    total ??= page.totalCount;
    develop ??= tip;
    items.push(...page.nodes);
    cursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;

    if (
      page.totalCount !== total ||
      tip !== develop ||
      items.length > total ||
      (cursor && !page.nodes.length)
    ) {
      throw new Error(
        "Open pull requests changed during pagination. Refresh the snapshot.",
      );
    }
  } while (cursor);

  if (items.length !== total) {
    throw new Error("Missing pull requests in delivery snapshot");
  }

  return { develop, items };
}

function checkStatus(nodes, file, name) {
  const matches = nodes.filter((node) => {
    const suite = node?.checkSuite;
    const run = suite?.workflowRun;

    return (
      node?.name === name &&
      suite?.app?.databaseId === 15_368 &&
      run?.event === "pull_request" &&
      run.file?.path === `.github/workflows/${file}`
    );
  });

  if (matches.length !== 1) {
    return { status: matches.length ? "AMBIGUOUS" : "MISSING" };
  }

  const [check] = matches;
  const run = check.checkSuite.workflowRun;

  return {
    status: check.status === "COMPLETED" ? check.conclusion : check.status,
    run: run.databaseId,
    attempt: run.runAttempt,
  };
}

function leftToQueue(pr, checks) {
  return (
    pr.isCrossRepository === false &&
    checks.every(
      ({ name, status }) =>
        status === (name === "ci-gate" ? "SUCCESS" : "SKIPPED"),
    )
  );
}

function nextAction(pr, checks, complete, running) {
  if (pr.mergeQueueEntry) {
    return "observe queue";
  }

  if (pr.isDraft) {
    return "confirm draft intent";
  }

  if (pr.mergeable === "CONFLICTING") {
    return "repair conflict";
  }

  if (!complete) {
    return "investigate evidence";
  }

  if (
    checks.some(({ status }) =>
      ["FAILURE", "TIMED_OUT", "ACTION_REQUIRED"].includes(status),
    )
  ) {
    return "diagnose failure";
  }

  if (
    checks.every(({ status }) => status === "SUCCESS") ||
    leftToQueue(pr, checks)
  ) {
    const mixed = Object.values(workflows).some((names) => {
      const results = checks.filter(({ name }) => names.includes(name));

      return new Set(results.map(({ run }) => run)).size !== 1;
    });

    if (mixed || checks.some(({ attempt, run }) => attempt !== 1 || !run)) {
      return "investigate evidence";
    }

    return "verify reviews and base";
  }

  return running ? "observe checks" : "investigate evidence";
}

function describe(pr) {
  const commit = pr.commits.nodes[0]?.commit;
  const rollup = commit?.statusCheckRollup?.contexts;
  const nodes = rollup?.nodes ?? [];

  const complete = Boolean(
    pr.headRefOid &&
    commit?.oid === pr.headRefOid &&
    nodes.length === rollup?.totalCount,
  );

  const checks = Object.entries(workflows).flatMap(([file, names]) =>
    names.map((name) => ({ name, ...checkStatus(nodes, file, name) })),
  );

  const running = nodes.some(
    (node) =>
      node?.checkSuite?.app?.databaseId === 15_368 &&
      node.checkSuite.workflowRun?.event === "pull_request" &&
      node.status !== "COMPLETED",
  );

  return {
    number: pr.number,
    author: pr.author?.login ?? null,
    opened: pr.createdAt,
    branch: pr.headRefName,
    head: pr.headRefOid,
    prBase: pr.baseRefOid,
    queue: pr.mergeQueueEntry ?? null,
    githubActive: Boolean(pr.mergeQueueEntry || running),
    action: nextAction(pr, checks, complete, running),
    rollupComplete: complete,
    checks: complete ? checks : [],
  };
}

export function deliverySnapshot(proposals) {
  const items = Array.from(proposals, describe);

  if (new Set(items.map(({ number }) => number)).size !== items.length) {
    throw new Error("Duplicate PR in snapshot. Refresh before triage.");
  }

  return {
    githubActive: items.filter((item) => item.githubActive).length,
    items,
  };
}

if (invokedDirectly(import.meta.url)) {
  const observed = new Date().toISOString();
  const { develop, items } = collect();
  const snapshot = deliverySnapshot(items);
  process.stdout.write(
    `${JSON.stringify({ observed, develop, ...snapshot }, null, 2)}\n`,
  );
}
