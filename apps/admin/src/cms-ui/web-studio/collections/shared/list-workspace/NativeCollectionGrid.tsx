"use client";

import {
  DataGridPanel,
  DataGridResetFilters,
  DataGridRowPrimary,
  DataGridSearch,
  DataGridSelectionBar,
  DataGridToolbarSpacer,
  createDataGridSelectionColumn,
  dataGridFeatures,
  usePanelWidth,
  useTable,
} from "@asym/ui/components/data-grid-panel";
import { DataGridColumnHeader } from "@asym/ui/components/reui/data-grid/data-grid-column-header";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { Card, CardContent } from "@asym/ui/components/shadcn/card";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  FilterBuilder,
  createEmptyFilterState,
} from "@asym/ui/components/shadcn/data-table";
import type { AdvancedFilterState } from "@asym/ui/components/shadcn/data-table";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  Item,
  ItemContent,
  ItemMedia,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import {
  useListQuery,
  useRouteTransition,
  useSelection,
  useTableColumns,
} from "@payloadcms/ui";
import { FileSearch, ListFilter, Plus, SearchX, Trash2 } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { runDetached } from "../../../../../../lib/detached";
import {
  isBoolean,
  isCallable,
  isJsonBodyArray,
  isJsonBodyRecord,
  isNumber,
  isPlainObject,
  isString,
} from "../../../../../../lib/value-guards";
import { pageAddressFromParts } from "../../../../../cms/page-address";
import { CollectionImage } from "../collection-image";
import { documentReferenceId } from "../document-workspace/use-document-release-head";
import { DocumentThumbnailSource } from "./document-thumbnail-source";
import { GridBulkActions } from "./grid-bulk-actions";
import type { GridBulkOptions } from "./grid-bulk-actions";
import { GridGroupByMenu } from "./grid-group-by-menu";
import { GridSortMenu } from "./grid-sort-menu";
import { GridViewMenu } from "./grid-view-menu";
import { chooseColumnFit, dropOptionalColumns } from "./list-column-fit";
import { pageListQueryCorrection } from "./page-list-query";
import { PageAddressContext, PageParentTitlesContext } from "./page-addresses";
import {
  PagePublicationBadge,
  PagePublicationContext,
} from "./page-publication";
import {
  activeAccessors,
  columnFieldType,
  gridColumnSizeWithHeading,
  columnLabel,
  countWhereConditions,
  defaultSortLabel,
  isDataColumn,
  isEmptyCell,
  isReferenceId,
  isSortableField,
  LIST_DATE_OPTIONS,
  PRIMARY_COLUMN_SIZE,
  listDateValue,
  PAYLOAD_FALLBACK_SORT,
  parsePayloadSort,
  plainCellValue,
  STATUS_COLUMN_SIZE,
  toPayloadSort,
  visibilityFromColumns,
} from "./payload-list-grid";
import {
  canEditWhere,
  filterStateToWhere,
  payloadFilterFields,
  payloadGroupByFields,
  whereToFilterState,
} from "./payload-where-filters";
import type { RelationshipFilterOptions } from "./payload-where-filters";
import { ReferenceId } from "./reference-id";
import {
  isNamedReferenceColumn,
  isReferenceColumn,
  referenceColumnTitle,
  useReferenceLabels,
} from "./reference-labels";
import {
  GroupLayoutReporter,
  ReferenceNamesNotice,
} from "./reference-names-notice";
import {
  filterableRelationships,
  relationshipLabel,
  useRelationshipFilterOptions,
} from "./relationship-filter-options";
import { Link, useRouter } from "../../../routing";
import { ViewerDate } from "../../../shell/viewer-date";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../../../../lib/value-guards";
import type {
  ColumnVisibility,
  PayloadListColumn,
  PayloadListField,
} from "./payload-list-grid";
import type {
  DataGridColumnDef,
  DataGridRow,
  PaginationState,
  RowSelectionState,
  SortingState,
} from "@asym/ui/components/data-grid-panel";
import type {
  ClientField,
  Column,
  ListViewGroup,
  PaginatedDocs,
} from "payload";
import type { ComponentType, ReactNode } from "react";

export type NativeCollectionGridRow = {
  id: string;
  rawId: string | number;
  index: number;
  doc: JsonBodyObject;
};

type GridRow = NativeCollectionGridRow;

export type NativeCollectionEmptyProps = {
  hasFilters: boolean;
  search: string;
  onClear: () => void;
  children: ReactNode;
};

export type NativeCollectionListSlots = {
  leadingPane?: ReactNode;
  aboveGrid?: ReactNode;
  extraToolbar?: ReactNode;
  extraColumns?: DataGridColumnDef<NativeCollectionGridRow>[];
  cardLine?: (doc: JsonBodyObject) => ReactNode;
  rowActions?: (doc: JsonBodyObject) => ReactNode;
  extraBulkActions?: ReactNode;
  EmptyState?: ComponentType<NativeCollectionEmptyProps>;
};

function RowActionsHeader() {
  return <span className="sr-only">Actions</span>;
}

export type NativeCollectionGridProps = {
  /** Plural label, also the grid's accessible name. */
  title: string;
  /** One document ("Page"), for the selection count. */
  singularTitle?: string;
  useAsTitle: string;
  hasDrafts: boolean;
  listPath: string;
  createHref?: string | null;
  createLabel?: string;
  /** Client fields; the filterable ones feed the shared filter builder. */
  fields: ClientField[];
  /**
   * Payload's server-rendered grouped tables, shown while the list query has
   * a `groupBy` (the ReUI grid shows one flat page of documents).
   */
  groupedTable?: ReactNode;
  /**
   * Payload's grouped documents (one page per group), shown on Core's grid
   * group by group; Payload's own tables are the fallback without it.
   */
  groupedData?: ListViewGroup[];
  /** Payload's trash view: rows open their trash page; no create action. */
  trash?: boolean;
  /** Whether the collection keeps deleted documents in trash. */
  trashEnabled?: boolean;
  /**
   * Payload's bulk actions for this list (row selection on). The list view
   * provides Payload's `SelectionProvider` when this is set.
   */
  bulk?: GridBulkOptions | null;
  listSlots?: NativeCollectionListSlots;
};

const PAGE_SIZES = [10, 25, 50, 100];
const PANEL_BORDERS = 2;

function isUpdaterFunction<T>(
  updater: T | ((previous: T) => T),
): updater is (previous: T) => T {
  return isCallable(updater);
}

function resolveUpdater<T>(updater: T | ((previous: T) => T), previous: T): T {
  return isUpdaterFunction(updater) ? updater(previous) : updater;
}

function rawIdFromDoc(doc: JsonBodyObject): string | number {
  return isString(doc.id) || isNumber(doc.id) ? doc.id : "undefined";
}

function documentTitle(doc: JsonBodyObject, useAsTitle: string) {
  const value = doc[useAsTitle];

  if (isString(value) && value.trim().length > 0) {
    return value;
  }

  if (isNumber(value)) {
    return String(value);
  }

  return `Untitled (${String(rawIdFromDoc(doc))})`;
}

function DocumentThumbnail({ doc }: { doc: JsonBodyObject }) {
  const src = useContext(DocumentThumbnailSource)(doc);

  return src ? <CollectionImage key={src} src={src} size={32} /> : null;
}

/**
 * One Payload column's cell. The grid lays columns out by content, so every
 * secondary cell stays on one line with a width cap: dates in a compact
 * format, raw reference IDs by both ends with a copy button for the full
 * value, and other values (Payload's field-aware rendering) truncated.
 */
/** A select field's option label for a stored value ("standard" → "Standard page"). */
function selectOptionLabel(
  field: PayloadListField,
  value: JsonBodyValue,
): string | null {
  if (
    !isPlainObject(field) ||
    !("options" in field) ||
    !isJsonBodyArray(field.options) ||
    !isString(value)
  ) {
    return null;
  }

  for (const option of field.options) {
    if (isString(option) && option === value) {
      return option;
    }

    if (isJsonBodyRecord(option) && option.value === value) {
      return isString(option.label) ? option.label : value;
    }
  }

  return null;
}

function PayloadCell({
  column,
  row,
  relationshipOptions,
  wraps = false,
}: {
  column: PayloadListColumn;
  row: GridRow;
  wraps?: boolean;
  /**
   * Loaded labels by column: related documents Payload did not render, and
   * the missionary or fund behind a reference ID.
   */
  relationshipOptions?: RelationshipFilterOptions;
}) {
  const pageAddresses = useContext(PageAddressContext);
  const pageParentTitles = useContext(PageParentTitlesContext);
  const publication = useContext(PagePublicationContext);
  const value = row.doc[column.accessor];
  const type = columnFieldType(column.field);

  if (column.accessor === "slug" && (pageAddresses || publication)) {
    const rowId = row.id.toLowerCase();
    const slug = isString(value) ? value.trim() : "";

    const parentId =
      documentReferenceId.parse(row.doc.parentPage)?.toLowerCase() ?? null;

    const livePath = publication?.paths?.[rowId] ?? null;

    const parentLivePath = parentId
      ? (publication?.paths?.[parentId] ?? null)
      : null;

    const parentTitle = parentId
      ? (pageParentTitles?.get(parentId) ?? null)
      : null;

    const parentLabel = parentTitle ? `“${parentTitle}”` : "parent page";

    if (livePath) {
      let planned: string | null = null;
      let parentNeedsPublishing = false;

      if (!parentId) {
        planned = pageAddressFromParts(slug, null);
      } else if (parentLivePath) {
        planned = pageAddressFromParts(slug, parentLivePath);
      } else if (publication?.status === "ready") {
        const state = publication.states[rowId];

        const hasNewerDraft =
          state === "older_version_public" ||
          state === "older_version_shared_by_link";

        if (
          hasNewerDraft ||
          livePath.slice(livePath.lastIndexOf("/") + 1) !== slug
        ) {
          parentNeedsPublishing = true;
        }
      }

      return (
        <span className="flex max-w-60 flex-col gap-0.5 wrap-anywhere whitespace-normal">
          <span title={livePath}>{livePath}</span>
          {planned && planned !== livePath ? (
            <span className="text-xs text-muted-foreground">
              After publishing: {planned}
            </span>
          ) : null}
          {parentNeedsPublishing ? (
            <span className="text-xs text-muted-foreground">
              Publish {parentLabel} first
            </span>
          ) : null}
        </span>
      );
    }

    if (publication && parentId) {
      if (
        publication.status === "loading" &&
        !(parentId in publication.states)
      ) {
        return (
          <span className="text-xs text-muted-foreground">
            Checking address…
          </span>
        );
      }

      if (publication.status === "unavailable") {
        return (
          <span className="text-xs text-muted-foreground">
            Address unavailable
          </span>
        );
      }

      if (parentLivePath) {
        const resolved = pageAddressFromParts(slug, parentLivePath);

        if (resolved) {
          return (
            <span
              title={resolved}
              className="block max-w-60 wrap-anywhere whitespace-normal"
            >
              {resolved}
            </span>
          );
        }
      }

      if (publication.status === "ready") {
        return (
          <span className="block max-w-60 text-xs text-muted-foreground wrap-anywhere whitespace-normal">
            Publish {parentLabel} first
          </span>
        );
      }
    }

    if (pageAddresses) {
      const resolved = pageAddresses.get(rowId) ?? pageAddresses.get(row.id);

      if (resolved) {
        return (
          <span
            title={resolved}
            className="block max-w-60 wrap-anywhere whitespace-normal"
          >
            {resolved}
          </span>
        );
      }
    }
  }

  if (type === "date") {
    const iso = listDateValue(value);

    if (iso) {
      return (
        <ViewerDate
          value={iso}
          options={LIST_DATE_OPTIONS}
          className={
            wraps
              ? "text-balance tabular-nums"
              : "whitespace-nowrap tabular-nums"
          }
        />
      );
    }
  }

  if (type === "text" && isReferenceId(value)) {
    return (
      <ReferenceId
        value={value}
        label={columnLabel(column.field, column.accessor)}
        name={relationshipLabel(value, relationshipOptions?.[column.accessor])}
      />
    );
  }

  if (isEmptyCell(row.doc, column.accessor, type)) {
    return <span className="text-muted-foreground">—</span>;
  }

  // A related document or select option is named from what the grid has
  // already loaded: Payload's relationship cell fetches on its own and shows
  // "Loading..." until it does.
  let named: string | null = null;

  if (type === "relationship") {
    named = relationshipLabel(value, relationshipOptions?.[column.accessor]);
  } else if (type === "select") {
    named = selectOptionLabel(column.field, value);
  } else if (type === "checkbox" && isBoolean(value)) {
    // Payload's checkbox cell prints a raw `true` in code type.
    named = plainCellValue(value);
  }

  // Payload renders cells for the flat page only; grouped rows (index -1)
  // never borrow another row's cell.
  const rendered =
    named === null && row.index >= 0 ? column.renderedCells?.[row.index] : null;

  const cellClass =
    wraps || column.accessor === "slug"
      ? "block max-w-60 wrap-anywhere whitespace-normal"
      : "block max-w-60 truncate";

  if (rendered !== undefined && rendered !== null) {
    return <span className={cellClass}>{rendered}</span>;
  }

  if (column.accessor === "family" && named) {
    return <Badge variant="secondary">{named}</Badge>;
  }

  const plain = named ?? plainCellValue(value);

  return plain ? (
    <span title={plain} className={cellClass}>
      {plain}
    </span>
  ) : (
    <span className="text-muted-foreground">—</span>
  );
}

/**
 * A column's heading: the field's label in the Studio's sentence case, and
 * for a reference ID whose names have loaded the record its cells name
 * ("Missionary", "Fund").
 */
function gridColumnTitle(
  column: PayloadListColumn,
  labels: RelationshipFilterOptions | undefined,
): string {
  return (
    referenceColumnTitle(column.accessor, labels) ??
    columnLabel(column.field, column.accessor)
  );
}

/**
 * What a column's sort orders by, when that is not its heading: Payload
 * orders a named reference column ("Missionary") by the stored ID, so its
 * sort choice keeps the field's own label ("Missionary ID").
 */
function referenceSortTitle(
  columns: readonly PayloadListColumn[],
  id: string,
  labels: RelationshipFilterOptions,
): string | undefined {
  const column = columns.find((candidate) => candidate.accessor === id);

  return column && isNamedReferenceColumn(column.accessor, labels)
    ? columnLabel(column.field, column.accessor)
    : undefined;
}

type GridColumnDef = DataGridColumnDef<GridRow>;

type GridHeadingProps = Parameters<
  Extract<GridColumnDef["header"], (...args: never[]) => ReactNode>
>[0];

type GridCellProps = Parameters<
  Extract<GridColumnDef["cell"], (...args: never[]) => ReactNode>
>[0];

const GridCells = createContext<{
  columns: readonly PayloadListColumn[];
  labels: RelationshipFilterOptions;
  isTight: boolean;
}>({ columns: [], labels: {}, isTight: false });

function GridHeading({ column }: GridHeadingProps) {
  const { labels } = useContext(GridCells);
  const pageAddresses = useContext(PageAddressContext);
  const label = column.columnDef.meta?.headerTitle ?? column.id;

  // Payload sorts a named reference column by the stored ID, which
  // does not follow the names shown, so an active sort says so.
  const sortedById =
    column.getIsSorted() !== false && isNamedReferenceColumn(column.id, labels);

  const sortedBySlugPart =
    column.getIsSorted() !== false &&
    column.id === "slug" &&
    pageAddresses !== null;

  let headingTitle = label;

  if (sortedById) {
    headingTitle = `${label} (by ID)`;
  } else if (sortedBySlugPart) {
    headingTitle = `${label} (by last part)`;
  }

  return <DataGridColumnHeader column={column} title={headingTitle} />;
}

function GridCell({ column, row }: GridCellProps) {
  const { columns, labels, isTight } = useContext(GridCells);

  const payloadColumn = columns.find(({ accessor }) => accessor === column.id);

  return payloadColumn ? (
    <PayloadCell
      column={payloadColumn}
      row={row.original}
      relationshipOptions={labels}
      wraps={isTight}
    />
  ) : null;
}

function StatusCell({ row }: GridCellProps) {
  return <PagePublicationBadge id={row.original.id} />;
}

function useGridColumns({
  columns,
  hasDrafts,
  listPath,
  primaryAccessor,
  useAsTitle,
  relationshipOptions,
}: {
  relationshipOptions?: RelationshipFilterOptions;
  columns: PayloadListColumn[];
  hasDrafts: boolean;
  listPath: string;
  primaryAccessor: string;
  useAsTitle: string;
}): DataGridColumnDef<GridRow>[] {
  const primaryColumn = columns.find(
    (column) => column.accessor === primaryAccessor,
  );

  const PrimaryCell = useCallback(
    ({ row }: GridCellProps) => (
      <DataGridRowPrimary
        render={
          <Link
            aria-label={documentTitle(row.original.doc, useAsTitle)}
            href={`${listPath}/${encodeURIComponent(row.original.id)}`}
          />
        }
      >
        <DocumentThumbnail doc={row.original.doc} />
        {/* The record's name is never clipped: it wraps when the table is
            tight, holding a readable minimum width (about 16 characters). */}
        <span className="min-w-32 font-medium text-pretty">
          {documentTitle(row.original.doc, useAsTitle)}
        </span>
      </DataGridRowPrimary>
    ),
    [listPath, useAsTitle],
  );

  const primary: DataGridColumnDef<GridRow> = {
    id: primaryAccessor,
    accessorFn: (row) => row.doc[primaryAccessor],
    header: GridHeading,
    cell: PrimaryCell,
    enableHiding: false,
    enableSorting: primaryColumn ? isSortableField(primaryColumn.field) : true,
    size: PRIMARY_COLUMN_SIZE,
    meta: {
      headerTitle: columnLabel(primaryColumn?.field, primaryAccessor),
    },
  };

  const status: DataGridColumnDef<GridRow>[] = hasDrafts
    ? [
        {
          id: "_status",
          accessorFn: (row) => row.id,
          header: GridHeading,
          cell: StatusCell,
          enableHiding: false,
          enableSorting: false,
          size: STATUS_COLUMN_SIZE,
          meta: { headerTitle: "Status" },
        },
      ]
    : [];

  const rest: DataGridColumnDef<GridRow>[] = columns.flatMap(
    (payloadColumn) => {
      if (payloadColumn.accessor === primaryAccessor) {
        return [];
      }

      const label = gridColumnTitle(payloadColumn, relationshipOptions);

      return [
        {
          id: payloadColumn.accessor,
          accessorFn: (row) => row.doc[payloadColumn.accessor],
          header: GridHeading,
          cell: GridCell,
          enableSorting: isSortableField(payloadColumn.field),
          size: gridColumnSizeWithHeading(
            payloadColumn.field,
            payloadColumn.accessor,
            label,
            isSortableField(payloadColumn.field),
          ),
          meta: { headerTitle: label },
        },
      ];
    },
  );

  return [primary, ...status, ...rest];
}

/**
 * A muted line under a card title. Not ItemDescription: that is a `<p>`, and
 * Payload's rendered cells can be block elements, which a paragraph cannot
 * hold (a hydration error in React).
 */
function CardLine({ children }: { children: ReactNode }) {
  return (
    <div className="text-sm leading-normal text-muted-foreground">
      {children}
    </div>
  );
}

function MobileRow({
  row,
  secondary,
  meta,
  listPath,
  useAsTitle,
  relationshipOptions,
  selectable = false,
  extraLine,
  rowActions,
}: {
  row: DataGridRow<GridRow>;
  secondary: PayloadListColumn | undefined;
  /**
   * Loaded relationship labels (tenant, author…). Cards read them directly:
   * Payload's lazy relationship cell prints "<No Tenant>" until it loads.
   */
  relationshipOptions: RelationshipFilterOptions;
  /** Shows the row's selection checkbox (bulk actions are available). */
  selectable?: boolean;
  /**
   * Labelled meta lines: the column the list is sorted by (when the card does
   * not show it yet) and identifying context such as the tenant.
   */
  meta: readonly PayloadListColumn[];
  listPath: string;
  useAsTitle: string;
  extraLine?: (doc: JsonBodyObject) => ReactNode;
  rowActions?: (doc: JsonBodyObject) => ReactNode;
}) {
  const { doc, id } = row.original;
  const thumbnail = useContext(DocumentThumbnailSource)(doc);
  const actionsNode = rowActions?.(doc) ?? null;

  return (
    <Item variant="outline" size="sm" render={<div />}>
      {selectable ? (
        <label className="-my-2 -ms-3.5 -me-2.5 grid size-11 shrink-0 cursor-pointer place-items-center">
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(value) => row.toggleSelected(value)}
            aria-label={`Select ${documentTitle(doc, useAsTitle)}`}
          />
        </label>
      ) : null}
      {thumbnail ? (
        <ItemMedia variant="image">
          <CollectionImage key={thumbnail} src={thumbnail} size={40} />
        </ItemMedia>
      ) : null}
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full">
          <DataGridRowPrimary
            render={<Link href={`${listPath}/${encodeURIComponent(id)}`} />}
          >
            {/* Two lines on a narrow card, so the title's end still shows. */}
            <span className="line-clamp-2 break-words">
              {documentTitle(doc, useAsTitle)}
            </span>
          </DataGridRowPrimary>
        </ItemTitle>
        {secondary ? (
          <CardLine>
            <PayloadCell
              wraps
              column={secondary}
              row={row.original}
              relationshipOptions={relationshipOptions}
            />
          </CardLine>
        ) : null}
        {meta.map((column) => {
          const label =
            columnFieldType(column.field) === "relationship"
              ? relationshipLabel(
                  doc[column.accessor],
                  relationshipOptions[column.accessor],
                )
              : null;

          return (
            <CardLine key={column.accessor}>
              {/* The value wraps under its label on narrow cards rather than
                  cutting a date or tenant short. */}
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-xs">
                <span className="shrink-0">
                  {gridColumnTitle(column, relationshipOptions)}
                </span>
                <span
                  data-slot="card-meta-value"
                  className="min-w-0 break-words text-foreground"
                >
                  {label ?? (
                    <PayloadCell
                      wraps
                      column={column}
                      row={row.original}
                      relationshipOptions={relationshipOptions}
                    />
                  )}
                </span>
              </span>
            </CardLine>
          );
        })}
        {extraLine ? <CardLine>{extraLine(doc)}</CardLine> : null}
        <PagePublicationBadge id={row.original.id} />
      </ItemContent>
      {actionsNode !== null &&
      actionsNode !== undefined &&
      actionsNode !== false ? (
        <div className="shrink-0 self-start">{actionsNode}</div>
      ) : null}
    </Item>
  );
}

function GridEmptyState({
  createHref,
  createLabel,
  filtered,
  onClear,
  title,
  trash = false,
  trashEnabled = false,
}: {
  createHref?: string | null;
  createLabel?: string;
  filtered: boolean;
  onClear: () => void;
  title: string;
  trash?: boolean;
  trashEnabled?: boolean;
}) {
  const noun = title.toLowerCase();

  if (trash && !filtered) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Trash2 aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>
            {trashEnabled ? "Trash is empty" : "Trash isn't turned on"}
          </EmptyTitle>
          <EmptyDescription>
            {trashEnabled
              ? `Deleted ${noun} appear here until they are restored or deleted permanently.`
              : `Deleting one of these ${noun} removes it permanently.`}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  if (filtered) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <SearchX aria-hidden="true" />
          </EmptyMedia>
          <EmptyTitle>No matching {noun}</EmptyTitle>
          <EmptyDescription>
            Try a different search or clear the filters.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" onClick={onClear}>
            Clear filters
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <FileSearch aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>No {noun} yet</EmptyTitle>
        <EmptyDescription>
          {createHref
            ? `Create the first one to see it here.`
            : `${title} will appear here once added.`}
        </EmptyDescription>
      </EmptyHeader>
      {createHref && createLabel ? (
        <EmptyContent>
          <Link
            href={createHref}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Plus aria-hidden="true" />
            {createLabel}
          </Link>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

/**
 * One group of a grouped list on Core's grid: its heading and count, the
 * same columns, sort and selection as the flat list, cards on narrow
 * panels, and its own pages through Payload's per-group query.
 */
function GroupGrid({
  group,
  title,
  columns,
  columnVisibility,
  room,
  sorting,
  selectable,
  isLoading,
  renderCard,
  onSortingChange,
  onPageChange,
  onLayoutChange,
}: {
  group: ListViewGroup;
  title: string;
  columns: DataGridColumnDef<GridRow>[];
  columnVisibility: ColumnVisibility;
  room: number | null;
  sorting: SortingState;
  selectable: boolean;
  isLoading: boolean;
  renderCard: (row: DataGridRow<GridRow>) => ReactNode;
  onSortingChange: (next: SortingState) => void;
  onPageChange: (page: number, limit: number) => void;
  onLayoutChange: (cards: boolean) => void;
}) {
  const headingId = useId();
  const selection = useSelection();

  // index -1: Payload rendered no cells for grouped rows.
  const rows: GridRow[] = (group.data?.docs ?? []).map((rawDoc) => {
    const doc = isJsonBodyRecord(rawDoc) ? rawDoc : {};
    const rawId = rawIdFromDoc(doc);

    return {
      id: String(rawId),
      rawId,
      index: -1,
      doc,
    };
  });

  const total = group.data?.totalDocs ?? rows.length;
  const limit = group.data?.limit ?? Math.max(rows.length, 1);

  const pagination: PaginationState = {
    pageIndex: Math.max((group.data?.page ?? 1) - 1, 0),
    pageSize: limit,
  };

  const rowSelection: RowSelectionState = {};

  if (selectable) {
    for (const row of rows) {
      if (selection.selected.get(row.rawId)) {
        rowSelection[row.id] = true;
      }
    }
  }

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns,
    getRowId: (row) => row.id,
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    rowCount: total,
    enableRowSelection: selectable,
    state: { pagination, sorting, columnVisibility, rowSelection },
    onRowSelectionChange: (updater) => {
      const next = resolveUpdater(updater, rowSelection);

      for (const row of rows) {
        if (Boolean(next[row.id]) !== Boolean(rowSelection[row.id])) {
          selection.setSelection(row.rawId);
        }
      }
    },
    onPaginationChange: (updater) => {
      const next = resolveUpdater(updater, pagination);

      if (next.pageSize !== pagination.pageSize) {
        onPageChange(1, next.pageSize);
      } else if (next.pageIndex !== pagination.pageIndex) {
        onPageChange(next.pageIndex + 1, next.pageSize);
      }
    },
    onSortingChange: (updater) => {
      onSortingChange(resolveUpdater<SortingState>(updater, sorting));
    },
  });

  const sizes = PAGE_SIZES.includes(limit)
    ? PAGE_SIZES
    : [...PAGE_SIZES, limit].sort((a, b) => a - b);

  return (
    <section aria-labelledby={headingId} className="min-w-0">
      <DataGridPanel
        view="auto"
        availableWidth={room}
        table={table}
        recordCount={total}
        label={`${title}: ${group.heading}`}
        isLoading={isLoading}
        // The heading is the card's top row (no empty band above the
        // column headers), and fixed widths line every group's columns up.
        toolbar={
          <h3
            id={headingId}
            className="flex items-center gap-2 text-sm font-semibold text-foreground"
          >
            <GroupLayoutReporter onChange={onLayoutChange} />
            {group.heading}
            <Badge variant="secondary">{total.toLocaleString("en-US")}</Badge>
          </h3>
        }
        tableLayout={{ width: "fixed" }}
        pagination={total > limit ? { sizes } : false}
        renderMobileRow={renderCard}
      />
    </section>
  );
}

/**
 * A Payload collection list rendered with Core's ReUI grid. Payload stays the
 * source of truth: rows, totals and field-aware cells come from its list
 * query and column state, and every sort, page, size, search, filter and
 * column change goes back through Payload's own handlers (URL + preferences).
 */
function CollectionGrid({
  title,
  useAsTitle,
  hasDrafts,
  listPath,
  createHref,
  createLabel,
  fields,
  groupedTable,
  groupedData,
  trash = false,
  trashEnabled = false,
  bulk = null,
  singularTitle,
  listSlots,
  room,
}: NativeCollectionGridProps & { room: number | null }) {
  const {
    data,
    defaultSort,
    handlePageChange,
    handlePerPageChange,
    handleSearchChange,
    handleSortChange,
    handleWhereChange,
    hasActiveFilters,
    query,
    refineListData,
  } = useListQuery();

  const {
    columns: payloadColumns,
    setActiveColumns,
    setColumns,
  } = useTableColumns();

  const { isTransitioning } = useRouteTransition();
  const router = useRouter();
  const filtersId = useId();

  const [filtersOpen, setFiltersOpen] = useState(() => hasActiveFilters);
  const [groupsShowCards, setGroupsShowCards] = useState(false);

  // The data object a refinement was requested from; loading lasts until
  // Payload's server render replaces it.
  const [refiningFrom, setRefiningFrom] = useState<unknown>(null);

  const columns: Column[] = payloadColumns ?? [];

  const dataColumns = columns.filter(
    (column) =>
      isDataColumn(column) && !(hasDrafts && column.accessor === "_status"),
  );

  const primaryAccessor = dataColumns.some(
    (column) => column.accessor === useAsTitle,
  )
    ? useAsTitle
    : (dataColumns[0]?.accessor ?? useAsTitle);

  const rows: GridRow[] = (data?.docs ?? []).map((rawDoc, index) => {
    const doc = isJsonBodyRecord(rawDoc) ? rawDoc : {};
    const rawId = rawIdFromDoc(doc);

    return { id: String(rawId), rawId, index, doc };
  });

  const totalDocs = data?.totalDocs ?? 0;

  const pagination: PaginationState = {
    pageIndex: Math.max((data?.page ?? 1) - 1, 0),
    pageSize: data?.limit ?? Number(query?.limit ?? PAGE_SIZES[0]),
  };

  // Cells also name the missionary or fund behind a reference ID.
  const { labels: referenceLabels, unavailable: unnamedReferences } =
    useReferenceLabels(
      dataColumns.flatMap((column) => (column.active ? [column.accessor] : [])),
    );

  // Payload's order when no column is chosen: the collection's default sort,
  // else newest first.
  const fallbackSort =
    isString(defaultSort) && defaultSort ? defaultSort : PAYLOAD_FALLBACK_SORT;

  const sorting: SortingState = parsePayloadSort(query?.sort);
  const currentSort = toPayloadSort(sorting);

  const sortDefault = {
    label: defaultSortLabel(fallbackSort),
    active: currentSort === null || currentSort === fallbackSort,
  };

  const columnVisibility: ColumnVisibility = {
    ...visibilityFromColumns(dataColumns),
    [primaryAccessor]: true,
  };

  if (hasDrafts) {
    columnVisibility._status = true;
  }

  const search = isString(query?.search) ? query.search : "";
  const whereCount = countWhereConditions(query?.where);
  const filtered = search.length > 0 || whereCount > 0;

  const refine = (run: (() => Promise<void>) | undefined) => {
    if (!run) {
      return;
    }

    setRefiningFrom(data ?? null);
    runDetached(run());
  };

  // Filters: Core's shared builder edits local state; complete conditions
  // reach Payload's query (URL + server render) after a short pause, so
  // typing a value does not re-render the list on every keystroke.
  // Relationship fields (Tenant…) filter by the related document; their
  // options load from Payload with the viewer's access.
  const relationshipOptions = useRelationshipFilterOptions(fields);

  const soleOptionColumns = new Set(
    filterableRelationships(fields).flatMap(({ name, relationTo }) =>
      (relationTo === "tenants" || relationTo === "site-presentations") &&
      relationshipOptions[name]?.length === 1
        ? [name]
        : [],
    ),
  );

  const shownColumns = dataColumns.filter(
    (column) => !soleOptionColumns.has(column.accessor),
  );

  // Reference columns keep Payload's text filter on the stored ID.
  const cellLabels = useMemo(
    () => ({ ...relationshipOptions, ...referenceLabels }),
    [relationshipOptions, referenceLabels],
  );

  const filterFields = useMemo(
    () => payloadFilterFields(fields, { relationshipOptions }),
    [fields, relationshipOptions],
  );

  const groupByFields = useMemo(() => payloadGroupByFields(fields), [fields]);

  const groupBy = isString(query?.groupBy) ? query.groupBy : "";

  const [filterState, setFilterState] = useState<AdvancedFilterState>(() =>
    whereToFilterState(query?.where, filterFields),
  );

  const pendingWhere = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (pendingWhere.current) {
        clearTimeout(pendingWhere.current);
      }
    },
    [],
  );

  const whereEditable =
    whereCount === 0 || canEditWhere(query?.where, filterFields);

  const appliedWhere = JSON.stringify(
    whereCount > 0 ? (query?.where ?? {}) : {},
  );

  const changeFilters = (next: AdvancedFilterState) => {
    setFilterState(next);

    if (pendingWhere.current) {
      clearTimeout(pendingWhere.current);
    }

    const where = filterStateToWhere(next, filterFields);

    if (JSON.stringify(where) === appliedWhere) {
      return;
    }

    pendingWhere.current = setTimeout(() => {
      pendingWhere.current = null;
      refine(() => handleWhereChange?.(where) ?? Promise.resolve());
    }, 400);
  };

  // Trashed documents open Payload's trash document view (restore, delete
  // permanently), not the editor.
  const rowPath = trash ? `${listPath}/trash` : listPath;

  const baseColumns = useGridColumns({
    columns: shownColumns,
    hasDrafts,
    listPath: rowPath,
    primaryAccessor,
    useAsTitle,
    relationshipOptions: cellLabels,
  });

  // Selection drives Payload's own selection (SelectionProvider), so its bulk
  // actions (edit, publish, unpublish, delete many) act on these documents.
  // Payload's own grouped tables (the fallback) carry their own checkboxes,
  // and trash has its own actions.
  const selection = useSelection();

  const hasGroupedData = groupedData !== undefined;
  const hasGroupedTable = groupedTable !== undefined && groupedTable !== null;

  const usesPayloadGroupedTables =
    groupBy !== "" && !hasGroupedData && hasGroupedTable;

  const selectable = bulk !== null && !trash && !usesPayloadGroupedTables;

  const selectionColumn = useMemo(
    () =>
      createDataGridSelectionColumn<GridRow>({
        getRowLabel: (row) => documentTitle(row.doc, useAsTitle),
      }),
    [useAsTitle],
  );

  const rowActionsColumn = useMemo<DataGridColumnDef<GridRow> | null>(() => {
    const renderRowActions = listSlots?.rowActions;

    if (!renderRowActions) {
      return null;
    }

    return {
      id: "_rowActions",
      header: RowActionsHeader,
      cell: ({ row }) => renderRowActions(row.original.doc),
      enableHiding: false,
      enableSorting: false,
      size: 52,
      meta: { headerTitle: "Actions" },
    };
  }, [listSlots?.rowActions]);

  const extraColumns = useMemo(
    () => listSlots?.extraColumns ?? [],
    [listSlots?.extraColumns],
  );

  const gridColumns = useMemo(() => {
    const leading = selectable
      ? [selectionColumn, ...baseColumns]
      : baseColumns;

    const trailing = rowActionsColumn
      ? [...extraColumns, rowActionsColumn]
      : extraColumns;

    return [...leading, ...trailing];
  }, [
    baseColumns,
    extraColumns,
    rowActionsColumn,
    selectable,
    selectionColumn,
  ]);

  // Column order is Payload's (saved with its column preferences). The
  // selection, title and status columns stay first; the others are reordered
  // in the View panel's sortable list.
  const extraColumnIds = useMemo(
    () =>
      new Set(extraColumns.flatMap((column) => (column.id ? [column.id] : []))),
    [extraColumns],
  );

  const columnFit = chooseColumnFit({
    columns: gridColumns,
    optional: extraColumnIds,
    visibility: columnVisibility,
    room,
  });

  const hasRoomForAll = columnFit === "all";
  const isTight = columnFit === "tight";

  const fittingColumns = useMemo(
    () =>
      hasRoomForAll
        ? gridColumns
        : dropOptionalColumns(gridColumns, extraColumnIds, isTight),
    [gridColumns, extraColumnIds, hasRoomForAll, isTight],
  );

  const gridCells = useMemo(
    () => ({ columns: payloadColumns ?? [], labels: cellLabels, isTight }),
    [payloadColumns, cellLabels, isTight],
  );

  const isFixedColumn = (id: string) =>
    id === "select" ||
    id === primaryAccessor ||
    id === "_status" ||
    id === "_rowActions" ||
    extraColumnIds.has(id);

  const movableIds = gridColumns.flatMap((column) => {
    const id = column.id ?? "";

    return id !== "" && !isFixedColumn(id) ? [id] : [];
  });

  const reorderColumns = (order: string[]) => {
    const movable = new Set(movableIds);

    // Never save an order that drops or adds a column.
    if (
      order.length !== movable.size ||
      !order.every((id) => movable.has(id))
    ) {
      return;
    }

    const byAccessor = new Map(
      columns.map((column) => [column.accessor, column]),
    );

    let next = 0;

    const reordered = columns.map((column) => {
      if (!movable.has(column.accessor)) {
        return column;
      }

      const nextId = order[next];
      next += 1;

      return nextId === undefined ? column : (byAccessor.get(nextId) ?? column);
    });

    runDetached(setColumns(reordered));
  };

  const rowSelection: RowSelectionState = {};

  if (selectable) {
    for (const row of rows) {
      if (selection.selected.get(row.rawId)) {
        rowSelection[row.id] = true;
      }
    }
  }

  const table = useTable({
    features: dataGridFeatures,
    data: rows,
    columns: fittingColumns,
    getRowId: (row) => row.id,
    manualPagination: true,
    manualSorting: true,
    manualFiltering: true,
    rowCount: totalDocs,
    enableRowSelection: selectable,
    state: { pagination, sorting, columnVisibility, rowSelection },
    onRowSelectionChange: (updater) => {
      const next = resolveUpdater(updater, rowSelection);

      for (const row of rows) {
        if (Boolean(next[row.id]) !== Boolean(rowSelection[row.id])) {
          selection.setSelection(row.rawId);
        }
      }
    },
    onPaginationChange: (updater) => {
      const next = resolveUpdater(updater, pagination);

      if (next.pageSize !== pagination.pageSize) {
        refine(() => handlePerPageChange?.(next.pageSize) ?? Promise.resolve());
      } else if (next.pageIndex !== pagination.pageIndex) {
        refine(
          () => handlePageChange?.(next.pageIndex + 1) ?? Promise.resolve(),
        );
      }
    },
    onSortingChange: (updater) => {
      const next = resolveUpdater<SortingState>(updater, sorting);
      const sort = toPayloadSort(next) ?? fallbackSort;
      refine(() => handleSortChange?.(sort) ?? Promise.resolve());
    },
    onColumnVisibilityChange: (updater) => {
      const next = resolveUpdater(updater, columnVisibility);
      runDetached(
        setActiveColumns(activeAccessors(dataColumns, next, primaryAccessor)),
      );
    },
  });

  // One refinement: Payload merges each call into the render-time query, so
  // clearing search and filters in two calls would restore the old search.
  const clearFilters = () => {
    if (pendingWhere.current) {
      clearTimeout(pendingWhere.current);
    }

    pendingWhere.current = null;
    setFilterState(createEmptyFilterState());
    refine(() => refineListData({ search: undefined, where: {} }));
  };

  // The card's second line: the address when there is one, else the last
  // update, else the next visible column.
  const visibleOthers = shownColumns.filter(
    (column) => column.accessor !== primaryAccessor && column.active,
  );

  const secondaryColumn =
    visibleOthers.find((column) => column.accessor === "slug") ??
    visibleOthers.find((column) => column.accessor === "updatedAt") ??
    visibleOthers[0];

  // Sorting by a value the card leaves out (tenant, a date) adds it as the
  // card's meta line, so the order the cards are in can be seen. Status is
  // already the card's badge.
  const sortedColumn = sortDefault.active
    ? undefined
    : visibleOthers.find(
        (column) =>
          column.accessor === sorting[0]?.id &&
          column.accessor !== secondaryColumn?.accessor,
      );

  const cardMeta = [
    ...new Set([
      sortedColumn,
      ...["family", "tenant", "updatedAt"].map((accessor) =>
        visibleOthers.find((column) => column.accessor === accessor),
      ),
    ]),
  ].filter(
    (column): column is Column => Boolean(column) && column !== secondaryColumn,
  );

  const pageSizes = PAGE_SIZES.includes(pagination.pageSize)
    ? PAGE_SIZES
    : [...PAGE_SIZES, pagination.pageSize].sort((a, b) => a - b);

  const noun = title.toLowerCase();

  // Payload groups on the server; while grouped, one grid per group (or
  // Payload's own tables, without grouped data) replaces the flat grid
  // under the same toolbar.
  const grouped = groupBy !== "" && (hasGroupedData || hasGroupedTable);

  const listedDocs = grouped
    ? (groupedData ?? []).flatMap((group): unknown[] => group.data?.docs ?? [])
    : rows.map((row) => row.doc);

  useLayoutEffect(() => {
    if (!selectable || !data || selection.selectedIDs.length === 0) {
      return;
    }

    const shown = new Set(
      listedDocs.filter(isJsonBodyRecord).map(rawIdFromDoc),
    );

    for (const id of selection.selectedIDs) {
      if (!shown.has(id)) {
        selection.setSelection(id);
      }
    }
  }, [data, listedDocs, selectable, selection]);

  const showsUnnamedIds = ({ accessor }: Column) =>
    unnamedReferences.includes(accessor) &&
    listedDocs.some((doc) => {
      const value = isJsonBodyRecord(doc) ? doc[accessor] : null;

      return isString(value) && value.trim() !== "";
    });

  const unnamedIn = (candidates: readonly Column[]) =>
    candidates.flatMap((column) =>
      showsUnnamedIds(column) ? [column.accessor] : [],
    );

  const toolbar = (
    <>
      <DataGridSearch
        label={`Search ${noun}`}
        placeholder={`Search ${noun}…`}
        value={search}
        debounceMs={300}
        onValueChange={(value) =>
          refine(() => handleSearchChange?.(value) ?? Promise.resolve())
        }
      />
      {listSlots?.extraToolbar}
      {/* When filters hide every document the empty state offers Clear
          filters; a second Reset here would do the same thing. */}
      <DataGridResetFilters
        visible={filtered && !(data && totalDocs === 0)}
        onReset={clearFilters}
      />
      <DataGridToolbarSpacer />
      <Button
        variant="outline"
        size="sm"
        aria-expanded={filtersOpen}
        // The filter group only exists while open; never point at nothing.
        aria-controls={filtersOpen ? filtersId : undefined}
        onClick={() => setFiltersOpen((open) => !open)}
      >
        <ListFilter aria-hidden="true" />
        Filters
        {whereCount > 0 ? <Badge variant="outline">{whereCount}</Badge> : null}
      </Button>
      <GridGroupByMenu
        fields={groupByFields}
        groupBy={groupBy}
        onGroupByChange={(next) =>
          refine(() => refineListData({ groupBy: next, page: 1 }))
        }
      />
      {/* Sort and columns apply to Payload's grouped tables too. */}
      <GridSortMenu
        table={table}
        defaultSort={sortDefault}
        sortLabel={(id) => referenceSortTitle(dataColumns, id, cellLabels)}
      />
      <GridViewMenu
        columns={table.getAllColumns().flatMap((column) => {
          if (
            column.id === "select" ||
            column.id === "_rowActions" ||
            extraColumnIds.has(column.id)
          ) {
            return [];
          }

          const meta = column.columnDef.meta;

          const label =
            isPlainObject(meta) && isString(meta.headerTitle)
              ? meta.headerTitle
              : column.id;

          return [
            {
              id: column.id,
              label,
              visible: column.getIsVisible(),
              canHide: column.getCanHide() && column.id !== primaryAccessor,
              movable: !isFixedColumn(column.id),
            },
          ];
        })}
        onToggle={(id, visible) =>
          table.getColumn(id)?.toggleVisibility(visible)
        }
        onReorder={reorderColumns}
      />
      {filtersOpen ? (
        <div
          id={filtersId}
          role="group"
          aria-label={`Filter ${noun}`}
          data-web-studio-where-builder=""
          className="w-full basis-full border-t pt-3"
        >
          {whereEditable ? (
            // Payload's where is an OR of AND groups, so the builder edits
            // groups ("(A and B) or C"), as Payload's own filter did.
            <FilterBuilder
              allowGroups
              variant="inline"
              fields={filterFields}
              value={filterState}
              onChange={changeFilters}
            />
          ) : (
            // A filter from a link or a saved preference the builder
            // cannot show exactly: editing it would change its meaning.
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted-foreground">
                This list is filtered in a way the filter panel can&apos;t show.
                Clear the filters to build new ones.
              </p>
              <Button variant="outline" size="sm" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          )}
        </div>
      ) : null}
      {dataColumns.some((column) => isReferenceColumn(column.accessor)) ? (
        <ReferenceNamesNotice
          tableColumns={unnamedIn(visibleOthers)}
          cardColumns={unnamedIn(
            secondaryColumn ? [secondaryColumn, ...cardMeta] : cardMeta,
          )}
          groupsShowCards={grouped && groupsShowCards}
        />
      ) : null}
    </>
  );

  // Without trash nothing can ever be listed here, so the search, filters,
  // grouping and pagination would only be dead controls around the message.
  if (trash && !trashEnabled) {
    return (
      <Card className="min-w-0" role="region" aria-label={title}>
        <CardContent>
          <GridEmptyState
            trash
            trashEnabled={false}
            createHref={null}
            createLabel={createLabel}
            filtered={false}
            onClear={clearFilters}
            title={title}
          />
        </CardContent>
      </Card>
    );
  }

  // Payload's bulk actions for the selection, from the grid's checkboxes or
  // (grouped) Payload's own table checkboxes: both use its SelectionProvider.
  const selectionBar =
    bulk !== null && !trash ? (
      <DataGridSelectionBar
        count={selection.count ?? 0}
        noun={(singularTitle ?? title.replace(/s$/, "")).toLowerCase()}
        onClear={() => selection.toggleAll()}
      >
        {listSlots?.extraBulkActions}
        <GridBulkActions bulk={bulk} onDeleted={() => router.refresh()} />
      </DataGridSelectionBar>
    ) : undefined;

  const renderCard = (row: DataGridRow<GridRow>) => (
    <MobileRow
      row={row}
      selectable={selectable}
      secondary={secondaryColumn}
      meta={cardMeta}
      listPath={rowPath}
      useAsTitle={useAsTitle}
      relationshipOptions={cellLabels}
      extraLine={listSlots?.cardLine}
      rowActions={listSlots?.rowActions}
    />
  );

  const ListEmptyState = listSlots?.EmptyState;

  const commonEmptyState = (
    <GridEmptyState
      trash={trash}
      trashEnabled={trashEnabled}
      createHref={trash ? null : createHref}
      createLabel={createLabel}
      filtered={filtered}
      onClear={clearFilters}
      title={title}
    />
  );

  const emptyState = ListEmptyState ? (
    <ListEmptyState
      hasFilters={whereCount > 0}
      search={search}
      onClear={clearFilters}
    >
      {commonEmptyState}
    </ListEmptyState>
  ) : (
    commonEmptyState
  );

  if (grouped && groupedData) {
    return (
      <div className="flex min-w-0 flex-col gap-6">
        {selectionBar}
        {/* In a card, as the toolbar is above the flat list. */}
        <Card className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-2 px-4">
            {toolbar}
          </div>
        </Card>
        {groupedData.length === 0 ? (
          <Card className="min-w-0">
            <CardContent>{emptyState}</CardContent>
          </Card>
        ) : (
          <GridCells value={gridCells}>
            {groupedData.map((group) => (
              <GroupGrid
                key={group.value}
                group={group}
                title={title}
                columns={fittingColumns}
                columnVisibility={columnVisibility}
                room={room}
                sorting={sorting}
                selectable={selectable}
                isLoading={refiningFrom === data && isTransitioning}
                renderCard={renderCard}
                onLayoutChange={setGroupsShowCards}
                onSortingChange={(next) => {
                  const sort = toPayloadSort(next) ?? fallbackSort;
                  refine(() => handleSortChange?.(sort) ?? Promise.resolve());
                }}
                onPageChange={(page, limit) =>
                  refine(() =>
                    refineListData({
                      queryByGroup: { [group.value]: { page, limit } },
                    }),
                  )
                }
              />
            ))}
          </GridCells>
        )}
      </div>
    );
  }

  if (grouped) {
    return (
      <Card className="min-w-0" role="region" aria-label={`${title}, grouped`}>
        {/* Phones: Payload's tables get the card's full width. */}
        <CardContent className="flex flex-col gap-4 px-2 sm:px-4">
          {selectionBar}
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {toolbar}
          </div>
          <div
            data-web-studio-grouped-list=""
            className="min-w-0 overflow-x-auto"
          >
            {groupedTable}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <GridCells value={gridCells}>
      <DataGridPanel
        // Cards when the visible columns would not fit (a 1024px window), so
        // Updated at is never clipped behind a sideways scroll.
        view="auto"
        availableWidth={room}
        table={table}
        recordCount={totalDocs}
        label={title}
        isLoading={refiningFrom === data && isTransitioning}
        // Columns size to their content (Payload decides which are shown), so
        // the name gets the room and short values never stretch.
        tableLayout={{ width: "auto" }}
        // Retry asks Payload for the same list again; clearing the search
        // and filters stays its own named control ("Reset" in the toolbar).
        error={
          data
            ? null
            : {
                title: `Couldn't load ${noun}`,
                message: filtered
                  ? "This search or filter couldn't be applied. Reset it to see every document, or retry."
                  : "Payload didn't return this list. Retry, or reload the page.",
                onRetry: () => router.refresh(),
              }
        }
        pagination={{ sizes: pageSizes }}
        selectionBar={selectionBar}
        renderMobileRow={renderCard}
        empty={emptyState}
        toolbar={toolbar}
      />
    </GridCells>
  );
}

function lastPageBefore(data: PaginatedDocs | undefined): number | null {
  if (!data || data.docs.length > 0 || data.totalDocs === 0) {
    return null;
  }

  return (data.page ?? 1) > data.totalPages && data.totalPages > 0
    ? data.totalPages
    : null;
}

export function NativeCollectionGrid(props: NativeCollectionGridProps) {
  const { data, query, refineListData } = useListQuery();
  const area = useRef<HTMLDivElement>(null);
  const pane = props.listSlots?.leadingPane;
  const width = usePanelWidth(area, pane !== undefined, pane !== null);
  const lastPage = lastPageBefore(data);
  const isPastTheEnd = lastPage !== null && Number(query.page) !== lastPage;

  const correction = useMemo(
    () => (props.hasDrafts ? pageListQueryCorrection(query) : null),
    [props.hasDrafts, query],
  );

  useEffect(() => {
    if (correction) {
      runDetached(refineListData(correction));
    } else if (isPastTheEnd) {
      runDetached(refineListData({ page: lastPage }));
    }
  }, [correction, isPastTheEnd, lastPage, refineListData]);

  return (
    <div ref={area} className="min-w-0">
      {correction || lastPage !== null ? (
        <div role="status">Loading {props.title.toLowerCase()}…</div>
      ) : (
        <CollectionGrid
          {...props}
          room={width === null ? null : width - PANEL_BORDERS}
        />
      )}
    </div>
  );
}
