import type { ColumnMode } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_WORDS,
  columnName,
  fieldUse,
  MODE_NAMES,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useEffect, useId, useRef, useState } from "react";

import { ColumnClear } from "./column-clear";
import type { ClearPress } from "./column-clear";
import { Choice } from "./parts";
import type { ColumnClears } from "./use-column-clear";

export type ModeColumn = NonNullable<ImportAnswer["columnModes"]>[number];

const NO_MODES: readonly ColumnMode[] = [];
const MODES_BEFORE_REPLACE: readonly ColumnMode[] = ["fill_empty", "ignore"];

export const modesOf = ({
  mayChoose,
  modes,
}: ModeColumn): readonly ColumnMode[] =>
  modes ?? (mayChoose ? MODES_BEFORE_REPLACE : NO_MODES);

const A_MODE = '[role="radio"]';

function ColumnChoice({
  id,
  column,
  mode,
  clearLost,
  clearWaits,
  clearHeldBy,
  onChoose,
  onClear,
}: {
  id: string;
  column: ModeColumn;
  mode: ColumnMode;
  clearLost: string | undefined;
  clearWaits: boolean;
  clearHeldBy: string | undefined;
  onChoose: ((mode: ColumnMode) => void) | undefined;
  onClear: ((press: ClearPress) => void) | undefined;
}) {
  const block = useRef<HTMLDivElement>(null);
  const focus = useRef<"clear" | "modes">(null);
  const [hasChosen, setHasChosen] = useState(false);

  const modes =
    onChoose !== undefined && (column.mayChoose || hasChosen)
      ? modesOf(column)
      : NO_MODES;

  const clear = column.clear ?? undefined;
  const takesBack = clear?.may.includes("take_back") === true;
  const adds = clear?.may.includes("add") === true;
  const confirms = clear?.may.includes("confirm") === true;

  useEffect(() => {
    if (focus.current === null || document.activeElement !== document.body) {
      return;
    }

    const clears = [
      ...(takesBack ? ["take_back"] : []),
      ...(adds ? ["add"] : []),
      ...(confirms ? ["confirm"] : []),
    ].map((action) => `[data-clear="${action}"]`);

    const choices = modes.length > 0 ? [A_MODE] : [];

    const [place] =
      focus.current === "modes"
        ? [...choices, ...clears]
        : [...clears, ...choices];

    if (place !== undefined) {
      block.current?.querySelector<HTMLElement>(place)?.focus();
    }
  }, [adds, confirms, modes, takesBack]);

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
      <div
        ref={block}
        className="flex min-w-0 flex-col gap-2 sm:w-72 sm:shrink-0"
        onFocus={({ target }) => {
          focus.current = target.matches(A_MODE) ? "modes" : "clear";
        }}
        onBlur={() => {
          focus.current = null;
        }}
      >
        {isOffered || clear?.isOn ? null : (
          <>
            <p id={`${id}-mode`}>{MODE_NAMES[mode]}</p>
            {facts}
          </>
        )}
        {modes.length === 0 ? null : (
          <RadioGroup
            aria-labelledby={`${id}-name ${id}-field`}
            aria-describedby={describedBy || undefined}
            value={isOffered ? mode : ""}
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
        {clear === undefined ? null : (
          <ColumnClear
            id={id}
            label={column.label}
            clear={clear}
            lost={clearLost}
            waits={clearWaits}
            heldBy={clearHeldBy}
            onPress={onClear}
          />
        )}
      </div>
    </li>
  );
}

export function ColumnModes({
  view,
  isOpen,
  chosen,
  clears,
  onChoose,
}: {
  view: ImportAnswer;
  isOpen: boolean;
  chosen: ReadonlyMap<number, ColumnMode>;
  clears: ColumnClears;
  onChoose: (column: ModeColumn, mode: ColumnMode) => void;
}) {
  const id = useId();
  const columns = view.columnModes ?? [];

  const isHeld =
    clears.held !== undefined &&
    columns.some(({ clear }) => (clear?.may.length ?? 0) > 0);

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
      {columns.some(
        ({ clear }) => clear?.isOn || clear?.may.includes("add"),
      ) ? (
        <p className="text-muted-foreground">{CLEAR_WORDS.hint}</p>
      ) : null}
      {isHeld ? <p id={`${id}-held`}>{clears.held}</p> : null}
      <ul className="flex flex-col">
        {columns.map((each) => (
          <ColumnChoice
            key={each.column}
            id={`${id}-${each.column}`}
            column={each}
            mode={modeShown(each)}
            clearLost={clears.unsaved(each)}
            clearWaits={clears.waits}
            clearHeldBy={isHeld ? `${id}-held` : undefined}
            onChoose={
              isOpen
                ? (mode) => {
                    onChoose(each, mode);
                  }
                : undefined
            }
            onClear={
              isOpen
                ? (press) => {
                    clears.press(each, press);
                  }
                : undefined
            }
          />
        ))}
      </ul>
    </section>
  );
}
