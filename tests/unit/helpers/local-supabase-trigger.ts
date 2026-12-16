import { loadWorkflowDocument } from "./workflow-yaml";

export const LOCAL_SUPABASE_WORKFLOW = ".github/workflows/local-supabase.yml";

type PullRequestTrigger = {
  paths?: string[];
  "paths-ignore"?: string[];
  [key: string]: unknown;
} | null;

export function matchesPathPattern(pattern: string, file: string): boolean {
  const source = pattern
    .split(/(\*\*|\*)/)
    .map((part) => {
      if (part === "**") {
        return ".*";
      }

      if (part === "*") {
        return "[^/]*";
      }

      return part.replaceAll(/[.+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("");

  return new RegExp(`^${source}$`).test(file);
}

export function workflowTriggers(workflow: string): Record<string, unknown> {
  const document = loadWorkflowDocument(workflow) as {
    on?: Record<string, unknown>;
  };

  return document.on ?? {};
}

export function pullRequestStarts(workflow: string, file: string): boolean {
  const triggers = workflowTriggers(workflow);

  if (!("pull_request" in triggers)) {
    return false;
  }

  const trigger = (triggers.pull_request ?? null) as PullRequestTrigger;

  if (trigger?.["paths-ignore"]?.some((p) => matchesPathPattern(p, file))) {
    return false;
  }

  if (!trigger?.paths) {
    return true;
  }

  let started = false;

  for (const pattern of trigger.paths) {
    if (pattern.startsWith("!")) {
      if (matchesPathPattern(pattern.slice(1), file)) {
        started = false;
      }
    } else if (matchesPathPattern(pattern, file)) {
      started = true;
    }
  }

  return started;
}

export function localSupabaseStarts(file: string): boolean {
  return pullRequestStarts(LOCAL_SUPABASE_WORKFLOW, file);
}
