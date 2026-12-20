import { z } from "zod";

import { isSupportWriteHeld } from "./api-client";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export interface BulkMutationReport {
  total: number;
  succeeded: number;
  failed: number;
  unknown: number;
  held: number;
  firstError: Error | null;
}

export interface BulkReportToast {
  tone: "success" | "warning" | "error";
  message: string;
}

const rejectionMessage = z.coerce.string();

function toError(cause: unknown): Error | null {
  if (cause === undefined) {
    return null;
  }

  return cause instanceof Error
    ? cause
    : new Error(rejectionMessage.parse(cause));
}

export async function runBulkMutations<T>(
  items: readonly T[],
  mutate: (item: T) => Promise<void>,
): Promise<BulkMutationReport> {
  const results = await Promise.allSettled(items.map((item) => mutate(item)));

  const failures = results.filter(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );

  return {
    total: items.length,
    succeeded: results.length - failures.length,
    failed: failures.length,
    unknown: failures.filter(
      (failure) =>
        isUnknownOutcome(failure.reason) && !isSupportWriteHeld(failure.reason),
    ).length,
    held: failures.filter((failure) => isSupportWriteHeld(failure.reason))
      .length,
    firstError: toError(failures[0]?.reason),
  };
}

function conversations(count: number) {
  return count === 1 ? "1 conversation" : `${count} conversations`;
}

function mayHaveBeenMade({
  succeeded,
  failed,
  unknown,
  held,
}: BulkMutationReport) {
  const refused = failed - unknown - held;

  return [
    unknown > 0
      ? `The change may have been made to ${conversations(unknown)}: what is stored is being read again, so check before you try again.`
      : null,
    held > 0
      ? `It was not sent for ${conversations(held)}: an earlier change there may have been made and is being read again, so check before you try again.`
      : null,
    succeeded > 0 ? `It was made to ${conversations(succeeded)}.` : null,
    refused > 0 ? `It could not be made to ${conversations(refused)}.` : null,
  ]
    .filter((sentence) => sentence !== null)
    .join(" ");
}

export function describeBulkReport(
  report: BulkMutationReport,
  successMessage: string,
  failureMessage: string,
): BulkReportToast | null {
  if (report.total === 0) {
    return null;
  }

  if (report.failed === 0) {
    return { tone: "success", message: successMessage };
  }

  if (report.unknown > 0 || report.held > 0) {
    return { tone: "warning", message: mayHaveBeenMade(report) };
  }

  if (report.succeeded > 0) {
    return {
      tone: "warning",
      message: `${failureMessage} ${report.succeeded}/${report.total} succeeded.`,
    };
  }

  return {
    tone: "error",
    message: report.firstError?.message ?? failureMessage,
  };
}
