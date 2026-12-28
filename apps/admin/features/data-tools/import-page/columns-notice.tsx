import { COLUMN_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import type { KeptColumns } from "./kept-step";
import { Notice } from "./parts";

export function ColumnsNotice({
  columns: { startsAgain, changedMeanwhile, showSaved },
  notSaved,
}: {
  columns: KeptColumns;
  notSaved: boolean;
}) {
  if (changedMeanwhile) {
    return (
      <Notice
        title={COLUMN_WORDS.changedMeanwhile}
        nextStep={COLUMN_WORDS.changedMeanwhileNote}
      >
        <Button
          type="button"
          variant="outline"
          size="multiline"
          className="mt-2"
          onClick={showSaved}
        >
          {COLUMN_WORDS.showSaved}
        </Button>
      </Notice>
    );
  }

  if (startsAgain) {
    return <Notice title={COLUMN_WORDS.startAgain} nextStep={undefined} />;
  }

  return notSaved ? (
    <Notice
      title={COLUMN_WORDS.notSaved}
      nextStep={COLUMN_WORDS.notSavedNextStep}
    />
  ) : null;
}
