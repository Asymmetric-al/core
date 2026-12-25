import {
  COLUMN_WORDS,
  FILE_WORDS,
  REVIEW_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import type { StepProps } from "./step-props";

type Check = NonNullable<StepProps["view"]["check"]>;

function wordsOf(check: Check) {
  if (check.state === "stopped") {
    return `${check.happened} ${check.nextStep}`;
  }

  return check.working ? COLUMN_WORDS.inBackground : COLUMN_WORDS.notStarted;
}

export function CheckStatus({
  check,
  busy,
  onCheck,
  onReplace,
}: Pick<StepProps, "busy"> & {
  check: Check;
  onCheck: () => void;
  onReplace: () => void;
}) {
  return (
    <div className="flex flex-col gap-4">
      <p role="status">{wordsOf(check)}</p>
      {check.state === "running" && check.working ? null : (
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy ? true : undefined}
            onClick={onCheck}
          >
            {REVIEW_WORDS.checkAgain}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onReplace}
          >
            {FILE_WORDS.replace}
          </Button>
        </div>
      )}
    </div>
  );
}
