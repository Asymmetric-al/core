import {
  allValues,
  CHANGE_WORDS,
  PAGE_WORDS,
  REVIEW_WORDS,
  rowName,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import type { ReviewRow } from "./import-api";

const VALUES_AT_FIRST = 8;

type Change = NonNullable<ReviewRow["changes"]>[number];

export function Value({ children }: { children: string | null }) {
  return children === null || children === "" ? (
    <span className="text-muted-foreground italic">{REVIEW_WORDS.empty}</span>
  ) : (
    <bdi className="whitespace-pre-wrap wrap-anywhere">{children}</bdi>
  );
}

function InYourFile({ clears, inYourFile }: Change) {
  return clears ? (
    <span className="text-muted-foreground italic">{CHANGE_WORDS.notUsed}</span>
  ) : (
    <Value>{inYourFile}</Value>
  );
}

function Result({ now, result, note }: Change) {
  return (
    <>
      {result === null && now !== null ? (
        <span className="text-muted-foreground italic">
          {REVIEW_WORDS.removed}
        </span>
      ) : (
        <Value>{result}</Value>
      )}
      {note === null ? null : (
        <span className="text-muted-foreground"> {note}</span>
      )}
    </>
  );
}

export function Cells({ row, cells }: Pick<ReviewRow, "cells" | "row">) {
  const id = useId();
  const [all, setAll] = useState(false);

  if (cells === null) {
    return <p className="text-muted-foreground">{PAGE_WORDS.hiddenValues}</p>;
  }

  const shown = all ? cells : cells.slice(0, VALUES_AT_FIRST);
  const words = all ? REVIEW_WORDS.fewerValues : allValues(cells.length);

  return (
    <div className="flex flex-col gap-2">
      <dl id={id} className="grid gap-x-6 gap-y-2 @lg:grid-cols-2">
        {shown.map(({ column, label, value }) => (
          <div key={column} className="min-w-0">
            <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
            <dd>
              <Value>{value}</Value>
            </dd>
          </div>
        ))}
      </dl>
      {cells.length <= VALUES_AT_FIRST ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          aria-label={`${words}: ${rowName(row)}`}
          aria-expanded={all}
          aria-controls={id}
          onClick={() => {
            setAll(!all);
          }}
        >
          {words}
        </Button>
      )}
    </div>
  );
}

const Wrapped = ({ children }: { children: ReactNode }) => (
  <span className="block whitespace-normal wrap-anywhere">{children}</span>
);

const QUARTER = { headerClassName: "w-1/4", cellClassName: "w-1/4" };

const COLUMNS: ColumnDef<Change>[] = [
  {
    id: "field",
    header: REVIEW_WORDS.field,
    meta: QUARTER,
    cell: ({ row: { original } }) => (
      <Wrapped>
        <span className="font-medium">{original.label}</span>
      </Wrapped>
    ),
  },
  {
    id: "now",
    header: CHANGE_WORDS.now,
    meta: QUARTER,
    cell: ({ row: { original } }) => (
      <Wrapped>
        <Value>{original.now}</Value>
      </Wrapped>
    ),
  },
  {
    id: "in-your-file",
    header: CHANGE_WORDS.inYourFile,
    meta: QUARTER,
    cell: ({ row: { original } }) => (
      <Wrapped>
        <InYourFile {...original} />
      </Wrapped>
    ),
  },
  {
    id: "result",
    header: CHANGE_WORDS.result,
    meta: QUARTER,
    cell: ({ row: { original } }) => (
      <Wrapped>
        <Result {...original} />
      </Wrapped>
    ),
  },
];

export const PLAIN_TABLE = {
  enableRowSelection: false,
  enableColumnVisibility: false,
  enablePagination: false,
  manualPagination: true,
  enableFilters: false,
  enableSorting: false,
  enableKeyboardNavigation: false,
  enableViewToggle: false,
  mobileBreakpoint: 1024,
};

const NARROW = {
  renderCard: ({ original }: { original: Change }) => (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-medium wrap-anywhere">{original.label}</span>
      <span>
        {CHANGE_WORDS.now}: <Value>{original.now}</Value>
      </span>
      <span>
        {CHANGE_WORDS.inYourFile}: <InYourFile {...original} />
      </span>
      <span>
        {CHANGE_WORDS.result}: <Result {...original} />
      </span>
    </div>
  ),
};

export const PLAIN_CARDS = {
  ...PLAIN_TABLE,
  defaultViewMode: "card",
} as const;

export function Changes({
  label,
  changes,
  inCell = false,
}: {
  label: string;
  changes: Change[];
  inCell?: boolean;
}) {
  if (changes.length === 0) {
    return <p>{REVIEW_WORDS.noChange}</p>;
  }

  return (
    <DataTableResponsive
      label={label}
      columns={COLUMNS}
      data={changes}
      config={inCell ? PLAIN_CARDS : PLAIN_TABLE}
      mobileCardConfig={NARROW}
    />
  );
}
