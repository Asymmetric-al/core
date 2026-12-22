import { ApiHttpError } from "../../shared/http-errors";
import { asString, isObjectValue, isText } from "../../shared/json-coerce";

import type { ContributionCommand } from "./command";
import type { ContributionActionPolicy } from "./types";

export function assertReasonAndConfirmation(
  input: {
    command: ContributionCommand;
    reason: string | null;
    confirmationToken: string | null;
  },
  policy: ContributionActionPolicy,
) {
  if (policy.requiresReason && !input.reason?.trim()) {
    throw new ApiHttpError(
      400,
      `A reason is required for ${input.command.type}.`,
    );
  }

  if (policy.requiresConfirmation && !input.confirmationToken?.trim()) {
    throw new ApiHttpError(
      400,
      `A confirmation token is required for ${input.command.type}.`,
    );
  }
}

const STALE_REVISION_MESSAGE =
  "This gift changed since you loaded it. Reload the latest detail, review the changes, and submit the action again.";

/**
 * Stale-save protection (ADR-CD-022): a client that pinned a revision gets the
 * 409 recovery instead of acting on detail it never reviewed.
 */
export function assertExpectedRevisionMatches(
  input: { expectedRevision: string | null },
  contribution: { revision?: unknown } | null | undefined,
) {
  if (
    !input.expectedRevision ||
    !isObjectValue(contribution) ||
    !("revision" in contribution)
  ) {
    return;
  }

  const revision = contribution.revision;
  const currentRevision = isText(revision) ? asString(revision) : null;

  if (currentRevision !== null && input.expectedRevision !== currentRevision) {
    throw new ApiHttpError(409, STALE_REVISION_MESSAGE);
  }
}
