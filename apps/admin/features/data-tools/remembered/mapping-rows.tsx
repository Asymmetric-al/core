import {
  DATA_TOOLS_WORDS,
  MAPPING_WORDS,
} from "@asym/api/admin/imports-migration/data-tools-words";
import { PAGE_SIZES } from "@asym/api/admin/imports-migration/import-list-answer";
import type {
  ChangedMapping,
  MappingRow,
  MappingsAnswer,
} from "@asym/api/admin/imports-migration/mapping-answers";
import { Button } from "@asym/ui/components/shadcn/button";
import { DataTableResponsive } from "@asym/ui/components/shadcn/data-table";
import type { ColumnDef } from "@asym/ui/components/shadcn/data-table";
import { Item, ItemContent, ItemTitle } from "@asym/ui/components/shadcn/item";
import { useId, useMemo } from "react";

export type Edit = {
  readonly activity: ChangedMapping["activity"];
  readonly name: string;
  readonly target: NonNullable<MappingRow["edit"]>;
  readonly trigger: HTMLButtonElement;
};

type Open = (edit: Edit) => void;

function Actions({
  entry: { name, edit },
  open,
}: {
  entry: MappingRow;
  open: Open;
}) {
  if (!edit || name === null) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        variant="outline"
        aria-label={`Rename ${name}`}
        onClick={(event) =>
          open({
            activity: "renamed",
            name,
            target: edit,
            trigger: event.currentTarget,
          })
        }
      >
        {MAPPING_WORDS.rename}
      </Button>
      <Button
        type="button"
        variant="outline"
        aria-label={`Delete ${name}`}
        onClick={(event) =>
          open({
            activity: "deleted",
            name,
            target: edit,
            trigger: event.currentTarget,
          })
        }
      >
        {MAPPING_WORDS.remove}
      </Button>
    </div>
  );
}

const details = [
  { key: "source", label: MAPPING_WORDS.source },
  { key: "name", label: MAPPING_WORDS.mapping },
  { key: "by", label: MAPPING_WORDS.by },
  { key: "when", label: MAPPING_WORDS.when },
] as const;

const columns: ColumnDef<MappingRow>[] = details.map(({ key, label }) => ({
  id: key,
  header: label,
  cell: ({ row }) => (
    <div className="min-w-24 whitespace-normal wrap-anywhere">
      {row.original[key] ?? MAPPING_WORDS.hidden}
    </div>
  ),
}));

function MappingCard({ entry, open }: { entry: MappingRow; open: Open }) {
  const id = useId();

  return (
    <Item variant="outline" size="sm" aria-labelledby={id} render={<article />}>
      <ItemContent className="min-w-0 gap-3">
        <ItemTitle id={id} className="max-w-full">
          <span className="min-w-0 whitespace-normal wrap-anywhere">
            {entry.name ?? MAPPING_WORDS.hiddenMapping}
          </span>
        </ItemTitle>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          {details.map(({ key, label }) =>
            key === "name" ? null : (
              <div key={key} className="min-w-0">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="wrap-anywhere">
                  {entry[key] ?? MAPPING_WORDS.hidden}
                </dd>
              </div>
            ),
          )}
        </dl>
        <Actions entry={entry} open={open} />
      </ItemContent>
    </Item>
  );
}

const actionsFor = (open: Open): ColumnDef<MappingRow> => ({
  id: "actions",
  header: MAPPING_WORDS.actions,
  cell: ({ row }) => <Actions entry={row.original} open={open} />,
});

export function MappingRows({
  answer: { page, pageSize, total, mappings },
  turn,
  open,
}: {
  answer: MappingsAnswer;
  turn: (page: number, size: number) => void;
  open: Open;
}) {
  const editable = useMemo(() => [...columns, actionsFor(open)], [open]);

  return (
    <DataTableResponsive
      columns={mappings.some((entry) => entry.edit) ? editable : columns}
      data={mappings}
      getRowId={(entry, index) => entry.edit?.mappingId ?? String(index)}
      label={DATA_TOOLS_WORDS.rememberedMappings}
      rowCount={total}
      state={{ pagination: { pageIndex: page - 1, pageSize } }}
      onPaginationChange={(next) =>
        turn(next.pageSize === pageSize ? next.pageIndex + 1 : 1, next.pageSize)
      }
      mobileCardConfig={{
        renderCard: ({ original }) => (
          <MappingCard entry={original} open={open} />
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
