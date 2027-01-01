"use client";

import { RECONCILIATION_PAGE } from "@asym/api/admin/accounting/reconciliation-answer";
import type { ReconciliationList } from "@asym/api/admin/accounting/reconciliation-answer";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { LoadingChoice, ReadingStatus } from "../use-entries";
import { Pages } from "./pages";
import { useSideList } from "./use-reconciliation";

import type { ListFilters } from "./reconciliation-api";

type PageOf<Name extends ReconciliationList["list"]> = Extract<
  ReconciliationList,
  { list: Name }
>;

type Item<Name extends ReconciliationList["list"]> =
  PageOf<Name>["items"][number];

export function SideList<Name extends ReconciliationList["list"]>({
  reconciliationId,
  list,
  itemsOf,
  title,
  description,
  empty,
  filters,
  keyOf,
  children,
}: {
  reconciliationId: string;
  list: Name;
  itemsOf: (page: ReconciliationList) => readonly Item<Name>[];
  title: string;
  description?: string;
  empty: string;
  filters: ListFilters;
  keyOf: (item: Item<Name>) => string;
  children: (item: Item<Name>) => ReactNode;
}) {
  const headingId = useId();
  const filterKey = JSON.stringify(filters);
  const [asked, setAsked] = useState({ filterKey, offset: 0 });
  const offset = asked.filterKey === filterKey ? asked.offset : 0;
  const goTo = (next: number) => setAsked({ filterKey, offset: next });

  const { page, pageOffset, failed, changing, retry } = useSideList(
    reconciliationId,
    list,
    filters,
    offset,
  );

  const items = page ? itemsOf(page) : [];

  if (page && !changing && items.length === 0 && offset > 0) {
    goTo(Math.max(0, offset - RECONCILIATION_PAGE));
  }

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-3"
    >
      <div className="flex flex-col gap-1">
        <h4 id={headingId} className="text-sm font-medium">
          {title}
        </h4>
        {description ? (
          <p className="text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <ReadingStatus
        titles={{
          loading: `Loading: ${title}`,
          failed: "This list couldn’t load",
          old: "This list may be old",
        }}
        shown={page !== null}
        failed={failed}
        retry={retry}
      />
      {changing ? <LoadingChoice title={`Loading: ${title}`} /> : null}
      {page && !changing && items.length === 0 ? (
        <p className="text-sm text-muted-foreground">{empty}</p>
      ) : null}
      {items.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          aria-busy={changing}
          className="flex flex-col divide-y divide-border"
        >
          {items.map((item) => (
            <li
              key={keyOf(item)}
              className="flex flex-col gap-1.5 py-3 text-sm"
            >
              {children(item)}
            </li>
          ))}
        </ul>
      ) : null}
      {page ? (
        <Pages
          what={title}
          offset={pageOffset}
          shown={items.length}
          total={page.total}
          changing={changing}
          onOffset={goTo}
        />
      ) : null}
    </section>
  );
}
