import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import type {
  ReversalAnswer,
  ReversalItem,
} from "@asym/api/admin/imports-migration/reversal-answers";
import {
  itemsShown,
  REVERSAL_WORDS,
} from "@asym/api/admin/imports-migration/reversal-words";
import { TenantLink } from "@asym/auth/tenant-navigation";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Item, ItemContent } from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { ChoiceFilter } from "../imports-list/list-filters";
import { sightOf, useSight } from "./hidden-values";
import { isOutOfDate, readReversalItems, resultRowsKey } from "./import-api";
import { Notice, Problem, TryAgain } from "./parts";
import { askAgain, canAskAgain, isWithdrawn } from "./polling";
import { PLAIN_TABLE } from "./row-values";

import { runDetached } from "@/lib/detached";

type Groups = NonNullable<ReversalAnswer["counts"]>["groups"];

interface Filters {
  readonly bucket: string | null;
  readonly family: string | null;
  readonly reason: string | null;
}

const EVERYTHING: Filters = { bucket: null, family: null, reason: null };
const NO_ITEMS: ReversalItem[] = [];

const LINK =
  "rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50";

const Reading = createContext<{
  readonly busy: boolean;
  readonly again: () => void;
}>({ busy: false, again: () => undefined });

function RecordName({ item, index }: { item: ReversalItem; index: number }) {
  return (
    <span
      tabIndex={-1}
      data-item={index}
      className="rounded-sm font-medium wrap-anywhere outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <bdi>{item.record ?? item.change}</bdi>
    </span>
  );
}

const changeOf = ({ record, change }: ReversalItem) =>
  record === null ? REVERSAL_WORDS.wholeRecord : change;

function Happens({ group, happens }: ReversalItem) {
  return happens === group ? null : (
    <p className="text-muted-foreground">{happens}</p>
  );
}

function Why({ reason, link, tryAgain }: ReversalItem) {
  const { busy, again } = use(Reading);

  return (
    <div className="flex min-w-0 flex-col items-start gap-2 whitespace-normal">
      <p className="wrap-anywhere">{reason}</p>
      {link === null ? null : (
        <TenantLink href={link.path} className={LINK}>
          {link.label}
        </TenantLink>
      )}
      {tryAgain ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          focusableWhenDisabled
          onClick={again}
        >
          {REVERSAL_WORDS.tryAgain}
        </Button>
      ) : null}
    </div>
  );
}

const COLUMNS: ColumnDef<ReversalItem>[] = [
  {
    id: "record",
    header: REVERSAL_WORDS.record,
    meta: { cellClassName: "align-top whitespace-normal" },
    cell: ({ row: { original, index } }) => (
      <RecordName item={original} index={index} />
    ),
  },
  {
    id: "change",
    header: REVERSAL_WORDS.change,
    meta: { cellClassName: "align-top whitespace-normal" },
    cell: ({ row: { original } }) => changeOf(original),
  },
  {
    id: "group",
    header: REVERSAL_WORDS.group,
    meta: { cellClassName: "align-top whitespace-normal" },
    cell: ({ row: { original } }) => (
      <div className="flex flex-col gap-1">
        <p>{original.group}</p>
        <Happens {...original} />
      </div>
    ),
  },
  {
    id: "reason",
    header: REVERSAL_WORDS.reason,
    meta: { cellClassName: "align-top" },
    cell: ({ row: { original } }) => <Why {...original} />,
  },
];

function ItemCard({ item, index }: { item: ReversalItem; index: number }) {
  const id = useId();

  return (
    <Item variant="outline" size="sm" aria-labelledby={id} render={<article />}>
      <ItemContent className="min-w-0 gap-3">
        <h5 id={id}>
          <RecordName item={item} index={index} />
        </h5>
        <dl className="grid gap-3 text-sm">
          <div className="min-w-0">
            <dt className="text-muted-foreground">{REVERSAL_WORDS.change}</dt>
            <dd className="wrap-anywhere">{changeOf(item)}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{REVERSAL_WORDS.group}</dt>
            <dd>
              {item.group}
              <Happens {...item} />
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-muted-foreground">{REVERSAL_WORDS.reason}</dt>
            <dd>
              <Why {...item} />
            </dd>
          </div>
        </dl>
      </ItemContent>
    </Item>
  );
}

const CARDS = {
  renderCard: ({
    original,
    index,
  }: {
    original: ReversalItem;
    index: number;
  }) => <ItemCard item={original} index={index} />,
};

const oneOf = (
  options: readonly { readonly value: string }[],
  wanted: string | null,
) => (options.some(({ value }) => value === wanted) ? wanted : null);

function choicesIn(groups: Groups, picked: Filters) {
  const buckets = groups
    .filter(({ count }) => count > 0)
    .map(({ bucket, label }) => ({ value: bucket, label }));

  const bucket = oneOf(buckets, picked.bucket);

  const made = groups
    .filter((group) => bucket === null || group.bucket === bucket)
    .flatMap(({ families }) => families.filter(({ count }) => count !== 0));

  const families = [
    ...new Map(made.map(({ family, label }) => [family, label])),
  ].map(([value, label]) => ({ value, label }));

  const family = oneOf(families, picked.family);

  const reasons = [
    ...new Map(
      made
        .filter((each) => family === null || each.family === family)
        .flatMap((each) =>
          each.reasons.map(({ reason, label }) => [reason, label] as const),
        ),
    ),
  ].map(([value, label]) => ({ value, label }));

  return {
    buckets,
    families,
    reasons,
    filters: { bucket, family, reason: oneOf(reasons, picked.reason) },
  };
}

interface ItemsProps {
  readonly importId: string;
  readonly hidden: boolean;
  readonly reversalId: string;
  readonly version: number;
  readonly stage: string;
  readonly reread: () => Promise<object>;
  readonly refresh: () => Promise<void>;
}

function ItemList({
  importId,
  hidden,
  reversalId,
  version,
  stage,
  filters,
  reread,
  refresh,
}: ItemsProps & { filters: Filters }) {
  const announce = useStatusAnnouncer();
  const list = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const firstNew = useRef<number>(null);

  const pages = useInfiniteQuery({
    queryKey: [
      ...resultRowsKey(importId, hidden),
      "reversal",
      reversalId,
      version,
      stage,
      filters,
    ],
    queryFn: async ({ pageParam, signal }) =>
      await readReversalItems(
        importId,
        { reversalId, version, ...filters },
        pageParam,
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: ({ nextAfterRow }) => nextAfterRow,
    retry: askAgain,
    gcTime: 0,
    refetchOnWindowFocus: ({ state }) =>
      canAskAgain(state.error) ? "always" : false,
  });

  const { error, isFetching, hasNextPage, refetch, fetchNextPage } = pages;
  const known = pages.data?.pages ?? [];
  const sight = sightOf(known);
  const valuesHidden = sight !== "open";
  const isGone = isWithdrawn(error) || isOutOfDate(error);

  const rows =
    valuesHidden || isGone ? NO_ITEMS : known.flatMap((page) => page.rows);

  useSight({ importId, sight, hidden, refresh });

  const lookAgain = useEffectEvent(() => {
    runDetached(reread());
  });

  useEffect(() => {
    if (isWithdrawn(error) || isOutOfDate(error)) {
      lookAgain();
    }
  }, [error]);

  const isRead = known.length > 0 && !valuesHidden && !isGone;
  const told = isRead ? itemsShown(rows.length, hasNextPage) : undefined;

  useEffect(() => {
    const controller = new AbortController();

    if (told !== undefined) {
      announce("");
      announce(told, controller.signal);
    }

    return () => controller.abort();
  }, [announce, told]);

  useEffect(() => {
    const first = firstNew.current;

    if (first !== null && rows.length > first) {
      firstNew.current = null;
      const { activeElement, body } = document;

      if (activeElement === body || activeElement === more.current) {
        list.current
          ?.querySelector<HTMLElement>(`[data-item="${first}"]`)
          ?.focus();
      }
    }
  });

  const reading = useMemo(
    () => ({
      busy: isFetching,
      again: () => {
        runDetached(refetch());
      },
    }),
    [isFetching, refetch],
  );

  if (valuesHidden) {
    return <p className="text-sm">{REVERSAL_WORDS.itemsHidden}</p>;
  }

  if (known.length === 0 && error === null) {
    return (
      <div role="status" aria-label={PAGE_WORDS.loading}>
        <Skeleton className="h-24 w-full" />
      </div>
    );
  }

  return (
    <div ref={list} className="flex flex-col gap-3">
      {isRead && rows.length === 0 ? (
        <p className="text-sm">{REVERSAL_WORDS.noItems}</p>
      ) : null}
      {rows.length === 0 ? null : (
        <Reading value={reading}>
          <DataTableResponsive
            label={REVERSAL_WORDS.items}
            columns={COLUMNS}
            data={rows}
            getRowId={(_item, index) => `${index}`}
            config={PLAIN_TABLE}
            mobileCardConfig={CARDS}
          />
        </Reading>
      )}
      <Problem error={error} otherwise={PAGE_WORDS.notLoaded}>
        <TryAgain query={{ refetch }} />
      </Problem>
      {hasNextPage && rows.length > 0 ? (
        <Button
          ref={more}
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={isFetching}
          focusableWhenDisabled
          onClick={() => {
            firstNew.current = rows.length;
            runDetached(fetchNextPage());
          }}
        >
          {REVERSAL_WORDS.showMore}
        </Button>
      ) : null}
    </div>
  );
}

export function ReversalItems({
  groups,
  withheld,
  ...props
}: ItemsProps & { groups: Groups; withheld: boolean }) {
  const id = useId();
  const announce = useStatusAnnouncer();
  const current = `${props.reversalId}/${props.version}/${props.stage}`;
  const [openedAt, setOpenedAt] = useState<string>();
  const [picked, setPicked] = useState(EVERYTHING);
  const isOpen = openedAt !== undefined;
  const isRestarted = isOpen && openedAt !== current;
  const { buckets, families, reasons, filters } = choicesIn(groups, picked);
  const { bucket, family, reason } = filters;

  useEffect(() => {
    if (isRestarted) {
      announce(REVERSAL_WORDS.itemsChanged);
    }
  }, [announce, isRestarted]);

  const pick = (changed: Partial<Filters>) => {
    setPicked({ ...filters, ...changed });
    setOpenedAt(current);
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h4 id={id} className="font-medium">
          {REVERSAL_WORDS.items}
        </h4>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={isOpen}
          aria-describedby={id}
          onClick={() => {
            setOpenedAt(isOpen ? undefined : current);
          }}
        >
          {isOpen ? REVERSAL_WORDS.hideItems : REVERSAL_WORDS.showItems}
        </Button>
      </div>
      {isOpen ? (
        <>
          <div className="flex max-w-2xl flex-col gap-1 text-sm text-muted-foreground">
            <p>{REVERSAL_WORDS.itemsNote}</p>
            {props.stage === "at_work" ? (
              <p>{REVERSAL_WORDS.itemsMove}</p>
            ) : null}
          </div>
          <div
            role="group"
            aria-label={REVERSAL_WORDS.itemFilters}
            className="grid gap-4 sm:grid-cols-3"
          >
            <ChoiceFilter
              label={REVERSAL_WORDS.group}
              every={REVERSAL_WORDS.everyGroup}
              options={buckets}
              value={bucket}
              onChange={(value) => {
                pick({ bucket: value });
              }}
            />
            <ChoiceFilter
              label={REVERSAL_WORDS.family}
              every={REVERSAL_WORDS.everyFamily}
              options={families}
              value={family}
              onChange={(value) => {
                pick({ family: value });
              }}
            />
            <ChoiceFilter
              label={REVERSAL_WORDS.reason}
              every={REVERSAL_WORDS.everyReason}
              options={reasons}
              value={reason}
              onChange={(value) => {
                pick({ reason: value });
              }}
            />
          </div>
          {isRestarted ? (
            <Notice title={REVERSAL_WORDS.itemsChanged} nextStep={undefined} />
          ) : null}
          {withheld ? (
            <p className="text-sm">{REVERSAL_WORDS.itemsHidden}</p>
          ) : (
            <ItemList
              key={`${current}/${bucket}/${family}/${reason}`}
              {...props}
              filters={filters}
            />
          )}
        </>
      ) : null}
    </div>
  );
}
