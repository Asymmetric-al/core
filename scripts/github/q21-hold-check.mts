import { execFileSync } from "node:child_process";

import { z } from "zod";

import { invokedDirectly } from "../lib/invoked-directly.mjs";

interface Hold {
  readonly number: number;
  readonly release?: {
    readonly amendedAt: string;
    readonly releasedAt: string;
    readonly record: string;
  };
}

type ReadGitHub = (args: string[]) => string;

export const HOLDS: readonly Hold[] = [
  {
    number: 2347,
    release: {
      amendedAt: "2026-11-05T11:44:32Z",
      releasedAt: "2026-11-05T11:51:09Z",
      record:
        "https://github.com/Asymmetric-al/core/issues/2347#issuecomment-6657138829",
    },
  },
  {
    number: 2087,
    release: {
      amendedAt: "2026-11-05T11:44:37Z",
      releasedAt: "2026-11-05T11:51:12Z",
      record:
        "https://github.com/Asymmetric-al/core/issues/2087#issuecomment-6657140373",
    },
  },
];

const issueSchema = z.object({
  number: z.int(),
  state: z.enum(["OPEN", "CLOSED"]),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(z.object({})),
  closedByPullRequestsReferences: z.array(z.object({})),
});

function readIssue(gh: ReadGitHub, number: number) {
  const issue = issueSchema
    .extend({ number: z.literal(number) })
    .parse(
      JSON.parse(
        gh([
          "issue",
          "view",
          String(number),
          "--repo",
          "Asymmetric-al/core",
          "--json",
          Object.keys(issueSchema.shape).join(","),
        ]),
      ),
    );

  const labels = new Set(issue.labels.map(({ name }) => name));
  const touched: string[] = [];

  if (issue.assignees.length > 0) {
    touched.push("assigned");
  }

  if (issue.closedByPullRequestsReferences.length > 0) {
    touched.push("given a pull request");
  }

  if (labels.has("factory:in-flight")) {
    touched.push("given the in-flight label");
  }

  return { state: issue.state, ready: labels.has("Ready"), touched };
}

function releaseOf({ release }: Hold) {
  return release !== undefined &&
    Date.parse(release.releasedAt) >= Date.parse(release.amendedAt)
    ? release
    : undefined;
}

export function runHoldCheck(gh: ReadGitHub, holds: readonly Hold[] = HOLDS) {
  const lines: string[] = [];
  let signals = 0;
  let failures = 0;

  for (const hold of holds) {
    try {
      const { state, ready, touched } = readIssue(gh, hold.number);
      const release = releaseOf(hold);

      const status = release
        ? `released ${release.releasedAt.slice(0, 10)} (${release.record})`
        : "held";

      const activity =
        touched.join(", ") ||
        "not assigned, no linked pull request, not in flight";

      lines.push(
        `#${hold.number}: ${state}, ${ready ? "Ready" : "not Ready"}, ${status}; ${activity}`,
      );

      if (ready && !release && touched.length > 0) {
        signals += 1;
        lines.push(
          `SIGNAL M-Q21-1 for the founder: #${hold.number} is Ready and held under Q21 but was ${touched.join(" and ")}. Stop the work before merge and amend the issue as Q21 clause 4 sets out.`,
        );
      }
    } catch {
      failures += 1;
      lines.push(`#${hold.number}: could not be checked`);
    }
  }

  if (signals > 0) {
    return { exitCode: 1, lines };
  }

  return { exitCode: failures > 0 ? 2 : 0, lines };
}

if (invokedDirectly(import.meta.url)) {
  const { exitCode, lines } = runHoldCheck((args) =>
    execFileSync("gh", args, {
      encoding: "utf-8",
      timeout: 60_000,
      stdio: ["ignore", "pipe", "ignore"],
    }),
  );

  process.stdout.write(`${lines.join("\n")}\n`);
  process.exitCode = exitCode;
}
