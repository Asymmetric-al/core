import type { ColumnMode } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  columnName,
  fieldUse,
  MODE_NAMES,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useEffect, useId, useRef, useState } from "react";

import { Choice } from "./parts";

export type ModeColumn = NonNullable<ImportAnswer["columnModes"]>[number];

const NO_MODES: readonly ColumnMode[] = [];
const MODES_BEFORE_REPLACE: readonly ColumnMode[] = ["fill_empty", "ignore"];

export const modesOf = ({
  mayChoose,
  modes,
}: ModeColumn): readonly ColumnMode[] =>
  modes ?? (mayChoose ? MODES_BEFORE_REPLACE : NO_MODES);

function ColumnChoice({
  id,
  column,
  mode,
  onChoose,
}: {
  id: string;
  column: ModeColumn;
  mode: ColumnMode;
  onChoose: ((mode: ColumnMode) => void) | undefined;
}) {
  const group = useRef<HTMLDivElement>(null);
  const hasFocus = useRef(false);
  const [hasChosen, setHasChosen] = useState(false);

  const modes =
    onChoose !== undefined && (column.mayChoose || hasChosen)
      ? modesOf(column)
      : NO_MODES;

  useEffect(() => {
    if (
      modes.length > 0 &&
      hasFocus.current &&
      document.activeElement === document.body
    ) {
      group.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();
    }
  }, [modes]);

  const isOffered = modes.includes(mode);
  const isSaved = mode === column.mode;
  const changes = isSaved ? column.changes : null;
  const note = isSaved ? column.note : null;

  const describedBy = [
    ...(isOffered ? [] : [`${id}-mode`]),
    ...(changes ? [`${id}-changes`] : []),
    ...(note ? [`${id}-note`] : []),
  ].join(" ");

  const facts = (
    <>
      {changes ? <p id={`${id}-changes`}>{changes}</p> : null}
      {note ? (
        <p id={`${id}-note`} className="text-muted-foreground">
          {note}
        </p>
      ) : null}
    </>
  );

  return (
    <li className="flex min-w-0 flex-col gap-x-6 gap-y-2 border-t py-3 sm:flex-row sm:justify-between">
      <div className="min-w-0 wrap-anywhere">
        <p id={`${id}-name`} className="font-medium">
          <bdi>{column.header?.trim() || columnName(column.column)}</bdi>
        </p>
        <p id={`${id}-field`} className="text-muted-foreground">
          {fieldUse(column.label)}
        </p>
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:w-72 sm:shrink-0">
        {isOffered ? null : (
          <>
            <p id={`${id}-mode`}>{MODE_NAMES[mode]}</p>
            {facts}
          </>
        )}
        {modes.length === 0 ? null : (
          <RadioGroup
            ref={group}
            aria-labelledby={`${id}-name ${id}-field`}
            aria-describedby={describedBy || undefined}
            value={isOffered ? mode : ""}
            onFocus={() => {
              hasFocus.current = true;
            }}
            onBlur={() => {
              hasFocus.current = false;
            }}
            onValueChange={(value: string) => {
              const chosen = modes.find((each) => each === value);

              if (chosen !== undefined) {
                setHasChosen(true);
                onChoose?.(chosen);
              }
            }}
          >
            {modes.map((each) => (
              <Choice key={each} id={`${id}-${each}`} value={each}>
                {MODE_NAMES[each]}
              </Choice>
            ))}
          </RadioGroup>
        )}
        {isOffered ? facts : null}
      </div>
    </li>
  );
}

export function ColumnModes({
  view,
  isOpen,
  chosen,
  onChoose,
}: {
  view: ImportAnswer;
  isOpen: boolean;
  chosen: ReadonlyMap<number, ColumnMode>;
  onChoose: (column: ModeColumn, mode: ColumnMode) => void;
}) {
  const id = useId();
  const columns = view.columnModes ?? [];

  const modeShown = (each: ModeColumn): ColumnMode =>
    modesOf(each).find((mode) => mode === chosen.get(each.column)) ?? each.mode;

  return columns.length === 0 ? null : (
    <section
      aria-labelledby={`${id}-heading`}
      className="flex max-w-2xl flex-col gap-2 text-sm"
    >
      <h4 id={`${id}-heading`} className="font-medium">
        {MODE_WORDS.heading}
      </h4>
      <p className="text-muted-foreground">{MODE_WORDS.hint}</p>
      {columns.some(
        (each) => each.mode === "replace" || modesOf(each).includes("replace"),
      ) ? (
        <p className="text-muted-foreground">{MODE_WORDS.replaceHint}</p>
      ) : null}
      <ul className="flex flex-col">
        {columns.map((each) => (
          <ColumnChoice
            key={each.column}
            id={`${id}-${each.column}`}
            column={each}
            mode={modeShown(each)}
            onChoose={
              isOpen
                ? (mode) => {
                    onChoose(each, mode);
                  }
                : undefined
            }
          />
        ))}
      </ul>
    </section>
  );
}
