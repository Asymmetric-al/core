import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  PROBLEM_WORDS,
  REVIEW_WORDS,
  rowsShown,
} from "@asym/api/admin/imports-migration/import-words";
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
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { readRows, rowsKey, importKey } from "./import-api";
import type { ReviewRow, RowGroup, RowsWanted } from "./import-api";
import { Problem } from "./parts";
import { askAgain } from "./polling";
import { ReasonActions } from "./reason-actions";
import type { ReviewAddress } from "./review-address";
import { ReviewRowDetail } from "./review-row";
import { RowList, useRowPages } from "./row-list";
import type { Decisions } from "./use-decisions";
import { changeProblem } from "./use-import-change";

const LONGEST_SEARCH = 200;
const SEARCH_WAIT_MS = 300;
const EVERY = "every";

const PROBLEMS = Object.entries(PROBLEM_WORDS).map(([code, { happened }]) => ({
  value: code,
  label: happened,
}));

function useSearch() {
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(typed.trim());
    }, SEARCH_WAIT_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [typed]);

  return { typed, search, setTyped };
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

const withContested = (
  rows: readonly ReviewRow[],
  contested: ReadonlyMap<number, ReviewRow>,
  group: RowGroup,
) =>
  [
    ...rows.filter(({ row }) => !contested.has(row)),
    ...[...contested.values()].filter((row) => row.group === group),
  ].sort((first, second) => first.row - second.row);

export function GroupRows({
  view,
  planRevision,
  group,
  label,
  address,
  heading,
  decisions,
  refresh,
}: {
  view: ImportAnswer;
  planRevision: number;
  group: RowGroup;
  label: string;
  address: ReviewAddress;
  heading: RefObject<HTMLHeadingElement | null>;
  decisions: Decisions;
  refresh: () => Promise<void>;
}) {
  const announce = useStatusAnnouncer();
  const section = useRef<HTMLElement>(null);
  const { typed, search, setTyped } = useSearch();
  const { reason, open } = address;
  const { hidden } = view;

  const filter = filterOf(address, search);
  const filtered = Object.keys(filter).length > 0;
  const wanted = { planRevision, group };

  const pages = useRowPages({
    queryKey: [...rowsKey(view.id, hidden), wanted, filter],
    read: async (afterRow, signal) =>
      await readRows(view.id, { ...wanted, ...filter }, afterRow, signal),
  });

  const whole = useQuery({
    queryKey: [...importKey(view.id, hidden), "reasons", wanted],
    queryFn: async ({ signal }) => await readRows(view.id, wanted, 0, signal),
    enabled: group === "needs_decision" && filtered,
    retry: askAgain,
    gcTime: 0,
  });

  const source = filtered ? whole : pages;

  const reasons = (filtered ? whole.data : pages.data?.pages[0])?.reasons ?? [];

  const rows = withContested(
    pages.data?.pages.flatMap((page) => page.rows) ?? [],
    decisions.contested,
    group,
  );

  const settled = pages.data !== undefined && !pages.isPlaceholderData;
  const shown = settled ? rowsShown(rows.length, pages.hasNextPage) : undefined;
  const asked = `${JSON.stringify(filter)}/${pages.data?.pages.length ?? 0}`;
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

  const { move } = decisions;
  const moved = useRef(move.turn);

  useEffect(() => {
    if (moved.current === move.turn) {
      return;
    }

    moved.current = move.turn;

    const waiting =
      group === "needs_decision"
        ? [
            ...(section.current?.querySelectorAll<HTMLElement>("[data-row]") ??
              []),
          ].filter(({ dataset }) => Number(dataset.row) !== move.from)
        : [];

    const next =
      waiting.find(({ dataset }) => Number(dataset.row) > move.from) ??
      waiting[0] ??
      heading.current;

    next?.focus();
  }, [group, heading, move]);

  return (
    <section
      ref={section}
      aria-labelledby={`group-${group}`}
      className="flex flex-col gap-4"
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
      {decisions.said === undefined ? null : (
        <p className="text-sm font-medium">{decisions.said}</p>
      )}
      {group === "needs_decision" ? (
        <ReasonActions
          reasons={reasons.filter(
            ({ code }) => reason === null || code === reason,
          )}
          current={source.isSuccess && !source.isFetching}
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
            {group === "needs_decision" ? (
              <Filter
                label={REVIEW_WORDS.reason}
                every={REVIEW_WORDS.everyReason}
                options={reasons.map(({ code, happened }) => ({
                  value: code,
                  label: happened,
                }))}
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
        error={decisions.error}
        otherwise={changeProblem(decisions.error)}
      />
      <RowList label={label} pages={pages} rows={rows} refetch={refresh}>
        {(row) => (
          <ReviewRowDetail
            row={row}
            hidden={hidden}
            contested={decisions.contested.has(row.row)}
            decisions={decisions}
          />
        )}
      </RowList>
    </section>
  );
}
