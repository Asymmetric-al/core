import { PAGE_SIZES } from "@asym/api/admin/imports-migration/import-list-answer";
import type {
  ListAnswer,
  ListedImport,
} from "@asym/api/admin/imports-migration/import-list-answer";
import { LIST_WORDS } from "@asym/api/admin/imports-migration/import-list-words";
import { DATA_TOOLS_WORDS } from "@asym/api/admin/imports-migration/data-tools-words";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Item, ItemContent, ItemTitle } from "@asym/ui/components/shadcn/item";
import { useId } from "react";
import type { ReactNode } from "react";

import { DiscardDate } from "../components/discard-date";
import { RenamedBy } from "../components/renamed-by";
import { ReversalBadge, StatusBadge } from "../import-page/status-badge";
import { importAddress, SWITCH_ADDRESS } from "../tabs";
import type { Turn } from "./list-address";

const inEnglish = (count: number) => count.toLocaleString("en-US");

function ImportLink({ listed }: { listed: ListedImport }) {
  return (
    <Link
      href={
        listed.kind.code === "switch_run"
          ? SWITCH_ADDRESS
          : importAddress(listed.id)
      }
      className="font-medium underline underline-offset-4 wrap-anywhere"
    >
      {listed.name ?? PAGE_WORDS.hiddenName}
    </Link>
  );
}

function Waiting({ reason }: { reason: ListedImport["waiting"] }) {
  return reason ? (
    <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">{reason}</p>
  ) : null;
}

function Outcomes({ outcomes }: Pick<ListedImport, "outcomes">) {
  if (outcomes.length === 0) {
    return LIST_WORDS.noOutcomes;
  }

  return (
    <ul className="flex flex-col gap-1">
      {outcomes.map(({ code, label, count }) => (
        <li key={code}>{`${label}: ${inEnglish(count)}`}</li>
      ))}
    </ul>
  );
}

interface Detail {
  readonly id: string;
  readonly label: string;
  readonly show: (listed: ListedImport) => ReactNode;
}

const DETAILS: readonly Detail[] = [
  { id: "kind", label: LIST_WORDS.kind, show: ({ kind }) => kind.label },
  {
    id: "status",
    label: LIST_WORDS.status,
    show: ({ status, reversalLabel, waiting }) => (
      <>
        <div className="flex flex-wrap gap-2">
          <StatusBadge status={status} />
          <ReversalBadge label={reversalLabel} />
        </div>
        <Waiting reason={waiting} />
      </>
    ),
  },
  {
    id: "startedBy",
    label: LIST_WORDS.startedBy,
    show: ({ startedBy }) => startedBy,
  },
  { id: "when", label: LIST_WORDS.when, show: ({ when }) => when },
  {
    id: "rows",
    label: LIST_WORDS.rows,
    show: ({ rows, status }) => {
      if (rows !== null) {
        return inEnglish(rows);
      }

      return status.code === "discarded"
        ? LIST_WORDS.neverCounted
        : LIST_WORDS.notCounted;
    },
  },
  {
    id: "outcomes",
    label: LIST_WORDS.outcomes,
    show: ({ outcomes, status }) =>
      status.code === "discarded" ? (
        LIST_WORDS.noDeadline
      ) : (
        <Outcomes outcomes={outcomes} />
      ),
  },
];

function ReversalDeadline({
  reversalDeadline: deadline,
  reversalHint: hint,
  finishedAt,
  status,
}: ListedImport) {
  if (deadline === null) {
    return finishedAt || status.code === "discarded"
      ? LIST_WORDS.noDeadline
      : LIST_WORDS.deadlineNotSet;
  }

  return (
    <>
      {deadline}
      {hint ? <p className="text-muted-foreground">{hint}</p> : null}
    </>
  );
}

const WITH_DEADLINE: readonly Detail[] = [
  ...DETAILS,
  {
    id: "reversalDeadline",
    label: LIST_WORDS.reversalDeadline,
    show: (listed) => <ReversalDeadline {...listed} />,
  },
];

const columnsOf = (details: readonly Detail[]): ColumnDef<ListedImport>[] => [
  {
    id: "name",
    header: LIST_WORDS.name,
    cell: ({ row }) => (
      <div className="flex min-w-40 flex-col gap-1 whitespace-normal">
        <ImportLink listed={row.original} />
        <DiscardDate notice={row.original.discard} />
        <RenamedBy renamed={row.original.renamed} />
      </div>
    ),
  },
  ...details.map(({ id, label, show }): ColumnDef<ListedImport> => ({
    id,
    header: label,
    cell: ({ row }) => (
      <div className="min-w-24 whitespace-normal wrap-break-word">
        {show(row.original)}
      </div>
    ),
  })),
];

const PLAIN = { details: DETAILS, columns: columnsOf(DETAILS) };

const REVERSIBLE = {
  details: WITH_DEADLINE,
  columns: columnsOf(WITH_DEADLINE),
};

function ImportCard({
  listed,
  details,
}: {
  listed: ListedImport;
  details: readonly Detail[];
}) {
  const name = useId();

  return (
    <Item
      variant="outline"
      size="sm"
      aria-labelledby={name}
      render={<article />}
    >
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle id={name} className="max-w-full">
          <ImportLink listed={listed} />
        </ItemTitle>
        <DiscardDate notice={listed.discard} />
        <RenamedBy renamed={listed.renamed} />
        <dl className="grid gap-x-4 gap-y-3 text-sm sm:grid-cols-2">
          {details.map(({ id, label, show }) => (
            <div key={id} className="min-w-0">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="wrap-anywhere">{show(listed)}</dd>
            </div>
          ))}
        </dl>
      </ItemContent>
    </Item>
  );
}

export function ImportsRows({
  list: { imports, total, page, pageSize, reversal },
  onTurn,
}: {
  list: ListAnswer;
  onTurn: (next: Turn) => void;
}) {
  const { details, columns } = reversal ? REVERSIBLE : PLAIN;

  return (
    <DataTableResponsive
      columns={columns}
      data={imports}
      label={DATA_TOOLS_WORDS.imports}
      rowCount={total}
      getRowId={({ id }) => id}
      state={{ pagination: { pageIndex: page - 1, pageSize } }}
      onPaginationChange={(next) => {
        onTurn(
          next.pageSize === pageSize
            ? { page: next.pageIndex + 1 }
            : { page: 1, size: next.pageSize },
        );
      }}
      mobileCardConfig={{
        renderCard: ({ original }) => (
          <ImportCard listed={original} details={details} />
        ),
      }}
      config={{
        manualPagination: true,
        enablePagination: total > PAGE_SIZES[0],
        enableRowSelection: false,
        enableColumnVisibility: false,
        enableSorting: false,
        enableFilters: false,
        enableKeyboardNavigation: false,
        enableViewToggle: false,
      }}
    />
  );
}
