import {
  columnName,
  FILE_WORDS,
  REVIEW_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import { Counts } from "./counts";
import {
  checkRows,
  confirmImport,
  importKey,
  readProblems,
} from "./import-api";
import { SubmitButton } from "./parts";
import { RowList } from "./row-list";
import type { StepProps } from "./step-props";

export function ReviewStep({
  view,
  busy,
  change,
  outOfDate,
  onReplace,
}: StepProps & { outOfDate: boolean; onReplace: () => void }) {
  const { plan, prepared, confirm } = view;

  if (plan === null) {
    return null;
  }

  const labelOf = (key: string | null, column: number) =>
    prepared?.fields.find((field) => field.key === key)?.label ??
    columnName(column);

  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <Counts
        label={REVIEW_WORDS.counts}
        counts={[
          [REVIEW_WORDS.rows, plan.rows],
          [REVIEW_WORDS.toAdd, plan.new],
          [REVIEW_WORDS.toFix, plan.needsFixing, "attention"],
        ]}
      />
      {plan.needsFixing === 0 || prepared === null ? null : (
        <section className="flex flex-col gap-3">
          <h4 className="font-medium">{REVIEW_WORDS.toFix}</h4>
          <p className="text-sm">{REVIEW_WORDS.fixInFile}</p>
          <RowList
            label={REVIEW_WORDS.toFix}
            queryKey={[
              ...importKey(view.id, view.hidden),
              "problems",
              plan.revision,
            ]}
            read={async (afterRow, signal) =>
              await readProblems(view.id, afterRow, signal)
            }
          >
            {({ problems }) =>
              problems.map(({ column, field, happened, nextStep }) => (
                <p key={`${column}-${field}-${happened}`}>
                  {labelOf(field, column)}: {happened}{" "}
                  <span className="text-muted-foreground">{nextStep}</span>
                </p>
              ))
            }
          </RowList>
        </section>
      )}
      {confirm === null && plan.needsFixing === 0 && plan.new > 0 ? (
        <div className="text-sm">
          <p className="font-medium">{REVIEW_WORDS.noRun}</p>
          <p className="text-muted-foreground">{REVIEW_WORDS.noRunNextStep}</p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        {confirm === null ? null : (
          <form
            onSubmit={(event) => {
              event.preventDefault();

              if (!busy) {
                change({
                  same: `confirm/${plan.revision}`,
                  carryOut: async (operationId) =>
                    await confirmImport(view.id, operationId(0), plan.revision),
                });
              }
            }}
          >
            <SubmitButton busy={busy} busyText={REVIEW_WORDS.starting}>
              {confirm}
            </SubmitButton>
          </form>
        )}
        {outOfDate ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              if (!busy) {
                change({
                  same: `check/${view.revision}`,
                  carryOut: async (operationId) =>
                    await checkRows({
                      importId: view.id,
                      operationId: operationId(0),
                      expectedRevision: view.revision,
                    }),
                });
              }
            }}
          >
            {REVIEW_WORDS.checkAgain}
          </Button>
        ) : null}
        {prepared === null ? null : (
          <Button type="button" variant="outline" onClick={onReplace}>
            {FILE_WORDS.replace}
          </Button>
        )}
      </div>
    </div>
  );
}
