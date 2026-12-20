import { z } from "zod";

import { isObject } from "./workflow-values";
import { loadWorkflowDocument } from "./workflow-yaml";

export const LOCAL_SUPABASE_WORKFLOW = ".github/workflows/local-supabase.yml";

const triggerSchema = z
  .looseObject({
    paths: z.array(z.string()).optional(),
    "paths-ignore": z.array(z.string()).optional(),
  })
  .nullish();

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

function readTriggers(workflow: string) {
  const on = loadWorkflowDocument(workflow).on ?? {};

  if (!isObject(on)) {
    throw new TypeError(`${workflow}: on must be a map of triggers`);
  }

  return on;
}

export function workflowTriggers(workflow: string) {
  const on = readTriggers(workflow);

  if (Array.isArray(on)) {
    throw new TypeError(`${workflow}: on must be a map of triggers`);
  }

  return on;
}

export function pullRequestStarts(workflow: string, file: string): boolean {
  const triggers = readTriggers(workflow);

  if (!("pull_request" in triggers)) {
    return false;
  }

  const parsed = triggerSchema.safeParse(triggers.pull_request);

  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = ["on", "pull_request", ...(issue?.path ?? [])].join(".");
    throw new TypeError(
      `${workflow}: ${field}: ${issue?.message ?? "Invalid trigger"}`,
    );
  }

  const trigger = parsed.data;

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
