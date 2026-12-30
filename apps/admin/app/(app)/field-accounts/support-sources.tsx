"use client";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { ChevronDown, ChevronUp, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";

import { AddSupportSourcesForm } from "./add-support-sources-form";
import { ProblemSummary } from "./problem-summary";
import { SourceList } from "./support-source-list";
import { NOT_COUNTED_YET } from "./support-source-words";
import { useSetSources, useSupportSources } from "./use-support-sources";

import type {
  LegalEntityChoice,
  SupportAssignment,
} from "@asym/api/field-accounts/answer";
import type { SupportSource } from "@asym/api/field-accounts/support-source-answer";

type Stopping = {
  source: SupportSource;
  name: string;
  button: HTMLButtonElement;
};

function StopCounting({
  assignment: { supportAssignmentId, legalEntity },
  stopping: { source, name },
  onStopped,
  onRefused,
  onClose,
}: {
  assignment: SupportAssignment;
  stopping: Stopping;
  onStopped: () => void;
  onRefused: (failure: Error) => void;
  onClose: () => void;
}) {
  const { save, error, isPending } = useSetSources({
    supportAssignmentId,
    onSaved: onStopped,
    onRefused,
  });

  const theirFunds = source.funds.some(({ countsFor }) => countsFor)
    ? " Their own funds go on counting where they do now."
    : "";

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !isPending) {
          onClose();
        }
      }}
    >
      <AlertDialogContent scrollable>
        <AlertDialogHeader>
          <AlertDialogTitle>
            <span className="wrap-anywhere">Stop counting {name} here?</span>
          </AlertDialogTitle>
          <AlertDialogDescription>
            <span className="wrap-anywhere">
              {`Gifts to ${name} from now on won’t count for any support assignment. Earlier ones stay as they are.${theirFunds} ${NOT_COUNTED_YET}`}
            </span>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ProblemSummary failure={error} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isPending}>Cancel</AlertDialogCancel>
          <Button
            disabled={isPending}
            focusableWhenDisabled
            onClick={() =>
              save({
                legalEntityId: legalEntity.id,
                supportAssignmentId: null,
                sources: [
                  {
                    kind: source.kind,
                    id: source.id,
                    version: source.version,
                  },
                ],
              })
            }
          >
            {isPending ? "Saving…" : "Stop counting"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function CountedHere({
  assignment,
  canChange,
}: {
  assignment: SupportAssignment;
  canChange: boolean;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [adding, setAdding] = useState(false);
  const [stopping, setStopping] = useState<Stopping | null>(null);
  const [notice, setNotice] = useState("");
  const [refusal, setRefusal] = useState<Error | null>(null);
  const { supportAssignmentId, label, legalEntity } = assignment;

  const reading = useSupportSources({
    legalEntityId: legalEntity.id,
    list: "assignment",
    supportAssignmentId,
  });

  const mayChange =
    canChange &&
    reading.query.data !== undefined &&
    !reading.query.isRefetchError;

  const startAnew = () => {
    setNotice("");
    setRefusal(null);
  };

  const saved = (words: string) => {
    setAdding(false);
    setStopping(null);
    setNotice(words);
    requestAnimationFrame(() => panel.current?.focus());
  };

  return (
    <div
      ref={panel}
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
      className="flex flex-col gap-3 pt-3 outline-none"
    >
      <h3 id={id} className="sr-only">
        Gifts that count for {label}
      </h3>
      <p role="status">{notice}</p>
      <ProblemSummary failure={refusal} />
      <SourceList
        reading={reading}
        labelledBy={id}
        none="No missionary or fund counts here now."
        onStop={
          mayChange
            ? (source, name, button) => {
                startAnew();
                setStopping({ source, name, button });
              }
            : undefined
        }
      />
      {mayChange && !adding ? (
        <Button
          ref={opener}
          variant="outline"
          size="sm"
          className="self-start"
          onClick={() => {
            startAnew();
            setAdding(true);
          }}
        >
          <Plus aria-hidden="true" />
          Add missionaries and funds
        </Button>
      ) : null}
      {adding ? (
        <AddSupportSourcesForm
          assignment={assignment}
          onAdded={(count) =>
            saved(
              `Saved. ${count} more ${count === 1 ? "counts" : "count"} for ${label}.`,
            )
          }
          onCancel={() => {
            setAdding(false);
            requestAnimationFrame(() => opener.current?.focus());
          }}
        />
      ) : null}
      {stopping ? (
        <StopCounting
          assignment={assignment}
          stopping={stopping}
          onStopped={() =>
            saved(
              `Saved. From now on, gifts to ${stopping.name} count for no support assignment.`,
            )
          }
          onRefused={(failure) => {
            setStopping(null);
            requestAnimationFrame(() => setRefusal(failure));
          }}
          onClose={() => {
            setStopping(null);
            requestAnimationFrame(() =>
              (stopping.button.isConnected
                ? stopping.button
                : panel.current
              )?.focus(),
            );
          }}
        />
      ) : null}
    </div>
  );
}

export function SupportSources({
  assignment,
  canChange,
}: {
  assignment: SupportAssignment;
  canChange: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="min-w-0 basis-full"
    >
      <CollapsibleTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            aria-label={`Gifts that count here for ${assignment.label}`}
          >
            Gifts that count here
            {open ? (
              <ChevronUp aria-hidden="true" />
            ) : (
              <ChevronDown aria-hidden="true" />
            )}
          </Button>
        }
      />
      <CollapsibleContent>
        <CountedHere assignment={assignment} canChange={canChange} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function CountedNowhere({ legalEntity }: { legalEntity: LegalEntityChoice }) {
  const id = useId();

  const reading = useSupportSources({
    legalEntityId: legalEntity.id,
    list: "uncounted",
  });

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h3 id={id} className="text-base font-medium">
        Counts nowhere: {legalEntity.name}
      </h3>
      {reading.sources.length > 0 ? (
        <p className="text-sm text-muted-foreground">
          New gifts to these missionaries and funds count for no support
          assignment.
        </p>
      ) : null}
      <SourceList
        reading={reading}
        labelledBy={id}
        none="Every missionary and fund counts for a support assignment."
      />
    </section>
  );
}

export function UncountedSources({
  legalEntities,
}: {
  legalEntities: readonly LegalEntityChoice[];
}) {
  return legalEntities.map((legalEntity) => (
    <CountedNowhere key={legalEntity.id} legalEntity={legalEntity} />
  ));
}
