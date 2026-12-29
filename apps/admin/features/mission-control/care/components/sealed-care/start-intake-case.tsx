"use client";

import { useTenantRouter } from "@asym/auth/tenant-navigation";
import { startSealedCaseSchema } from "@asym/database/sealed-care";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { useId, useState } from "react";

import { useCarePersonnel, useStartCaseFromIntake } from "../../hooks/use-care";
import { CareTextDialog } from "./care-text-dialog";
import { problemIn, sealedCaseHref } from "./sealed-care-words";

const CHOOSE = "Choose who this case is about.";

export function StartIntakeCaseDialog({
  intakeId,
  onClose,
}: {
  intakeId: string;
  onClose: () => void;
}) {
  const id = useId();
  const router = useTenantRouter();
  const start = useStartCaseFromIntake(intakeId);
  const workers = useCarePersonnel();
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const listed = workers.data;

  const personnelId =
    listed.find((worker) => worker.id === chosenId)?.id ?? null;

  if (chosenId !== personnelId) {
    setChosenId(null);
    setProblem(CHOOSE);
  }

  const items = listed.map((worker) => ({
    value: worker.id,
    label: worker.nameMissing ? "Worker without a name" : worker.name,
  }));

  const cut =
    workers.personnelTotal > listed.length
      ? ` Only the newest ${listed.length} of ${workers.personnelTotal} workers are listed.`
      : "";

  return (
    <CareTextDialog
      title="Start a sealed case"
      label="What is this case for?"
      hint="A few words, such as “Support after a loss”. Only people on the case see it."
      oneLine
      fields={
        <Field data-invalid={problem !== null}>
          <FieldLabel htmlFor={`${id}-worker`}>
            Who is this case about?
          </FieldLabel>
          <SearchableSelect
            id={`${id}-worker`}
            aria-label="Who is this case about?"
            aria-describedby={`${id}-hint ${id}-problem`}
            aria-invalid={problem !== null}
            searchLabel="Search workers"
            placeholder={workers.isPending ? "Loading…" : "Choose a worker"}
            items={items}
            value={personnelId}
            disabled={start.isPending || listed.length === 0}
            onValueChange={(value) => {
              setChosenId(value);
              setProblem(null);
            }}
          />
          <FieldDescription id={`${id}-hint`}>
            Core never guesses this from the messages.{cut}
          </FieldDescription>
          {workers.isLoadingError ? (
            <div
              role="alert"
              className="flex flex-col items-start gap-2 text-sm"
            >
              Couldn’t load the workers.
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  workers.refetch().catch(globalThis.reportError);
                }}
              >
                Load the workers again
              </Button>
            </div>
          ) : null}
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        </Field>
      }
      ready={() => {
        setProblem(personnelId === null ? CHOOSE : null);

        return personnelId !== null;
      }}
      problemWith={(purpose) =>
        problemIn(startSealedCaseSchema.pick({ purpose: true }), { purpose })
      }
      failure="The case may not have started. Your text is kept; try again with the same words, and it starts only once."
      submit="Start case"
      submitting="Starting…"
      onSubmit={async (purpose) => {
        if (personnelId === null) {
          return;
        }

        const { id: caseId } = await start.mutateAsync({
          personnelId,
          purpose,
        });

        router.push(sealedCaseHref(caseId));
      }}
      onClose={onClose}
    >
      The conversation moves into the case, and from then on only the people on
      the case can open it. You become its lead and can add others who have
      Member Care access.
    </CareTextDialog>
  );
}
