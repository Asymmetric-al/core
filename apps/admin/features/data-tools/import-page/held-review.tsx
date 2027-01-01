import { HELD_ROW_REFUSALS } from "@asym/api/admin/imports-migration/data-tools-words";
import type {
  HeldRowsAnswer,
  ImportAnswer,
  SavedAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  bringInChoice,
  bringInCount,
  refusedInReview,
  replacesInReview,
  rowReplacements,
  reviewProgressWords,
  CHANGE_WORDS,
  CHOICE_WORDS,
  CORRECTION_WORDS,
  HELD_REVIEW_WORDS,
  heldRowLeftOut,
  leaveOutRow,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { FieldLabel } from "@asym/ui/components/shadcn/field";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import type { InfiniteData } from "@tanstack/react-query";
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RefObject } from "react";

import { sightOf, useSight } from "./hidden-values";
import {
  bringInHeldRows,
  stopHeldReview,
  importKey,
  leaveOutHeldRow,
  readHeldRows,
  refusalOf,
  resultRowsKey,
} from "./import-api";
import type { HeldChoice } from "./import-api";
import { Notice, TryAgain } from "./parts";
import { askAgain, isWithdrawn } from "./polling";
import { Side } from "./review-row";
import { Cells, Changes, PLAIN_CARDS, PLAIN_TABLE, Value } from "./row-values";
import { nextTurn } from "./import-turns";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

type HeldRow = HeldRowsAnswer["rows"][number];

type HeldPages = InfiniteData<HeldRowsAnswer, number>;

const NO_ROWS: HeldRow[] = [];

const Reviewing = createContext<{
  readonly waits: boolean;
  readonly choices: readonly HeldChoice[];
  readonly choose: (choice: HeldChoice, checked: boolean) => void;
  readonly leaveOut: (row: number) => void;
} | null>(null);

function LeaveOut({ row, className }: { row: number; className?: string }) {
  const reviewing = use(Reviewing);

  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={className}
      data-row={row}
      aria-label={leaveOutRow(row)}
      disabled={reviewing?.waits}
      focusableWhenDisabled
      onClick={() => reviewing?.leaveOut(row)}
    >
      {CHOICE_WORDS.leave_out}
    </Button>
  );
}

const MAX_ROWS = 100;

function Decision({ held, className }: { held: HeldRow; className?: string }) {
  const reviewing = use(Reviewing);
  const { row, previewId, choices, open, blocked } = held;
  const id = useId();

  if (open) {
    return (
      <p className="max-w-56 whitespace-normal">
        {open === "other"
          ? HELD_REVIEW_WORDS.other
          : reviewProgressWords(row).open}
      </p>
    );
  }

  const checked = reviewing?.choices.some((item) => item.row === row) ?? false;
  const full = reviewing?.choices.length === MAX_ROWS;

  return (
    <div className="flex min-w-0 flex-col items-start gap-3 whitespace-normal">
      {previewId && choices.includes("bring_in") ? (
        <div className="flex min-w-0 items-start gap-2">
          <Checkbox
            data-row={row}
            id={id}
            checked={checked}
            disabled={reviewing?.waits || (!checked && full)}
            onCheckedChange={(on) => reviewing?.choose({ row, previewId }, on)}
          />
          <div className="max-w-52 min-w-0 wrap-anywhere">
            <FieldLabel htmlFor={id}>{bringInChoice(row)}</FieldLabel>
          </div>
        </div>
      ) : null}
      {blocked ? (
        <p className="max-w-52 wrap-anywhere">
          {HELD_ROW_REFUSALS[blocked].reason}{" "}
          {HELD_ROW_REFUSALS[blocked].nextStep}
        </p>
      ) : null}
      <LeaveOut row={row} className={className} />
    </div>
  );
}

function Preview({ held }: { held: HeldRow }) {
  if (!held.previewId) {
    return null;
  }

  return (
    <Side title={HELD_REVIEW_WORDS.changes}>
      <Changes inCell label={bringInChoice(held.row)} changes={held.changes} />
      {held.notes.map((note) => (
        <p className="wrap-anywhere" key={note}>
          {note}
        </p>
      ))}
      {held.replaces > 0 ? (
        <p className="font-medium">{rowReplacements(held.replaces)}</p>
      ) : null}
    </Side>
  );
}

function InAsym({ person: { label, now, note } }: Pick<HeldRow, "person">) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p className="font-medium wrap-anywhere">
        <bdi>{label}</bdi>
      </p>
      {note === undefined ? null : <p className="wrap-anywhere">{note}</p>}
      <dl className="grid gap-x-6 gap-y-2 @lg:grid-cols-2">
        {now.map((field) => (
          <div key={field.label} className="min-w-0">
            <dt className="text-muted-foreground wrap-anywhere">
              {field.label}
            </dt>
            <dd>
              <Value>{field.value}</Value>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const COLUMNS: ColumnDef<HeldRow>[] = [
  {
    id: "row",
    header: CORRECTION_WORDS.row,
    meta: { cellClassName: "align-top" },
    cell: ({ row: { original } }) => (
      <span className="font-medium">{rowName(original.row)}</span>
    ),
  },
  {
    id: "in-your-file",
    header: CHANGE_WORDS.inYourFile,
    meta: { headerClassName: "w-1/2", cellClassName: "w-1/2 align-top" },
    cell: ({ row: { original } }) => (
      <div className="@container whitespace-normal">
        <Cells row={original.row} cells={original.cells} />
      </div>
    ),
  },
  {
    id: "in-asym",
    header: REVIEW_WORDS.inAsym,
    meta: { headerClassName: "w-1/2", cellClassName: "w-1/2 align-top" },
    cell: ({ row: { original } }) => (
      <div className="@container whitespace-normal">
        <InAsym person={original.person} />
        <Preview held={original} />
      </div>
    ),
  },
  {
    id: "decision",
    header: REVIEW_WORDS.yourDecision,
    meta: { cellClassName: "min-w-48 align-top [&:has([role=checkbox])]:pr-4" },
    cell: ({ row: { original } }) => <Decision held={original} />,
  },
];

function HeldCard({ held }: { held: HeldRow }) {
  const { row, cells, person } = held;
  const id = useId();

  return (
    <Item variant="outline" size="sm" aria-labelledby={id} render={<article />}>
      <ItemContent className="min-w-0">
        <div className="@container flex flex-col gap-4">
          <h5 id={id} className="font-medium">
            {rowName(row)}
          </h5>
          <Side title={CHANGE_WORDS.inYourFile}>
            <Cells row={row} cells={cells} />
          </Side>
          <Side title={REVIEW_WORDS.inAsym}>
            <InAsym person={person} />
          </Side>
          <Preview held={held} />
          <Decision held={held} className="w-full" />
        </div>
      </ItemContent>
    </Item>
  );
}

const CARDS = {
  renderCard: ({ original }: { original: HeldRow }) => (
    <HeldCard held={original} />
  ),
};

const TABLE_NEEDS_REM = 45;

function useHasRoom() {
  const [hasRoom, setHasRoom] = useState(true);

  const measure = useCallback((place: HTMLDivElement) => {
    const update = () => {
      const { width } = place.getBoundingClientRect();
      const { fontSize } = getComputedStyle(document.documentElement);

      if (width > 0) {
        setHasRoom(width >= TABLE_NEEDS_REM * Number.parseFloat(fontSize));
      }
    };

    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(update);

    update();
    observer?.observe(place);

    return () => observer?.disconnect();
  }, []);

  return { hasRoom, measure };
}

const keyOf = ({ id, hidden, plan }: ImportAnswer) =>
  [...resultRowsKey(id, hidden), "held", plan?.revision ?? 0] as const;

const allRows = ({ pages }: HeldPages) => {
  const sight = sightOf(pages);

  return {
    rows: sight === "open" ? pages.flatMap(({ rows }) => rows) : NO_ROWS,
    sight,
  };
};

const stillHidden = (last: HeldPages | undefined) =>
  last !== undefined && sightOf(last.pages) === "hidden" ? last : undefined;

const without = (row: number) => (known: HeldPages | undefined) =>
  known && {
    ...known,
    pages: known.pages.map((page) => ({
      ...page,
      rows: page.rows.filter((each) => each.row !== row),
    })),
  };

const isUsedUp = (left: HeldPages | undefined) =>
  left !== undefined &&
  left.pages.at(-1)?.nextAfterRow === null &&
  left.pages.every(({ rows }) => rows.length === 0);

function useHeldRows(
  view: ImportAnswer,
  refresh: () => Promise<void>,
  onRowAccess: (current: boolean) => void,
) {
  const client = useQueryClient();
  const isOpen = view.reviewsHeld === true;

  const pages = useInfiniteQuery({
    queryKey: keyOf(view),
    queryFn: async ({ pageParam, signal }) =>
      await readHeldRows(view.id, view.plan?.revision ?? 0, pageParam, signal),
    initialPageParam: 0,
    getNextPageParam: ({ nextAfterRow }) => nextAfterRow,
    select: allRows,
    placeholderData: view.hidden ? stillHidden : undefined,
    enabled: isOpen,
    retry: askAgain,
    gcTime: 0,
  });

  const { isError, isSuccess, errorUpdatedAt, dataUpdatedAt } = pages;
  const isWithheld = isWithdrawn(pages.error);
  const isGone = pages.data !== undefined && (!isOpen || isError);
  const shown = isGone ? undefined : pages.data;

  useLayoutEffect(() => {
    if (isWithheld || isSuccess) {
      onRowAccess(!isWithheld);
    }
  }, [isSuccess, isWithheld, onRowAccess]);

  useLayoutEffect(() => {
    if (isGone) {
      client
        .getQueryCache()
        .find({ queryKey: keyOf(view), exact: true })
        ?.setState({ data: undefined });
    }
  }, [client, isGone, view]);

  const sight = shown?.sight ?? "open";
  const valuesHidden = sight !== "open";
  useSight({ importId: view.id, sight, hidden: view.hidden, refresh });

  return {
    pages,
    rows: shown?.rows ?? NO_ROWS,
    hasMore: shown !== undefined && !valuesHidden && pages.hasNextPage,
    valuesHidden,
    failed: isOpen && (isError || errorUpdatedAt > dataUpdatedAt),
  };
}

const rowOf = (element: Element) =>
  Number(element.closest<HTMLElement>("[data-row]")?.dataset.row ?? 0);

const isWithin = (section: HTMLElement | null) =>
  document.activeElement === document.body ||
  section?.contains(document.activeElement) === true;

function buttonAt(section: HTMLElement | null, row: number) {
  const buttons =
    section === null || row === 0
      ? []
      : [...section.querySelectorAll<HTMLElement>("[data-row]")];

  return buttons.find((button) => rowOf(button) >= row) ?? buttons.at(-1);
}

export function HeldReview({
  turn,
  view,
  busy,
  heading,
  refresh,
  onRowAccess,
}: {
  turn: number;
  view: ImportAnswer;
  busy: boolean;
  heading: RefObject<HTMLHeadingElement | null>;
  refresh: () => Promise<void>;
  onRowAccess: (current: boolean) => void;
}) {
  const id = useId();
  const client = useQueryClient();
  const announce = useStatusAnnouncer();
  const section = useRef<HTMLElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const place = useRef<number>(null);
  const more = useRef<HTMLButtonElement>(null);
  const firstNew = useRef<number>(null);
  const submitted = useRef<readonly HeldChoice[]>([]);
  const accepted = useRef<{ from: number; rows: Set<number> }>(null);

  const { pages, rows, hasMore, valuesHidden, failed } = useHeldRows(
    view,
    refresh,
    onRowAccess,
  );

  const { hasRoom, measure } = useHasRoom();
  const [selection, setSelection] = useState<readonly HeldChoice[]>([]);
  const [denied, setDenied] = useState<readonly number[]>([]);

  const fresh = useMemo(
    () => new Map(rows.map((held) => [held.row, held])),
    [rows],
  );

  const choices = useMemo(
    () =>
      selection.filter(
        ({ row, previewId }) => fresh.get(row)?.previewId === previewId,
      ),
    [fresh, selection],
  );

  if (choices.length !== selection.length) {
    setSelection(choices);
  }

  const own =
    valuesHidden || view.hidden || isWithdrawn(pages.error)
      ? undefined
      : view.ownReviews;

  const progress =
    own?.filter(
      ({ row, state }) => state !== "open" || fresh.get(row)?.open !== "own",
    ) ?? [];

  const active = own?.some(({ state }) => state === "open") ?? false;
  const stopId = active ? view.stopReviewId : undefined;

  const choose = useCallback((choice: HeldChoice, checked: boolean) => {
    setSelection((picked) => {
      const rest = picked.filter(({ row }) => row !== choice.row);

      return checked && rest.length < MAX_ROWS
        ? [...rest, choice].sort((a, b) => a.row - b.row)
        : rest;
    });
  }, []);

  const refreshReview = async () => {
    await refresh();
    await client.invalidateQueries({
      queryKey: ["data-tools", "imports-list"],
    });
  };

  const { mutate, isPending, error } = useImportChange<
    SavedAnswer & { refused?: number[] }
  >({
    importId: view.id,
    onRowAccess,
    onOutOfDate: refreshReview,
    isPartly: ({ refused = [] }) => refused.length > 0,
    onSaved: async (saved, asked) => {
      setSelection([]);

      if (asked.same.endsWith("/leave_out")) {
        return;
      }

      if (asked.same.includes("/bring_in/")) {
        const acceptedRows = submitted.current
          .map(({ row }) => row)
          .filter((row) => !saved.refused?.includes(row));

        accepted.current = { from: nextTurn(), rows: new Set(acceptedRows) };
      }

      setDenied(saved.refused ?? []);
      await refreshReview();
    },
  });

  const leaveOut = useCallback(
    (row: number) => {
      const planRevision = view.plan?.revision ?? 0;
      place.current = row;
      setDenied([]);

      mutate(
        {
          same: `held/${planRevision}/${row}/leave_out`,
          carryOut: async (operationId) =>
            await leaveOutHeldRow(view.id, {
              operationId: operationId(0),
              planRevision,
              row,
            }),
        },
        {
          onSuccess: () => {
            const left = client.setQueryData<HeldPages>(
              keyOf(view),
              without(row),
            );

            announce("");
            announce(
              isUsedUp(left)
                ? `${heldRowLeftOut(row)} ${HELD_REVIEW_WORDS.nothingLeft}`
                : heldRowLeftOut(row),
            );
            runDetached(refresh());
            runDetached(
              client.invalidateQueries({
                queryKey: ["data-tools", "imports-list"],
              }),
            );
          },
        },
      );
    },
    [announce, client, mutate, refresh, view],
  );

  const planRevision = view.plan?.revision ?? 0;

  const bringIn = () => {
    const items = choices;
    submitted.current = items;
    place.current = items[0]?.row ?? null;
    mutate({
      refreshOnRefusal: true,
      same: `held/${planRevision}/bring_in/${JSON.stringify(items)}`,
      carryOut: async (operationId) =>
        await bringInHeldRows(view.id, {
          operationId: operationId(0),
          items,
          planRevision,
        }),
    });
  };

  const stop = (requestId: string) => {
    mutate({
      refreshOnRefusal: true,
      same: `held/${planRevision}/stop/${requestId}`,
      carryOut: async () =>
        await stopHeldReview(view.id, planRevision, requestId),
    });
  };

  const previous = useRef<ImportAnswer["ownReviews"]>(undefined);
  useEffect(() => {
    const before = previous.current;
    previous.current = own;

    const next = accepted.current;
    const started = next && turn >= next.from ? next.rows : undefined;

    if (started) {
      accepted.current = null;
    }

    if (!own || (own === before && !started)) {
      return;
    }

    const changed = own.filter(
      (line) =>
        started?.has(line.row) ||
        !before?.some(
          (old) =>
            old.row === line.row &&
            old.state === line.state &&
            old.says === line.says,
        ),
    );

    if (!changed.length) {
      return;
    }

    if (started) {
      announce("");
    }

    announce(changed.map(({ says }) => says).join(" "));

    if (changed.some(({ state }) => state !== "open")) {
      runDetached(
        client.invalidateQueries({ queryKey: importKey(view.id, view.hidden) }),
      );
      runDetached(
        client.invalidateQueries({ queryKey: ["data-tools", "imports-list"] }),
      );
    }
  }, [announce, client, own, turn, view.hidden, view.id]);

  const refused = refusalOf(error);

  const whatIsLeft =
    rows.length === 0 ? HELD_REVIEW_WORDS.nothingLeft : refused?.nextStep;

  const isReadAgain = !failed && !valuesHidden && !pages.isPaused;
  const sinceThen = isReadAgain ? whatIsLeft : undefined;

  const nextStep =
    refused?.code === "held_row_already_reviewed"
      ? sinceThen
      : refused?.nextStep;

  const waits = busy || isPending;

  const reviewing = useMemo(
    () => ({ waits, leaveOut, choices, choose }),
    [choices, choose, leaveOut, waits],
  );

  const replaces = choices.reduce(
    (total, { row }) => total + (fresh.get(row)?.replaces ?? 0),
    0,
  );

  const checking =
    pages.isFetching &&
    !valuesHidden &&
    (active || choices.length > 0 || isPending);

  const refusedRows = denied.filter((row) => fresh.has(row));

  useEffect(() => {
    if (refusalOf(error) !== undefined && isWithin(section.current)) {
      message.current?.focus();
    }
  }, [error]);

  useEffect(() => {
    const first = firstNew.current;
    const { activeElement, body } = document;

    if (first !== null && (rows.at(-1)?.row ?? 0) >= first) {
      firstNew.current = null;

      if (activeElement === body || activeElement === more.current) {
        buttonAt(section.current, first)?.focus();

        return;
      }
    }

    const row = place.current;

    if (row !== null && !isPending && activeElement === body) {
      (
        buttonAt(section.current, row) ??
        message.current ??
        title.current ??
        heading.current
      )?.focus();
    }
  });

  if (
    rows.length === 0 &&
    !checking &&
    (own?.length ?? 0) === 0 &&
    !valuesHidden &&
    !failed &&
    error === null
  ) {
    return null;
  }

  return (
    <section
      ref={section}
      aria-labelledby={id}
      onFocusCapture={({ target }) => {
        place.current = rowOf(target);
      }}
      onBlurCapture={() => {
        place.current = null;
      }}
      className="flex max-w-4xl flex-col gap-3"
    >
      <h4
        ref={title}
        id={id}
        tabIndex={-1}
        className="w-fit rounded-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {HELD_REVIEW_WORDS.title}
      </h4>
      {rows.length === 0 ? null : (
        <p className="text-sm text-muted-foreground">
          {HELD_REVIEW_WORDS.note}
        </p>
      )}
      {valuesHidden ? (
        <p className="text-sm">{HELD_REVIEW_WORDS.hidden}</p>
      ) : null}
      {error === null && !failed ? null : (
        <div
          ref={message}
          tabIndex={-1}
          className="flex flex-col gap-3 rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {error === null ? null : (
            <Notice
              title={refused?.error ?? changeProblem(error)}
              nextStep={nextStep}
            />
          )}
          {failed ? (
            <Notice title={HELD_REVIEW_WORDS.notLoaded} nextStep={undefined}>
              <TryAgain query={pages} />
            </Notice>
          ) : null}
        </div>
      )}
      {checking ? (
        <p className="text-sm">{HELD_REVIEW_WORDS.checking}</p>
      ) : null}
      {refusedRows.map((row) => (
        <Notice key={row} title={refusedInReview(row)} nextStep={undefined} />
      ))}
      {progress.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm">
          {progress.map(({ row, says }) => (
            <li key={row}>{says}</li>
          ))}
        </ul>
      ) : null}
      {active ? <p className="text-sm">{HELD_REVIEW_WORDS.leaving}</p> : null}
      {stopId ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={waits}
            focusableWhenDisabled
            onClick={() => stop(stopId)}
          >
            {HELD_REVIEW_WORDS.stop}
          </Button>
          <span className="text-sm text-muted-foreground">
            {HELD_REVIEW_WORDS.stopping}
          </span>
        </div>
      ) : null}
      {rows.length === 0 ? null : (
        <Reviewing value={reviewing}>
          <div ref={measure}>
            <DataTableResponsive
              key={hasRoom ? "table" : "cards"}
              label={HELD_REVIEW_WORDS.title}
              columns={COLUMNS}
              data={rows}
              getRowId={({ row }) => `${row}`}
              config={hasRoom ? PLAIN_TABLE : PLAIN_CARDS}
              mobileCardConfig={CARDS}
            />
          </div>
        </Reviewing>
      )}
      {choices.length > 0 ? (
        <div className="flex flex-col items-start gap-2">
          {choices.length === MAX_ROWS ? (
            <p className="text-sm">{HELD_REVIEW_WORDS.limit}</p>
          ) : null}
          {replaces > 0 ? (
            <p className="text-sm font-medium">{replacesInReview(replaces)}</p>
          ) : null}
          <Button
            type="button"
            disabled={waits || active}
            focusableWhenDisabled
            onClick={bringIn}
          >
            {bringInCount(choices.length)}
          </Button>
        </div>
      ) : null}
      {hasMore ? (
        <Button
          ref={more}
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={pages.isFetching}
          focusableWhenDisabled
          onClick={() => {
            place.current = 0;
            firstNew.current = (rows.at(-1)?.row ?? 0) + 1;
            runDetached(pages.fetchNextPage());
          }}
        >
          {REVIEW_WORDS.showMore}
        </Button>
      ) : null}
    </section>
  );
}
