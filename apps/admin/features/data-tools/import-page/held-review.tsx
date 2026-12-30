import type {
  HeldRowsAnswer,
  ImportAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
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
} from "react";
import type { RefObject } from "react";

import {
  importKey,
  leaveOutHeldRow,
  readHeldRows,
  refusalOf,
} from "./import-api";
import { Notice, TryAgain } from "./parts";
import { askAgain, isWithdrawn } from "./polling";
import { Side } from "./review-row";
import { Cells, PLAIN_TABLE, Value } from "./row-values";
import { changeProblem, useImportChange } from "./use-import-change";

import { runDetached } from "@/lib/detached";

type HeldRow = HeldRowsAnswer["rows"][number];

type HeldPages = InfiniteData<HeldRowsAnswer, number>;

const NO_ROWS: HeldRow[] = [];

const Reviewing = createContext<{
  readonly waits: boolean;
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
      </div>
    ),
  },
  {
    id: "decision",
    header: REVIEW_WORDS.yourDecision,
    meta: { cellClassName: "align-top" },
    cell: ({ row: { original } }) => <LeaveOut row={original.row} />,
  },
];

function HeldCard({ held: { row, cells, person } }: { held: HeldRow }) {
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
          <LeaveOut row={row} className="w-full" />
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

const keyOf = ({ id, hidden, plan }: ImportAnswer) =>
  [...importKey(id, hidden), "held", plan?.revision ?? 0] as const;

const hiddenIn = ({ pages }: HeldPages) =>
  pages.find(({ valuesHidden }) => valuesHidden);

const allRows = (known: HeldPages) => {
  const valuesHidden = hiddenIn(known) !== undefined;

  return {
    rows: valuesHidden ? NO_ROWS : known.pages.flatMap(({ rows }) => rows),
    valuesHidden,
  };
};

const onlyHidden = (known: HeldPages | undefined): HeldPages | undefined => {
  const page = known && known.pages.length > 1 ? hiddenIn(known) : undefined;

  return page && { pages: [page], pageParams: [0] };
};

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

  const valuesHidden = shown?.valuesHidden === true;

  useLayoutEffect(() => {
    if (valuesHidden) {
      client.setQueryData<HeldPages>(keyOf(view), onlyHidden);
    }
  }, [client, valuesHidden, view]);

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
  view,
  busy,
  heading,
  refresh,
  onRowAccess,
}: {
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

  const { pages, rows, hasMore, valuesHidden, failed } = useHeldRows(
    view,
    onRowAccess,
  );

  const { mutate, isPending, error } = useImportChange({
    importId: view.id,
    onRowAccess,
    onOutOfDate: refresh,
  });

  const leaveOut = useCallback(
    (row: number) => {
      const planRevision = view.plan?.revision ?? 0;
      place.current = row;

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
          },
        },
      );
    },
    [announce, client, mutate, refresh, view],
  );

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
  const reviewing = useMemo(() => ({ waits, leaveOut }), [leaveOut, waits]);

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

  if (rows.length === 0 && !valuesHidden && !failed && error === null) {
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
      {rows.length === 0 ? null : (
        <Reviewing value={reviewing}>
          <DataTableResponsive
            label={HELD_REVIEW_WORDS.title}
            columns={COLUMNS}
            data={rows}
            getRowId={({ row }) => `${row}`}
            config={PLAIN_TABLE}
            mobileCardConfig={CARDS}
          />
        </Reviewing>
      )}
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
