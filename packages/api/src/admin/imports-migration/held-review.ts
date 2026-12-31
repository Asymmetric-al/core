import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { HeldRowsAnswer } from "./import-answers";
import { columnRights, refusedBy } from "./import-commands";
import type {
  CommandResult,
  ImportCommandPorts,
  ReviewCaller,
} from "./import-commands";
import { readFileValues } from "./import-file-records";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { ImportOwners, RecordSight } from "./import-owners";
import { createImportRecords } from "./import-records";
import { ADDITION_WORDS } from "./import-words";
import { readSights } from "./record-sight";
import { createReviewRecords, ROWS_AT_ONCE } from "./review-records";
import type { HeldRow } from "./review-records";
import {
  asksForNoContact,
  cellLabels,
  hiddenFieldsIn,
  joined,
  PAGE_ROWS,
  shownCells,
} from "./row-cells";
import type { KnownFields } from "./row-cells";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";

const listSchema = z.strictObject({
  importId: z.guid(),
  planRevision: z.int32().positive(),
  afterRow: z.int32().nonnegative().default(0),
});

const leaveOutSchema = z.object({
  importId: z.guid(),
  operationId: z.guid(),
  planRevision: z.int32().positive(),
  row: z.int32().positive(),
  choice: z.literal("leave_out"),
});

export interface HeldRowsView extends HeldRowsAnswer {
  readonly outcome: "found";
}

interface Shown {
  readonly hidden?: boolean;
}

interface SeenRow {
  readonly held: HeldRow;
  readonly person: Extract<RecordSight, { readonly sight: "seen" }>;
}

const seenAmong = async (
  owners: ImportOwners,
  { subject }: ReviewCaller,
  rows: readonly HeldRow[],
): Promise<readonly SeenRow[]> => {
  const sights = await readSights(owners, subject, rows);

  return rows.flatMap((held) => {
    const person = sights.get(held.record_id);

    return person?.sight === "seen" ? [{ held, person }] : [];
  });
};

function rowView(
  { held: { row, cells }, person }: SeenRow,
  fields: KnownFields,
  closed: ReadonlySet<number>,
): HeldRowsAnswer["rows"][number] {
  const labelOf = cellLabels(fields, closed);
  const closedFields = hiddenFieldsIn(cells, closed);

  const labels = new Map(
    cells.flatMap(({ field, column }) =>
      field === null || closedFields.has(field)
        ? []
        : [[field, labelOf(field, column)]],
    ),
  );

  return {
    row,
    cells: shownCells(cells, fields, closed),
    person: {
      label: person.label,
      now: [...labels].map(([field, label]) => ({
        label,
        value: joined(person.now, field) ?? null,
      })),
      ...(asksForNoContact(person) && { note: ADDITION_WORDS.doNotContact }),
    },
  };
}

export function createHeldReview({
  owners = LIVE_IMPORT_OWNERS,
  access,
  openReview = openImportReview,
}: ImportCommandPorts = {}) {
  const { decideManage } = createDataToolsAccess(access);

  const recordsFor = ({ subject, assignment }: ReviewCaller) =>
    createReviewRecords(openReview(assignment), subject.tenantId);

  const listSeen = async (
    known: ImportOwners,
    caller: ReviewCaller,
    { importId, planRevision, afterRow }: z.output<typeof listSchema>,
    hidden: boolean,
  ): Promise<HeldRowsView | Refused> => {
    const { subject, client } = caller;

    const found = await createImportRecords(client, subject.tenantId).read(
      importId,
    );

    if (found.outcome === "refused") {
      return found;
    }

    if (!found.import.prepares || found.import.file === undefined) {
      return refuse("access_refused");
    }

    const file = await readFileValues(
      openReview(caller.assignment),
      subject.tenantId,
      importId,
      found.import.file.id,
    );

    if (file.outcome === "refused") {
      return file;
    }

    if (file.importRevision !== found.import.revision) {
      return refuse("changed_elsewhere");
    }

    const { fields, hidden: closed } = await columnRights(
      { owners: known, found: file },
      subject,
    );

    const records = recordsFor(caller);
    const wanted = hidden ? 1 : PAGE_ROWS + 1;
    const seen: SeenRow[] = [];
    let after: number | undefined = afterRow;

    while (after !== undefined) {
      const page = await records.readHeld({
        importId,
        planRevision,
        afterRow: after,
      });

      if (page.outcome === "refused") {
        return page;
      }

      seen.push(...(await seenAmong(known, caller, page.rows)));

      after =
        seen.length < wanted && page.rows.length === ROWS_AT_ONCE
          ? page.rows.at(-1)?.row
          : undefined;
    }

    if (hidden) {
      return {
        outcome: "found",
        rows: [],
        nextAfterRow: null,
        ...((afterRow > 0 || seen.length > 0) && {
          valuesHidden: true as const,
        }),
      };
    }

    const labeled = new Map(fields.map((field) => [field.key, field]));

    const rows = seen
      .slice(0, PAGE_ROWS)
      .map((row) => rowView(row, labeled, closed));

    return {
      outcome: "found",
      rows,
      nextAfterRow: seen.length > PAGE_ROWS ? (rows.at(-1)?.row ?? null) : null,
    };
  };

  return {
    async list(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: Shown = {},
    ): Promise<HeldRowsView | Refused> {
      const denied = refusedBy(await decideManage(caller.subject));

      if (denied !== undefined) {
        return denied;
      }

      const request = listSchema.safeParse(given).data;

      if (request === undefined) {
        return refuse("request_refused");
      }

      if (owners === undefined) {
        return refuse("temporarily_unavailable");
      }

      try {
        return await listSeen(owners, caller, request, hidden);
      } catch {
        return refuse("temporarily_unavailable");
      }
    },

    async leaveOut(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: Shown = {},
    ): Promise<CommandResult> {
      const denied = refusedBy(await decideManage(caller.subject));

      if (denied !== undefined) {
        return denied;
      }

      const request = leaveOutSchema.safeParse(given).data;

      if (request === undefined) {
        return refuse("request_refused");
      }

      if (hidden) {
        return refuse("review_hidden");
      }

      if (owners === undefined) {
        return refuse("temporarily_unavailable");
      }

      const { operationId, importId, planRevision, row } = request;
      const records = recordsFor(caller);

      try {
        const read = await records.readHeld({ importId, planRevision, row });

        if (read.outcome === "refused") {
          return read;
        }

        const [seen] = await seenAmong(owners, caller, read.rows);

        return seen === undefined
          ? refuse("held_row_not_found")
          : await records.leaveOutHeld({
              operationId,
              importId,
              planRevision,
              row,
              recordId: seen.held.record_id,
            });
      } catch {
        return refuse("temporarily_unavailable");
      }
    },
  };
}
