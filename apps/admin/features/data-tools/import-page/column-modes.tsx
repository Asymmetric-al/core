import type { ColumnMode } from "@asym/api/admin/imports-migration/column-labels";
import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  CLEAR_WORDS,
  columnName,
  fieldUse,
  MODE_NAMES,
  MODE_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";

import { ColumnClear } from "./column-clear";
import type { ClearPress } from "./column-clear";
import { chooseMode, clearColumn } from "./import-api";
import { Choice } from "./parts";
import type { StepProps } from "./step-props";

type Column = NonNullable<ImportAnswer["columnModes"]>[number];

interface ModeWish {
  readonly column: number;
  readonly mode: ColumnMode;
}

interface ClearWish extends ClearPress {
  readonly column: number;
}

type Wish = ClearWish | ModeWish;

const NONE: readonly Wish[] = [];
const NO_MODES: readonly ColumnMode[] = [];
const MODES_BEFORE_REPLACE: readonly ColumnMode[] = ["fill_empty", "ignore"];

const modesOf = ({ mayChoose, modes }: Column): readonly ColumnMode[] =>
  modes ?? (mayChoose ? MODES_BEFORE_REPLACE : NO_MODES);

const requestFor = (planRevision: number, { column, mode }: ModeWish) =>
  `mode/${planRevision}/${column}/${mode}`;

const clearFor = (
  revision: number,
  { column, action }: Pick<ClearWish, "action" | "column">,
) => `clear/${revision}/${column}/${action}`;

const canSend = (columns: readonly Column[], wish: Wish) => {
  const clear = columns.find(({ column }) => column === wish.column)?.clear;

  if ("mode" in wish) {
    return !clear?.isOn;
  }

  return (
    clear?.may.includes(wish.action) === true &&
    (wish.values === undefined || clear.values === wish.values)
  );
};

const A_MODE = '[role="radio"]';

function ColumnChoice({
  id,
  column,
  mode,
  isClearSent,
  onChoose,
  onClear,
}: {
  id: string;
  column: Column;
  mode: ColumnMode;
  isClearSent: boolean;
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
          focus.current = target.role === "radio" ? "modes" : "clear";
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
            isSending={isClearSent}
            onPress={onClear}
          />
        )}
      </div>
    </li>
  );
}

export function ColumnModes({
  view,
  planRevision,
  isOpen,
  waits,
  failed,
  sending,
  change,
}: Pick<StepProps, "view" | "change"> & {
  planRevision: number;
  isOpen: boolean;
  waits: boolean;
  failed: boolean;
  sending: string | undefined;
}) {
  const id = useId();
  const announce = useStatusAnnouncer();
  const [waiting, setWaiting] = useState(NONE);
  const columns = view.columnModes ?? [];

  const due = failed ? NONE : waiting.filter((wish) => canSend(columns, wish));

  if (due.length < waiting.length) {
    setWaiting(due);
  }

  const send = (wish: Wish) => {
    const isClear = "action" in wish;

    change({
      same: isClear
        ? clearFor(view.revision, wish)
        : requestFor(planRevision, wish),
      carryOut: async (operationId) => {
        setWaiting((before) => before.filter((each) => each !== wish));

        const edit = {
          importId: view.id,
          operationId: operationId(0),
          expectedRevision: view.revision,
        };

        const saved = isClear
          ? await clearColumn(edit, { ...wish, planRevision })
          : await chooseMode(edit, { ...wish, planRevision });

        announce("");
        announce(
          isClear && wish.action === "confirm"
            ? CLEAR_WORDS.saved
            : MODE_WORDS.saved,
        );

        return saved;
      },
    });
  };

  const sendNext = useEffectEvent(() => {
    const [next] = waiting;

    if (next !== undefined) {
      send(next);
    }
  });

  useEffect(() => {
    if (!waits && !failed && waiting.length > 0) {
      sendNext();
    }
  }, [failed, waiting, waits]);

  const modeShown = (each: Column): ColumnMode => {
    const { column, mode } = each;
    const modes = modesOf(each);

    const wish = waiting.find(
      (other): other is ModeWish => other.column === column && "mode" in other,
    );

    return (
      modes.find((other) => other === wish?.mode) ??
      modes.find(
        (other) =>
          sending === requestFor(planRevision, { column, mode: other }),
      ) ??
      mode
    );
  };

  const isClearSent = ({ column, clear }: Column) =>
    waiting.some((other) => other.column === column && "action" in other) ||
    (clear?.may ?? []).some(
      (action) => sending === clearFor(view.revision, { column, action }),
    );

  const choose = (wish: Wish) => {
    if (waits) {
      setWaiting((before) => [
        ...before.filter(({ column }) => column !== wish.column),
        wish,
      ]);
    } else {
      send(wish);
    }
  };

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
      <ul className="flex flex-col">
        {columns.map((each) => (
          <ColumnChoice
            key={each.column}
            id={`${id}-${each.column}`}
            column={each}
            mode={modeShown(each)}
            isClearSent={isClearSent(each)}
            onChoose={
              isOpen
                ? (mode) => {
                    choose({ column: each.column, mode });
                  }
                : undefined
            }
            onClear={
              isOpen
                ? (press) => {
                    choose({ ...press, column: each.column });
                  }
                : undefined
            }
          />
        ))}
      </ul>
    </section>
  );
}
