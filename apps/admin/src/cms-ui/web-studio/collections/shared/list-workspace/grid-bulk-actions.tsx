"use client";

import { cn } from "@asym/ui/lib/utils";
import {
  DeleteMany,
  EditMany,
  useListQuery,
  useSelection,
} from "@payloadcms/ui";
import { combineWhereConstraints } from "payload/shared";
import { z } from "zod";

import { isNumber, isString } from "../../../../../../lib/value-guards";
import { separateFilterGroups } from "../../../../../cms/tenancy/filter-groups";
import styles from "./grid-bulk-actions.module.css";

import type { ClientCollectionConfig } from "payload";

/**
 * What Payload's list view allows for bulk work on this collection (from its
 * list view props): edit many unless bulk edit is off or drafts are on (that
 * drawer offers Publish, WP7's); delete many with the viewer's delete or
 * trash permission unless bulk delete is off.
 */
export type GridBulkOptions = {
  collection: ClientCollectionConfig;
  disableBulkEdit?: boolean;
  disableBulkDelete?: boolean;
  hasDeletePermission?: boolean;
  hasTrashPermission?: boolean;
};

/**
 * Payload's own bulk actions for the selected documents, inside Core's
 * selection bar. Payload keeps each action's permission checks, confirmation
 * dialog and request; the selection is Payload's `SelectionProvider`, which
 * the grid's row checkboxes drive.
 */
const allAvailableSchema = z.literal("allAvailable");

const deleteManyEntrySchema = z.object({
  deletedCount: z.number().optional().catch(undefined),
});

const deleteManyOutcomeSchema = z.record(
  z.string(),
  deleteManyEntrySchema.optional().catch(undefined),
);

type DeleteManyOutcome = z.infer<typeof deleteManyOutcomeSchema>;

function sumDeletedCount(outcome: DeleteManyOutcome): number {
  let deletedTotal = 0;

  for (const entry of Object.values(outcome)) {
    if (entry && isNumber(entry.deletedCount) && entry.deletedCount > 0) {
      deletedTotal += entry.deletedCount;
    }
  }

  return deletedTotal;
}

export function GridBulkActions({
  bulk,
  onDeleted,
}: {
  bulk: GridBulkOptions;
  onDeleted: () => void;
}) {
  const { count, selectAll, selectedIDs, toggleAll } = useSelection();
  const { query } = useListQuery();
  const where = query?.where ? separateFilterGroups(query.where) : undefined;
  const search = isString(query?.search) ? query.search : undefined;
  const allAvailable = allAvailableSchema.safeParse(selectAll).success;
  const clearSelection = () => toggleAll();

  const canDelete = Boolean(
    bulk.hasDeletePermission || bulk.hasTrashPermission,
  );

  if (!allAvailable && selectedIDs.length === 0) {
    return null;
  }

  const deleteByFilter = allAvailable || Boolean(where);

  const deleteWhere =
    allAvailable || !where
      ? where
      : combineWhereConstraints([{ id: { in: selectedIDs } }, where]);

  const shared = {
    collection: bulk.collection,
    count,
    ids: selectedIDs,
    onSuccess: clearSelection,
    selectAll: allAvailable,
    where,
  };

  return (
    // Phones: tighter gaps (and, in the stylesheet, tighter buttons) keep
    // the four actions and the bar's Clear on one row under the count.
    <div
      data-web-studio-bulk-actions=""
      className={cn(
        styles.actions,
        "flex flex-wrap items-center gap-0.5 sm:gap-2",
      )}
    >
      {bulk.disableBulkEdit === true ||
      Boolean(bulk.collection.versions?.drafts) ? null : (
        <EditMany {...shared} />
      )}
      {!bulk.disableBulkDelete && canDelete ? (
        // Delete reads as the shared Button's destructive variant (the
        // stylesheet restyles only Payload's toggle, not its dialog buttons).
        <span
          data-web-studio-bulk-delete=""
          className={cn(styles.delete, "contents")}
        >
          <DeleteMany
            afterDelete={(result) => {
              const parsed = deleteManyOutcomeSchema.safeParse(result);

              if (!parsed.success || sumDeletedCount(parsed.data) === 0) {
                return;
              }

              clearSelection();
              onDeleted();
            }}
            hasDeletePermission={bulk.hasDeletePermission}
            hasTrashPermission={bulk.hasTrashPermission}
            search={search}
            selections={{
              [bulk.collection.slug]: {
                all: deleteByFilter,
                ids: deleteByFilter ? [] : selectedIDs,
                totalCount: allAvailable ? count : selectedIDs.length,
              },
            }}
            trash={Boolean(bulk.collection.trash)}
            viewType="list"
            where={deleteWhere}
          />
        </span>
      ) : null}
    </div>
  );
}
