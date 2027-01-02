import { isListed, readableIn } from "./records-words";

import type { ListedCause, QueueCause } from "./records-words";
import type {
  RecordEntity,
  RecordHold,
  RecordKind,
} from "@asym/api/field-accounts/records/answer";

export type QueueEntry = {
  cause: QueueCause;
  listed: ListedCause | null;
  kinds: { kind: RecordKind; records: number }[];
  holds: RecordHold[];
};

const ORDER: readonly QueueCause[] = [
  "choice_not_supported",
  "hold_review_due",
  "held_past_limit",
  "protection_level_not_reviewed",
  "start_changed",
  "past_limit",
  "relationship_not_known",
  "schedule_review_due",
  "no_reviewed_schedule",
];

const recordsWith = (
  { causes, withheld }: RecordKind,
  cause: ListedCause | null,
) => {
  if (cause === null) {
    return 0;
  }

  return (
    (cause === "protection_level_not_reviewed"
      ? withheld[cause]
      : causes[cause]) ?? 0
  );
};

export function reviewQueue({ kinds, holds }: RecordEntity): QueueEntry[] {
  const readable = readableIn(kinds);
  const due = holds.filter(({ reviewDue }) => reviewDue);

  return ORDER.flatMap((cause) => {
    const listed = isListed(cause) ? cause : null;

    const entry = {
      cause,
      listed,
      kinds: readable.flatMap((kind) => {
        const records = recordsWith(kind, listed);

        return records > 0 || kind.ruleCauses.some((one) => one === cause)
          ? [{ kind, records }]
          : [];
      }),
      holds: cause === "hold_review_due" ? due : [],
    };

    return entry.kinds.length + entry.holds.length > 0 ? [entry] : [];
  });
}
