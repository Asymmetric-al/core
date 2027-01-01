import type { BookChanges } from "@asym/api/admin/accounting/book-changes-answer";

import type { MoveProblem } from "./book-changes-words";
import type { PlannedMove } from "./connection-api";
import { Day, useDayName } from "./moment";
import { TextField } from "./text-field";

export function ChangeFields({
  id,
  changes,
  from,
  to,
  draft,
  problems,
  onChange,
}: {
  id: string;
  changes: BookChanges;
  from: string;
  to: string;
  draft: PlannedMove;
  problems: readonly MoveProblem[];
  onChange: (draft: PlannedMove) => void;
}) {
  const dayName = useDayName();

  const problemOf = (field: keyof PlannedMove) =>
    problems.find((problem) => problem.field === field)?.message;

  return (
    <div className="flex flex-col gap-4">
      <div className="sm:max-w-md">
        <TextField
          id={`${id}-firstDay`}
          label="First day of the new books"
          type="date"
          value={draft.firstDay}
          onChange={(firstDay) => onChange({ ...draft, firstDay })}
          problem={problemOf("firstDay")}
          required
          description={`From ${dayName(changes.earliestDay)} to ${dayName(changes.latestDay)}. Days are counted in ${changes.timeZone.replaceAll("_", " ")} time.`}
        />
      </div>
      <TextField
        id={`${id}-reason`}
        label="Why do the books move?"
        value={draft.reason}
        onChange={(reason) => onChange({ ...draft, reason })}
        problem={problemOf("reason")}
        required
        multiline
      />
      {draft.firstDay ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm wrap-anywhere">
          <li>
            Everything dated before <Day on={draft.firstDay} /> stays with{" "}
            {from}: gifts, refunds, fees and payouts.
          </li>
          <li>
            Everything from <Day on={draft.firstDay} /> on belongs to {to}. A
            refund or a payout counts on its own day, even when the gift came
            earlier.
          </li>
          <li>
            Asym sends and deletes nothing. The old books stay as they are, and
            you can still see here what belongs to them.
          </li>
          <li>You can’t take this back in Asym yet.</li>
        </ul>
      ) : null}
    </div>
  );
}
