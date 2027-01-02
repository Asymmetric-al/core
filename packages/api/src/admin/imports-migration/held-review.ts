import { isDeepStrictEqual } from "node:util";

import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import { planHeldRows } from "./held-review-plan";
import type { HeldReviewPlan } from "./held-review-plan";
import type { HeldRowsResponse } from "./import-answers";
import { columnRights, refusedBy } from "./import-commands";
import type {
  CommandResult,
  ImportCommandPorts,
  ReviewCaller,
} from "./import-commands";
import { readFileValues } from "./import-file-records";
import { withJob } from "./import-job-request";
import type { JobResult } from "./import-job-request";
import { LIVE_IMPORT_OWNERS } from "./import-owners";
import type { ImportOwners, RecordSight } from "./import-owners";
import { createImportRecords } from "./import-records";
import { ADDITION_WORDS } from "./import-words";
import { readSights } from "./record-sight";
import { createReviewRecords, ROWS_AT_ONCE } from "./review-records";
import type { HeldRow, HeldRows, HeldSubmission } from "./review-records";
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
import {
  checkTarget,
  NO_SWITCH_PAUSE,
  staffSwitchReader,
} from "./switch-state";
import { identifier } from "./telemetry";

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

const stopSchema = z.object({
  importId: z.guid(),
  requestId: z.guid(),
  planRevision: z.int32().positive(),
  choice: z.literal("stop"),
});

const bringInSchema = z.object({
  importId: z.guid(),
  operationId: z
    .guid()
    .refine((id) => id !== "00000000-0000-0000-0000-000000000000"),
  planRevision: z.int32().positive(),
  choice: z.literal("bring_in"),
  items: z
    .array(
      z.strictObject({
        row: z.int32().positive(),
        previewId: z.string().regex(/^[a-f0-9]{64}$/u),
      }),
    )
    .min(1)
    .max(PAGE_ROWS)
    .refine(
      (items) => new Set(items.map(({ row }) => row)).size === items.length,
    )
    .transform((items) => items.sort((a, b) => a.row - b.row)),
});

type BringIn = z.output<typeof bringInSchema>;

type ReviewRecords = ReturnType<typeof createReviewRecords>;

type ReviewResult =
  | (Exclude<JobResult, Refused> & { readonly refused: number[] })
  | Refused;

export interface HeldRowsView extends HeldRowsResponse {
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

interface ReviewFields {
  readonly fields: KnownFields;
  readonly closed: ReadonlySet<number>;
  readonly locked: ReadonlySet<string>;
  readonly excluded: ReadonlySet<number>;
}

async function plansFor(
  owners: ImportOwners,
  caller: ReviewCaller,
  request: Pick<z.output<typeof listSchema>, "importId" | "planRevision">,
  { use, required_fields, left_out_fields }: HeldRows,
  seen: readonly SeenRow[],
  rights: ReviewFields,
): Promise<ReadonlyMap<number, HeldReviewPlan>> {
  if (!use || !required_fields || !left_out_fields) {
    return new Map();
  }

  return await planHeldRows(owners, {
    actingPerson: caller.subject,
    importId: request.importId,
    planRevision: request.planRevision,
    use,
    required_fields,
    left_out_fields,
    ...rights,
    sights: new Map(seen.map(({ held, person }) => [held.record_id, person])),
    rows: seen.flatMap(({ held }) => ("effects" in held ? [held] : [])),
  });
}

function rowView(
  { held, person }: SeenRow,
  { fields, closed, locked, excluded }: ReviewFields,
  clear: readonly string[] | undefined,
  plan: HeldReviewPlan | undefined,
): HeldRowsResponse["rows"][number] {
  const { row } = held;
  const labelOf = cellLabels(fields, closed);
  const closedFields = hiddenFieldsIn(held.cells, closed);

  const cells = held.cells.filter(
    ({ field, column }) =>
      !excluded.has(column) &&
      (field === null ||
        (fields.has(field) &&
          !clear?.includes(field) &&
          !locked.has(field) &&
          !closedFields.has(field))),
  );

  const labels = new Map(
    cells.flatMap(({ field, column }) =>
      field === null ? [] : [[field, labelOf(field, column)]],
    ),
  );

  const shown = {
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

  if (held.open) {
    return { ...shown, choices: [], open: held.own ? "own" : "other" };
  }

  if (!plan) {
    return shown;
  }

  if (!plan.eligible) {
    return { ...shown, choices: ["leave_out"], blocked: plan.code };
  }

  return {
    ...shown,
    choices: ["bring_in", "leave_out"],
    changes: plan.changes.map(({ label, now, inYourFile, result, note }) => ({
      label,
      now: now ?? null,
      inYourFile: inYourFile ?? null,
      result: result ?? null,
      note: note ?? null,
    })),
    notes: [...plan.notes],
    replaces: plan.replaces,
    previewId: plan.previewId,
  };
}

async function selectedRows(
  records: ReviewRecords,
  { importId, planRevision }: Pick<BringIn, "importId" | "planRevision">,
  items: readonly { readonly row: number }[],
): Promise<(HeldRows & { readonly changed: boolean }) | Refused> {
  const rows: HeldRow[] = [];
  let first: Omit<HeldRows, "rows"> | undefined;
  let changed = false;
  const batch = 10;

  for (let start = 0; start < items.length; start += batch) {
    const pages = await Promise.all(
      items
        .slice(start, start + batch)
        .map(
          async ({ row }) =>
            await records.readHeld({ importId, planRevision, row }),
        ),
    );

    for (const page of pages) {
      if (page.outcome === "refused") {
        return page.code === "import_not_found"
          ? refuse("held_row_not_found")
          : page;
      }

      const { rows: entries, ...plan } = page;
      const [held] = entries;

      if (
        !held ||
        entries.length !== 1 ||
        held.row !== items[rows.length]?.row
      ) {
        return refuse("held_row_not_found");
      }

      first ??= plan;
      changed ||= !isDeepStrictEqual(first, plan);
      rows.push(held);
    }
  }

  return first ? { ...first, rows, changed } : refuse("held_row_not_found");
}

function submissions(
  { items }: BringIn,
  seen: readonly SeenRow[],
  plans: ReadonlyMap<number, HeldReviewPlan>,
): HeldSubmission[] | Refused {
  const ready: HeldSubmission[] = [];

  for (const [index, { held }] of seen.entries()) {
    const plan = plans.get(held.row);

    if (!plan || !("effects" in held)) {
      return refuse("changed_elsewhere");
    }

    if (!plan.eligible) {
      return refuse(plan.code);
    }

    if (plan.previewId !== items[index]?.previewId) {
      return refuse("changed_elsewhere");
    }

    ready.push({
      row_number: held.row,
      record_id: held.record_id,
      prior_request_id: held.prior_request_id,
      household_rows: held.household_rows,
      changes: plan.pending,
      ...(plan.emailMatch && { email_match: plan.emailMatch }),
      may_replace: plan.replaces > 0,
    });
  }

  return ready;
}

export function createHeldReview({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  switchPause = NO_SWITCH_PAUSE,
  openReview = openImportReview,
}: ImportCommandPorts = {}) {
  const dataTools = createDataToolsAccess(access);

  const recordsFor = ({ subject, assignment }: ReviewCaller) =>
    createReviewRecords(openReview(assignment), subject.tenantId);

  const fieldsFor = async (
    known: ImportOwners,
    caller: ReviewCaller,
    importId: string,
  ): Promise<ReviewFields | Refused> => {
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

    const { fields, closed, locked } = await columnRights(
      { owners: known, found: file },
      subject,
    );

    return {
      fields: new Map(fields.map((field) => [field.key, field])),
      closed,
      locked,
      excluded: new Set([
        ...found.import.columnClears.map(({ column }) => column),
        ...found.import.columnModes.flatMap(({ column, mode }) =>
          mode === "ignore" ? [column] : [],
        ),
      ]),
    };
  };

  const listSeen = async (
    known: ImportOwners,
    caller: ReviewCaller,
    { importId, planRevision, afterRow }: z.output<typeof listSchema>,
    hidden: boolean,
  ): Promise<HeldRowsView | Refused> => {
    const rights = await fieldsFor(known, caller, importId);

    if ("outcome" in rights) {
      return rights;
    }

    const records = recordsFor(caller);
    const wanted = hidden ? 1 : PAGE_ROWS + 1;
    const rows: HeldRowsResponse["rows"] = [];
    let count = 0;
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

      const seen = await seenAmong(known, caller, page.rows);
      count += seen.length;

      if (!hidden && seen.length > 0) {
        const visible = seen.slice(0, PAGE_ROWS - rows.length);

        const plans = await plansFor(
          known,
          caller,
          { importId, planRevision },
          page,
          visible,
          rights,
        );

        rows.push(
          ...visible.map((row) =>
            rowView(row, rights, page.use?.clear, plans.get(row.held.row)),
          ),
        );
      }

      after =
        count < wanted && page.rows.length === ROWS_AT_ONCE
          ? page.rows.at(-1)?.row
          : undefined;
    }

    if (hidden) {
      return {
        outcome: "found",
        rows: [],
        nextAfterRow: null,
        ...((afterRow > 0 || count > 0) && {
          valuesHidden: true as const,
        }),
      };
    }

    return {
      outcome: "found",
      rows,
      nextAfterRow: count > PAGE_ROWS ? (rows.at(-1)?.row ?? null) : null,
    };
  };

  const press =
    <Request, Result>(
      schema: z.ZodType<Request>,
      perform: (
        known: ImportOwners,
        caller: ReviewCaller,
        request: Request,
        records: ReviewRecords,
      ) => Promise<Result>,
    ) =>
    async (
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: Shown = {},
    ): Promise<Result | Refused> => {
      const denied = refusedBy(await dataTools.decideManage(caller.subject));

      if (denied !== undefined) {
        return denied;
      }

      const request = schema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      if (hidden) {
        return refuse("review_hidden");
      }

      if (owners === undefined) {
        return refuse("temporarily_unavailable");
      }

      try {
        return await perform(owners, caller, request.data, recordsFor(caller));
      } catch {
        return refuse("temporarily_unavailable");
      }
    };

  const admit = async (
    caller: ReviewCaller,
    request: BringIn,
    records: ReviewRecords,
    ready: HeldSubmission[],
  ) => {
    const { subject } = caller;
    const { importId, operationId } = request;
    let allowed = false;

    if (ready.some((item) => item.may_replace)) {
      const decision = await dataTools.use(
        subject,
        { key: "imports.replace_values" },
        {
          importId: identifier(importId),
          operationId: identifier(operationId),
        },
      );

      if (!decision.allowed && decision.reason !== "not_held") {
        return refuse("temporarily_unavailable");
      }

      allowed = decision.allowed;
    }

    return await records.bringInHeld(
      request,
      ready.map((item) => ({
        ...item,
        may_replace: item.may_replace && allowed,
      })),
    );
  };

  const bringIn = async (
    known: ImportOwners,
    caller: ReviewCaller,
    request: BringIn,
    records: ReviewRecords,
  ): Promise<ReviewResult> => {
    const { importId, planRevision, items } = request;
    const { subject } = caller;
    const page = await selectedRows(records, request, items);

    if (page.outcome === "refused") {
      return page;
    }

    const seen = await seenAmong(known, caller, page.rows);

    if (seen.length !== items.length) {
      return refuse("held_row_not_found");
    }

    const rights = await fieldsFor(known, caller, importId);

    if ("outcome" in rights) {
      return rights;
    }

    const probe = await records.probeHeld(
      request,
      seen.map(({ held }) => ({
        row_number: held.row,
        record_id: held.record_id,
      })),
    );

    if (probe.outcome === "refused") {
      return probe;
    }

    const submit = async () => {
      if (probe.outcome === "existing") {
        return probe;
      }

      if (
        page.changed ||
        seen.some(
          ({ held }) =>
            held.prior_request_id === undefined ||
            probe.pointers[held.row] !== held.prior_request_id,
        )
      ) {
        return refuse("changed_elsewhere");
      }

      const kind = await checkTarget(
        staffSwitchReader(caller.client),
        subject.tenantId,
        "people_import",
        registry,
      );

      if (!kind.on) {
        return refuse(kind.code);
      }

      if (await switchPause(subject.tenantId)) {
        return refuse("temporarily_unavailable");
      }

      const plans = await plansFor(known, caller, request, page, seen, rights);
      const ready = submissions(request, seen, plans);

      return Array.isArray(ready)
        ? await admit(caller, request, records, ready)
        : ready;
    };

    const saved = await submit();

    if (saved.outcome === "refused") {
      return saved;
    }

    if (
      saved.import.tenantId !== subject.tenantId ||
      saved.import.id !== importId ||
      saved.import.plan?.revision !== planRevision
    ) {
      return refuse("unexpected_failure");
    }

    const asked = new Set(items.map(({ row }) => row));

    return {
      ...withJob(
        saved,
        saved.outcome === "recorded"
          ? {
              type: "import_review",
              id: saved.review_id,
              personId: subject.personId,
              planRevision,
            }
          : undefined,
      ),
      refused: saved.refused.filter((row) => asked.has(row)),
    };
  };

  return {
    async list(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: Shown = {},
    ): Promise<HeldRowsView | Refused> {
      const denied = refusedBy(await dataTools.decideManage(caller.subject));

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

    bringIn: press(bringInSchema, bringIn),

    stop: press(
      stopSchema,
      async (known, caller, request, records): Promise<CommandResult> => {
        const { importId, planRevision, requestId } = request;
        const status = await records.readHeldStatus(importId, planRevision);

        if (status.outcome === "refused") {
          return status.code === "import_not_found"
            ? refuse("held_row_not_found")
            : status;
        }

        const open = status.rows.filter(
          ({ state, code }) => state === "held" && code === null,
        );

        if (status.request_id !== requestId || status.rows.length === 0) {
          return refuse("held_row_not_found");
        }

        const targets = open.length === 0 ? status.rows : open;
        const page = await selectedRows(records, request, targets);

        if (page.outcome === "refused") {
          return page;
        }

        if (
          page.rows.some(
            (held, index) =>
              !held.own ||
              held.review_code === undefined ||
              held.open !==
                (held.state === "held" && held.review_code === null) ||
              held.prior_request_id !== requestId ||
              held.record_id !== targets[index]?.record_id,
          ) ||
          (await seenAmong(known, caller, page.rows)).length !== targets.length
        ) {
          return refuse("held_row_not_found");
        }

        return await records.stopHeldReview(request);
      },
    ),

    leaveOut: press(
      leaveOutSchema,
      async (known, caller, request, records): Promise<CommandResult> => {
        const { operationId, importId, planRevision, row } = request;
        const read = await records.readHeld({ importId, planRevision, row });

        if (read.outcome === "refused") {
          return read;
        }

        const [seen] = await seenAmong(known, caller, read.rows);

        if (seen?.held.row !== row) {
          return refuse("held_row_not_found");
        }

        return seen.held.open
          ? refuse("changed_elsewhere")
          : await records.leaveOutHeld({
              operationId,
              importId,
              planRevision,
              row,
              recordId: seen.held.record_id,
            });
      },
    ),
  };
}
