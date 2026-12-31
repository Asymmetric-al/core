import {
  COLUMN_WORDS,
  PAGE_WORDS,
  STEP_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { useEffect } from "react";
import type { ReactNode } from "react";

import type { ChoiceStep } from "./choice-saves";
import { refusalOf } from "./import-api";
import type { Advice } from "./kept-step";
import { Notice } from "./parts";
import { isSignedOut } from "./polling";

function whatHappened(
  error: Error | null,
  changedMeanwhile: boolean,
): string | undefined {
  if (isSignedOut(error) && !changedMeanwhile) {
    return COLUMN_WORDS.signedOutBefore;
  }

  if (error !== null && !isSignedOut(error)) {
    return refusalOf(error)?.error ?? PAGE_WORDS.notKnown;
  }

  return changedMeanwhile ? COLUMN_WORDS.changedMeanwhile : undefined;
}

export function UnsavedNotice({
  error,
  changedMeanwhile,
  apart = null,
  hasUnsaved,
  busy,
  onSave,
  onShowSaved,
}: {
  error: Error | null;
  changedMeanwhile: boolean;
  apart?: ReactNode;
  hasUnsaved: boolean;
  busy: boolean;
  onSave: () => void;
  onShowSaved: () => void;
}) {
  const announce = useStatusAnnouncer();
  const isApart = apart !== null;
  const refused = whatHappened(error, changedMeanwhile);
  const isKept = refused !== undefined && hasUnsaved;
  const happened = refused ?? (isApart ? COLUMN_WORDS.startAgain : undefined);
  const seesLatest = isApart ? COLUMN_WORDS.keptApart : PAGE_WORDS.showsLatest;
  const nextStep = isKept ? COLUMN_WORDS.notSavedNextStep : seesLatest;

  useEffect(() => {
    if (happened !== undefined) {
      announce("");
      announce(`${happened} ${nextStep}`);
    }
  }, [announce, happened, nextStep]);

  if (happened === undefined) {
    return null;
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
      {apart}
    </Notice>
  );
}

const ELSEWHERE = {
  file: { unsaved: STEP_WORDS.fileUnsaved, goThere: STEP_WORDS.toFile },
  columns: {
    unsaved: STEP_WORDS.columnsUnsaved,
    goThere: STEP_WORDS.toColumns,
  },
} as const satisfies Record<ChoiceStep, Record<string, string>>;

export const unsavedOn = (steps: readonly ChoiceStep[]): string =>
  steps.map((step) => ELSEWHERE[step].unsaved).join(" ");

export function UnsavedElsewhere({
  steps,
  nextStep,
  onGo,
  onShowSaved,
}: {
  steps: readonly ChoiceStep[];
  nextStep?: string | undefined;
  onGo: (step: ChoiceStep) => void;
  onShowSaved?: (() => void) | undefined;
}) {
  const announce = useStatusAnnouncer();
  const title = unsavedOn(steps);

  useEffect(() => {
    if (title !== "") {
      announce("");
      announce(nextStep === undefined ? title : `${title} ${nextStep}`);
    }
  }, [announce, nextStep, title]);

  if (steps.length === 0) {
    return null;
  }

  return (
    <Notice title={title} nextStep={nextStep}>
      <div className="mt-2 flex flex-wrap gap-2">
        {steps.map((step) => (
          <Button
            key={step}
            type="button"
            variant="outline"
            size="multiline"
            onClick={() => {
              onGo(step);
            }}
          >
            {ELSEWHERE[step].goThere}
          </Button>
        ))}
        {onShowSaved === undefined ? null : (
          <Button
            type="button"
            variant="outline"
            size="multiline"
            onClick={onShowSaved}
          >
            {COLUMN_WORDS.showSaved}
          </Button>
        )}
      </div>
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
