import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import {
  columnClearsSchema,
  columnModesSchema,
} from "../../../../packages/api/src/admin/imports-migration/column-modes";
import { DATA_TOOLS_KEYS } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import type { DataToolsKey } from "../../../../packages/api/src/admin/imports-migration/data-tools-levels";
import {
  isClearConfirmed,
  needSchema,
} from "../../../../packages/api/src/admin/imports-migration/import-records";
import { DECIDED_TOGETHER } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import { LEASE_LOST } from "../issue-2547/harness";
import type { Answer, RequestRow } from "../issue-2547/harness";
import { memoryWorld as workflowWorld } from "../issue-2547/memory-world";
import { staffTenant } from "../issue-2552/harness";
import type { Arguments } from "../issue-2552/harness";
import { memoryWorld as switchWorld } from "../issue-2552/memory-world";
import {
  isFileJobCommand,
  isUploadCommand,
  memoryFiles,
} from "../issue-2558/memory-files";
import { capturedIn } from "./memory-effects";
import type { Captured } from "./memory-effects";
import { hasManage, heldIn, isOpen, memoryReviews } from "./memory-reviews";
import { FOLLOWED_IMPORT } from "./harness";
import type { StoredActivity, StoredAudit, World } from "./harness";
import {
  columnUse,
  countsOf,
  decide,
  householdRows,
  editRows,
  hasCorrections,
  isChecked,
  NO_CHECK,
  NO_PLAN,
  NOT_PLANNED,
  planChunk,
  peopleIn,
  clearedIn,
  replacedIn,
  planGone,
  recordsOf,
  restores,
  rowsOf,
  clearTargets,
  writesToMatch,
} from "./memory-plan";
import { linkRows, decideHolder } from "./memory-addresses";
import {
  choicesUpTo,
  currentMapping,
  latestVersion,
  optionPage,
  rememberedChoice,
  rememberedColumns,
  stillFits,
  withChoice,
} from "./memory-values";
import type { RememberedMapping } from "./memory-values";
import type {
  RowsInDoubt,
  Plan,
  PlannedImport,
  Reviewed,
  StagedRow,
} from "./memory-plan";
import {
  firstRowWith,
  isWritable,
  earlierLosses,
  leftOutAtConfirm,
  requiredIn,
  mappedFieldsIn,
  restrictionsBy,
  replacedFieldsIn,
  sameFieldsAtConfirm,
  sourceFieldsIn,
  strippedChanges,
  strippedRow,
} from "../issue-2560/memory-rights";
import type { EarlierLoss, LeftOutField } from "../issue-2560/memory-rights";

const text = z.string();
const whole = z.number().int();

const heldSchema = z.object({
  p_dispatch_request_id: text,
  p_fencing_token: whole.optional(),
  p_only_waiting: z.boolean().optional(),
  p_outcomes: z
    .array(
      z.object({
        row_number: whole,
        outcome: z.enum([
          "added",
          "not_added",
          "filled_in",
          "not_filled_in",
          "kept",
        ]),
        reason_code: text.nullable(),
        added_record_id: text.nullable(),
        saved_with_kept: z.boolean().optional(),
        changed: z.boolean().default(false),
        effects: z.json().optional(),
        left_out_fields: z
          .array(text)
          .nullish()
          .transform((fields) => fields ?? null),
      }),
    )
    .default([]),
});

type LeavesOut = (field: string) => boolean;

const samePersonAs = (item: StagedRow | undefined) =>
  item?.relation === "same_source_id" || item?.relation === "same_person"
    ? item.related
    : undefined;

const linkIn = (plan: Plan, leavesOut: LeavesOut) => {
  const source = sourceFieldsIn(plan.content).some(leavesOut);
  const email = leavesOut("email");

  return (item: StagedRow | undefined) =>
    (item?.relation === "same_source_id" && source) ||
    (item?.relation === "same_person" && email)
      ? undefined
      : samePersonAs(item);
};

const mayAsk = ({ planned }: StagedRow) =>
  ["new", "fill_in", "no_change", "kept"].includes(planned);

const isMatchedByHand = ({ planned, reason_code: reason }: StagedRow) =>
  planned !== "new" && reason !== null && reason !== DECIDED_TOGETHER;

const askedOfGroups = (
  plan: Plan,
  counts: (staged: StagedRow) => boolean = mayAsk,
) => {
  const firstOf = ({ personRow, content }: StagedRow) =>
    personRow ?? content.ordinal;

  const asked = restrictionsBy(plan.content, plan.rows.values(), (staged) =>
    counts(staged) ? firstOf(staged) : null,
  );

  return (staged: StagedRow) => asked.get(firstOf(staged)) ?? [];
};

const askedOfNew = (plan: Plan) => {
  const ofGroup = askedOfGroups(plan);

  return (staged: StagedRow | undefined) =>
    staged?.planned === "new" ? ofGroup(staged) : [];
};

const askedOfPeople = (plan: Plan): ReadonlyMap<string, readonly string[]> => {
  const ofGroup = askedOfGroups(
    plan,
    (staged) => mayAsk(staged) && !isMatchedByHand(staged),
  );

  const own = restrictionsBy(plan.content, plan.rows.values(), (staged) =>
    staged.planned === "fill_in" || staged.planned === "kept"
      ? staged.record_id
      : null,
  );

  const restored = new Set(
    [...plan.rows.values()].flatMap((staged) =>
      restores(staged) ? [staged.record_id] : [],
    ),
  );

  const asked = new Map(own);

  for (const staged of plan.rows.values()) {
    const { record_id: person, planned } = staged;

    if (
      person !== null &&
      restored.has(person) &&
      planned !== "new" &&
      mayAsk(staged)
    ) {
      const known = asked.get(person) ?? [];

      asked.set(
        person,
        [...new Set([...known, ...ofGroup(staged)])].toSorted(),
      );
    }
  }

  return asked;
};

const askedIn = (plan: Plan) => {
  const ofPeople = askedOfPeople(plan);
  const ofNew = askedOfNew(plan);

  return (staged: StagedRow) =>
    restores(staged) && staged.record_id !== null
      ? (ofPeople.get(staged.record_id) ?? [])
      : ofNew(staged);
};

const writableIn = (plan: Plan, keys: readonly string[]) => {
  const leftOut = new Set(keys);
  const askedFor = askedIn(plan);

  const mayWrite = (staged: StagedRow) =>
    isWritable(
      plan.content,
      leftOut,
      { ...staged, restores: restores(staged), asked: askedFor(staged) },
      householdRows(plan, staged),
    );

  return {
    ...peopleIn(
      plan,
      mayWrite,
      (key) => leftOut.has(key),
      !sourceFieldsIn(plan.content).some((key) => leftOut.has(key)),
    ),
    not_writable: [...plan.rows.values()].filter(
      (staged) =>
        (staged.planned === "new" || writesToMatch(staged)) &&
        !mayWrite(staged),
    ).length,
  };
};

const NOBODY = {
  new: 0,
  updates: 0,
  replaces: undefined,
  clears: undefined,
};

const ONLY_RUN = [{ key: "imports.run" }];

const placedSchema = z.array(
  z.looseObject({ column: z.number(), field: z.string().nullish() }),
);

const stillPlaced = <
  Item extends { readonly column: number; readonly field: string },
>(
  items: readonly Item[] | null,
  columns: z.input<typeof placedSchema> | Json,
) => {
  const placed = placedSchema.parse(columns);

  const kept = (items ?? []).filter(({ column, field }) =>
    placed.some((each) => each.column === column && each.field === field),
  );

  return kept.length === 0 ? null : kept;
};

const modesFor = (
  { column_modes: modes }: PlannedImport,
  columns: z.input<typeof placedSchema> | Json,
) => stillPlaced(modes, columns);

const needsOf = (plan: Plan) => [
  ...ONLY_RUN,
  ...(replacedIn(plan).length === 0 ? [] : [{ key: "imports.replace_values" }]),
  ...(clearedIn(plan).length === 0 ? [] : [{ key: "imports.clear_values" }]),
];

const HOUR_MS = 3_600_000;

const withoutPlan = ({ row, plans }: Pick<Stored, "row" | "plans">) => {
  const plan = plans.get(row.plan_revision ?? 0);

  return planGone(row, plan && peopleIn(plan));
};

const isOutOfDate = ({ plan_started_at: startedAt }: PlannedImport) =>
  Date.parse(startedAt ?? "") < Date.now() - 24 * HOUR_MS;

const duplicatesSchema = z.array(
  z.object({
    row_number: whole,
    duplicate_id: text.nullable(),
    duplicate_kind: text.nullable(),
    other_record_id: text.nullable(),
  }),
);

const SOURCES = "read_import_chunk_sources";

const JOB_COMMANDS = new Set([
  SOURCES,
  "read_import_unfiled_duplicates",
  "record_import_duplicates",
  "request_waiting_import",
  "read_waiting_import",
  "start_waiting_import",
  "stop_import_job",
  "read_import_job",
  "read_import_chunk",
  "record_import_outcomes",
  "record_import_lost_fields",
  "stop_claimed_import",
  "settle_import_stop",
  "give_up_import",
]);

const UNLEASED = new Set([
  "read_import_job",
  "start_waiting_import",
  "stop_import_job",
]);

const PLAN_COMMANDS = new Set([
  "read_import_plan_job",
  "read_import_plan_chunk",
  "read_import_cell_edits",
  "open_import_plan",
  "stage_import_plan_rows",
  "record_import_plan_rows",
  "finish_import_plan",
  "stop_import_plan",
]);

const NAMESPACE_COMMANDS = new Set([
  "list_imports_source_namespaces",
  "register_imports_source_namespace",
]);

const object = z.record(z.string(), z.json());

interface Held {
  readonly prepares: boolean;
  readonly runs: boolean;
}

const storedFile = (given: Json) => {
  const { file_name: _, header_reads: __, ...file } = object.parse(given);

  return file;
};

const shortPlan = z.object({
  schemaVersion: z.json(),
  rulesVersion: z.json(),
  parserVersion: z.json(),
  target: z.object({
    id: z.json(),
    version: z.json(),
    purpose: z.json(),
    bounds: z.json(),
    workbook: z.json().optional(),
    fields: z.array(
      z.object({ key: text, kind: text, cardinality: z.json().optional() }),
    ),
  }),
  requiredFields: z.json(),
  revisions: z.object({ catalog: z.json(), policy: z.json() }),
  headerRow: whole,
  mapping: z
    .object({ version: text })
    .transform(({ version }) => ({ version, columns: [] })),
  rowCount: whole,
  sourceRef: text,
  encoding: text.optional(),
  separator: text.optional(),
  sheet: z
    .object({ ordinal: whole })
    .transform(({ ordinal }) => ({ ordinal, name: "" }))
    .optional(),
});

const sealedPlan = z.object({ sourceDigest: text });

const shortMapping = (
  mapping: Json,
  person: string,
  choices: Json,
  clearChoices: Json,
) => {
  const clears = columnClearsSchema.nullish().parse(clearChoices);
  const modes = columnModesSchema.nullish().parse(choices);

  const { columns, confirmed } = z
    .object({ columns: z.array(object), confirmed: z.boolean() })
    .parse(mapping);

  return {
    confirmed,
    columns: columns.map((c): z.JSONType => {
      const field = c.field ?? null;
      const rules = acceptedColumn.safeParse(c);

      const selected = modes?.find(
        (entry) => entry.column === c.column && entry.field === field,
      );

      const shown = {
        field,
        ...(confirmed && selected && { mode: selected.mode }),
        ...(confirmed &&
          clears?.some(
            (entry) => entry.column === c.column && entry.field === field,
          ) && { clears: true }),
      };

      if (!confirmed || field === null || !rules.success) {
        return shown;
      }

      const { at, by } = rules.data.rules.override;

      return {
        ...shown,
        override: {
          column: c.column ?? null,
          at: text.parse(at),
          yours: by === person,
        },
      };
    }),
  };
};

const CHECKED = ["file_id", "file_type", "mapping_version"];

const WITHHELD = {
  file_id: null,
  file_name: null,
  file_type: null,
  file_bytes: null,
  mapping_version: null,
  checking_profile_id: null,
  acting_profile_id: null,
};

const only = (from: z.output<typeof object>, keys: readonly string[]) =>
  Object.fromEntries(
    Object.entries(from).filter(([key]) => keys.includes(key)),
  );

const importFor = (
  name: string,
  given: Json,
  { prepares, runs }: Held,
): z.JSONType => {
  const row = object.parse(given);

  if (prepares) {
    const {
      file_sha256: _,
      plan_sha256: __,
      mapped_fields: ___,
      ...shown
    } = row;

    return { ...shown, file_name: null, prepares: true };
  }

  const isReviewed =
    name === "read_data_import" &&
    runs &&
    row.plan_revision !== null &&
    row.confirmed_at === null;

  return {
    ...(name !== "read_data_import" && WITHHELD),
    ...only(row, FOLLOWED_IMPORT),
    ...(isReviewed && only(row, CHECKED)),
    ...(name === "confirm_data_import" && only(row, ["acting_profile_id"])),
    prepares: false,
  };
};

const directAnswer = (
  name: string,
  data: Json,
  person: string,
  held: Held,
): Json => {
  const answer = object.parse(data);
  const { prepares, runs } = held;

  if (answer.import !== undefined && answer.import !== null) {
    answer.import = importFor(name, answer.import, held);
  }

  for (const key of ["file", "upload"]) {
    if (answer[key] !== undefined && answer[key] !== null) {
      const file = object.parse(answer[key]);

      answer[key] =
        prepares || key === "upload"
          ? {
              ...storedFile(file),
              samples: null,
              sheets: null,
              file_sha256: null,
              column_ends: null,
            }
          : only(file, ["state", "row_count"]);
    }
  }

  if (answer.mapping !== undefined && answer.mapping !== null) {
    const {
      confirmed_at: confirmed,
      plan_revision: plan,
      column_modes: modes,
      column_clears: clears,
    } = z
      .object({
        confirmed_at: z.json(),
        plan_revision: z.json(),
        column_modes: z.json().optional(),
        column_clears: z.json().optional(),
      })
      .parse(object.parse(data).import);

    answer.mapping =
      prepares || (runs && plan !== null && confirmed === null)
        ? shortMapping(answer.mapping, person, modes ?? null, clears ?? null)
        : null;
  }

  if (name === "read_data_import" && !prepares && !runs) {
    answer.left_out_fields = [];
  }

  if (
    name === "read_data_import_plan" &&
    text.safeParse(answer.content).success
  ) {
    const plan = shortPlan.parse(JSON.parse(text.parse(answer.content)));

    answer.content =
      prepares || runs
        ? JSON.stringify({ ...plan, decisionsFrom: null, excludedRows: [] })
        : null;
  }

  if (name === "read_data_import_header" && answer.outcome === "found") {
    answer.row_count = object.parse(answer.header ?? {}).rowCount ?? null;
    delete answer.header;
    delete answer.previous;
  }

  if (name === "read_data_import_first_rows" && answer.outcome === "found") {
    answer.rows = z
      .array(z.object({ row: whole, cells: z.array(text) }))
      .parse(answer.rows)
      .map(({ row, cells }) => ({ row, count: cells.length }));
  }

  return answer;
};

const REVIEW_COMMANDS = new Set([
  "read_import_file_values",
  "read_import_duplicates",
  "read_import_people",
  "read_import_people_restrictions",
  "read_import_review_records",
  "read_import_option_values",
  "read_import_review_rows",
  "decide_import_review_rows",
  "decide_import_address_holder",
  "edit_import_problem_rows",
  "read_held_import_rows",
  "leave_out_held_import_row",
  "bring_in_held_import_row",
  "read_held_review_status",
  "stop_held_review",
]);

const CLAIMS = new Set([
  "acquire_workflow_work_claim",
  "release_workflow_work_claim",
]);

const given = (args: JsonObject): Arguments =>
  Object.fromEntries(
    Object.entries(args).flatMap(([name, value]) =>
      value === undefined ? [] : [[name, value]],
    ),
  );

const claimed = ({ p_tenant_id: tenant }: Arguments): Answer => ({
  data: {
    tenant_id: tenant ?? null,
    acquired: true,
    released: true,
    claim_id: randomUUID(),
  },
});

type GivenOutcome = z.output<typeof heldSchema>["p_outcomes"][number];

type RowOutcome = Omit<GivenOutcome, "changed" | "effects"> & {
  readonly changed_record_id: string | null;
};

const PART_SAVED = new Set(["restriction_partly_saved", "row_unfinished"]);

const mayHaveChanged = ({
  outcome,
  saved_with_kept: savedWithKept,
  reason_code: reason,
}: GivenOutcome) =>
  outcome === "filled_in" ||
  (outcome === "kept" && savedWithKept === true) ||
  (outcome === "not_filled_in" && PART_SAVED.has(reason ?? ""));

interface Row extends PlannedImport {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly file_name: string | null;
  readonly file_bytes: number | null;
  readonly source_namespace_id: string | null;
  readonly written_count: number;
  readonly not_written_count: number;
  readonly filled_in_count: number;
  readonly not_filled_in_count: number;
  readonly kept_outcome_count: number;
  readonly kept_saved_count: number;
  readonly moved_to_kept_count: number;
  readonly incomplete_count: number;
  readonly confirmed_by: string | null;
  readonly acting_profile_id: string | null;
  readonly acting_assignment_id: string | null;
  readonly acting_needs: { readonly key: string }[] | null;
  readonly importing_stopped: string | null;
  readonly started_at: string | null;
  readonly finished_at: string | null;
  readonly handed_out_to: number;
  readonly no_result_count: number;
  readonly partly_saved_count: number;
  readonly look_up_requested: boolean;
  readonly part_saved: boolean;
  readonly review_filled_in_count: number;
  readonly review_not_filled_in_count: number;
  readonly review_kept_count: number;
  readonly review_no_change_count: number;
  readonly review_saved: boolean;
  readonly saved_before_resume: boolean;
  readonly file_choice: {
    readonly file_id: string | null;
    readonly read_revision: number | null;
    readonly separator: string | null;
    readonly header_row: number | null;
  } | null;
}

interface ClearStep {
  readonly planRevision: number;
  readonly column: number;
  readonly field: string;
  readonly action: "add" | "confirm" | "take_back";
  readonly values?: number;
}

interface StoredStep {
  readonly step: string;
  readonly kind: string;
  readonly actor: string;
  readonly at: string;
  readonly revision: number;
  readonly operation: string;
  readonly clear?: ClearStep | undefined;
}

const clearsConfirmed = (stored: Stored) => {
  const { row, history } = stored;

  const newest = new Map(
    history.flatMap(({ clear, operation, revision }) =>
      clear?.planRevision === row.plan_revision
        ? [[clear.field, { ...clear, operation, revision }] as const]
        : [],
    ),
  );

  return Object.fromEntries(
    [...newest].flatMap(([field, { action, values, operation, revision }]) =>
      action === "confirm"
        ? [
            [
              field,
              {
                values: values ?? 0,
                operation_id: operation,
                matches_changed:
                  row.confirmed_at === null &&
                  (stored.lastClearChange.get(field) ?? 0) > revision,
              },
            ] as const,
          ]
        : [],
    ),
  );
};

const clearsSince = (
  { history, lastClearChange }: Stored,
  clears: Readonly<Record<string, number>>,
) => {
  const checked = history.findLast(({ step }) => step === "plan_built");

  return Object.fromEntries(
    Object.keys(clears).map((field) => [
      field,
      Math.max(lastClearChange.get(field) ?? 0, checked?.revision ?? 0),
    ]),
  );
};

const savedPart = (stored: Stored) =>
  [...stored.outcomes.values()].some(
    ({ outcome, reason_code: reason }) =>
      outcome === "not_filled_in" && PART_SAVED.has(reason ?? ""),
  );

const READING_IS_CHANGED = {
  outcome: "check_out_of_date",
  reading_changed: true,
};

const REVIEW_TIME_MS = 30 * 24 * HOUR_MS;

const reviewEndsAt = ({ row, firstFinishedAt }: Stored) => {
  const finished = firstFinishedAt ?? row.finished_at;

  const resumed =
    firstFinishedAt !== undefined &&
    (row.status === "importing" || row.status === "stopping");

  return (row.status === "needs_attention" || resumed) &&
    finished !== null &&
    (row.held_count ?? 0) > 0
    ? Date.parse(finished) + REVIEW_TIME_MS
    : Number.POSITIVE_INFINITY;
};

const hasReviewEnded = (stored: Stored) => Date.now() >= reviewEndsAt(stored);

const stillHeld = ({ row, plans }: Stored) =>
  (plans.get(row.plan_revision ?? 0)?.held ?? []).filter(
    (hold) => hold.state === "held" && !isOpen(hold),
  );

const reviewOf = (stored: Stored) => {
  const { row } = stored;
  const endsAt = reviewEndsAt(stored);

  return (row.held_count ?? 0) > row.expired_count + row.reviewed_count &&
    endsAt !== Number.POSITIVE_INFINITY
    ? {
        review_deadline: new Date(endsAt).toISOString(),
        review_ended: hasReviewEnded(stored),
      }
    : { review_deadline: null, review_ended: false };
};

const reversalEndsAt = (from: string) =>
  new Date(Date.parse(from) + REVIEW_TIME_MS).toISOString();

const reversalDeadlineOf = (stored: Stored) => {
  const { row, reviewSavedAt } = stored;

  const wrote =
    row.part_saved ||
    savedPart(stored) ||
    row.written_count + row.filled_in_count + row.kept_saved_count > 0;

  const ended =
    row.status === "done" || (row.status === "needs_attention" && wrote)
      ? row.finished_at
      : null;

  const from = reviewSavedAt ?? ended;

  return from === null ? undefined : reversalEndsAt(from);
};

const datedOnce = (stored: Stored): Stored => {
  let { row } = stored;

  return Object.defineProperty(stored, "row", {
    get: () => row,
    set: (next: Row) => {
      row = next;
      stored.reversalDeadline ??= reversalDeadlineOf(stored);
    },
  });
};

const endedAt = (stored: Stored, moment: string) => {
  const { row, firstFinishedAt, reversalDeadline } = stored;

  if (
    row.finished_at !== null &&
    firstFinishedAt === undefined &&
    reversalDeadline === reversalEndsAt(row.finished_at)
  ) {
    stored.reversalDeadline = reversalEndsAt(moment);
  }

  stored.row = { ...row, finished_at: moment };
};

const summaryOf = (stored: Stored) => {
  const { row, reversalDeadline } = stored;

  const open =
    (row.new_count ?? 0) +
    (row.update_count ?? 0) -
    row.written_count -
    row.not_written_count -
    row.filled_in_count -
    row.not_filled_in_count -
    row.kept_outcome_count;

  const finished = row.finished_at !== null;

  return {
    ...reviewOf(stored),
    finished_at: row.finished_at,
    reversal_deadline: reversalDeadline ?? null,
    outcomes:
      row.confirmed_at === null
        ? null
        : {
            added: row.written_count,
            not_added: row.not_written_count,
            filled_in: row.filled_in_count + row.review_filled_in_count,
            not_filled_in:
              row.not_filled_in_count + row.review_not_filled_in_count,
            kept:
              (row.kept_count ?? 0) -
              (row.update_count ?? 0) +
              (row.fill_in_count ?? 0) +
              row.kept_outcome_count +
              row.review_kept_count,
            left_out:
              (row.left_out_count ?? 0) +
              row.expired_count +
              row.review_left_out_count,
            no_change: (row.no_change_count ?? 0) + row.review_no_change_count,
            held:
              (row.held_count ?? 0) - row.expired_count - row.reviewed_count,
            waiting: finished ? 0 : open,
            partly_saved: row.partly_saved_count,
            no_result: row.no_result_count,
            not_reached: finished
              ? open - row.partly_saved_count - row.no_result_count
              : 0,
          },
  };
};

const peopleChanged = ({ outcomes, reviews, row }: Stored) =>
  [
    ...new Set([
      ...reviews.flatMap((line) =>
        line.plan_revision === row.plan_revision &&
        line.changed &&
        line.matched_record_id
          ? [line.matched_record_id]
          : [],
      ),
      ...[...outcomes.values()].flatMap(
        ({ added_record_id: added, changed_record_id: changed }) =>
          [added, changed].filter((id) => id !== null),
      ),
    ]),
  ].toSorted((one, other) => (one < other ? -1 : 1));

const peoplePage = (stored: Stored, args: Arguments): Json => {
  const after = text.nullable().parse(args.p_after);
  const limit = whole.parse(args.p_limit);

  const people = peopleChanged(stored).filter(
    (id) => after === null || id > after,
  );

  return {
    outcome: "found",
    tenant_id: stored.row.tenant_id,
    people: people.slice(0, limit),
    next_after: people.length > limit ? (people[limit - 1] ?? null) : null,
  };
};

const askedAbout = z.object({
  p_people: z.array(z.guid()).max(1000),
  p_row_numbers: z.array(whole).max(1000),
});

const peopleRestrictions = (
  { row, plans, captured }: Stored,
  args: Arguments,
): Answer => {
  const asked = askedAbout.safeParse(args).data;
  const plan = plans.get(row.plan_revision ?? 0);

  if (asked === undefined) {
    return { code: "22023", message: "refused" };
  }

  if (plan === undefined || row.plan_revision !== args.p_plan_revision) {
    return { data: { outcome: "changed_elsewhere" } };
  }

  const restrictions = askedOfPeople(plan);
  const ofNew = askedOfNew(plan);

  const restoredIn = (person: string) =>
    captured
      .flatMap(({ effects }) =>
        effects.flatMap(({ kind, record_id: id, row_number: number }) =>
          kind === "person_unarchived" && id === person ? [number] : [],
        ),
      )
      .toSorted((one, other) => one - other);

  return {
    data: {
      outcome: "found",
      tenant_id: row.tenant_id,
      rows: [...new Set(asked.p_row_numbers)]
        .toSorted((one, other) => one - other)
        .flatMap((number) => {
          const wanted = ofNew(plan.rows.get(number));

          return wanted.length === 0
            ? []
            : [{ row: number, restrictions: [...wanted] }];
        }),
      people: [...new Set(asked.p_people)].toSorted().flatMap((person) => {
        const told = {
          record_id: person,
          restrictions: [...(restrictions.get(person) ?? [])],
          restored_in: restoredIn(person),
        };

        return told.restrictions.length + told.restored_in.length === 0
          ? []
          : [told];
      }),
    },
  };
};

const NEWEST_LINES = 200;
const NEWEST_DOWNLOADS = 20;

const openCheck = ({ row, checker = "" }: Stored): readonly StoredStep[] =>
  row.checking_started_at === null
    ? []
    : [
        {
          step: "check_asked",
          kind: "check_asked",
          actor: checker,
          at: row.checking_started_at,
          revision: row.revision,
          operation: "",
        },
      ];

const reviewLines = ({ reviews }: Stored) => {
  const lines = new Map<string, StoredStep>();

  for (const made of reviews) {
    const kind =
      made.decision === "leave_out"
        ? "held_rows_left_out"
        : "held_rows_brought_in";

    lines.set(JSON.stringify([made.import_revision, made.actor_id, kind]), {
      step: kind,
      kind,
      actor: made.actor_id,
      at: made.reviewed_at,
      revision: made.import_revision,
      operation: "",
    });
  }

  return [...lines.values()];
};

const isRename = ({ activity }: StoredActivity) => activity === "renamed";

const downloadLines = ({ activity }: Stored) => {
  const lines = new Map<
    string,
    Pick<StoredStep, "actor" | "at" | "revision"> & {
      readonly kind: string;
      readonly firstAt: string;
    }
  >();

  for (const made of activity) {
    if (made.import_revision !== null) {
      const key = JSON.stringify([
        made.import_revision,
        made.actor_id,
        made.activity,
      ]);

      const firstAt = lines.get(key)?.firstAt ?? made.recorded_at;

      lines.delete(key);
      lines.set(key, {
        kind: made.activity,
        actor: made.actor_id,
        at: made.recorded_at,
        firstAt,
        revision: made.import_revision,
      });
    }
  }

  return [...lines.values()].slice(-NEWEST_DOWNLOADS);
};

const exportFacts = z.object({ planRevision: z.number() }).catchall(z.json());

const mappedSchema = z.looseObject({
  confirmed: z.boolean(),
  columns: z.array(
    z.looseObject({
      column: z.number(),
      field: z.string().nullable(),
      restrictionField: z.string().optional(),
    }),
  ),
});

const NOT_MAPPED = { confirmed: false, columns: [] };

export interface Stored extends Reviewed {
  reviewSavedAt?: string;
  firstFinishedAt?: string;
  reversalDeadline?: string | undefined;
  resumeFirst?: number;
  resumePartRows?: number;
  resumeShift?: number;
  renamedAt?: string;
  readonly activity: (StoredActivity & { readonly recorded_at: string })[];
  failedStartToken?: number;
  filingGivenUp?: boolean;
  filingStopped?: "authority_lost";
  row: Row;
  confirmedRevision?: number;
  checker?: string;
  readonly startedBy: string;
  readonly history: StoredStep[];
  readonly lastClearChange: Map<string, number>;
  readonly mappings: JsonObject[];
  readonly outcomes: Map<number, RowOutcome>;
  readonly captured: Captured[];
  readonly recordedIn: Map<number, number>;
  readonly duplicates: Map<number, z.output<typeof duplicatesSchema>[number]>;
  leftOut: Map<string, LeftOutField>;
  readonly earlierLosses: EarlierLoss[];
  omittedRows: ReadonlySet<number>;
}

const hasOpenCorrections = (stored: Stored) => {
  const { row, plans, edits, excluded } = stored;
  const plan = plans.get(row.reviewed_plan_revision ?? 0);

  return (
    edits.length > 0 ||
    excluded.size > 0 ||
    (plan !== undefined &&
      row.edits_set_aside_revision !== row.reviewed_plan_revision &&
      stillFits(stored, plan.mapping) &&
      hasCorrections(plan))
  );
};

const FITTING = new Map([
  ["new", new Set(["added", "not_added"])],
  ["fill_in", new Set(["filled_in", "not_filled_in", "kept"])],
  ["kept", new Set(["not_filled_in", "kept"])],
]);

const NOTHING_WRITTEN = new Set(["not_added", "not_filled_in"]);

function outcomeCounts(
  outcomes: ReadonlyMap<number, RowOutcome>,
  rows: readonly StagedRow[],
) {
  const known = [...outcomes.values()];

  const count = (wanted: string) =>
    known.filter(({ outcome }) => outcome === wanted).length;

  const filledIn = new Set(
    rows.flatMap(({ planned, content }) =>
      planned === "fill_in" ? [content.ordinal] : [],
    ),
  );

  return {
    written_count: count("added"),
    not_written_count: count("not_added"),
    filled_in_count: count("filled_in"),
    not_filled_in_count: count("not_filled_in"),
    kept_outcome_count: count("kept"),
    kept_saved_count: known.filter((each) => each.saved_with_kept).length,
    moved_to_kept_count: known.filter(
      ({ outcome, row_number: row }) => outcome === "kept" && filledIn.has(row),
    ).length,
    incomplete_count: known.filter(
      ({ outcome, reason_code: reason }) =>
        !NOTHING_WRITTEN.has(outcome) && reason !== null,
    ).length,
  };
}

const isToWrite = (staged: StagedRow) =>
  staged.planned === "new" || writesToMatch(staged);

const RUNNING = new Set(["importing", "stopping"]);

const ENDED = new Set(["done", "needs_attention", "stopped", "failed"]);

function jobLinks({ leftOut, outcomes }: Stored, plan: Plan, number: number) {
  const r = plan.rows.get(number);

  if (!r) {
    return {};
  }

  const source = sourceFieldsIn(plan.content).some((key) => leftOut.has(key));
  const email = leftOut.has("email");

  const holder = [...plan.rows.values()].find(
    (item) => item.addressKey === r.addressKey && item.addressState === "holds",
  );

  const address =
    !email && r.addressState && holder
      ? {
          keeps: r.addressState === "holds",
          holder: {
            row: holder.content.ordinal,
            record_id: holder.planned === "new" ? null : holder.record_id,
            source_id: source ? null : holder.source_id,
          },
        }
      : null;

  const repeatOf = linkIn(plan, (key) => leftOut.has(key));

  const repeat = repeatOf(r);
  const links = address ? { address } : {};

  if (repeat === undefined) {
    return links;
  }

  const earlier = outcomes.get(repeat);

  const cameIn =
    earlier?.outcome === "added" ||
    earlier?.reason_code === "same_person_in_file" ||
    [...outcomes].some(
      ([n, o]) =>
        n < number &&
        o.outcome === "added" &&
        repeatOf(plan.rows.get(n)) === repeat,
    );

  return { ...links, repeats: { row: repeat, came_in: cameIn } };
}

const unfiledOf = ({ row, plans, outcomes, duplicates }: Stored) =>
  [...(plans.get(row.plan_revision ?? 0)?.rows ?? [])].flatMap(
    ([number, staged]) => {
      const outcome = outcomes.get(number);

      if (
        staged.relation === "possible_duplicate" &&
        staged.related !== undefined &&
        !duplicates.has(number)
      ) {
        const other = plans
          .get(row.plan_revision ?? 0)
          ?.rows.get(staged.related);

        const before = outcomes.get(staged.related);

        const one =
          outcome?.added_record_id ??
          (staged.planned === "new" ? null : staged.record_id);

        const two =
          before?.added_record_id ??
          (other?.planned === "new" ? null : other?.record_id);

        if (
          one &&
          two &&
          one !== two &&
          (outcome?.added_record_id || before?.added_record_id)
        ) {
          return [
            {
              row: number,
              added_record_id: outcome?.added_record_id ?? two,
              matched_id: outcome?.added_record_id ? two : one,
              reason_code: "same_in_file",
            },
          ];
        }
      }

      return staged.planned === "new" &&
        staged.reason_code !== null &&
        outcome?.outcome === "added" &&
        !duplicates.has(number)
        ? [
            {
              row: number,
              added_record_id: outcome.added_record_id,
              matched_id: staged.record_id,
              reason_code: staged.reason_code,
            },
          ]
        : [];
    },
  );

const memoryColumns = z.array(
  z.object({
    header: z.string(),
    field: z.string().nullable(),
    refused: z.unknown().optional(),
  }),
);

function savedHeaders(
  row: Row,
  sourceId: string | null,
  columns: Json | undefined,
) {
  if (sourceId === null) {
    return null;
  }

  const parsed = memoryColumns.safeParse(columns).data;

  if (
    !parsed ||
    parsed.some(
      ({ header, refused }) =>
        refused !== undefined || /^Column [0-9,]+$/u.test(header),
    )
  ) {
    return null;
  }

  const headers = parsed.map(({ header }) => header);
  const fields = parsed.map(({ field }) => field);
  const { tenant_id: tenantId, kind } = row;

  return {
    key: JSON.stringify([tenantId, kind, sourceId, headers]),
    saved: {
      tenantId,
      kind,
      sourceId,
      headers,
      fields,
      environment: "preview",
    },
  };
}

const sentChoices = z.object({
  mappingOnly: z.literal(true).optional(),
  remembered: z.object({ id: z.guid(), version: whole }).optional(),
  choices: z.literal(true).optional(),
  fileChoice: z.literal(true).optional(),
  resetEdits: z.literal(true).optional(),
  newSource: text.optional(),
  columns: z.array(z.json()).default([]),
});

const asSent = (value: Json): Json => {
  const body = JSON.stringify(value);

  return z.json().parse(JSON.parse(body));
};

const asRead = (columns: Json): Json =>
  z
    .array(z.record(z.string(), z.json()))
    .parse(columns)
    .map(
      ({
        field: _,
        chosen: __,
        reason: ___,
        rules: ____,
        fromAddressService: _____,
        examples: ______,
        found: _______,
        ...column
      }) => column,
    );

const GRACE = "Grace Field";

const newMember = () => ({
  assignmentId: randomUUID(),
  userId: randomUUID(),
});

const acceptedColumn = z.looseObject({
  rules: z.looseObject({ override: z.looseObject({ reason: z.string() }) }),
});

const withAuthor = (columns: Json, by: string): Json =>
  Array.isArray(columns)
    ? columns.map((column) => {
        const { data } = acceptedColumn.safeParse(column);

        return data === undefined
          ? column
          : z.json().parse({
              ...data,
              rules: {
                ...data.rules,
                override: {
                  by,
                  at: "2027-05-01T09:00:00.000Z",
                  ...data.rules.override,
                },
              },
            });
      })
    : columns;

export function memoryWorld(
  A?: string,
  person = randomUUID(),
  member = newMember(),
  staffTime: () => Date = () => new Date(),
): World & Pick<ReturnType<typeof memoryReviews>, "reviewCommitted"> {
  const switches = switchWorld(A);
  const workflows = workflowWorld(switches.A, switches.B);
  const files = memoryFiles(workflows);
  const imports = new Map<string, Stored>();
  const audits: (StoredAudit & { readonly importId: string })[] = [];
  const columnVersions = new Map<string, number>();
  const steps = new Map<string, string>();
  let effectsFail = false;

  const remembered = new Map<string, RememberedMapping>();

  function offered(row: Row, mapping: JsonObject) {
    const saved = savedHeaders(row, row.source_namespace_id, mapping.columns);
    const known = saved ? remembered.get(saved.key) : undefined;
    const latest = known && latestVersion(known);

    if (
      mapping.confirmed === true ||
      saved === null ||
      known === undefined ||
      latest === undefined
    ) {
      return null;
    }

    return {
      ...saved.saved,
      id: known.id,
      version: latest.version,
      fields: [...latest.fields],
    };
  }

  const namespaces = new Map<string, Arguments & { readonly id: string }>();
  const resumptions = new Map<string, { actorId: string; revision: number }>();
  const confirmations = new Set<string>();
  const firstImporter = new Set<string>();
  const turns: Stored[] = [];

  const editReceipts = new Map<
    string,
    {
      request: string;
      revision: number;
      changed: number;
      actor: string;
      action: string;
      importId: string;
    }
  >();

  const people = new Map([
    [switches.A, person],
    [switches.B, randomUUID()],
  ]);

  const staff = new Map([
    [switches.A, member],
    [switches.B, newMember()],
  ]);

  const members = new Map<
    string,
    { readonly tenant: string; readonly userId: string }
  >(
    [...staff].map(([tenant, { assignmentId, userId }]) => [
      assignmentId,
      { tenant, userId },
    ]),
  );

  const profiles = new Map<string, string | undefined>(
    [...staff].map(([tenant, { assignmentId }]) => [
      assignmentId,
      people.get(tenant),
    ]),
  );

  const names = new Map<string, string | null>(
    [...staff.values()].map(({ userId }) => [userId, GRACE]),
  );

  const userOf = (tenant: string) => staff.get(tenant)?.userId ?? "";

  const enlist = (tenant: string, name: string | null) => {
    const colleague = newMember();
    const personId = randomUUID();
    profiles.set(colleague.assignmentId, personId);
    names.set(colleague.userId, name);
    members.set(colleague.assignmentId, { tenant, userId: colleague.userId });

    return () => {
      staff.set(tenant, colleague);
      people.set(tenant, personId);
    };
  };

  const limited = new Map<string, readonly DataToolsKey[]>();

  const heldBy = (assignment: string): Held => {
    const rights = limited.get(assignment) ?? DATA_TOOLS_KEYS;

    return {
      prepares: rights.includes("imports.prepare"),
      runs: rights.includes("imports.run"),
    };
  };

  const answer = (outcome: string, { row }: Stored): Json => ({
    outcome,
    import: { ...row },
  });

  const isOn = async (tenant: string, kind: string) => {
    const trail = await switches.trail();

    return (
      trail.findLast((row) => row.tenant_id === tenant && row.target === kind)
        ?.is_on === true
    );
  };

  const recordStep = (
    stored: Stored,
    operation: string,
    step: string,
    actor = userOf(stored.row.tenant_id),
    kind = step === "file_recorded" &&
    files.isReadAgain(stored.row.file_id, operation)
      ? "file_read_again"
      : step,
  ) => {
    steps.set(operation, stored.row.id);
    stored.history.push({
      step,
      kind,
      actor,
      at: staffTime().toISOString(),
      revision: stored.row.revision,
      operation,
    });
  };

  const change = (
    stored: Stored,
    operation: string,
    step: string,
    changes: Partial<Row>,
    actor?: string,
    kind?: string,
  ) => {
    stored.row = {
      ...stored.row,
      ...changes,
      revision: stored.row.revision + 1,
    };
    recordStep(stored, operation, step, actor, kind);

    return answer("recorded", stored);
  };

  const waitingRequest = async (key: string) => {
    const requests = await workflows.requests();

    return (
      requests.find(
        ({ idempotency_key: known, status }) =>
          known === key && status === "pending",
      )?.id ?? null
    );
  };

  const runningImport = (tenant: string) =>
    [...imports.values()].find(
      ({ row }) => row.tenant_id === tenant && RUNNING.has(row.status),
    );

  const isBusy = (tenant: string): boolean =>
    runningImport(tenant) !== undefined ||
    firstImporter.has(tenant) ||
    heldReviews.active(tenant);

  const isCurrent = (stored: Stored, request: RequestRow) =>
    stored.resumeFirst === undefined ||
    whole.parse(request.context.chunk) >= stored.resumeFirst;

  const stillFiling = async (tenant: string, id?: string, besides?: string) => {
    const requests = await workflows.requests();

    return requests.some((request) => {
      const stored = imports.get(`${tenant}/${request.subject_id}`);

      return (
        stored !== undefined &&
        (id === undefined || stored.row.id === id) &&
        stored.row.id !== besides &&
        ENDED.has(stored.row.status) &&
        stored.row.importing_stopped !== "authority_lost" &&
        !stored.filingGivenUp &&
        request.tenant_id === tenant &&
        request.subject_type === "import" &&
        request.context.planRevision === stored.row.plan_revision &&
        isCurrent(stored, request) &&
        request.status !== "dead_letter" &&
        request.lease_expires_at !== null &&
        unfiledOf(stored).length > 0
      );
    });
  };

  const hasOpenRequest = async (stored: Stored, besides?: string) => {
    const importId = stored.row.id;
    const requests = await workflows.requests();
    const leases = await workflows.leases();

    const isCompleted = ({ context }: RequestRow) =>
      leases.some(
        (lease) =>
          lease.subject_type === "import" &&
          lease.subject_id === importId &&
          lease.plan_revision === context.planRevision &&
          lease.chunk_key === context.chunk &&
          lease.status === "completed",
      );

    return requests.some(
      (each) =>
        !isCompleted(each) &&
        each.id !== besides &&
        each.subject_id === importId &&
        each.subject_type === "import" &&
        isCurrent(stored, each) &&
        (["pending", "processing", "failed"].includes(each.status) ||
          (each.status === "dispatched" && each.lease_expires_at !== null)),
    );
  };

  const leasesOf = async (importId: string) => {
    const leases = await workflows.leases();

    return leases.filter(
      ({ subject_type: type, subject_id: id }) =>
        type === "import" && id === importId,
    );
  };

  const chunkSizeOf = async (importId: string) => {
    const leases = await leasesOf(importId);

    return leases.find(({ chunk_size: size }) => size !== null)?.chunk_size;
  };

  const isBeingWritten = async (stored: Stored) => {
    const leases = await leasesOf(stored.row.id);

    return leases.some(
      ({ status, lease_expires_at: ends, chunk_key: chunk }) =>
        chunk >= (stored.resumeFirst ?? 1) &&
        status === "leased" &&
        Date.parse(ends ?? "") > Date.now(),
    );
  };

  const unknownCount = async ({
    row,
    plans,
    outcomes,
    omittedRows,
  }: Stored) => {
    const size = (await chunkSizeOf(row.id)) ?? 0;
    const planned = plans.get(row.plan_revision ?? 0)?.rows.values() ?? [];

    return [...planned].filter(
      (staged) =>
        isToWrite(staged) &&
        !omittedRows.has(staged.content.ordinal) &&
        staged.position <= row.handed_out_to &&
        staged.position > row.handed_out_to - size &&
        !outcomes.has(staged.content.ordinal),
    ).length;
  };

  const doubtIn = async (stored: Stored): Promise<RowsInDoubt | null> => {
    const { row } = stored;

    if (
      row.finished_at === null ||
      row.partly_saved_count + row.no_result_count === 0
    ) {
      return null;
    }

    const size = (await chunkSizeOf(row.id)) ?? 0;

    const after =
      row.handed_out_to - ((await unknownCount(stored)) > 0 ? size : 0);

    return { after, upTo: after + size };
  };

  const hasUnknownRows = async (stored: Stored) =>
    (await unknownCount(stored)) > 0;

  const oldestWaiting = (tenant: string) =>
    turns.find(
      ({ row }) =>
        row.tenant_id === tenant && row.status === "waiting_to_start",
    );

  const waitsFor = ({ row }: Stored): Json => {
    if (row.status !== "waiting_to_start") {
      return null;
    }

    const running = runningImport(row.tenant_id)?.row;

    if (running !== undefined) {
      return {
        job: "import",
        in_front: "import",
        kind: running.kind,
        started_at: running.started_at,
        started_by: GRACE,
      };
    }

    const none = { kind: null, started_at: null, started_by: null };

    if (heldReviews.active(row.tenant_id)) {
      return { job: "older_import", in_front: "review", ...none };
    }

    if (firstImporter.has(row.tenant_id)) {
      return { job: "first_importer", in_front: "first_importer", ...none };
    }

    return oldestWaiting(row.tenant_id)?.row.id === row.id
      ? null
      : { job: "older_import", in_front: "older_job", ...none };
  };

  const requestNext = async (
    tenant: string,
  ): Promise<RequestRow | undefined> => {
    const waiting = oldestWaiting(tenant);

    if (waiting === undefined || runningImport(tenant) !== undefined) {
      return undefined;
    }

    const requests = await workflows.requests();

    const next = waiting.row;
    const isAsked = await hasOpenRequest(waiting);

    if (isAsked) {
      return undefined;
    }

    const key = `workflow-chunk/import/${next.id}/${next.plan_revision}/1`;

    const isKnown = requests.some(
      ({ idempotency_key: known }) => known === key,
    );

    return await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: next.id },
      idempotencyKey: isKnown ? `${key}/${randomUUID()}` : key,
      context: {
        planRevision: next.plan_revision ?? 0,
        chunk: 1,
        actorId: next.acting_profile_id ?? "",
      },
    });
  };

  const requestLookUp = async (
    stored: Stored,
  ): Promise<RequestRow | undefined> => {
    const { row } = stored;

    if (await hasOpenRequest(stored)) {
      return undefined;
    }

    const size = (await chunkSizeOf(row.id)) ?? 1;

    const chunk =
      Math.max(Math.ceil(row.handed_out_to / size), 1) +
      (stored.resumeShift ?? 0);

    stored.row = { ...row, look_up_requested: true };

    return await workflows.create({
      tenantId: row.tenant_id,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: row.id },
      idempotencyKey: `workflow-chunk/import/${row.id}/${row.plan_revision}/${chunk}/${randomUUID()}`,
      context: {
        planRevision: row.plan_revision ?? 0,
        chunk,
        actorId: row.acting_profile_id ?? "",
      },
    });
  };

  const earlyEnd = (
    { row, outcomes }: Stored,
    code: string | null,
    partSaved: boolean,
  ) => {
    if (row.status === "waiting_to_start") {
      return code === "repeated_failure" ? "failed" : "stopped";
    }

    const hasWritten = [...outcomes.values()].some(
      ({ outcome, saved_with_kept: saved }) =>
        outcome === "kept" ? saved : !NOTHING_WRITTEN.has(outcome),
    );

    if (
      hasWritten ||
      partSaved ||
      row.saved_before_resume ||
      row.review_saved
    ) {
      return "needs_attention";
    }

    return (
      new Map([
        ["cancelled_by_person", "stopped"],
        ["stopped_by_person", "stopped"],
        ["repeated_failure", "failed"],
      ]).get(code ?? "") ?? "needs_attention"
    );
  };

  const endImport = async (
    stored: Stored,
    code: string | null = stored.row.importing_stopped,
    handedOutTo = stored.row.handed_out_to,
    { unsureRows = 0, partRows = 0 } = {},
  ) => {
    const openParts = stored.resumePartRows ?? partRows;
    const partSaved = openParts > 0 || savedPart(stored);

    stored.row = {
      ...stored.row,
      status: earlyEnd(stored, code, partSaved),
      part_saved: partSaved,
      importing_stopped: code,
      handed_out_to: handedOutTo,
      no_result_count: unsureRows,
      partly_saved_count: openParts,
      finished_at: staffTime().toISOString(),
      revision: stored.row.revision + 1,
    };

    const { row } = stored;

    if (
      code !== "authority_lost" &&
      unfiledOf(stored).length > 0 &&
      !(await stillFiling(row.tenant_id, row.id))
    ) {
      const requests = await workflows.requests();

      const chunk =
        1 +
        Math.max(
          0,
          ...requests.flatMap((request) =>
            request.tenant_id === row.tenant_id &&
            request.subject_type === "import" &&
            request.subject_id === row.id &&
            request.context.planRevision === row.plan_revision
              ? [whole.parse(request.context.chunk)]
              : [],
          ),
        );

      const filing = await workflows.create({
        tenantId: row.tenant_id,
        productArea: "imports-migration",
        workflowName: "workflows/chunk.requested",
        subject: { type: "import", id: row.id },
        idempotencyKey: `workflow-chunk/import/${row.id}/${row.plan_revision}/${chunk}`,
        context: {
          planRevision: row.plan_revision ?? 0,
          chunk,
          actorId: row.acting_profile_id ?? "",
        },
      });

      await requestNext(row.tenant_id);

      return filing;
    }

    return await requestNext(row.tenant_id);
  };

  const beginStop = (stored: Stored, code: string) => {
    stored.row = {
      ...stored.row,
      status: "stopping",
      importing_stopped: code,
      revision: stored.row.revision + 1,
    };
  };

  const askToStop = async (
    stored: Stored,
    code: string,
  ): Promise<RequestRow | undefined> => {
    const { row } = stored;

    if (
      code === "authority_lost" &&
      ENDED.has(row.status) &&
      !stored.filingGivenUp &&
      unfiledOf(stored).length > 0 &&
      row.importing_stopped !== code
    ) {
      stored.filingGivenUp = true;
      stored.filingStopped = code;
    }

    if (!["waiting_to_start", "importing"].includes(row.status)) {
      return undefined;
    }

    const isWritten = row.handed_out_to > 0 && (await isBeingWritten(stored));

    if (!isWritten && !(await hasUnknownRows(stored))) {
      return await endImport(stored, code);
    }

    beginStop(stored, code);

    return isWritten ? undefined : await requestLookUp(stored);
  };

  const failureOf = ({ row, filingGivenUp, filingStopped }: Stored) => {
    const code =
      filingGivenUp && !filingStopped
        ? "repeated_failure"
        : row.importing_stopped;

    return row.finished_at !== null &&
      (code === "repeated_failure" || code === "write_not_confirmed")
      ? { failure: { import_id: row.id, code } }
      : {};
  };

  const giveUp = async (stored: Stored): Promise<RequestRow | undefined> => {
    const { row } = stored;

    if (
      !RUNNING.has(row.status) ||
      (await hasOpenRequest(stored)) ||
      (await isBeingWritten(stored))
    ) {
      return undefined;
    }

    const unsureRows = await unknownCount(stored);
    const isUnknown = unsureRows > 0;

    if (isUnknown && !row.look_up_requested) {
      beginStop(stored, row.importing_stopped ?? "repeated_failure");

      return await requestLookUp(stored);
    }

    const other =
      row.status === "importing" ? "repeated_failure" : row.importing_stopped;

    return await endImport(
      stored,
      isUnknown ? "write_not_confirmed" : other,
      undefined,
      { unsureRows },
    );
  };

  const closeGivenUp = async (
    stored: Stored,
    call: RequestRow,
    { p_held_token: held }: Arguments,
  ): Promise<boolean> => {
    const { row } = stored;
    const leases = await leasesOf(row.id);

    const own = leases.find(
      ({ plan_revision: revision, chunk_key: chunk }) =>
        revision === call.context.planRevision && chunk === call.context.chunk,
    );

    const token = z.int().nullable().parse(held);

    const isHeld = ({
      dispatch_request_id: holder,
      fencing_token: fence,
    }: (typeof leases)[number]) => holder === call.id && fence === token;

    const isNewest =
      token === null
        ? own?.dispatch_request_id !== call.id
        : own !== undefined && isHeld(own);

    const isAtWork = leases.some(
      (lease) =>
        lease.status === "leased" &&
        Date.parse(lease.lease_expires_at ?? "") > Date.now() &&
        !isHeld(lease),
    );

    if (
      !isCurrent(stored, call) ||
      call.status === "processing" ||
      (call.status !== "dead_letter" &&
        (!isNewest || own?.status === "completed")) ||
      (!RUNNING.has(row.status) &&
        row.status !== "waiting_to_start" &&
        !(ENDED.has(row.status) && call.status === "dead_letter")) ||
      isAtWork ||
      (await hasOpenRequest(stored, call.id))
    ) {
      return false;
    }

    if (ENDED.has(row.status)) {
      if (
        row.importing_stopped === "authority_lost" ||
        stored.filingGivenUp ||
        unfiledOf(stored).length === 0
      ) {
        return false;
      }

      stored.filingGivenUp = true;

      return true;
    }

    if (row.status === "waiting_to_start") {
      if (call.status !== "dead_letter") {
        if (token !== null) {
          stored.failedStartToken = token;
        }

        return false;
      }

      if (
        call.last_error_code !== "workflow_chunk_abandoned" ||
        own?.dispatch_request_id !== call.id ||
        own.fencing_token !== stored.failedStartToken
      ) {
        return false;
      }

      await endImport(stored, "repeated_failure");

      return true;
    }

    if (["pending", "failed"].includes(call.status)) {
      await workflows.setRequest(call.id, { status: "dispatched" });
    }

    await workflows.rpc("claim_workflow_chunk", {
      p_expected_tenant_id: row.tenant_id,
      p_dispatch_request_id: call.id,
      p_lease_seconds: null,
      p_held_token: token,
      p_stop: true,
    });
    await giveUp(stored);

    return true;
  };

  const picksAnother = (
    { file_id: file, file_choice: pick }: Row,
    mapping: JsonObject,
  ): boolean =>
    pick !== null &&
    pick.file_id === file &&
    pick.read_revision === files.readRevisionOf(file) &&
    ((pick.header_row !== null && pick.header_row !== mapping.header_row) ||
      (pick.separator !== null && pick.separator !== mapping.separator));

  const isReadingChanged = ({ row, mappings }: Stored): boolean => {
    const mapping = mappings[(row.mapping_version ?? 0) - 1];

    return (
      row.confirmed_at === null &&
      mapping?.confirmed === true &&
      picksAnother(row, mapping)
    );
  };

  const request = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json> => {
    const { row, mappings, plans } = stored;

    const keyOf = (revision: number) =>
      `workflow-chunk/import_plan/${row.id}/${revision}/1`;

    if (row.checking_operation_id === operation) {
      return {
        outcome: "existing",
        import: { ...row },
        request_id: await waitingRequest(keyOf(row.checking_revision ?? 0)),
      };
    }

    if (
      row.revision !== args.p_expected_revision ||
      row.confirmed_at !== null ||
      mappings[(row.mapping_version ?? 0) - 1]?.confirmed !== true
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (isReadingChanged(stored)) {
      return READING_IS_CHANGED;
    }

    const actorId = people.get(tenant) ?? "";
    const revision = Math.max(row.last_plan_revision, ...plans.keys()) + 1;
    stored.checker = userOf(tenant);

    stored.row = {
      ...row,
      ...withoutPlan(stored),
      last_plan_revision: revision,
      checking_revision: revision,
      checking_operation_id: operation,
      checking_profile_id: actorId,
      checking_assignment_id: staff.get(tenant)?.assignmentId ?? null,
      checking_started_at: new Date().toISOString(),
      checking_stopped: null,
      revision: row.revision + 1,
    };

    const added = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import_plan", id: row.id },
      idempotencyKey: keyOf(revision),
      context: { planRevision: revision, chunk: 1, actorId },
    });

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request_id: added?.id ?? null,
    };
  };

  const rightsOf = (assignment: string) =>
    limited.get(assignment) ?? DATA_TOOLS_KEYS;

  const heldReviews = memoryReviews({
    imports,
    workflows,
    rights: rightsOf,
    endsAt: reviewEndsAt,
    isOn,
    next: requestNext,
    file: files.describe,
    namespace: (id) => namespaces.get(id) ?? null,
    effectsFail: () => effectsFail,
    busy: async (tenant) =>
      isBusy(tenant) ||
      oldestWaiting(tenant) !== undefined ||
      (await stillFiling(tenant)),
    profile: (tenant, assignment, actor) => {
      const current = members.get(assignment);

      return current?.tenant === tenant && current.userId === actor
        ? profiles.get(assignment)
        : undefined;
    },
  });

  const leaveOutHeld = (
    stored: Stored,
    args: Arguments,
    user: string,
  ): Answer => {
    const { row, plans } = stored;
    const revision = row.plan_revision;
    const operation = text.parse(args.p_operation_id);
    const number = whole.parse(args.p_row_number);

    if (
      row.confirmed_at === null ||
      revision === null ||
      revision !== args.p_plan_revision
    ) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    const reviewed = (outcome: string, reviewedAt: number): Answer => ({
      data: {
        outcome,
        tenant_id: row.tenant_id,
        import: { ...stored.row, revision: reviewedAt },
      },
    });

    if (heldReviews.forOperation(row.tenant_id, operation)) {
      return { code: "22023", message: "operation_id_is_used" };
    }

    const own = stored.reviews.find(
      (made) =>
        made.plan_revision === revision &&
        made.row_number === number &&
        made.actor_id === user &&
        made.decision === "leave_out",
    );

    const owner = [...imports.values()].find(
      ({ row: { tenant_id: tenant }, reviews: made }) =>
        tenant === row.tenant_id &&
        made.some(({ operation_id: known }) => known === operation),
    );

    if (owner !== undefined) {
      return owner === stored && own?.operation_id === operation
        ? reviewed("existing", own.import_revision)
        : { code: "22023", message: "refused" };
    }

    const hold = plans
      .get(revision)
      ?.held.find(
        ({ row_number: held, record_id: id }) =>
          held === number && id === args.p_record_id,
      );

    if (hold === undefined) {
      return { data: { outcome: "held_row_not_found" } };
    }

    if (hold.state === "reviewed") {
      return own === undefined
        ? { data: { outcome: "already_reviewed" } }
        : reviewed("existing", own.import_revision);
    }

    const endsAt = reviewEndsAt(stored);

    if (hold.state === "expired" || Date.now() >= endsAt) {
      return { data: { outcome: "review_time_over" } };
    }

    if (endsAt === Number.POSITIVE_INFINITY) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    if (isOpen(hold)) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    stored.reviews.push({
      plan_revision: revision,
      row_number: number,
      operation_id: operation,
      import_revision: row.revision,
      decision: "leave_out",
      outcome: "left_out",
      actor_id: user,
      reviewed_at: new Date().toISOString(),
    });
    hold.state = "reviewed";
    stored.row = {
      ...row,
      reviewed_count: row.reviewed_count + 1,
      review_left_out_count: row.review_left_out_count + 1,
    };

    return reviewed("recorded", row.revision);
  };

  const recordExport = (args: Arguments): Answer => {
    const found = members.get(text.parse(args.p_membership_id));
    const refused = { code: "22023", message: "refused" };

    if (found === undefined || found.userId !== args.p_actor_user_id) {
      return { code: "42501", message: "refused" };
    }

    const stored = imports.get(
      `${found.tenant}/${text.parse(args.p_resource_id)}`,
    );

    const details = exportFacts.parse(args.p_details);

    const activity =
      args.p_action === "import_rows_downloaded"
        ? "rows_downloaded"
        : "results_downloaded";

    if (
      stored === undefined ||
      details.planRevision !== stored.row.plan_revision ||
      (activity === "results_downloaded" &&
        (stored.row.finished_at === null || peopleChanged(stored).length === 0))
    ) {
      return refused;
    }

    const id = randomUUID();
    audits.push({
      id,
      importId: stored.row.id,
      action: text.parse(args.p_action),
      actor: found.userId,
      facts: details,
      ip_address: null,
      user_agent: null,
    });
    stored.activity.push({
      sequence: stored.activity.length + 1,
      activity,
      operation_id: id,
      actor_id: found.userId,
      import_revision: stored.row.revision,
      recorded_at: new Date().toISOString(),
    });

    return { data: id };
  };

  const review = async (name: string, args: Arguments): Promise<Answer> => {
    const found = members.get(text.parse(args.p_membership_id));

    if (found === undefined || found.userId !== args.p_actor_user_id) {
      return name === "read_import_file_values"
        ? { data: { outcome: "not_found" } }
        : { code: "42501", message: "refused" };
    }

    const { tenant, userId: user } = found;
    const stored = imports.get(`${tenant}/${text.parse(args.p_import_id)}`);

    if (stored === undefined) {
      return { data: { outcome: "not_found" } };
    }

    if (name === "read_import_file_values") {
      return {
        data: await fileValues(stored, { ...args, p_tenant_id: tenant }),
      };
    }

    if (name === "read_import_option_values") {
      return { data: optionPage(stored, args) };
    }

    if (name === "read_import_people") {
      return { data: peoplePage(stored, args) };
    }

    if (name === "read_import_people_restrictions") {
      return peopleRestrictions(stored, args);
    }

    if (name === "read_import_review_rows") {
      return { data: rowsOf(stored, args, user, await doubtIn(stored)) };
    }

    if (name === "read_import_review_records") {
      return { data: recordsOf(stored, args) };
    }

    if (name === "read_import_duplicates") {
      const wanted = z.array(whole).parse(args.p_rows);
      const waiting = await stillFiling(tenant, stored.row.id);

      const unfiled =
        ENDED.has(stored.row.status) && !waiting ? unfiledOf(stored) : [];

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          plan_revision: stored.row.plan_revision,
          waiting,
          unfinished: unfiled.length > 0,
          filing_stopped: stored.filingStopped ?? null,
          unfiled: unfiled.flatMap(({ row }) =>
            wanted.includes(row) ? [row] : [],
          ),
          fitted: wanted.flatMap((number) => {
            const ids = stored.plans
              .get(stored.row.plan_revision ?? 0)
              ?.rows.get(number)?.fitted_record_ids;

            return ids === null || ids === undefined
              ? []
              : [{ row: number, record_ids: [...ids] }];
          }),
          rows: [...stored.duplicates.values()].flatMap(
            ({ row_number: number, ...duplicate }) =>
              wanted.includes(number) && duplicate.duplicate_id !== null
                ? [
                    {
                      ...duplicate,
                      row: number,
                      added_record_id:
                        stored.outcomes.get(number)?.added_record_id ??
                        stored.outcomes.get(
                          stored.plans
                            .get(stored.row.plan_revision ?? 0)
                            ?.rows.get(number)?.related ?? 0,
                        )?.added_record_id ??
                        null,
                    },
                  ]
                : [],
          ),
        },
      };
    }

    if (name.includes("_held_")) {
      if (!hasManage(rightsOf(text.parse(args.p_membership_id)))) {
        return { code: "42501", message: "refused" };
      }

      if (
        stored.row.confirmed_at === null ||
        stored.row.plan_revision !== args.p_plan_revision
      ) {
        return { data: { outcome: "changed_elsewhere" } };
      }

      if (name === "read_held_import_rows") {
        return {
          data: heldIn(
            stored,
            args,
            user,
            Number.isFinite(reviewEndsAt(stored)) && !hasReviewEnded(stored),
          ),
        };
      }

      if (name === "read_held_review_status") {
        return heldReviews.status(stored, user);
      }

      if (name === "stop_held_review") {
        return await heldReviews.stop(stored, args, user);
      }
    }

    if (!(await isOn(tenant, stored.row.kind))) {
      return { data: { outcome: "not_switched_on" } };
    }

    if (name === "bring_in_held_import_row") {
      return await heldReviews.bringIn(stored, args, user);
    }

    if (name === "leave_out_held_import_row") {
      return leaveOutHeld(stored, args, user);
    }

    const operation = text.parse(args.p_operation_id);

    const saved = (
      outcome: string,
      decided: number,
      operationRevision?: number,
    ): Answer => ({
      data: {
        outcome,
        tenant_id: tenant,
        import: { ...stored.row },
        decided,
        changed: decided,
        ...(operationRevision !== undefined && { operationRevision }),
      },
    });

    const changes =
      args.p_action === "replace"
        ? z
            .object({ request: z.json(), cells: z.array(z.json()) })
            .parse(args.p_changes)
        : undefined;

    const fingerprint = JSON.stringify([
      user,
      stored.row.id,
      args.p_plan_revision,
      args.p_expected_revision,
      args.p_action,
      changes?.request ??
        (args.p_action === "undo"
          ? z.object({ undoOperationId: z.guid() }).parse(args.p_changes)
          : args.p_changes),
    ]);

    const stale = {
      data: {
        outcome: "changed_elsewhere",
        changed_at: new Date().toISOString(),
      },
    };

    if (steps.has(operation)) {
      if (name === "edit_import_problem_rows") {
        const receipt = editReceipts.get(operation);

        return receipt?.request === fingerprint
          ? saved("existing", receipt.changed, receipt.revision)
          : stale;
      }

      return saved(
        "existing",
        stored.decisions.filter(({ operation_id: made }) => made === operation)
          .length,
      );
    }

    const plan = stored.plans.get(stored.row.plan_revision ?? 0);

    if (name === "edit_import_problem_rows" && plan !== undefined) {
      if (args.p_action === "undo") {
        const { undoOperationId, closed } = z
          .object({ undoOperationId: z.guid(), closed: z.array(whole) })
          .parse(args.p_changes);

        const prior = editReceipts.get(undoOperationId);

        if (
          !prior ||
          prior.revision !== stored.row.revision ||
          prior.actor !== user ||
          prior.importId !== stored.row.id ||
          !["fix", "replace"].includes(prior.action)
        ) {
          return stale;
        }

        if (stored.lastEdit.some(({ column }) => closed.includes(column))) {
          return { data: { outcome: "column_closed" } };
        }
      }

      const changed = editRows(
        stored,
        plan,
        changes ? { ...args, p_changes: changes.cells } : args,
      );

      if (changed === 0) {
        return {
          data: {
            outcome: "changed_elsewhere",
            changed_at: new Date().toISOString(),
          },
        };
      }

      const dirty = ["fix", "replace", "undo", "restore"].includes(
        text.parse(args.p_action),
      );

      change(
        stored,
        operation,
        "rows_decided",
        {
          ...countsOf(plan),
          ...(dirty && {
            edited_plan_revision: whole.parse(args.p_plan_revision),
          }),
        },
        user,
        text.parse(args.p_action).startsWith("exclude")
          ? undefined
          : "rows_corrected",
      );

      const { revision, id } = stored.row;
      editReceipts.set(operation, {
        request: fingerprint,
        revision,
        changed,
        actor: user,
        action: text.parse(args.p_action),
        importId: id,
      });

      return saved("recorded", changed, revision);
    }

    if (plan === undefined) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    const before = clearTargets(plan);

    const decided =
      name === "decide_import_address_holder"
        ? decideHolder(stored, args, user)
        : decide(stored, args, user);

    if (decided === undefined) {
      return { data: { outcome: "changed_elsewhere" } };
    }

    if (decided === 0) {
      return saved("existing", 0);
    }

    change(stored, operation, "rows_decided", countsOf(plan), user);

    for (const [field, targets] of clearTargets(plan)) {
      if (!isDeepStrictEqual(before.get(field), targets)) {
        stored.lastClearChange.set(field, stored.row.revision);
      }
    }

    return saved("recorded", decided);
  };

  const resume = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json> => {
    const { row, outcomes } = stored;
    const actorId = people.get(tenant) ?? "";
    const previous = resumptions.get(operation);

    if (steps.has(operation)) {
      return steps.get(operation) === row.id &&
        previous?.actorId === actorId &&
        previous?.revision === args.p_expected_revision
        ? { outcome: "existing", import: { ...stored.row }, request: null }
        : { outcome: "changed_elsewhere" };
    }

    if (row.status === "importing") {
      return { outcome: "already_running" };
    }

    if (
      row.status !== "needs_attention" ||
      row.importing_stopped === null ||
      row.plan_revision === null ||
      row.finished_at === null
    ) {
      return { outcome: "already_ended" };
    }

    if (row.revision !== args.p_expected_revision) {
      return { outcome: "changed_elsewhere" };
    }

    const plan = stored.plans.get(row.plan_revision);

    const pending = [...(plan?.rows.values() ?? [])]
      .filter(
        (staged) => isToWrite(staged) && !outcomes.has(staged.content.ordinal),
      )
      .sort((a, b) => a.position - b.position);

    const [first] = pending;

    if (plan?.rows.size !== row.row_count || first === undefined) {
      return { outcome: "rows_no_longer_kept" };
    }

    const size = await chunkSizeOf(row.id);
    const attempts = await workflows.requests();

    let chunk = 2;

    for (const attempt of attempts) {
      if (
        attempt.subject_type === "import" &&
        attempt.subject_id === row.id &&
        attempt.context.planRevision === row.plan_revision
      ) {
        chunk = Math.max(chunk, whole.parse(attempt.context.chunk) + 2);
      }
    }

    const filing = await stillFiling(tenant, undefined, row.id);

    if (stored.row !== row) {
      return { outcome: "already_running" };
    }

    if (isBusy(tenant) || oldestWaiting(tenant) !== undefined || filing) {
      return { outcome: "other_import_running" };
    }

    if (!sameFieldsAtConfirm(stored.leftOut, args.p_left_out_fields)) {
      return { outcome: "changed_elsewhere" };
    }

    stored.firstFinishedAt ??= row.finished_at;

    const lost = earlierLosses(stored.leftOut, Math.max(0, ...outcomes.keys()));
    stored.earlierLosses.push(...lost);

    for (const { field_key: field } of lost) {
      stored.leftOut.delete(field);
    }

    stored.resumeFirst = chunk;
    stored.resumePartRows = row.partly_saved_count;
    stored.resumeShift =
      chunk - Math.ceil(first.position / (size ?? first.position));
    stored.filingGivenUp = false;
    delete stored.filingStopped;
    resumptions.set(operation, { actorId, revision: row.revision });
    change(stored, operation, "import_resumed", {
      status: "importing",
      finished_at: null,
      importing_stopped: null,
      acting_profile_id: actorId,
      acting_assignment_id: staff.get(tenant)?.assignmentId ?? null,
      look_up_requested: false,
      no_result_count: 0,
      partly_saved_count: 0,
      part_saved: false,
      saved_before_resume:
        row.saved_before_resume ||
        row.part_saved ||
        row.written_count + row.filled_in_count + row.kept_saved_count > 0 ||
        savedPart(stored),
    });
    const context = { planRevision: row.plan_revision, chunk, actorId };

    const added = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: row.id },
      idempotencyKey: `workflow-chunk/import/${row.id}/${row.plan_revision}/${chunk}/${operation}`,
      context,
    });

    if (!added) {
      throw new Error("The resume request was not recorded");
    }

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request: { id: added.id, import_id: row.id, context },
    };
  };

  const confirm = async (
    tenant: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json | undefined> => {
    const { row } = stored;
    const firstKey = `workflow-chunk/import/${row.id}/${row.plan_revision}/1`;

    const omitted = z
      .array(z.int().positive())
      .parse(args.p_omitted_rows ?? []);

    const replay =
      confirmations.has(operation) && steps.get(operation) === row.id;

    if (steps.has(operation) && !replay) {
      return undefined;
    }

    if (
      row.plan_revision !== args.p_plan_revision ||
      (row.confirmed_at !== null &&
        !replay &&
        (stored.confirmedRevision !== args.p_expected_revision ||
          !sameFieldsAtConfirm(stored.leftOut, args.p_left_out_fields) ||
          stored.omittedRows.size !== omitted.length ||
          ![...stored.omittedRows].every((number) => omitted.includes(number))))
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (row.confirmed_at !== null) {
      return {
        outcome: "existing",
        import: { ...row },
        request_id:
          row.status === "waiting_to_start" && firstImporter.has(tenant)
            ? null
            : await waitingRequest(firstKey),
      };
    }

    if (row.revision !== args.p_expected_revision) {
      return { outcome: "changed_elsewhere" };
    }

    if (isReadingChanged(stored)) {
      return READING_IS_CHANGED;
    }

    if (isOutOfDate(row)) {
      return { outcome: "check_out_of_date" };
    }

    if (row.needs_fixing_count !== 0) {
      return { outcome: "needs_fixing" };
    }

    if (row.needs_decision_count !== 0) {
      return { outcome: "needs_decision" };
    }

    if ((row.new_count ?? 0) + (row.update_count ?? 0) === 0) {
      return { outcome: "nothing_to_add" };
    }

    const waits =
      oldestWaiting(tenant) !== undefined ||
      isBusy(tenant) ||
      (await stillFiling(tenant));

    if (waits && args.p_may_wait !== true) {
      return { outcome: "other_import_running" };
    }

    const actorId = people.get(tenant) ?? "";

    const leftOut = leftOutAtConfirm(
      stored.plans.get(row.plan_revision ?? 0)?.content ?? "",
      args.p_left_out_fields,
    );

    if (leftOut === undefined) {
      return undefined;
    }

    const planned = stored.plans.get(row.plan_revision ?? 0);
    const confirmed = clearsConfirmed(stored);

    if (
      planned !== undefined &&
      Object.entries(peopleIn(planned).clears ?? {}).some(
        ([field, values]) =>
          values !== 0 &&
          !leftOut.has(field) &&
          !isClearConfirmed(confirmed[field], values),
      )
    ) {
      return { outcome: "clear_not_confirmed" };
    }

    const checkBindings =
      row.source_namespace_id !== null && (row.update_count ?? 0) > 0;

    const writable =
      planned === undefined || (leftOut.size === 0 && !checkBindings)
        ? undefined
        : writableIn(planned, [...leftOut.keys()]);

    if (writable !== undefined && "source_conflict" in writable) {
      return { outcome: "needs_fixing" };
    }

    if (writable !== undefined && writable.new + writable.updates === 0) {
      return { outcome: "nothing_editable" };
    }

    stored.leftOut = new Map(leftOut);
    stored.omittedRows = new Set(omitted);
    confirmations.add(operation);
    stored.confirmedRevision = row.revision;
    change(stored, operation, "import_confirmed", {
      status: waits ? "waiting_to_start" : "importing",
      started_at: waits ? null : new Date().toISOString(),
      confirmed_at: new Date().toISOString(),
      confirmed_by: tenant,
      acting_profile_id: actorId,
      acting_assignment_id: staff.get(tenant)?.assignmentId ?? null,
      acting_needs: planned === undefined ? ONLY_RUN : needsOf(planned),
    });
    files.forget(row.id);
    turns.push(stored);

    if (waits) {
      const next = await requestNext(tenant);

      return {
        outcome: "recorded",
        import: { ...stored.row },
        request_id:
          next?.subject_id === row.id && !firstImporter.has(tenant)
            ? next.id
            : null,
      };
    }

    const added = await workflows.create({
      tenantId: tenant,
      productArea: "imports-migration",
      workflowName: "workflows/chunk.requested",
      subject: { type: "import", id: row.id },
      idempotencyKey: firstKey,
      context: { planRevision: row.plan_revision ?? 0, chunk: 1, actorId },
    });

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request_id: added?.id ?? null,
    };
  };

  const leaseOf = async (
    requestId: string,
    token: number | undefined,
    anyToken = false,
  ) => {
    const leases = await workflows.leases();

    return leases.find(
      (each) =>
        each.dispatch_request_id === requestId &&
        (anyToken || each.fencing_token === token) &&
        each.status === "leased" &&
        Date.parse(each.lease_expires_at ?? "") > Date.now(),
    );
  };

  let lastCommand: Promise<unknown> = Promise.resolve();

  const AUTHORITY_LOST: Answer = { data: { outcome: "authority_lost" } };

  const isProved = (assignmentId: string | null) =>
    assignmentId !== null && members.has(assignmentId);

  const mayCheck = (stored: Stored) => {
    if (isProved(stored.row.checking_assignment_id)) {
      return true;
    }

    stored.row = { ...stored.row, checking_stopped: "authority_lost" };

    return false;
  };

  const holdImport = async (
    stored: Stored,
    call: RequestRow,
    needsLease: boolean,
  ): Promise<"authority_lost" | "ended" | "held" | "replaced"> => {
    const { row } = stored;

    if (
      !isCurrent(stored, call) ||
      call.context.actorId !== row.acting_profile_id ||
      (row.status === "waiting_to_start" &&
        (needsLease || call.status === "dead_letter"))
    ) {
      return "replaced";
    }

    const hasRight = isProved(row.acting_assignment_id);

    if (!hasRight && ENDED.has(row.status)) {
      await askToStop(stored, "authority_lost");
    }

    if (
      ENDED.has(row.status) &&
      (!hasRight ||
        stored.filingGivenUp ||
        (row.importing_stopped !== null &&
          (call.status === "dead_letter" ||
            call.lease_expires_at === null ||
            !(await stillFiling(row.tenant_id, row.id)))))
    ) {
      return "ended";
    }

    if (hasRight) {
      return "held";
    }

    await askToStop(stored, "authority_lost");

    return "authority_lost";
  };

  const startWaiting = async (stored: Stored): Promise<string> => {
    const { row } = stored;

    if (row.status !== "waiting_to_start") {
      return "started";
    }

    if (!(await isOn(row.tenant_id, row.kind))) {
      return "not_switched_on";
    }

    if (isOutOfDate(row)) {
      await askToStop(stored, "check_out_of_date");

      return "check_out_of_date";
    }

    if (isBusy(row.tenant_id) || (await stillFiling(row.tenant_id))) {
      return "other_import_running";
    }

    stored.row = {
      ...row,
      status: "importing",
      started_at: new Date().toISOString(),
    };

    return "started";
  };

  const sourcesOf = ({ row }: Stored, rows: Json[]): Answer => ({
    data: {
      outcome: "found",
      tenant_id: row.tenant_id,
      namespace: namespaces.get(row.source_namespace_id ?? "") ?? null,
      rows,
    },
  });

  const planWork = async (
    name: string,
    args: Arguments,
    { id, context, subject_id: subject, tenant_id: tenant }: RequestRow,
  ): Promise<Answer> => {
    const stored = imports.get(`${tenant}/${subject}`);

    if (stored === undefined) {
      return { data: { outcome: "not_found" } };
    }

    if (name === "read_import_plan_job" || name === "stop_import_plan") {
      if (!isChecked(stored, context)) {
        return { data: { outcome: "replaced" } };
      }

      if (!mayCheck(stored)) {
        return AUTHORITY_LOST;
      }

      if (name === "stop_import_plan") {
        stored.row = {
          ...stored.row,
          checking_stopped: text.parse(args.p_code),
        };

        return { data: { outcome: "stopped", tenant_id: tenant } };
      }

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          acting_profile_id: stored.row.checking_profile_id,
        },
      };
    }

    const lease = await leaseOf(id, whole.parse(args.p_fencing_token));

    if (lease === undefined) {
      return LEASE_LOST;
    }

    if (!isChecked(stored, context)) {
      return { data: { outcome: "replaced" } };
    }

    if (!mayCheck(stored)) {
      return AUTHORITY_LOST;
    }

    if (name === SOURCES) {
      return sourcesOf(stored, []);
    }

    if (name !== "finish_import_plan") {
      return planChunk(
        name,
        stored,
        { chunk: lease.chunk_key, size: lease.chunk_size ?? 0 },
        args,
      );
    }

    const { row } = stored;
    const revision = row.checking_revision ?? 0;
    const plan = stored.plans.get(revision);

    if (
      plan === undefined ||
      plan.rows.size !== plan.count ||
      [...plan.rows.values()].some(({ planned }) => planned === "checking")
    ) {
      return {
        code: "23514",
        message: "imports_migration_plan_is_incomplete",
      };
    }

    if (!linkRows(stored, plan)) {
      return {
        data: { outcome: "too_many_rows_at_address", tenant_id: tenant },
      };
    }

    change(
      stored,
      row.checking_operation_id ?? "",
      "plan_built",
      {
        ...countsOf(plan),
        ...NO_CHECK,
        status: "ready_to_review",
        plan_revision: revision,
        reviewed_plan_revision: revision,
        plan_started_at: row.checking_started_at,
      },
      stored.checker,
    );

    return {
      data: { outcome: "finished", tenant_id: tenant, row_count: plan.count },
    };
  };

  const givenUpStarts = async (limit: number) => {
    const requests = await workflows.requests();
    const latest = new Map<string, (typeof requests)[number]>();

    for (const asked of requests) {
      if (asked.subject_type === "import") {
        latest.set(asked.subject_id, asked);
      }
    }

    const found = new Map<string, string>();

    for (const asked of latest.values()) {
      if (
        asked.status === "dead_letter" &&
        Date.parse(asked.dead_letter_at ?? asked.created_at) >=
          Date.now() - 30 * 86_400_000
      ) {
        found.set(asked.tenant_id, asked.id);
      }
    }

    const reviews = requests
      .filter(
        (asked) =>
          asked.subject_type === "import_review" &&
          asked.product_area === "imports-migration" &&
          asked.workflow_name === "workflows/chunk.requested" &&
          asked.status === "dead_letter" &&
          Date.parse(asked.dead_letter_at ?? asked.created_at) >=
            Date.now() - 30 * 86_400_000,
      )
      .toSorted(
        (a, b) =>
          b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id),
      );

    const places = new Map<string, number>();

    const starts = [...found].map(([tenant_id, request_id]) => ({
      tenant_id,
      request_id,
      place: 1,
    }));

    for (const { tenant_id, id } of reviews) {
      const place = (places.get(tenant_id) ?? 0) + 1;
      places.set(tenant_id, place);
      starts.push({ tenant_id, request_id: id, place });
    }

    return starts
      .toSorted((a, b) => a.place - b.place)
      .slice(0, Math.max(0, limit))
      .map(({ tenant_id, request_id }) => ({ tenant_id, request_id }));
  };

  const expireHeld = async (args: Arguments): Promise<Answer> => {
    const tenant = text.parse(args.p_expected_tenant_id);
    const requests = await workflows.requests();

    if (
      !requests.some(
        ({ id, tenant_id: owner }) =>
          id === args.p_dispatch_request_id && owner === tenant,
      )
    ) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const limit = whole.min(1).max(1000).safeParse(args.p_limit);

    if (!limit.success) {
      return { code: "22023", message: "refused" };
    }

    const [due] = [...imports.values()]
      .filter(
        (stored) =>
          stored.row.tenant_id === tenant &&
          hasReviewEnded(stored) &&
          stillHeld(stored).length > 0,
      )
      .toSorted((one, other) => reviewEndsAt(one) - reviewEndsAt(other));

    if (due === undefined) {
      return { data: { outcome: "nothing_due", tenant_id: tenant } };
    }

    const moved = stillHeld(due).slice(0, limit.data);

    for (const hold of moved) {
      hold.state = "expired";
    }

    due.row = {
      ...due.row,
      expired_count: due.row.expired_count + moved.length,
    };

    return {
      data: {
        outcome: "expired",
        tenant_id: tenant,
        import_id: due.row.id,
        rows: moved.length,
      },
    };
  };

  let lastReview: Promise<unknown> = Promise.resolve();

  const inOrder = (command: () => Promise<Answer>) => {
    const next = lastReview.then(command);
    lastReview = next.catch(() => undefined);

    return next;
  };

  const work = async (
    name: string,
    args: Arguments,
  ): Promise<Answer | undefined> => {
    if (name === "expire_held_import_rows") {
      return await inOrder(() => expireHeld(args));
    }

    if (
      [
        "read_held_review",
        "settle_held_review",
        "give_up_held_review",
      ].includes(name)
    ) {
      return await inOrder(() => heldReviews.worker(name, args));
    }

    if (REVIEW_COMMANDS.has(name)) {
      return name.includes("_held_")
        ? await inOrder(() => review(name, args))
        : await review(name, args);
    }

    if (name === "record_export_audit") {
      return recordExport(args);
    }

    if (name === "list_given_up_import_starts") {
      return { data: await givenUpStarts(whole.parse(args.p_limit)) };
    }

    if (
      name !== "read_job_imports_switches" &&
      !JOB_COMMANDS.has(name) &&
      !PLAN_COMMANDS.has(name) &&
      !isFileJobCommand(name)
    ) {
      return undefined;
    }

    const held = heldSchema.parse(args);
    const requests = await workflows.requests();

    const call = requests.find(({ id }) => id === held.p_dispatch_request_id);

    if (
      call === undefined ||
      ([
        "read_waiting_import",
        "start_waiting_import",
        "stop_import_job",
        "request_waiting_import",
        "stop_claimed_import",
        "settle_import_stop",
        "give_up_import",
      ].includes(name) &&
        call.tenant_id !== args.p_expected_tenant_id)
    ) {
      return { data: { outcome: "unknown_anchor" } };
    }

    const tenant = call.tenant_id;

    if (name === "read_job_imports_switches") {
      const states = await switches.backend("service", name, {
        p_dispatch_request_id: switches.requests.get(tenant) ?? "",
      });

      return "code" in states ? { ...states, message: "" } : states;
    }

    if (isFileJobCommand(name)) {
      const beforeClaim =
        name === "stop_import_file_read" && held.p_fencing_token === undefined;

      const lease = await leaseOf(call.id, held.p_fencing_token, beforeClaim);

      if (beforeClaim && lease !== undefined) {
        return { data: { outcome: "replaced" } };
      }

      return files.worker(
        name,
        args,
        call,
        (importId) => imports.get(`${tenant}/${importId}`)?.row,
        lease !== undefined,
        isProved,
      );
    }

    if (
      name === "request_waiting_import" &&
      call.subject_type === "import_review"
    ) {
      return await inOrder(() => heldReviews.worker(name, args));
    }

    const isCheck = call.subject_type === "import_plan";

    if (name !== SOURCES && PLAN_COMMANDS.has(name) !== isCheck) {
      return { data: { outcome: "not_found" } };
    }

    if (isCheck) {
      return await planWork(name, args, call);
    }

    const stored = imports.get(`${tenant}/${call.subject_id}`);

    if (stored === undefined || stored.row.confirmed_at === null) {
      return { data: { outcome: "not_found" } };
    }

    const { row, plans, outcomes } = stored;

    if (name === "request_waiting_import") {
      if (
        ENDED.has(row.status) &&
        call.status === "dead_letter" &&
        !requests.some(
          (next) =>
            next.subject_type === "import" &&
            next.subject_id === row.id &&
            next.created_at > call.created_at,
        ) &&
        (await closeGivenUp(stored, call, { p_held_token: null }))
      ) {
        return {
          data: {
            tenant_id: tenant,
            outcome: "nothing_to_request",
            ...failureOf(stored),
          },
        };
      }

      const running = runningImport(tenant);

      const next =
        (running && (await giveUp(running))) ?? (await requestNext(tenant));

      return {
        data: {
          tenant_id: tenant,
          ...(running && failureOf(running)),
          ...(next === undefined
            ? { outcome: "nothing_to_request" }
            : { outcome: "requested", request: next }),
        },
      };
    }

    if (name === "read_waiting_import") {
      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          is_waiting: row.status === "waiting_to_start",
          is_filing: await stillFiling(tenant, row.id),
          is_stopping: row.status === "stopping",
          has_ended:
            ["stopped", "failed"].includes(row.status) ||
            (row.status === "needs_attention" &&
              row.importing_stopped !== null),
        },
      };
    }

    if (name === "give_up_import") {
      const closed = await closeGivenUp(stored, call, args);

      return {
        data: {
          outcome: closed ? "given_up" : "unchanged",
          ...(closed && failureOf(stored)),
          tenant_id: tenant,
        },
      };
    }

    if (UNLEASED.has(name)) {
      const outcome = await holdImport(stored, call, false);

      if (outcome === "replaced") {
        return { data: { outcome } };
      }

      const { status } = stored.row;

      if (name === "start_waiting_import") {
        return {
          data: {
            outcome:
              outcome === "held" || status === "stopping"
                ? await startWaiting(stored)
                : outcome,
            tenant_id: tenant,
          },
        };
      }

      if (name === "stop_import_job") {
        if (
          held.p_only_waiting === true &&
          outcome === "held" &&
          status !== "waiting_to_start"
        ) {
          return { data: { outcome: "unchanged", tenant_id: tenant } };
        }

        await askToStop(stored, text.parse(args.p_code));

        const closed = (await stillFiling(tenant, row.id))
          ? "filing"
          : "stopped";

        return {
          data: {
            outcome: stored.row.status === "stopping" ? "stopping" : closed,
            tenant_id: tenant,
          },
        };
      }

      return {
        data: {
          outcome:
            outcome === "held" || status === "stopping" ? "found" : outcome,
          is_stopping: status === "stopping",
          tenant_id: tenant,
          acting_profile_id: row.acting_profile_id,
          acting_needs:
            stored.row.finished_at === null
              ? stored.row.acting_needs
              : ONLY_RUN,
          profile_id: "staff-import",
          profile_version: "1",
          waiting:
            status === "waiting_to_start"
              ? {
                  upload: files.describe(row.file_id),
                  mapping_version: row.mapping_version,
                  content: plans.get(row.plan_revision ?? 0)?.content ?? "",
                  is_out_of_date: isOutOfDate(row),
                }
              : null,
        },
      };
    }

    const lease = await leaseOf(call.id, held.p_fencing_token);

    if (lease === undefined) {
      return LEASE_LOST;
    }

    const outcome = await holdImport(stored, call, true);
    const isStopping = stored.row.status === "stopping";

    const isLooked = [
      "read_import_chunk",
      "record_import_outcomes",
      "record_import_lost_fields",
      "stop_claimed_import",
      "settle_import_stop",
    ].includes(name);

    if (
      outcome !== "held" &&
      !(outcome === "authority_lost" && isStopping && isLooked)
    ) {
      return { data: { outcome } };
    }

    const size = lease.chunk_size ?? 0;
    const from = (lease.chunk_key - 1 - (stored.resumeShift ?? 0)) * size;

    const plan = plans.get(row.plan_revision ?? 0);

    if (plan === undefined) {
      return { data: { outcome: "not_found" } };
    }

    const planned = [...plan.rows.values()].filter(
      (staged) =>
        !ENDED.has(row.status) &&
        staged.position > from &&
        staged.position <= from + size &&
        isToWrite(staged),
    );

    if (name === "stop_claimed_import") {
      await askToStop(stored, text.parse(args.p_code));

      return {
        data: {
          outcome: stored.row.status === "stopping" ? "stopping" : "stopped",
          tenant_id: tenant,
        },
      };
    }

    if (name === "settle_import_stop") {
      if (isStopping) {
        const isSure = z.boolean().parse(args.p_is_sure);
        const unsureRows = whole.parse(args.p_unsure_rows);
        const partRows = whole.parse(args.p_part_rows);
        const openRows = await unknownCount(stored);
        const isUnknown = openRows > 0;
        const counted = unsureRows + partRows;

        if (
          (isSure && isUnknown && stored.row.handed_out_to !== from + size) ||
          unsureRows < 0 ||
          partRows < 0 ||
          counted > openRows ||
          (isSure ? unsureRows > 0 : counted === 0)
        ) {
          return { code: "22023", message: "refused" };
        }

        await endImport(
          stored,
          isUnknown && !isSure ? "write_not_confirmed" : undefined,
          isUnknown && isSure ? from : undefined,
          { unsureRows, partRows },
        );
      }

      return {
        data: {
          outcome: "settled",
          tenant_id: tenant,
          reason: stored.row.importing_stopped,
          is_filing: await stillFiling(tenant, row.id),
        },
      };
    }

    if (name === SOURCES) {
      return sourcesOf(
        stored,
        planned.flatMap(
          ({
            content: { ordinal, effects },
            source_id: sourceId,
            decision,
            reason_code: reason,
            fitted_record_ids: fitted,
          }) =>
            outcomes.has(ordinal) || stored.omittedRows.has(ordinal)
              ? []
              : [
                  {
                    row: ordinal,
                    ...jobLinks(stored, plan, ordinal),
                    source_id: sourceFieldsIn(plan.content).some(
                      (key) =>
                        stored.leftOut.has(key) &&
                        effects.some(({ field }) => field === key),
                    )
                      ? null
                      : sourceId,
                    separate_from:
                      decision === "add_as_new" && fitted !== null
                        ? [...fitted]
                        : null,
                    chosen:
                      decision === "use_match" &&
                      reason !== "address_from_service",
                  },
                ],
        ),
      );
    }

    if (name === "read_import_unfiled_duplicates") {
      const unfiled = unfiledOf(stored);

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          more: unfiled.length > size,
          rows: unfiled.slice(0, size),
        },
      };
    }

    if (name === "record_import_duplicates") {
      const filed = duplicatesSchema.parse(args.p_duplicates);
      const due = new Set(unfiledOf(stored).map((each) => each.row));

      if (
        !filed.every(
          ({ row_number: number }) =>
            due.has(number) || stored.duplicates.has(number),
        )
      ) {
        return { code: "22023", message: "refused" };
      }

      for (const duplicate of filed) {
        if (!stored.duplicates.has(duplicate.row_number)) {
          stored.duplicates.set(duplicate.row_number, duplicate);
        }
      }

      return { data: { outcome: "recorded", tenant_id: tenant } };
    }

    if (name === "read_import_chunk") {
      if (
        stored.row.status === "importing" &&
        from < (row.row_count ?? 0) &&
        row.handed_out_to < from + size
      ) {
        delete stored.resumePartRows;
        stored.row = { ...stored.row, handed_out_to: from + size };
      }

      const askedFor = askedIn(plan);

      return {
        data: {
          outcome: "found",
          tenant_id: tenant,
          row_count: row.row_count,
          is_stopping: isStopping,
          is_filing: ENDED.has(stored.row.status),
          row_offset: from,
          resuming: stored.resumeFirst !== undefined,
          is_replay: row.handed_out_to >= from + size,
          plan_revision: row.plan_revision,
          confirmed_on: row.confirmed_at?.slice(0, 10) ?? null,
          use: columnUse(plan),
          clears_confirmed:
            clearedIn(plan).length === 0 ? null : clearsConfirmed(stored),
          left_out_fields: [...stored.leftOut.keys()],
          lost_fields: [...stored.leftOut.values()].flatMap((left) =>
            left.reason_code === "right_ended" ? [left.field_key] : [],
          ),
          lost_before:
            lease.chunk_key === stored.resumeFirst
              ? stored.earlierLosses.map((left) => ({
                  field: left.field_key,
                  first_row: left.first_row,
                }))
              : [],
          required_fields: requiredIn(plan.content),
          rows: planned.flatMap<Json>((staged) => {
            if (
              outcomes.has(staged.content.ordinal) ||
              staged.position > stored.row.handed_out_to
            ) {
              return [];
            }

            if (stored.omittedRows.has(staged.content.ordinal)) {
              return [
                {
                  omitted: true,
                  ordinal: staged.content.ordinal,
                  planned: staged.planned,
                },
              ];
            }

            const handed = {
              ordinal: staged.content.ordinal,
              ...strippedRow(
                plan.content,
                stored.leftOut,
                staged.content,
                askedFor(staged),
              ),
              has_source_id: staged.source_id !== null,
              planned: staged.planned,
              household_rows: householdRows(plan, staged),
            };

            return [
              z.json().parse(
                staged.planned === "new"
                  ? handed
                  : {
                      ...handed,
                      record_id: staged.record_id,
                      record_revision: staged.record_revision,
                      fitted_record_ids: staged.fitted_record_ids,
                      ...strippedChanges(stored.leftOut, staged.changes ?? []),
                      restores: restores(staged),
                    },
              ),
            ];
          }),
        },
      };
    }

    const matchOf = (wanted: number) => {
      const staged = plan.rows.get(wanted);

      return staged === undefined || staged.planned === "new"
        ? null
        : staged.record_id;
    };

    if (
      (!RUNNING.has(stored.row.status) &&
        (stored.row.finished_at === null || held.p_outcomes.length > 0)) ||
      held.p_outcomes.some(
        ({ row_number: number, outcome: happened, left_out_fields: leftOut }) =>
          leftOut !== null &&
          ((happened !== "added" &&
            !(
              ["filled_in", "kept"].includes(happened) &&
              plan.rows.get(number)?.addressState === "shares"
            )) ||
            leftOut.join(",") !== "email"),
      ) ||
      !held.p_outcomes.every(
        ({
          row_number: wanted,
          outcome: happened,
          reason_code: reason,
          added_record_id: added,
        }) =>
          planned.some(
            (staged) =>
              staged.content.ordinal === wanted &&
              (!stored.omittedRows.has(wanted) ||
                (NOTHING_WRITTEN.has(happened) &&
                  reason === "changed_since_check" &&
                  added === null)) &&
              staged.position <= row.handed_out_to &&
              FITTING.get(staged.planned)?.has(happened) === true,
          ),
      ) ||
      held.p_outcomes.some(
        (each) =>
          each.changed &&
          (!mayHaveChanged(each) || matchOf(each.row_number) === null),
      )
    ) {
      return { code: "22023", message: "refused" };
    }

    const isLost = stored.row.importing_stopped === "authority_lost";
    const before = outcomes.size;

    const fresh = held.p_outcomes.filter(
      ({ row_number: number, outcome: happened }) =>
        !outcomes.has(number) && (!isLost || !NOTHING_WRITTEN.has(happened)),
    );

    const captures = fresh.map((each) => {
      const staged = plan.rows.get(each.row_number);

      return capturedIn(
        {
          ...each,
          record_id: each.added_record_id ?? matchOf(each.row_number),
          changes: staged?.changes ?? [],
          restores: staged !== undefined && restores(staged),
        },
        "import",
        stored.row.confirmed_by ?? "",
      );
    });

    if (captures.includes(null)) {
      return { code: "22023", message: "refused" };
    }

    if (effectsFail && fresh.length > 0) {
      return { code: "XX000", message: "effects" };
    }

    stored.captured.push(...captures.filter((each) => each !== null));

    for (const { changed, effects: _, ...recorded } of fresh) {
      const { row_number: number, outcome: happened } = recorded;

      outcomes.set(number, {
        ...recorded,
        changed_record_id:
          changed || happened === "filled_in" ? matchOf(number) : null,
      });

      stored.recordedIn.set(number, lease.chunk_key);
    }

    if (!isLost && name === "record_import_lost_fields") {
      const due = planned.filter(
        ({ content }) => !outcomes.has(content.ordinal),
      );

      for (const key of z.array(text).parse(args.p_fields)) {
        const first = firstRowWith(due, key);

        if (first !== undefined && !stored.leftOut.has(key)) {
          stored.leftOut.set(key, {
            field_key: key,
            reason_code: "right_ended",
            first_row: first,
          });
        }
      }
    }

    const counts = outcomeCounts(outcomes, [...plan.rows.values()]);

    const isDone =
      counts.not_written_count === 0 &&
      counts.not_filled_in_count === 0 &&
      counts.incomplete_count === 0 &&
      row.left_out_count === 0 &&
      row.held_count === 0;

    const isFinished =
      outcomes.size === (row.new_count ?? 0) + (row.update_count ?? 0);

    const ended = isDone ? "done" : "needs_attention";

    if (outcomes.size > before) {
      stored.row = {
        ...stored.row,
        ...counts,
        revision: stored.row.revision + 1,
        status: isFinished ? ended : stored.row.status,
        finished_at: isFinished ? staffTime().toISOString() : null,
        importing_stopped: isFinished ? null : stored.row.importing_stopped,
      };

      if (isFinished) {
        await requestNext(tenant);
      }
    }

    const chunkRows = [...plan.rows.values()].filter(
      ({ position, content }) =>
        position > from &&
        position <= from + size &&
        (stored.resumeFirst === undefined ||
          stored.recordedIn.get(content.ordinal) === lease.chunk_key),
    );

    const inChunk = (wanted: RowOutcome["outcome"]) =>
      chunkRows.filter(
        ({ content }) => outcomes.get(content.ordinal)?.outcome === wanted,
      ).length;

    return {
      data: {
        outcome: "recorded",
        tenant_id: tenant,
        status: stored.row.status,
        chunk_counts: {
          added: inChunk("added"),
          not_added: inChunk("not_added"),
          filled_in: inChunk("filled_in"),
          not_filled_in: inChunk("not_filled_in"),
          kept: inChunk("kept"),
        },
        written_count: counts.written_count,
        not_written_count: counts.not_written_count,
      },
    };
  };

  const endByPerson = async (
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Promise<Json> => {
    const { row } = stored;
    const isCancel = args.p_wish === "cancel";
    const code = isCancel ? "cancelled_by_person" : "stopped_by_person";

    if (
      steps.has(operation) ||
      (row.importing_stopped === code && ENDED.has(row.status)) ||
      (!isCancel && row.status === "stopping")
    ) {
      return { outcome: "existing", import: { ...row }, request: null };
    }

    if (ENDED.has(row.status)) {
      return { outcome: "already_ended" };
    }

    if (
      !RUNNING.has(row.status) &&
      (row.status !== "waiting_to_start" || !isCancel)
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (
      isCancel &&
      (row.handed_out_to > 0 || row.saved_before_resume || row.review_saved)
    ) {
      return { outcome: "has_started_saving" };
    }

    const next = isCancel
      ? await endImport(stored, code)
      : await askToStop(stored, code);

    recordStep(
      stored,
      operation,
      isCancel ? "import_cancelled" : "import_stop_asked",
    );

    return {
      outcome: "recorded",
      import: { ...stored.row },
      request:
        next === undefined
          ? null
          : {
              id: next.id,
              import_id: next.subject_id,
              context: next.context,
            },
    };
  };

  const discardDates = (stored: Stored) => {
    const { row, history } = stored;
    const latest = history.findLast(({ step }) => step !== "plan_built");
    const discarded = row.status === "discarded";

    const changedAt = Math.max(
      Date.parse(latest?.at ?? "") || 0,
      Date.parse(row.checking_started_at ?? "") || 0,
      Date.parse(row.plan_started_at ?? "") || 0,
      Date.parse(lastRenameOf(stored)?.renamed_at ?? "") || 0,
    );

    return {
      discard_at:
        !discarded && row.confirmed_at === null
          ? new Date(changedAt + 14 * 24 * HOUR_MS).toISOString()
          : null,
      discarded_at: discarded ? (latest?.at ?? null) : null,
      expired: latest?.step === "draft_expired",
    };
  };

  const lastRenameOf = ({ activity, renamedAt }: Stored) => {
    const last = activity.findLast(isRename);

    return last === undefined || !renamedAt
      ? null
      : {
          version: last.sequence,
          renamed_at: renamedAt,
          renamed_by_name: names.get(last.actor_id) ?? null,
        };
  };

  const rename = (
    args: Arguments,
    stored: Stored,
    operation: string,
    actor: string,
  ): Json | undefined => {
    const { activity } = stored;
    const name = text.parse(args.p_name);

    const known = [...imports.values()]
      .flatMap((entry) => entry.activity.map((renamed) => ({ entry, renamed })))
      .find(({ renamed }) => renamed.operation_id === operation);

    if (
      known !== undefined &&
      (known.entry !== stored ||
        known.renamed.actor_id !== actor ||
        !isRename(known.renamed) ||
        (known.renamed === activity.findLast(isRename) &&
          stored.row.name !== name))
    ) {
      return undefined;
    }

    if (
      (known?.renamed.sequence ?? args.p_expected_name_version) !==
      (activity.findLast(isRename)?.sequence ?? 0)
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (known !== undefined || stored.row.name === name) {
      return answer("existing", stored);
    }

    stored.row = { ...stored.row, name };
    stored.renamedAt = staffTime().toISOString();
    activity.push({
      sequence: activity.length + 1,
      activity: "renamed",
      operation_id: operation,
      actor_id: actor,
      import_revision: null,
      recorded_at: stored.renamedAt,
    });

    return answer("recorded", stored);
  };

  const proposedSource = (
    tenant: string,
    wanted: Record<"installation" | "mode" | "source_system", Json>,
  ) => {
    const known = [...namespaces.values()].find(
      (each) =>
        each.tenant_id === tenant &&
        each.source_system === wanted.source_system &&
        each.installation === wanted.installation &&
        each.mode === wanted.mode,
    );

    const namespace = known ?? {
      id: randomUUID(),
      tenant_id: tenant,
      environment: "preview",
      ...wanted,
    };

    return {
      outcome: known === undefined ? "registered" : "existing",
      namespace,
    };
  };

  const edit = (
    name: string,
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Json | undefined => {
    const { row, mappings } = stored;

    if (
      row.revision !== args.p_expected_revision ||
      row.confirmed_at !== null
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (name === "record_data_import_file") {
      stored.edits = [];
      stored.lastEdit = [];
      stored.excluded.clear();

      return change(stored, operation, "file_recorded", {
        ...withoutPlan(stored),
        ...NO_CHECK,
        status: row.status === "draft" ? "checking_file" : row.status,
        file_id: text.parse(args.p_file_id),
        file_name: text.parse(args.p_file_name),
        file_type: text.parse(args.p_file_type),
        file_bytes: whole.parse(args.p_file_bytes),
        column_clears: null,
        mapping_version: null,
      });
    }

    if (name === "record_data_import_value") {
      const next = withChoice(stored, args);

      if (!next) {
        return { outcome: "not_found" };
      }

      if (next === currentMapping(stored)) {
        return answer("existing", stored);
      }

      const saved = savedHeaders(
        row,
        text.nullable().parse(next.rememberedSource ?? row.source_namespace_id),
        next.columns,
      );

      const prior = saved && remembered.get(saved.key);
      const version = prior && rememberedChoice(prior, stored, next);

      if (saved && prior && version) {
        remembered.set(saved.key, {
          ...prior,
          usedBy: userOf(row.tenant_id),
          usedAt: staffTime().toISOString(),
          versions: [...prior.versions, version],
        });
      }

      mappings.push(next);

      return change(stored, operation, "value_saved", {
        ...withoutPlan(stored),
        mapping_version: mappings.length,
      });
    }

    const sent = sentChoices.safeParse(args.p_columns).data;

    if (sent?.fileChoice) {
      const choice = {
        file_id: row.file_id,
        read_revision: files.readRevisionOf(row.file_id),
        separator: text.nullable().parse(args.p_separator ?? null),
        header_row: whole.nullable().parse(args.p_header_row ?? null),
      };

      return isDeepStrictEqual(choice, row.file_choice)
        ? answer("existing", stored)
        : change(stored, operation, "file_choice_saved", {
            file_choice: choice,
          });
    }

    const added =
      sent?.newSource === undefined
        ? undefined
        : proposedSource(row.tenant_id, {
            source_system: sent.newSource,
            installation: "main",
            mode: "live",
          });

    const source =
      added?.namespace.id ??
      text.nullable().parse(args.p_source_namespace_id ?? null);

    if (
      !added &&
      source !== null &&
      namespaces.get(source)?.tenant_id !== row.tenant_id
    ) {
      return { outcome: "source_not_found" };
    }

    const sheet = files.sheetOf(row.file_id);

    if ((sheet === null) === ((args.p_separator ?? null) === null)) {
      throw new Error("A mapping has a separator or a sheet");
    }

    const isConfirmed = args.p_confirmed === true;
    const isChoice = isConfirmed || sent?.choices === true;
    const known = mappings[(row.mapping_version ?? 0) - 1];

    const columns = asSent(
      withAuthor(
        sent?.columns ?? args.p_columns ?? null,
        people.get(row.tenant_id) ?? "",
      ),
    );

    const unconfirmedNamespace = sent?.choices
      ? (source ?? row.source_namespace_id)
      : null;

    const identity = sent?.mappingOnly ? null : source;
    const namespaceId = isConfirmed ? identity : unconfirmedNamespace;

    const isSame =
      known !== undefined &&
      !sent?.resetEdits &&
      known.header_row === args.p_header_row &&
      known.separator === (args.p_separator ?? null) &&
      known.text_encoding === (args.p_text_encoding ?? null) &&
      known.sheet === (sheet?.ordinal ?? null) &&
      (isChoice
        ? isDeepStrictEqual(known.columns, columns) &&
          row.source_namespace_id === namespaceId &&
          (!sent?.mappingOnly || known.rememberedSource === source) &&
          (known.confirmed === true || !isConfirmed)
        : isDeepStrictEqual(asRead(known.columns ?? []), asRead(columns)));

    if (isSame) {
      return !isChoice && picksAnother(row, known)
        ? change(stored, operation, "header_confirmed", { file_choice: null })
        : answer("existing", stored);
    }

    if (hasOpenCorrections(stored) && !sent?.resetEdits) {
      return undefined;
    }

    const saved = isConfirmed ? savedHeaders(row, source, columns) : null;
    const offer = sent?.remembered;
    const prior = saved ? remembered.get(saved.key) : undefined;

    const version =
      saved !== null &&
      savedHeaders(row, source, known?.columns)?.key === saved.key
        ? rememberedColumns(prior, stored, {
            columns,
            mapping: mappings.length + 1,
            offer,
          })
        : undefined;

    if (offer && (added || version === undefined)) {
      return { outcome: "changed_elsewhere" };
    }

    if (added) {
      namespaces.set(added.namespace.id, added.namespace);
    }

    if (saved && version) {
      const id = prior?.id ?? randomUUID();

      remembered.set(saved.key, {
        id,
        name: prior?.name ?? `People import ${id.slice(0, 8)}`,
        sequence: prior?.sequence ?? 0,
        sourceId: saved.saved.sourceId,
        tenantId: row.tenant_id,
        usedBy: userOf(row.tenant_id),
        usedAt: staffTime().toISOString(),
        versions: [...(prior?.versions ?? []), version],
      });
    }

    stored.edits = [];
    stored.lastEdit = [];
    stored.excluded.clear();
    mappings.push({
      file_id: row.file_id,
      version: mappings.length + 1,
      header_row: args.p_header_row ?? null,
      separator: args.p_separator ?? null,
      text_encoding: args.p_text_encoding ?? null,
      sheet: sheet?.ordinal ?? null,
      sheet_name: sheet?.name ?? null,
      columns,
      confirmed: isConfirmed,
      ...(prior && version && { accepted: choicesUpTo(prior, version.parent) }),
      ...(sent?.mappingOnly && { rememberedSource: source }),
    });

    if (isChoice) {
      columnVersions.set(operation, mappings.length);
    }

    const reviewedSheetName = (record: Stored): string | null => {
      const plan = record.plans.get(record.row.reviewed_plan_revision ?? 0);

      const mapping =
        plan?.mapping === null || plan?.mapping === undefined
          ? undefined
          : record.mappings[plan.mapping - 1];

      return text.nullable().catch(null).parse(mapping?.sheet_name);
    };

    const previousSheet = reviewedSheetName(stored);
    const currentSheet = sheet?.name ?? null;

    const differentSheet =
      currentSheet !== null &&
      previousSheet !== null &&
      currentSheet !== previousSheet;

    const nextReviewed =
      row.source_namespace_id === namespaceId && !differentSheet
        ? row.reviewed_plan_revision
        : null;

    const unconfirmedStep = sent?.choices
      ? "columns_saved"
      : "header_confirmed";

    return change(
      stored,
      operation,
      isConfirmed ? "columns_confirmed" : unconfirmedStep,
      {
        ...withoutPlan(stored),
        ...NO_CHECK,
        ...(!isChoice && { file_choice: null }),
        column_modes: known === undefined ? null : modesFor(row, columns),
        column_clears:
          known === undefined ? null : stillPlaced(row.column_clears, columns),
        mapping_version: mappings.length,
        source_namespace_id: namespaceId,
        reviewed_plan_revision: nextReviewed,
        ...(sent?.resetEdits && {
          edits_set_aside_revision: row.reviewed_plan_revision,
        }),
        ...(nextReviewed === null && { replaced_counts: null }),
      },
    );
  };

  const modeReceipts = new Map<string, string>();

  const setMode = (
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Json | undefined => {
    const { row, mappings } = stored;

    const choice = JSON.stringify([
      row.id,
      userOf(row.tenant_id),
      args.p_expected_revision,
      args.p_plan_revision,
      args.p_column,
      args.p_mode,
    ]);

    if (steps.has(operation)) {
      return modeReceipts.get(operation) === choice
        ? answer("existing", stored)
        : undefined;
    }

    const number = whole.parse(args.p_column);

    const mode = z.enum(["fill_empty", "replace", "ignore"]).parse(args.p_mode);

    const columns = mappedSchema.parse(
      mappings[(row.mapping_version ?? 0) - 1] ?? NOT_MAPPED,
    );

    const chosen = columns.confirmed
      ? columns.columns.find(({ column }) => column === number)
      : undefined;

    if (
      row.revision !== args.p_expected_revision ||
      row.plan_revision === null ||
      row.plan_revision !== args.p_plan_revision ||
      row.checking_revision !== null ||
      row.confirmed_at !== null ||
      chosen === undefined ||
      chosen.field === null
    ) {
      return { outcome: "changed_elsewhere" };
    }

    if (mode !== "fill_empty" && chosen.restrictionField !== undefined) {
      return {
        outcome:
          mode === "ignore" ? "column_always_used" : "column_cannot_replace",
      };
    }

    const known = modesFor(row, columns.columns) ?? [];

    const before = known.find(({ column }) => column === number)?.mode;

    if ((before ?? "fill_empty") === mode) {
      return answer("existing", stored);
    }

    const kept = known.filter(
      (each) =>
        each.column !== number &&
        !(each.mode === "replace" && each.field === chosen.field),
    );

    const next = [
      ...kept,
      ...(mode === "fill_empty"
        ? []
        : [{ column: number, field: chosen.field, mode }]),
    ].toSorted((one, other) => one.column - other.column);

    modeReceipts.set(operation, choice);

    return change(stored, operation, "columns_confirmed", {
      column_modes: next.length === 0 ? null : next,
      edited_plan_revision: row.plan_revision,
    });
  };

  const clearReceipts = new Map<string, string>();

  const setClear = (
    args: Arguments,
    stored: Stored,
    operation: string,
  ): Json | undefined => {
    const { row, mappings, plans } = stored;

    const choice = JSON.stringify([
      row.id,
      userOf(row.tenant_id),
      args.p_expected_revision,
      args.p_plan_revision,
      args.p_column,
      args.p_action,
      args.p_values ?? null,
    ]);

    if (steps.has(operation)) {
      return clearReceipts.get(operation) === choice
        ? answer("existing", stored)
        : undefined;
    }

    const number = whole.parse(args.p_column);
    const action = z.enum(["add", "confirm", "take_back"]).parse(args.p_action);
    const values = whole.positive().nullish().parse(args.p_values) ?? undefined;

    if ((action === "confirm") !== (values !== undefined)) {
      return undefined;
    }

    const columns = mappedSchema.parse(
      mappings[(row.mapping_version ?? 0) - 1] ?? NOT_MAPPED,
    );

    const chosen = columns.confirmed
      ? columns.columns.find(({ column }) => column === number)
      : undefined;

    if (
      row.revision !== args.p_expected_revision ||
      row.plan_revision === null ||
      row.plan_revision !== args.p_plan_revision ||
      row.checking_revision !== null ||
      row.confirmed_at !== null ||
      chosen === undefined ||
      chosen.field === null
    ) {
      return { outcome: "changed_elsewhere" };
    }

    const { field } = chosen;

    if (action !== "take_back" && chosen.restrictionField !== undefined) {
      return { outcome: "column_cannot_clear" };
    }

    const known = stillPlaced(row.column_clears, columns.columns) ?? [];
    const clears = known.some(({ column }) => column === number);
    const plan = plans.get(row.plan_revision);

    if (
      action === "confirm" &&
      (!clears ||
        row.edited_plan_revision === row.plan_revision ||
        plan === undefined ||
        peopleIn(plan).clears?.[field] !== values)
    ) {
      return { outcome: "changed_elsewhere" };
    }

    const isSo = {
      add: clears,
      take_back: !clears,
      confirm: isClearConfirmed(clearsConfirmed(stored)[field], values),
    }[action];

    if (isSo) {
      return answer("existing", stored);
    }

    const next = [
      ...known.filter((each) => each.column !== number && each.field !== field),
      ...(action === "add" ? [{ column: number, field }] : []),
    ].toSorted((one, other) => one.column - other.column);

    clearReceipts.set(operation, choice);

    const saved = change(
      stored,
      operation,
      "columns_confirmed",
      action === "confirm"
        ? {}
        : {
            column_clears: next.length === 0 ? null : next,
            edited_plan_revision: row.plan_revision,
          },
      undefined,
      `clear_${action}`,
    );

    const last = stored.history.pop();

    if (last === undefined) {
      throw new Error("The step was not recorded");
    }

    stored.history.push({
      ...last,
      clear: {
        planRevision: row.plan_revision,
        column: number,
        field,
        action,
        ...(values !== undefined && { values }),
      },
    });

    return saved;
  };

  const historyOf = (stored: Stored, viewer: string): Json => {
    const done = [...stored.history, ...openCheck(stored)];

    for (const line of reviewLines(stored)) {
      const before = done.findLastIndex(
        ({ revision, at }) =>
          revision < line.revision ||
          (revision === line.revision && at <= line.at),
      );

      done.splice(before + 1, 0, line);
    }

    const merged: ((typeof done)[number] & { firstAt: string })[] = [];

    for (const each of done) {
      const last = merged.at(-1);

      if (last?.kind === each.kind && last.actor === each.actor) {
        merged[merged.length - 1] = { ...each, firstAt: last.firstAt };
      } else {
        merged.push({ ...each, firstAt: each.at });
      }
    }

    return [...merged.slice(-NEWEST_LINES), ...downloadLines(stored)]
      .toSorted(
        (one, other) =>
          one.revision - other.revision || one.at.localeCompare(other.at),
      )
      .map(({ kind, actor, at, firstAt, revision }) => ({
        kind,
        name: names.get(actor) ?? null,
        yours: actor === viewer,
        first_at: firstAt,
        last_at: at,
        revision,
      }));
  };

  const shownStatus = async ({ row }: Stored) => {
    if (
      row.plan_revision !== null ||
      !["checking_file", "ready_to_review"].includes(row.status)
    ) {
      return row.status;
    }

    const isChecking =
      row.checking_revision !== null && row.checking_stopped === null;

    return !isChecking && (await files.isEnded(row.file_id))
      ? "draft"
      : "checking_file";
  };

  const read = async (
    name: string,
    args: Arguments,
    stored: Stored,
  ): Promise<Json> => {
    const { row, mappings, plans } = stored;

    if (name === "read_data_import") {
      const plan = plans.get(row.plan_revision ?? 0);

      const isCounted =
        row.confirmed_at === null &&
        row.needs_fixing_count === 0 &&
        row.needs_decision_count === 0;

      const mapping = mappings[(row.mapping_version ?? 0) - 1];

      const {
        replaces = null,
        clears = null,
        ...counted
      } = plan === undefined ? NOBODY : peopleIn(plan);

      const planNeeds = plan === undefined ? null : needsOf(plan);

      return {
        outcome: "found",
        import: { ...row },
        ...summaryOf(stored),
        people_saved:
          row.finished_at !== null && peopleChanged(stored).length > 0,
        rows_kept: row.finished_at !== null && (plan?.rows.size ?? 0) > 0,
        started_by_name: names.get(stored.startedBy) ?? null,
        history: historyOf(stored, userOf(row.tenant_id)),
        ...discardDates(stored),
        last_rename: lastRenameOf(stored),
        shown_status: await shownStatus(stored),
        time_zone: "Asia/Bangkok",
        stopped_for: row.importing_stopped === "authority_lost" ? GRACE : null,
        people: isCounted && plan !== undefined ? counted : null,
        needs: row.confirmed_at === null ? planNeeds : row.acting_needs,
        replaces: row.confirmed_at === null ? replaces : null,
        clears: row.confirmed_at === null ? clears : null,
        clears_since:
          row.confirmed_at === null && clears !== null
            ? clearsSince(stored, clears)
            : null,
        clears_confirmed:
          row.confirmed_at === null && clears !== null
            ? clearsConfirmed(stored)
            : null,
        waits_for: waitsFor(stored),
        reading_changed: isReadingChanged(stored),
        check_opened: plans.has(row.checking_revision ?? 0),
        mapping: mapping
          ? {
              ...mapping,
              environment: "preview",
              remembered: offered(row, mapping) ?? null,
              has_edits: hasOpenCorrections(stored),
            }
          : null,
        left_out_fields: [
          ...[...stored.leftOut.values()].filter(
            ({ first_row: at }) => at === null,
          ),
          ...stored.earlierLosses,
          ...[...stored.leftOut.values()].filter(
            ({ first_row: at }) => at !== null,
          ),
        ].map((left) => ({ last_row: null, ...left })),
        ...(row.status === "needs_attention" && {
          resume_fields: plan ? mappedFieldsIn(plan.content) : [],
          resume_replaces: plan ? replacedFieldsIn(plan.content) : [],
        }),
      };
    }

    if (name === "read_data_import_plan") {
      const plan = plans.get(whole.parse(args.p_plan_revision));

      return row.status === "discarded" || plan === undefined
        ? { outcome: "not_found" }
        : {
            outcome: "found",
            content:
              row.confirmed_at === null &&
              row.plan_revision === args.p_plan_revision
                ? plan.content
                : null,
          };
    }

    const planned = plans.get(row.plan_revision ?? 0)?.rows.values() ?? [];

    return {
      outcome: "found",
      rows: [...planned]
        .filter(
          ({ planned: group, content }) =>
            group === "needs_fixing" &&
            content.ordinal > whole.parse(args.p_after_row),
        )
        .slice(0, whole.parse(args.p_limit))
        .map(({ content }) => ({
          ordinal: content.ordinal,
          problems: content.problems.map(({ code, column, field }) => ({
            code,
            column,
            field,
          })),
        })),
    };
  };

  const run = async (
    name: string,
    args: Arguments,
  ): Promise<Json | undefined> => {
    const tenant = text.parse(args.p_tenant_id);
    const operation = text.safeParse(args.p_operation_id).data ?? "";

    if (name === "read_remembered_mappings") {
      const search = text.parse(args.p_search).toLowerCase();

      const own = [...remembered.values()].filter(
        (entry) => entry.tenantId === tenant,
      );

      const list = own
        .flatMap((entry) => {
          const source = namespaces.get(entry.sourceId);
          const system = text.parse(source?.source_system);

          if (
            !entry.name.toLowerCase().includes(search) &&
            !system.replaceAll("_", " ").includes(search)
          ) {
            return [];
          }

          return [
            {
              id: entry.id,
              name: entry.name,
              sequence: entry.sequence,
              version: latestVersion(entry)?.version ?? 0,
              used_by: names.get(entry.usedBy) ?? null,
              used_at: entry.usedAt,
              source_system: system,
              installation: source?.installation ?? "main",
              mode: source?.mode ?? "live",
            },
          ];
        })
        .sort(
          (left, right) =>
            left.source_system.localeCompare(right.source_system) ||
            left.name.localeCompare(right.name),
        );

      const size = whole.parse(args.p_page_size);

      const page = Math.min(
        whole.parse(args.p_page),
        Math.max(1, Math.ceil(list.length / size)),
      );

      return {
        outcome: "found",
        tenant_id: tenant,
        time_zone: "Asia/Bangkok",
        can_manage: true,
        any: own.length > 0,
        total: list.length,
        page,
        mappings: list.slice((page - 1) * size, page * size),
      };
    }

    if (name === "change_remembered_mapping") {
      const found = [...remembered.entries()].find(
        ([, entry]) =>
          entry.tenantId === tenant && entry.id === args.p_mapping_id,
      );

      if (!found) {
        return { outcome: "not_found" };
      }

      const [key, entry] = found;

      if (
        latestVersion(entry)?.version !== args.p_expected_version ||
        entry.sequence !== args.p_expected_sequence
      ) {
        return { outcome: "changed_elsewhere" };
      }

      if (args.p_activity === "deleted") {
        if (args.p_name !== entry.name) {
          return { outcome: "name_needed" };
        }

        remembered.delete(key);
      } else {
        remembered.set(key, {
          ...entry,
          sequence: entry.sequence + 1,
          name: text.parse(args.p_name),
        });
      }

      return { outcome: "recorded" };
    }

    if (name === "read_data_imports") {
      const listed = [...imports.values()].filter(
        ({ row }) => row.tenant_id === tenant,
      );

      return {
        outcome: "found",
        tenant_id: tenant,
        time_zone: "Asia/Bangkok",
        any: listed.length > 0,
        total: listed.length,
        page: 1,
        kinds: ["people_import"],
        statuses: [],
        people: [],
        imports: listed.map((entry) => ({
          id: entry.row.id,
          kind: entry.row.kind,
          name: entry.row.name,
          status: entry.row.status,
          started_by_name: names.get(entry.startedBy) ?? null,
          ...discardDates(entry),
          last_rename: lastRenameOf(entry),
          waits_for: waitsFor(entry),
          created_at: "2026-11-04T03:42:00Z",
          row_count: entry.row.row_count,
          ...summaryOf(entry),
        })),
      };
    }

    if (name === "start_data_import") {
      const kind = text.parse(args.p_kind);

      if (!(await isOn(tenant, kind))) {
        return { outcome: "not_switched_on" };
      }

      const known = imports.get(`${tenant}/${operation}`);

      if (known !== undefined) {
        return answer("existing", known);
      }

      const stored = datedOnce({
        row: {
          tenant_id: tenant,
          id: operation,
          kind,
          name: "People import, 1 May 2027, 09:00",
          status: "draft",
          revision: 1,
          file_id: null,
          file_name: null,
          file_type: null,
          file_bytes: null,
          mapping_version: null,
          source_namespace_id: null,
          column_modes: null,
          column_clears: null,
          ...NO_PLAN,
          ...NOT_PLANNED,
          ...NO_CHECK,
          last_plan_revision: 0,
          reviewed_plan_revision: null,
          ...outcomeCounts(new Map(), []),
          confirmed_at: null,
          confirmed_by: null,
          acting_profile_id: null,
          acting_assignment_id: null,
          acting_needs: null,
          importing_stopped: null,
          started_at: null,
          finished_at: null,
          handed_out_to: 0,
          no_result_count: 0,
          expired_count: 0,
          reviewed_count: 0,
          review_left_out_count: 0,
          review_filled_in_count: 0,
          review_not_filled_in_count: 0,
          review_kept_count: 0,
          review_no_change_count: 0,
          review_saved: false,
          partly_saved_count: 0,
          look_up_requested: false,
          part_saved: false,
          saved_before_resume: false,
          file_choice: null,
        },
        startedBy: userOf(tenant),
        history: [],
        activity: [],
        mappings: [],
        plans: new Map(),
        edits: [],
        appliedValues: new Map(),
        lastEdit: [],
        excluded: new Set(),
        decisions: [],
        lastClearChange: new Map(),
        reviews: [],
        outcomes: new Map(),
        captured: [],
        recordedIn: new Map(),
        duplicates: new Map(),
        leftOut: new Map(),
        earlierLosses: [],
        omittedRows: new Set(),
      });

      imports.set(`${tenant}/${operation}`, stored);
      recordStep(stored, operation, "draft_started");

      return answer("recorded", stored);
    }

    const stored = imports.get(`${tenant}/${text.parse(args.p_import_id)}`);

    if (stored === undefined) {
      return { outcome: "not_found" };
    }

    const fileCall = {
      previous: () =>
        stored.mappings
          .filter(
            (m) =>
              m.file_id === stored.row.file_id &&
              m.sheet === (files.sheetOf(stored.row.file_id)?.ordinal ?? null),
          )
          .flatMap((m) => z.array(z.json()).parse(m.columns)),
      row: () => stored.row,
      person: people.get(tenant) ?? "",
      member: {
        user: staff.get(tenant)?.userId ?? "",
        assignment: staff.get(tenant)?.assignmentId ?? "",
      },
      recordLetters: () => {
        change(stored, randomUUID(), "letters_confirmed", {});
      },
      recordFile: (file: Arguments) => {
        const chosenSheet = text
          .nullable()
          .catch(null)
          .parse(file.p_sheet_name);

        const plan = stored.plans.get(stored.row.reviewed_plan_revision ?? 0);

        const mapping =
          plan?.mapping === null || plan?.mapping === undefined
            ? undefined
            : stored.mappings[plan.mapping - 1];

        const previousSheet = text
          .nullable()
          .catch(null)
          .parse(mapping?.sheet_name);

        const savedFile = edit(
          "record_data_import_file",
          { ...file, p_expected_revision: stored.row.revision },
          stored,
          text.parse(file.p_operation_id),
        );

        if (savedFile === undefined) {
          throw new Error("The file is not recorded");
        }

        if (
          chosenSheet !== null &&
          previousSheet !== null &&
          chosenSheet !== previousSheet
        ) {
          stored.row = {
            ...stored.row,
            reviewed_plan_revision: null,
            replaced_counts: null,
          };
        }

        return savedFile;
      },
    };

    if (isUploadCommand(name) && name.startsWith("read_")) {
      return await files.human(name, args, fileCall);
    }

    if (name === "count_data_import_people") {
      const plan = stored.plans.get(stored.row.plan_revision ?? 0);

      const { replaces, clears, ...counted } =
        plan === undefined
          ? { ...NOBODY, not_writable: 0 }
          : writableIn(plan, z.array(text).parse(args.p_left_out_fields));

      return {
        outcome: "found",
        tenant_id: tenant,
        people: {
          ...counted,
          ...(replaces !== undefined &&
            stored.row.confirmed_at === null && { replaces }),
          ...(clears !== undefined &&
            stored.row.confirmed_at === null && { clears }),
        },
      };
    }

    if (name.startsWith("read_")) {
      return await read(name, args, stored);
    }

    if (name === "end_data_import") {
      return await endByPerson(args, stored, operation);
    }

    const counted =
      name === "confirm_data_import" && stored.row.confirmed_at !== null;

    if (!counted && !(await isOn(tenant, stored.row.kind))) {
      return { outcome: "not_switched_on" };
    }

    if (name === "request_data_import_plan" && confirmations.has(operation)) {
      return undefined;
    }

    if (name === "discard_data_import") {
      const actor = userOf(tenant);

      const previous = stored.history.find(
        (step) => step.operation === operation,
      );

      if (steps.has(operation)) {
        return previous?.actor === actor &&
          previous.step === "draft_discarded" &&
          previous.revision - 1 === args.p_expected_revision
          ? answer("existing", stored)
          : undefined;
      }

      if (
        stored.row.confirmed_at !== null ||
        stored.row.status === "discarded" ||
        stored.row.revision !== args.p_expected_revision
      ) {
        return { outcome: "changed_elsewhere" };
      }

      stored.history.push(...openCheck(stored));

      return change(stored, operation, "draft_discarded", {
        status: "discarded",
        file_id: null,
        file_type: null,
        file_name: null,
        file_bytes: null,
        file_choice: null,
        mapping_version: null,
        plan_revision: null,
        plan_started_at: null,
        ...NO_CHECK,
      });
    }

    if (stored.row.status === "discarded") {
      return { outcome: "changed_elsewhere" };
    }

    if (name === "rename_data_import") {
      return rename(args, stored, operation, staff.get(tenant)?.userId ?? "");
    }

    if (isUploadCommand(name)) {
      return await files.human(name, args, fileCall);
    }

    if (name === "resume_data_import") {
      return await resume(tenant, args, stored, operation);
    }

    if (name === "set_data_import_column_mode") {
      return setMode(args, stored, operation);
    }

    if (name === "record_data_import_columns" && steps.has(operation)) {
      const sent = sentChoices.safeParse(args.p_columns).data;
      const version = columnVersions.get(operation);
      const confirmed = args.p_confirmed === true;
      const mapping = confirmed || sent?.choices === true;

      if (modeReceipts.has(operation) || mapping !== (version !== undefined)) {
        return undefined;
      }

      if (version !== undefined) {
        const previous = stored.history.find(
          (step) => step.operation === operation,
        );

        const original = stored.mappings[version - 1];

        const fields = (columns: unknown) =>
          mappedSchema.shape.columns
            .parse(columns)
            .map(({ column, field }) => [column, field]);

        if (
          !original ||
          !previous ||
          previous.actor !== userOf(tenant) ||
          previous.revision - 1 !== args.p_expected_revision ||
          previous.step !==
            (confirmed ? "columns_confirmed" : "columns_saved") ||
          !isDeepStrictEqual(
            fields(original.columns),
            fields(sent?.columns ?? args.p_columns),
          )
        ) {
          return undefined;
        }
      }
    }

    if (name === "set_data_import_column_clear") {
      return setClear(args, stored, operation);
    }

    if (name !== "confirm_data_import" && steps.get(operation) !== undefined) {
      const known = { outcome: "existing", import: { ...stored.row } };

      return name === "request_data_import_plan"
        ? { ...known, request_id: null }
        : known;
    }

    switch (name) {
      case "confirm_data_import": {
        return await confirm(tenant, args, stored, operation);
      }

      case "request_data_import_plan": {
        return await request(tenant, args, stored, operation);
      }

      default: {
        return edit(name, args, stored, operation);
      }
    }
  };

  const fileValues = async (stored: Stored, args: Arguments): Promise<Json> => {
    if (
      stored.row.file_id === null ||
      stored.row.file_id !== args.p_upload_id
    ) {
      return { outcome: "not_found" };
    }

    const { prepares, runs } = heldBy(text.parse(args.p_membership_id));

    const isReviewed =
      args.p_part === "check" &&
      runs &&
      stored.row.plan_revision !== null &&
      stored.row.confirmed_at === null;

    if (!prepares && !isReviewed) {
      return { outcome: "not_found" };
    }

    if (args.p_part === "rows") {
      return (await run("read_data_import_first_rows", args)) ?? null;
    }

    if (args.p_part === "header") {
      const { previous, ...header } = object.parse(
        await run("read_data_import_header", args),
      );

      return {
        ...header,
        previous: z
          .array(object)
          .parse(previous ?? [])
          .map(({ column, header: heading, field, restrictionField }) => ({
            column: column ?? null,
            header: heading ?? null,
            field: field ?? null,
            ...(restrictionField !== undefined && { restrictionField }),
          })),
      };
    }

    const info = object.parse(await read("read_data_import", args, stored));
    const file = object.parse(await run("read_data_import_file", args));

    if (args.p_part === "check") {
      const plan = stored.plans.get(stored.row.plan_revision ?? 0);

      return {
        outcome: "found",
        tenant_id: stored.row.tenant_id,
        import_revision: stored.row.revision,
        file: { ...storedFile(file.file ?? null), samples: null, sheets: null },
        plan_digest:
          plan === undefined
            ? null
            : sealedPlan.parse(JSON.parse(plan.content)).sourceDigest,
      };
    }

    if (args.p_part !== "file") {
      return { outcome: "not_found" };
    }

    return {
      ...file,
      file:
        file.file === undefined || file.file === null
          ? null
          : storedFile(file.file),
      file_name: stored.row.file_name,
      mapping: info.mapping ?? null,
      restrictions: stored.mappings
        .filter((m) => m.file_id === stored.row.file_id)
        .flatMap((m) =>
          z
            .array(object)
            .parse(m.columns)
            .flatMap((c) =>
              text.safeParse(c.restrictionField).success
                ? [
                    {
                      field: text.parse(c.restrictionField),
                      column: c.column ?? null,
                      header: c.header ?? null,
                      separator: m.separator ?? null,
                      sheet: m.sheet ?? null,
                      headerRow: m.header_row ?? null,
                    },
                  ]
                : [],
            ),
        ),
    };
  };

  const nameSource = (name: string, args: Arguments): Json => {
    const tenant = text.parse(args.p_tenant_id);

    const own = [...namespaces.values()].filter(
      ({ tenant_id: owner }) => owner === tenant,
    );

    if (name === "list_imports_source_namespaces") {
      return { outcome: "found", namespaces: own };
    }

    const wanted = {
      source_system: args.p_source_system ?? null,
      installation: args.p_installation ?? null,
      mode: args.p_mode ?? null,
    };

    const added = proposedSource(tenant, wanted);
    namespaces.set(added.namespace.id, added.namespace);

    return added;
  };

  return {
    ...switches,
    reviewCommitted: heldReviews.reviewCommitted,
    work: {
      ...workflows,
      rpc: async (name, args) =>
        CLAIMS.has(name)
          ? claimed(given(args))
          : ((await work(name, given(args))) ??
            (await workflows.rpc(name, args))),
    },
    activity: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ activity }) =>
            activity.map(({ recorded_at: _, ...entry }) => entry),
          ),
      ),
    audited: async (importId) =>
      await Promise.resolve(
        audits.flatMap(({ importId: id, ...entry }) =>
          id === importId ? [entry] : [],
        ),
      ),
    needsOf: async (importId) => {
      await Promise.resolve();

      const stored = [...imports.values()].find(
        ({ row }) => row.id === importId,
      );

      return needSchema
        .array()
        .parse(stored?.row.acting_needs ?? [])
        .map(({ key }) => key);
    },
    outcomes: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ outcomes }) => [...outcomes.values()])
          .toSorted((first, second) => first.row_number - second.row_number),
      ),
    captured: async (importId) => {
      const rows = [...imports.values()]
        .filter(({ row }) => row.id === importId)
        .flatMap(({ captured }) => captured);

      return await Promise.resolve({
        counts: rows
          .map(({ row_number, captured_effects }) => ({
            row_number,
            captured_effects,
          }))
          .toSorted((first, second) => first.row_number - second.row_number),
        effects: rows.flatMap(({ effects }) => effects),
      });
    },
    failEffects: async (fails) => {
      effectsFail = fails;
      await Promise.resolve();
    },
    receiving: async ({ tenantId, importId, fileId, from }) => {
      const draft = imports.get(`${tenantId}/${importId}`)?.row;

      return await Promise.resolve(
        draft?.confirmed_at === null &&
          files
            .recorded()
            .some(
              (file) =>
                file.tenant_id === tenantId &&
                file.import_id === importId &&
                file.id === fileId &&
                file.import_revision === draft.revision &&
                file.state === "receiving" &&
                file.received_bytes === from,
            ),
      );
    },
    personOf: (tenant) => people.get(tenant) ?? randomUUID(),
    assignmentOf: (tenant) => staff.get(tenant) ?? newMember(),
    limitAssignment: async (tenant, rights) => {
      await Promise.resolve(
        limited.set(staff.get(tenant)?.assignmentId ?? "", rights),
      );
    },
    addColleague: async (tenant) => {
      const colleague = newMember();
      profiles.set(colleague.assignmentId, randomUUID());
      members.set(colleague.assignmentId, {
        tenant,
        userId: colleague.userId,
      });

      return await Promise.resolve(colleague);
    },
    replaceStaff: async (tenant) => {
      const sitDown = enlist(tenant, GRACE);
      sitDown();
      await Promise.resolve();
    },
    addStaff: async (tenant, name) =>
      await Promise.resolve(enlist(tenant, name)),
    endAssignment: async (tenant) => {
      members.delete(staff.get(tenant)?.assignmentId ?? "");
      await Promise.resolve();
    },
    heldRows: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ plans }) =>
            [...plans.values()].flatMap(({ held }) =>
              held.map(({ review: _, ...hold }) => hold),
            ),
          ),
      ),
    heldReviews: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ reviews }) => [...reviews]),
      ),
    finishAt: async (importId, moment) => {
      for (const stored of imports.values()) {
        if (stored.row.id === importId && stored.row.finished_at !== null) {
          endedAt(stored, moment.toISOString());
        }
      }

      await Promise.resolve();
    },
    sweepRows: async (importId, upToRow = Number.POSITIVE_INFINITY) => {
      for (const { row, plans } of imports.values()) {
        if (row.id === importId) {
          for (const { rows } of plans.values()) {
            for (const number of rows.keys()) {
              if (number <= upToRow) {
                rows.delete(number);
              }
            }
          }
        }
      }

      await Promise.resolve();
    },
    loseUpload: async (importId) => {
      files.lose(importId);
      await Promise.resolve();
    },
    loseRows: async (importId) => {
      for (const { row, plans } of imports.values()) {
        for (const plan of row.id === importId ? plans.values() : []) {
          plan.rows.clear();
        }
      }

      await Promise.resolve();
    },
    agePlan: async (importId, hours) => {
      for (const stored of imports.values()) {
        const { row } = stored;

        if (row.id === importId && row.plan_started_at !== null) {
          const aged = Date.parse(row.plan_started_at) - hours * HOUR_MS;
          stored.row = {
            ...row,
            plan_started_at: new Date(aged).toISOString(),
          };
        }
      }

      await Promise.resolve();
    },
    duplicates: async (importId) =>
      await Promise.resolve(
        [...imports.values()]
          .filter(({ row }) => row.id === importId)
          .flatMap(({ duplicates }) => [...duplicates.values()]),
      ),
    storedPlan: async (importId, revision) =>
      await Promise.resolve(
        [...imports.values()]
          .find(({ row }) => row.id === importId)
          ?.plans.get(revision)?.content,
      ),
    recorded: async () =>
      await Promise.resolve(
        z
          .json()
          .parse([
            files.recorded(),
            [...heldReviews.receipts.values()],
            ...[...imports.values()].map(
              ({
                row,
                history,
                activity,
                mappings,
                plans,
                decisions,
                reviews,
                outcomes,
                duplicates,
              }) => [
                { ...row },
                history.map((step) => ({ ...step })),
                activity.map((entry) => ({ ...entry })),
                mappings,
                [...plans.values()].map(({ content, rows, held }) => [
                  content,
                  [...rows.values()],
                  held.map((hold) => ({ ...hold })),
                ]),
                decisions,
                reviews.map((made) => ({ ...made })),
                [...outcomes.values()],
                [...duplicates.values()],
              ],
            ),
          ]),
      ),
    startFirstImporter: async (tenant) => {
      if (heldReviews.active(tenant) || oldestWaiting(tenant) !== undefined) {
        throw new Error("people_import_running");
      }

      await Promise.resolve(firstImporter.add(tenant));
    },
    endFirstImporter: async (tenant) => {
      await Promise.resolve(firstImporter.delete(tenant));
    },
    backend: async (caller, name, args) => {
      if (NAMESPACE_COMMANDS.has(name)) {
        return staffTenant(caller) === args.p_tenant_id
          ? { data: await Promise.resolve(nameSource(name, args)) }
          : { code: "42501" };
      }

      if (
        !name.includes("data_import") &&
        !name.includes("remembered_mapping")
      ) {
        return await switches.backend(caller, name, args);
      }

      if (staffTenant(caller) !== args.p_tenant_id) {
        return { code: "42501" };
      }

      const answered = lastCommand.then(async () => await run(name, args));
      lastCommand = answered.catch(() => undefined);
      const data = await answered;

      return data === undefined
        ? { code: "22023" }
        : {
            data: directAnswer(
              name,
              data,
              people.get(text.parse(args.p_tenant_id)) ?? "",
              heldBy(
                staff.get(text.parse(args.p_tenant_id))?.assignmentId ?? "",
              ),
            ),
          };
    },
  };
}
