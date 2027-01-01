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
import { useEffect } from "react";

type Column = NonNullable<ImportAnswer["columnModes"]>[number];

export type Clear = NonNullable<Column["clear"]>;

export interface ClearPress {
  readonly action: ClearAction;
  readonly seen?: Pick<Clear, "since" | "values">;
}

const FULL_WIDTH = "w-full sm:w-auto";

export function ColumnClear({
  id,
  label,
  clear: { isOn, may, note: known, since, values, words },
  lost,
  waits,
  onPress,
}: {
  id: string;
  label: string;
  clear: Clear;
  lost: string | undefined;
  waits: boolean;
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

  const press = (asked: ClearPress) => {
    if (!waits) {
      onPress?.(asked);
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
            press({ action: "add" });
          }}
        >
          {CLEAR_WORDS.name}
        </Button>
      ) : null}
      {offers("confirm") && values !== null ? (
        <AlertDialog>
          <AlertDialogTrigger
            render={
              <Button type="button" {...buttonFor("confirm")}>
                {clearValues(values)}
              </Button>
            }
          />
          <AlertDialogContent scrollable>
            <AlertDialogHeader>
              <AlertDialogTitle>{clearQuestion(values)}</AlertDialogTitle>
              <AlertDialogDescription>
                {clearExplained(label, values)}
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
                  press({ action: "confirm", seen: { since, values } });
                }}
              >
                {clearValues(values)}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
      {offers("take_back") ? (
        <Button
          type="button"
          {...buttonFor("take_back")}
          onClick={() => {
            press({ action: "take_back" });
          }}
        >
          {CLEAR_WORDS.takeBack}
        </Button>
      ) : null}
    </div>
  );
}
