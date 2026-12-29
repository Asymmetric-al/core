import {
  COLUMN_WORDS,
  PAGE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect } from "react";

import { refusalOf } from "./import-api";
import type { Advice } from "./kept-step";
import { Notice } from "./parts";

function whatHappened(
  error: Error | null,
  changedMeanwhile: boolean,
): string | undefined {
  if (error !== null) {
    return refusalOf(error)?.error ?? PAGE_WORDS.notKnown;
  }

  return changedMeanwhile ? COLUMN_WORDS.changedMeanwhile : undefined;
}

export function UnsavedNotice({
  error,
  changedMeanwhile,
  startsAgain = false,
  hasUnsaved,
  busy,
  onSave,
  onShowSaved,
}: {
  error: Error | null;
  changedMeanwhile: boolean;
  startsAgain?: boolean;
  hasUnsaved: boolean;
  busy: boolean;
  onSave: () => void;
  onShowSaved: () => void;
}) {
  const announce = useStatusAnnouncer();
  const happened = whatHappened(error, changedMeanwhile);
  const isKept = happened !== undefined && hasUnsaved;

  const nextStep = isKept
    ? COLUMN_WORDS.notSavedNextStep
    : PAGE_WORDS.showsLatest;

  useEffect(() => {
    if (happened !== undefined) {
      announce("");
      announce(`${happened} ${nextStep}`);
    }
  }, [announce, happened, nextStep]);

  if (happened === undefined) {
    return startsAgain ? (
      <Notice title={COLUMN_WORDS.startAgain} nextStep={undefined} />
    ) : null;
  }

  return (
    <Notice title={happened} nextStep={nextStep}>
      {isKept ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="multiline"
            aria-disabled={busy ? true : undefined}
            onClick={() => {
              if (!busy) {
                onSave();
              }
            }}
          >
            {COLUMN_WORDS.saveMine}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onShowSaved}
          >
            {COLUMN_WORDS.showSaved}
          </Button>
        </div>
      ) : null}
    </Notice>
  );
}

export function SavedStatus({
  isSaving,
  hasSaved,
  isHeld,
}: {
  isSaving: boolean;
  hasSaved: boolean;
  isHeld: boolean;
}) {
  const saved = hasSaved ? COLUMN_WORDS.allSaved : "";
  const told = isSaving ? COLUMN_WORDS.saving : saved;

  return (
    <p role="status" className="min-h-5 text-sm text-muted-foreground">
      {isHeld ? COLUMN_WORDS.notSavedYet : told}
    </p>
  );
}

export function NotSaved({
  id,
  refused,
  saved,
}: {
  id: string;
  refused: Advice | undefined;
  saved?: string | undefined;
}) {
  return (
    <div id={id} className="text-sm wrap-anywhere">
      <p className="font-medium">
        {refused?.happened ?? COLUMN_WORDS.notSavedYet}
      </p>
      <p className="text-muted-foreground">{refused?.nextStep ?? saved}</p>
    </div>
  );
}
