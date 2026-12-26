export const PAPER = {
  rows: 250,
  batch: 100,
  added: 230,
  filledIn: 15,
  same: 5,
  toWrite: 245,
} as const;

export interface PaperCase {
  readonly given: string;
  readonly written: number;
  readonly refused: number;
  readonly left: number;
  readonly status: "done" | "failed" | "needs_attention" | "stopped";
  readonly reason: string | undefined;
}

export const PAPER_CASES = {
  cancelledWhileWaiting: {
    given: "Cancel while the import waits for its turn",
    written: 0,
    refused: 0,
    left: 245,
    status: "stopped",
    reason: "cancelled_by_person",
  },
  cancelledBeforeHandOut: {
    given: "Cancel before the first rows are handed out",
    written: 0,
    refused: 0,
    left: 245,
    status: "stopped",
    reason: "cancelled_by_person",
  },
  stoppedInFirst: {
    given: "Stop during batch 1",
    written: 100,
    refused: 0,
    left: 145,
    status: "needs_attention",
    reason: "stopped_by_person",
  },
  stoppedAllRefused: {
    given: "Stop during batch 1, all 100 refused by the owner",
    written: 0,
    refused: 100,
    left: 145,
    status: "stopped",
    reason: "stopped_by_person",
  },
  stoppedInLast: {
    given: "Stop during batch 3",
    written: 245,
    refused: 0,
    left: 0,
    status: "done",
    reason: undefined,
  },
  rightGoneBeforeFirst: {
    given: "The right is gone before batch 1",
    written: 0,
    refused: 0,
    left: 245,
    status: "needs_attention",
    reason: "authority_lost",
  },
  kindOffAfterSecond: {
    given: "The kind is off after batch 2",
    written: 200,
    refused: 0,
    left: 45,
    status: "needs_attention",
    reason: "not_switched_on",
  },
  workerDiedThenRightGone: {
    given: "A worker dies after 40 writes, none recorded; then the right ends",
    written: 40,
    refused: 0,
    left: 205,
    status: "needs_attention",
    reason: "authority_lost",
  },
  workerDiedOwnerSilent: {
    given: "The same, and the owner can't say what was written",
    written: 0,
    refused: 0,
    left: 245,
    status: "needs_attention",
    reason: "write_not_confirmed",
  },
  failsInFirst: {
    given: "The same failure in batch 1, and the look-up finds nothing",
    written: 0,
    refused: 0,
    left: 245,
    status: "failed",
    reason: "repeated_failure",
  },
  failsInSecond: {
    given: "The same failure in batch 2",
    written: 100,
    refused: 0,
    left: 145,
    status: "needs_attention",
    reason: "repeated_failure",
  },
} as const satisfies Readonly<Record<string, PaperCase>>;
