"use client";

import { PageShell } from "@asym/ui/components/primitives/page-shell";
import { buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  DefaultListView,
  RelationshipProvider,
  SelectionProvider,
  TableColumnsProvider,
  useConfig,
  useListDrawerContext,
  useListQuery,
} from "@payloadcms/ui";
import { ArrowLeft, Plus, Trash2 } from "lucide-react";
import { useId } from "react";

import {
  isJsonBodyRecord,
  isPlainObject,
  isString,
} from "../../../../../../lib/value-guards";
import { documentReferenceId } from "../document-workspace/use-document-release-head";
import { DocumentThumbnailSource } from "./document-thumbnail-source";
import { getStudioListConfig } from "./list-config";
import type { StudioListCollectionSlug } from "./list-config";
import { NativeCollectionGrid } from "./NativeCollectionGrid";
import type { NativeCollectionListSlots } from "./NativeCollectionGrid";
import { PagePublicationContext, usePagePublication } from "./page-publication";
import { resolveDocumentThumbnail } from "./payload-list-grid";
import { Link } from "../../../routing";
import { StudioLayout } from "../../../shell/studio-layout";

import type { JsonBodyObject } from "../../../../../../lib/value-guards";
import type { ListViewClientProps } from "payload";

export type NativeCollectionListViewProps = Omit<
  ListViewClientProps,
  "collectionSlug" | "Table"
> & {
  /** When set, overrides `createHref` from collection config and Payload default create URL */
  createHrefOverride?: string;
  collectionSlug: StudioListCollectionSlug;
  /** Payload's grouped documents while the list has a groupBy. */
  groupedData?: ListViewClientProps["groupedData"];
  Table?: React.ReactNode | React.ReactNode[];
  studioActions?: React.ReactNode;
  customContent?: React.ReactNode;
  thumbnail?: (doc: JsonBodyObject) => string | null;
  listSlots?: NativeCollectionListSlots;
};

function StudioCollectionListView({
  AfterList,
  AfterListTable,
  BeforeList,
  BeforeListTable,
  createHrefOverride,
  collectionSlug,
  columnState,
  disableBulkDelete,
  disableBulkEdit,
  enableRowSelections,
  hasCreatePermission,
  hasDeletePermission,
  hasTrashPermission,
  newDocumentURL,
  Table,
  groupedData,
  viewType,
  studioActions,
  customContent,
  thumbnail,
  listSlots,
}: NativeCollectionListViewProps) {
  const recordsId = useId();
  const { data } = useListQuery();
  const studioConfig = getStudioListConfig(collectionSlug);

  const listedDocs: readonly unknown[] = data?.docs ?? [];

  const groupedDocs = (groupedData ?? []).flatMap(
    (group): readonly unknown[] => group.data?.docs ?? [],
  );

  const trash = viewType === "trash";

  const showingCustomContent =
    customContent !== null && customContent !== undefined && !trash;

  const publicationRows =
    studioConfig.hasDrafts && !showingCustomContent
      ? (() => {
          const rows = new Map<string, string | null>();

          for (const doc of [...listedDocs, ...groupedDocs]) {
            if (!isJsonBodyRecord(doc) || !isString(doc.id)) {
              continue;
            }

            rows.set(
              doc.id.toLowerCase(),
              isString(doc.updatedAt) ? doc.updatedAt : null,
            );

            const parentId = documentReferenceId.parse(doc.parentPage);

            if (parentId && !rows.has(parentId.toLowerCase())) {
              rows.set(parentId.toLowerCase(), null);
            }
          }

          return [...rows.entries()].map(([id, updatedAt]) => ({
            id,
            updatedAt,
          }));
        })()
      : [];

  const publication = usePagePublication(publicationRows);

  const { getEntityConfig } = useConfig();
  const collectionConfig = getEntityConfig({ collectionSlug });
  // Studio titles match the rail and breadcrumbs ("Navigation", not
  // Payload's generated "Navigations").
  const title = studioConfig.titlePlural;

  const createHref = hasCreatePermission
    ? (createHrefOverride ?? studioConfig.createHref ?? newDocumentURL)
    : null;

  const useAsTitle = collectionConfig?.admin?.useAsTitle ?? "id";
  const trashEnabled = Boolean(collectionConfig?.trash);
  const noun = title.toLowerCase();

  // Payload's bulk actions, as its own list view offers them.
  const bulk =
    enableRowSelections === true && isPlainObject(collectionConfig)
      ? {
          collection: collectionConfig,
          disableBulkDelete,
          disableBulkEdit,
          hasDeletePermission,
          hasTrashPermission,
        }
      : null;

  let description = studioConfig.description;

  if (trash) {
    description = trashEnabled
      ? `Deleted ${noun}. Open one to restore it or delete it permanently.`
      : `${title} are deleted permanently, so nothing is kept here.`;
  }

  return (
    <StudioLayout
      recordsId={recordsId}
      sectionLabel={studioConfig.sectionLabel}
      currentLabel={trash ? "Trash" : undefined}
    >
      <PageShell
        title={trash ? `${title} trash` : title}
        description={description}
        density="compact"
        actions={
          trash ? (
            <Link
              href={studioConfig.listPath}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              <ArrowLeft aria-hidden="true" />
              Back to {noun}
            </Link>
          ) : (
            <>
              {studioActions}
              {trashEnabled ? (
                <Link
                  href={`${studioConfig.listPath}/trash`}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  <Trash2 aria-hidden="true" />
                  Trash
                </Link>
              ) : null}
              {createHref ? (
                <Link
                  href={createHref}
                  className={buttonVariants({ size: "sm" })}
                >
                  <Plus aria-hidden="true" />
                  {studioConfig.createLabel}
                </Link>
              ) : null}
            </>
          )
        }
      >
        <div className="flex flex-col gap-6">
          {BeforeList}
          {BeforeListTable}
          <TableColumnsProvider
            collectionSlug={collectionSlug}
            columnState={columnState}
          >
            <RelationshipProvider>
              <SelectionProvider
                docs={data?.docs ?? []}
                totalDocs={data?.totalDocs ?? 0}
              >
                <div id={recordsId} tabIndex={-1}>
                  {customContent !== null &&
                  customContent !== undefined &&
                  !trash ? (
                    customContent
                  ) : (
                    <PagePublicationContext.Provider
                      value={studioConfig.hasDrafts ? publication : null}
                    >
                      <DocumentThumbnailSource.Provider
                        value={thumbnail ?? resolveDocumentThumbnail}
                      >
                        <div className="flex min-w-0 flex-col gap-3">
                          {listSlots?.aboveGrid}
                          <div className="flex min-w-0 flex-col gap-4 lg:flex-row lg:items-start">
                            {listSlots?.leadingPane}
                            <div className="min-w-0 flex-1">
                              <NativeCollectionGrid
                                title={title}
                                singularTitle={studioConfig.titleSingular}
                                bulk={bulk}
                                useAsTitle={useAsTitle}
                                hasDrafts={studioConfig.hasDrafts}
                                listPath={studioConfig.listPath}
                                createHref={createHref}
                                createLabel={studioConfig.createLabel}
                                fields={collectionConfig?.fields ?? []}
                                groupedTable={Table}
                                groupedData={groupedData}
                                trash={trash}
                                trashEnabled={trashEnabled}
                                listSlots={listSlots}
                              />
                            </div>
                          </div>
                        </div>
                      </DocumentThumbnailSource.Provider>
                    </PagePublicationContext.Provider>
                  )}
                </div>
              </SelectionProvider>
            </RelationshipProvider>
          </TableColumnsProvider>
          {AfterListTable}
          {AfterList}
        </div>
      </PageShell>
    </StudioLayout>
  );
}

/**
 * Payload list view override shared by every native Web Studio collection.
 * Payload owns the query (URL + preferences), access, column state and cell
 * rendering; Mission Control owns the page shell, toolbar and ReUI grid.
 *
 * Payload also renders this view inside its list drawers (choosing an
 * existing upload, pinning documents). There a row must select rather than
 * navigate and a second Studio chrome would nest, so drawers get Payload's
 * stock list, which already implements selection.
 */
export function NativeCollectionListView(props: NativeCollectionListViewProps) {
  const { isInDrawer } = useListDrawerContext();

  if (isInDrawer) {
    const {
      createHrefOverride: _createHrefOverride,
      studioActions: _studioActions,
      customContent: _customContent,
      thumbnail: _thumbnail,
      listSlots: _listSlots,
      Table = null,
      ...defaultProps
    } = props;

    return <DefaultListView {...defaultProps} Table={Table} />;
  }

  return <StudioCollectionListView {...props} />;
}
