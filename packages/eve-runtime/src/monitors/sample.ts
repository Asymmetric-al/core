import { collectEveEngineeringMonitorEvidence } from "./collect";
import { IncompleteMonitorReadError } from "./pages";

import type { EveMonitorGithubReader } from "./collect";
import type { runEveEngineeringMonitorFollowup } from "./github";
import type {
  EveEngineeringFinding,
  EveEngineeringMonitorConfig,
  EveEngineeringMonitorEvidence,
} from "@asym/api/eve/engineering-monitors";

type FollowupOutcome = Awaited<
  ReturnType<typeof runEveEngineeringMonitorFollowup>
>;

type CommentRefusal = {
  published: false;
  reason: "comment_lookup_incomplete" | "stale_revision";
};

export async function processMonitorSample<NotificationResult>(input: {
  config: EveEngineeringMonitorConfig;
  github: EveMonitorGithubReader;
  now: Date;
  save: (item: EveEngineeringMonitorEvidence) => Promise<EveEngineeringFinding>;
  followup: (finding: EveEngineeringFinding) => Promise<FollowupOutcome>;
  record: (
    finding: EveEngineeringFinding,
    outcome: FollowupOutcome | CommentRefusal,
  ) => Promise<void>;
  notify: (finding: EveEngineeringFinding) => Promise<NotificationResult>;
}) {
  const incomplete: string[] = [];

  const evidence = await collectEveEngineeringMonitorEvidence({
    config: input.config,
    github: input.github,
    now: input.now,
    onIncompletePullRequest: (number) => {
      incomplete.push(`files for #${number}`);
    },
  });

  for (const item of evidence) {
    const finding = await input.save(item);
    let outcome: FollowupOutcome | CommentRefusal;

    try {
      outcome = await input.followup(finding);
    } catch (error) {
      if (!(error instanceof IncompleteMonitorReadError)) {
        throw error;
      }

      if (error.reason === "stale_revision") {
        incomplete.push(`stale revision for ${finding.targetId}`);
        await input.record(finding, { published: false, reason: error.reason });
        continue;
      }

      incomplete.push(`comment for ${finding.targetId}`);
      outcome = { published: false, reason: "comment_lookup_incomplete" };
    }

    await input.record(finding, outcome);
    await input.notify(finding);
  }

  if (incomplete.length > 0) {
    throw new Error(
      `Engineering monitor incomplete reads (${incomplete.length}): ${incomplete.join(", ")}`,
    );
  }
}
