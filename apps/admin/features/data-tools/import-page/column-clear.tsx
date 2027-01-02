import type { ClearAction } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_WORDS,
  clearExplained,
  clearQuestion,
  clearValues,
} from "@asym/api/admin/imports-migration/import-words";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffect, useState } from "react";
import type { ComponentProps } from "react";

type Column = NonNullable<ImportAnswer["columnModes"]>[number];

export type Clear = NonNullable<Column["clear"]>;

export interface ClearPress {
  readonly action: ClearAction;
  readonly seen?: Pick<Clear, "since" | "values">;
}

const FULL_WIDTH = "w-full sm:w-auto";

interface CountedClear extends Pick<Clear, "since"> {
  readonly values: number;
}

function ConfirmClear({
  label,
  seen,
  waits,
  trigger,
  onConfirm,
}: {
  label: string;
  seen: CountedClear;
  waits: boolean;
  trigger: ComponentProps<typeof Button>;
  onConfirm: (asked: CountedClear) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [asked, setAsked] = useState(seen);

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(opens) => {
        setIsOpen(opens && !waits);

        if (opens) {
          setAsked(seen);
        }
      }}
    >
      <AlertDialogTrigger
        render={
          <Button type="button" {...trigger}>
            {clearValues(seen.values)}
          </Button>
        }
      />
      <AlertDialogContent scrollable>
        <AlertDialogHeader>
          <AlertDialogTitle>{clearQuestion(asked.values)}</AlertDialogTitle>
          <AlertDialogDescription>
            {clearExplained(label, asked.values)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel size="multiline">
            {CLEAR_WORDS.goBack}
          </AlertDialogCancel>
          <AlertDialogAction
            variant="destructive"
            size="multiline"
            onClick={() => {
              onConfirm(asked);
            }}
          >
            {clearValues(asked.values)}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ColumnClear({
  id,
  label,
  clear: { isOn, may, note: known, since, values, words },
  lost,
  waits,
  heldBy,
  onPress,
}: {
  id: string;
  label: string;
  clear: Clear;
  lost: string | undefined;
  waits: boolean;
  heldBy: string | undefined;
  onPress: ((press: ClearPress) => void) | undefined;
}) {
  const announce = useStatusAnnouncer();
  const note = lost ?? known;

  useEffect(() => {
    if (lost !== undefined) {
      announce("");
      announce(lost);
    }
  }, [announce, lost]);

  const describedBy =
    [
      ...(heldBy === undefined ? [] : [heldBy]),
      ...(isOn ? [`${id}-cleared`] : []),
      ...(words ? [`${id}-clear-words`] : []),
      ...(note ? [`${id}-clear-note`] : []),
    ].join(" ") || undefined;

  const buttonFor = (action: ClearAction) => ({
    id: `${id}-clear-${action}`,
    variant: "outline" as const,
    size: "multiline" as const,
    className: FULL_WIDTH,
    "aria-labelledby": `${id}-clear-${action} ${id}-name ${id}-field`,
    "aria-describedby": describedBy,
    "aria-disabled": waits ? true : undefined,
    "data-clear": action,
  });

  const press = (action: ClearAction) => {
    if (!waits) {
      onPress?.({ action });
    }
  };

  const offers = (action: ClearAction) =>
    onPress !== undefined && may.includes(action);

  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      {isOn ? <p id={`${id}-cleared`}>{CLEAR_WORDS.name}</p> : null}
      {words ? <p id={`${id}-clear-words`}>{words}</p> : null}
      {note ? (
        <p id={`${id}-clear-note`} className="text-muted-foreground">
          {note}
        </p>
      ) : null}
      {offers("add") ? (
        <Button
          type="button"
          {...buttonFor("add")}
          onClick={() => {
            press("add");
          }}
        >
          {CLEAR_WORDS.name}
        </Button>
      ) : null}
      {offers("confirm") && values !== null ? (
        <ConfirmClear
          label={label}
          seen={{ since, values }}
          waits={waits}
          trigger={buttonFor("confirm")}
          onConfirm={(seen) => {
            onPress?.({ action: "confirm", seen });
          }}
        />
      ) : null}
      {offers("take_back") ? (
        <Button
          type="button"
          {...buttonFor("take_back")}
          onClick={() => {
            press("take_back");
          }}
        >
          {CLEAR_WORDS.takeBack}
        </Button>
      ) : null}
    </div>
  );
}
