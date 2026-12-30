import type {
  ImportAnswer,
  RowsAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import {
  CORRECTION_WORDS,
  PROBLEM_WORDS,
  putRowBack,
  REASON_WORDS,
  REVIEW_WORDS,
  rowsShown,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { FilterBar } from "@asym/ui/components/primitives/filter-bar";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { saysHidden } from "./hidden-values";
import { useValueSearch } from "./use-value-search";
import { readRows, rowsKey, importKey, refusalOf } from "./import-api";
import type { ReviewRow, RowGroup, RowsWanted } from "./import-api";
import { latestShown, Problem } from "./parts";
import { ProblemGrid, useRowEdits } from "./problem-cells";

import { askAgain, isWithdrawn } from "./polling";
import { ReasonActions } from "./reason-actions";
import type { ReviewAddress } from "./review-address";
import { ReviewRowDetail } from "./review-row";
import { RowList, useRowPages } from "./row-list";
import { correctableColumns } from "./correction-draft";
import type { CorrectionDraft } from "./correction-draft";
import type { Decisions } from "./use-decisions";
import { changeProblem } from "./use-import-change";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";
import { runDetached } from "@/lib/detached";

const LONGEST_SEARCH = 200;

const EVERY = "every";

const PROBLEMS = Object.entries(PROBLEM_WORDS).map(([code, { happened }]) => ({
  value: code,
  label: happened,
}));

const REASONS = Object.entries(REASON_WORDS).map(([code, { happened }]) => ({
  value: code,
  label: happened,
}));

function useSayShown(asked: string, shown: string | undefined) {
  const announce = useStatusAnnouncer();
  const spoken = useRef<string>(null);

  useEffect(() => {
    if (shown === undefined || spoken.current === asked) {
      return;
    }

    if (spoken.current !== null) {
      announce("");
      announce(shown);
    }

    spoken.current = asked;
  }, [announce, asked, shown]);
}

function Filter({
  label,
  every,
  options,
  value,
  onChange,
}: {
  label: string;
  every: string;
  options: readonly { readonly value: string; readonly label: string }[];
  value: string | null;
  onChange: (value: string | undefined) => void;
}) {
  const items = [{ value: EVERY, label: every }, ...options];

  return (
    <Select
      wrapLabels
      items={items}
      value={value ?? EVERY}
      onValueChange={(chosen) => {
        onChange(chosen === null || chosen === EVERY ? undefined : chosen);
      }}
    >
      <SelectTrigger aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((item) => (
          <SelectItem key={item.value} value={item.value}>
            {item.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function filterOf(
  { reason, problem }: Pick<ReviewAddress, "problem" | "reason">,
  search: string,
) {
  const filter: Pick<RowsWanted, "problem" | "reason" | "search"> = {};

  if (reason !== null) {
    filter.reason = reason;
  }

  if (problem !== null) {
    filter.problem = problem;
  }

  if (search !== "") {
    filter.search = search;
  }

  return filter;
}

const reasonNames = (
  reasons: NonNullable<RowsAnswer["reasons"]>,
  chosen: string | null,
) => {
  const known = reasons.map(({ code, happened }) => ({
    value: code,
    label: happened,
  }));

  return known.some(({ value }) => value === chosen)
    ? known
    : [...known, ...REASONS.filter(({ value }) => value === chosen)];
};

function withContested(
  rows: readonly ReviewRow[],
  contested: Decisions["contested"],
  group: RowGroup,
  { reason, search }: { reason: string | null; search: string },
) {
  const found = new Set(rows.map(({ row }) => row));

  const shown = [...contested.values()].flatMap(({ row, search: metUnder }) =>
    row.group === group &&
    (found.has(row.row) ||
      ((search === "" || search === metUnder) &&
        (reason === null || row.reason?.code === reason)))
      ? [row]
      : [],
  );

  const replaced = new Set(shown.map(({ row }) => row));

  return [...rows.filter(({ row }) => !replaced.has(row)), ...shown].sort(
    (first, second) => first.row - second.row,
  );
}

const rowOf = (element: Element) => {
  const row = element
    .closest("li:has([data-row])")
    ?.querySelector<HTMLElement>("[data-row]")?.dataset.row;

  return row === undefined ? null : Number(row);
};

function hasGoneOn({ row, control }: NonNullable<Decisions["move"]["from"]>) {
  const at = document.activeElement;

  return !(
    at === null ||
    at === document.body ||
    at === control ||
    at.closest('[role="alertdialog"][data-closed]') !== null ||
    (row !== undefined && rowOf(at) === row)
  );
}

export function GroupRows({
  view,
  group,
  label,
  address,
  heading,
  counted,
  decisions,
  correction,
  refresh,
  isRefreshed,
  onRowAccess,
}: {
  view: ImportAnswer;
  group: RowGroup;
  label: string;
  address: ReviewAddress;
  heading: RefObject<HTMLHeadingElement | null>;
  counted: boolean;
  decisions: Decisions;
  correction: CorrectionDraft;
  refresh: () => Promise<void>;

  isRefreshed: boolean;
  onRowAccess: (current: boolean) => void;
}) {
  const section = useRef<HTMLElement>(null);

  const { typed, search, setTyped } = useValueSearch(
    address.jump === undefined ? "" : `#${address.jump}`,
  );

  const { reason, open, showEveryReason } = address;
  const { hidden } = view;

  const filter = filterOf(address, search);
  const filtered = Object.keys(filter).length > 0;
  const wanted = { planRevision: decisions.planRevision, group };

  const restricted = (page: RowsAnswer) =>
    saysHidden(page) !== hidden ||
    (view.prepared !== null &&
      (page.cellsWithheld === true ||
        (!hidden && page.rows.some((row) => row.cells === null))));

  const readPage = async (
    request: RowsWanted,
    afterRow: number,
    signal: AbortSignal,
  ) => {
    const page = await readRows(view.id, request, afterRow, signal);

    if (!signal.aborted && restricted(page)) {
      onRowAccess(false);
    }

    return page;
  };

  const pages = useRowPages({
    queryKey: [...rowsKey(view.id, hidden), wanted, filter],
    keepPreviousRows: !hidden,
    read: async (afterRow, signal) =>
      await readPage({ ...wanted, ...filter }, afterRow, signal),
  });

  const whole = useQuery({
    queryKey: [...importKey(view.id, hidden), "reasons", wanted],
    queryFn: async ({ signal }) => await readPage(wanted, 0, signal),
    enabled: group === "needs_decision" && filtered,
    retry: askAgain,
    gcTime: 0,
  });

  const source = filtered ? whole : pages;
  const reasons = (filtered ? whole.data : pages.data?.pages[0])?.reasons ?? [];

  const withoutRows =
    reason !== null &&
    reason !== "related" &&
    whole.isSuccess &&
    !whole.isFetching &&
    !reasons.some(({ code }) => code === reason);

  useEffect(() => {
    if (withoutRows) {
      showEveryReason();
    }
  }, [showEveryReason, withoutRows]);

  const withdrawn =
    isWithdrawn(pages.error) ||
    isWithdrawn(whole.error) ||
    refusalOf(pages.error)?.code === "search_hidden" ||
    pages.data?.pages.some(restricted) === true ||
    (whole.data !== undefined && restricted(whole.data));

  const current =
    pages.isSuccess &&
    !pages.isPlaceholderData &&
    (group !== "needs_decision" || !filtered || whole.isSuccess);

  useLayoutEffect(() => {
    if (withdrawn || current) {
      onRowAccess(!withdrawn);
    }
  }, [current, onRowAccess, withdrawn]);

  const rows = withdrawn
    ? []
    : withContested(
        pages.data?.pages.flatMap((page) => page.rows) ?? [],
        decisions.contested,
        group,
        { reason, search },
      );

  const settled =
    pages.data !== undefined && !pages.isPlaceholderData && !withdrawn;

  const editable =
    !hidden && !view.confirmed && view.prepared !== null && !withdrawn;

  const edits = useRowEdits({
    view,
    refresh,
    current: counted && settled && !pages.isFetching && !pages.isError,
    editable,
    rows,
    correction,
    group,
    onRowAccess,
  });

  const grid =
    editable &&
    group === "needs_fixing" &&
    rows.some((row) => row.repairs !== undefined);

  const [page, setPage] = useState(0);

  const index = Math.min(
    page,
    Math.max(0, (pages.data?.pages.length ?? 1) - 1),
  );

  const last = decisions.last?.group === group ? decisions.last : undefined;

  const related = pages.data?.pages[0]?.related;

  const wasSaved =
    isUnknownOutcome(decisions.error) &&
    last?.row !== undefined &&
    settled &&
    !pages.isFetching &&
    !rows.some(({ row }) => row === last.row);

  const isCollision =
    last?.row !== undefined && decisions.contested.get(last.row)?.shared;

  const problem =
    last === undefined || wasSaved || isCollision ? null : decisions.error;

  const shown = settled ? rowsShown(rows.length, pages.hasNextPage) : undefined;
  const asked = `${JSON.stringify(filter)}/${pages.data?.pages.length ?? 0}`;
  useSayShown(asked, shown);

  const { move } = decisions;
  const moved = useRef(move.turn);
  const focused = useRef<number>(null);
  const listed = rows.map(({ row }) => row).join(",");

  useEffect(() => {
    const lost =
      document.activeElement === document.body ? focused.current : null;

    const decided =
      moved.current !== move.turn && move.from?.group === group
        ? move.from
        : undefined;

    moved.current = move.turn;

    if (decided !== undefined && hasGoneOn(decided)) {
      return;
    }

    const from = decided === undefined ? lost : (decided.row ?? 0);

    if (from === null) {
      return;
    }

    const waiting =
      group === "needs_decision" && listed !== ""
        ? listed
            .split(",")
            .map(Number)
            .filter((row) => row !== from)
        : [];

    const next = waiting.find((row) => row > from) ?? waiting[0];

    const place =
      next === undefined
        ? heading.current
        : section.current?.querySelector<HTMLElement>(`[data-row="${next}"]`);

    place?.focus();
  }, [group, heading, listed, move]);

  if (withdrawn) {
    return null;
  }

  const collisionOf = ({ row }: ReviewRow) => {
    const collision = decisions.contested.get(row);

    return collision?.row.group === group ? collision : undefined;
  };

  return (
    <section
      ref={section}
      onFocusCapture={({ target }) => {
        focused.current = rowOf(target);
      }}
      onBlurCapture={() => {
        focused.current = null;
      }}
      aria-labelledby={`group-${group}`}
      className="flex min-w-0 flex-col gap-4"
    >
      <h4
        ref={heading}
        id={`group-${group}`}
        tabIndex={-1}
        className="w-fit rounded-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        {label}
      </h4>
      {group === "needs_fixing" ? (
        <p className="text-sm">{REVIEW_WORDS.fixInFile}</p>
      ) : null}
      {related && reason !== "related" ? (
        <p className="text-sm">
          {related.label}{" "}
          <a
            className="inline-flex min-h-6 items-center rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            href={`?group=${group}&reason=related`}
            onClick={(event) => {
              event.preventDefault();
              setTyped("");
              open(group, { reason: "related" });
            }}
          >
            {related.action}
          </a>
        </p>
      ) : null}
      {reason === "related" ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          onClick={showEveryReason}
        >
          {REVIEW_WORDS.everyReason}
        </Button>
      ) : null}
      {last?.said === undefined ? null : (
        <p className="text-sm font-medium">{last.said}</p>
      )}
      {group === "needs_decision" ? (
        <ReasonActions
          reasons={reasons.filter(
            ({ code }) => reason === null || code === reason,
          )}
          current={counted && source.isSuccess && !source.isFetching}
          seenRevision={view.revision}
          decisions={decisions}
        />
      ) : null}
      <FilterBar
        search={
          hidden
            ? undefined
            : {
                value: typed,
                onChange: (value) => {
                  setTyped(value.slice(0, LONGEST_SEARCH));
                },
                label: REVIEW_WORDS.search,
                placeholder: REVIEW_WORDS.search,
              }
        }
        filters={
          <>
            {group === "needs_decision" && reason !== "related" ? (
              <Filter
                label={REVIEW_WORDS.reason}
                every={REVIEW_WORDS.everyReason}
                options={reasonNames(reasons, reason)}
                value={reason}
                onChange={(chosen) => {
                  open(group, chosen === undefined ? {} : { reason: chosen });
                }}
              />
            ) : null}
            {group === "needs_fixing" ? (
              <Filter
                label={REVIEW_WORDS.problem}
                every={REVIEW_WORDS.everyProblem}
                options={PROBLEMS}
                value={address.problem}
                onChange={(chosen) => {
                  open(group, chosen === undefined ? {} : { problem: chosen });
                }}
              />
            ) : null}
          </>
        }
      />
      {hidden ? (
        <p className="text-sm text-muted-foreground">
          {REVIEW_WORDS.searchHidden}
        </p>
      ) : null}
      {shown === undefined ? null : (
        <p className="text-sm text-muted-foreground">{shown}</p>
      )}
      <Problem
        error={problem}
        otherwise={changeProblem(problem)}
        nextStep={latestShown(
          problem,
          isRefreshed && pages.error === null && whole.error === null,
        )}
      />
      {edits.feedback}
      {grid ? (
        <>
          <ProblemGrid
            names={correctableColumns(view)}
            edits={edits}
            rows={pages.data?.pages[index]?.rows ?? []}
          />
          <Problem error={pages.error} otherwise="These rows couldn’t load." />
          <div className="flex flex-wrap gap-3">
            {index > 0 ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => setPage(index - 1)}
              >
                {CORRECTION_WORDS.previousRows}
              </Button>
            ) : null}
            {pages.hasNextPage ||
            index + 1 < (pages.data?.pages.length ?? 0) ? (
              <Button
                type="button"
                variant="outline"
                disabled={pages.isFetching}
                onClick={() => {
                  if (index + 1 >= (pages.data?.pages.length ?? 0)) {
                    runDetached(pages.fetchNextPage());
                  }

                  setPage(index + 1);
                }}
              >
                {CORRECTION_WORDS.nextRows}
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <RowList label={label} pages={pages} rows={rows} refetch={refresh}>
          {(row) => (
            <>
              {editable && row.excluded ? (
                <Button
                  type="button"
                  className="self-start"
                  variant="outline"
                  disabled={edits.busy}
                  onClick={() =>
                    edits.send({ action: "restore", row: row.row })
                  }
                >
                  {putRowBack(row.row)}
                </Button>
              ) : null}
              <ReviewRowDetail
                row={row}
                jump={(n, to) => {
                  if (to === group) {
                    setTyped(`#${n}`);
                  }

                  open(to, { row: n });
                }}
                hidden={hidden}
                collision={collisionOf(row)}
                search={search}
                current={!pages.isPlaceholderData}
                decisions={decisions}
              />
            </>
          )}
        </RowList>
      )}
    </section>
  );
}
