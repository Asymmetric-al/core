import { z } from "zod";

import { describeAction } from "../lib/factory";

import type { ControlAction, ProposedOperation } from "../lib/factory";

export type EndState = "PR_READY" | "MERGED";

export type ApplyRequest = {
  conversation: string;
  message: string;
  priority?: number;
  endState?: EndState;
  confirmed?: boolean;
};

type IssueControl = Extract<ControlAction, { kind: "issue" }>;

export type IssueAction = IssueControl["action"];

const admissionSummarySchema = z.object({ summary: z.string() });

export function admissionSummary(raw: string): string | null {
  try {
    const parsed = admissionSummarySchema.safeParse(JSON.parse(raw));

    return parsed.success && parsed.data.summary.trim()
      ? parsed.data.summary
      : null;
  } catch {
    return null;
  }
}

export function issueControl(
  issue: number,
  action: IssueAction,
  reason: string,
): ControlAction {
  const control: IssueControl = { kind: "issue", issue, action };

  if (reason) {
    control.reason = reason;
  }

  return control;
}

export function applyRequest(
  conversation: string,
  message: string,
  {
    priority,
    endState,
    confirmed,
  }: {
    priority: number | null;
    endState: EndState | null;
    confirmed: boolean;
  },
): ApplyRequest {
  const request: ApplyRequest = { conversation, message };

  if (priority !== null) {
    request.priority = priority;
  }

  if (endState) {
    request.endState = endState;
  }

  if (confirmed) {
    request.confirmed = true;
  }

  return request;
}

function issueLabel(issue: number) {
  return issue > 0 ? `#${issue}` : "(no issue named)";
}

function scopeEnd(
  endState: ProposedOperation["endState"],
  currentEnd: string | null,
) {
  if (endState !== "unchanged") {
    return endState;
  }

  return currentEnd
    ? `${currentEnd} (current end state)`
    : "an end state you choose";
}

export function describeOperation(
  operation: ProposedOperation,
  currentEnd: string | null,
): string {
  const { kind } = operation;

  if (
    kind === "hold" ||
    kind === "release" ||
    kind === "retry" ||
    kind === "reopen"
  ) {
    return operation.issue > 0
      ? describeAction({
          kind: "issue",
          issue: operation.issue,
          action: kind,
        })
      : `${kind[0].toUpperCase()}${kind.slice(1)} issue ${issueLabel(operation.issue)}`;
  }

  if (kind === "assign-scope") {
    const issues = operation.issues.length
      ? operation.issues.map((issue) => `#${issue}`).join(", ")
      : "(no issues named)";

    return `Assign scope ${issues} → ${scopeEnd(operation.endState, currentEnd)}`;
  }

  if (kind === "reprioritize") {
    return `Reprioritize issue ${issueLabel(operation.issue)}`;
  }

  return describeAction({ kind: "factory", action: kind });
}
