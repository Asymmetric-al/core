import { isDeepStrictEqual } from "node:util";

import type { Json, JsonObject } from "@asym/database/types";
import { z } from "zod";

import { DECIDED_TOGETHER } from "../../../../packages/api/src/admin/imports-migration/plan-groups";
import type { Answer, RequestRow } from "../issue-2547/harness";
import type { Arguments } from "../issue-2552/harness";
import { omittedIdentifiers } from "../issue-2560/memory-rights";
import type { EarlierLoss, LeftOutField } from "../issue-2560/memory-rights";
import { linkRows, peers } from "./memory-addresses";
import type { Link } from "./memory-addresses";
import { optionChoices, stillFits } from "./memory-values";
import type { MemoryHold, MemoryReview } from "./memory-reviews";

const text = z.string();
const whole = z.number().int();

const fileCells = z.array(
  z.looseObject({
    value: text,
    column: whole.optional(),
    field: text.nullable().optional(),
  }),
);

const contentSchema = z.looseObject({
  ordinal: whole,
  disposition: text,
  address_from_service: z.boolean().default(false),
  effects: fileCells.default([]),
  cells: fileCells.optional(),
  option_groups: z.record(text, text).optional(),
  file_cells: fileCells.optional(),
  correction: z
    .object({
      key: text,
      applied: z
        .array(z.object({ column: whole, row: whole, revision: whole }))
        .optional(),
      excluded: z.boolean().optional(),
    })
    .optional(),
  problems: z
    .array(z.looseObject({ code: text, column: whole, field: text.nullable() }))
    .default([]),
});

const planContentSchema = z.looseObject({
  rowCount: whole,
  decisionsFrom: whole.nullable(),
  sourceRef: text,
  mapping: z.looseObject({ version: text }),
  revisions: z.object({ catalog: text, policy: text }),
  use: z.json(),
});

const madeFrom = (content: string) => {
  const { sourceRef, mapping, revisions, use } = planContentSchema.parse(
    JSON.parse(content),
  );

  return {
    file_id: sourceRef,
    mapping_version: Number(mapping.version),
    catalog_revision: revisions.catalog,
    policy_revision: revisions.policy,
    use,
  };
};

export const columnUse = ({ content }: Pick<Plan, "content">): Json =>
  planContentSchema.parse(JSON.parse(content)).use;

const stagedSchema = z.array(
  z.object({
    content: contentSchema,
    source_id: text.nullable(),
    content_key: text,
    household_key: text.nullable(),
  }),
);

const matchOption = z.object({
  record_id: text,
  record_revision: text,
  match_planned: text,
  changes: z.array(z.json()),
});

const recordedSchema = z.array(
  z.object({
    row_number: whole,
    address_claims: z.array(text).optional(),
    planned: text,
    reason_code: text.nullable(),
    record_id: text.nullable(),
    record_revision: text.nullable(),
    fitted_record_ids: z
      .array(text)
      .nullish()
      .transform((ids) =>
        ids === null || ids === undefined ? null : [...new Set(ids)].toSorted(),
      ),
    match_options: z.array(matchOption).optional(),
    matched_by: text.nullable(),
    match_planned: text.nullable(),
    changes: z.array(z.json()).nullable(),
    refused_choice: text.nullable(),
    refused_fields: z.array(text).nullable(),
    left_out_fields: z
      .array(text)
      .nullish()
      .transform((fields) => fields ?? null),
    problems: contentSchema.shape.problems.nullable(),
    held_record_id: text.nullish().transform((id) => id ?? null),
    held_record_revision: text
      .nullish()
      .transform((revision) => revision ?? null),
  }),
);

type Recorded = z.output<typeof recordedSchema>[number];

type Match = Omit<
  Recorded,
  | "held_record_id"
  | "held_record_revision"
  | "planned"
  | "problems"
  | "row_number"
>;

export interface StagedRow extends Match, Link {
  readonly position: number;
  planned: string;
  content: z.output<typeof contentSchema>;
  readonly source_id: string | null;
  readonly content_key: string;
  readonly household_key: string | null;
  decision: string | null;
}

export interface Plan {
  readonly mapping: number | null;
  readonly content: string;
  readonly count: number;
  readonly rows: Map<number, StagedRow>;
  readonly held: MemoryHold[];
}

export interface Decision {
  readonly plan_revision: number;
  readonly row_number: number;
  readonly revision: number;
  readonly choice: string;
  readonly actor_id: string;
  readonly operation_id: string;
  readonly carried_from: number | null;
}

export const NO_PLAN = {
  plan_revision: null,
  row_count: null,
  new_count: null,
  needs_fixing_count: null,
  needs_decision_count: null,
  fill_in_count: null,
  no_change_count: null,
  kept_count: null,
  left_out_count: null,
  held_count: null,
  update_count: null,
};

export const NOT_PLANNED = { plan_started_at: null, replaced_counts: null };

export const NO_CHECK = {
  checking_revision: null,
  checking_operation_id: null,
  checking_profile_id: null,
  checking_assignment_id: null,
  checking_started_at: null,
  checking_stopped: null,
};

type Nullable<Fields, Value> = Record<keyof Fields, Value | null>;

export interface PlannedImport extends Nullable<typeof NO_PLAN, number> {
  readonly edited_plan_revision?: number;
  readonly edits_set_aside_revision?: number | null;
  readonly column_modes:
    | {
        readonly column: number;
        readonly field: string;
        readonly mode: string;
      }[]
    | null;
  readonly column_clears:
    | { readonly column: number; readonly field: string }[]
    | null;
  readonly tenant_id: string;
  readonly file_id: string | null;
  readonly file_type: string | null;
  readonly mapping_version: number | null;
  readonly revision: number;
  readonly status: string;
  readonly confirmed_at: string | null;
  readonly expired_count: number;
  readonly reviewed_count: number;
  readonly review_left_out_count: number;
  readonly reviewed_plan_revision: number | null;
  readonly last_plan_revision: number;
  readonly checking_revision: number | null;
  readonly checking_operation_id: string | null;
  readonly checking_profile_id: string | null;
  readonly checking_assignment_id: string | null;
  readonly checking_started_at: string | null;
  readonly checking_stopped: string | null;
  readonly plan_started_at: string | null;
  readonly replaced_counts: JsonObject | null;
}

export const planGone = (
  row: PlannedImport,
  { replaces, clears }: Marked = {},
): Partial<PlannedImport> =>
  row.plan_revision === null
    ? NO_PLAN
    : {
        ...NO_PLAN,
        plan_started_at: null,
        replaced_counts: {
          needs_fixing: row.needs_fixing_count,
          needs_decision: row.needs_decision_count,
          new: row.new_count,
          fill_in: row.fill_in_count,
          no_change: row.no_change_count,
          kept: row.kept_count,
          left_out: row.left_out_count,
          held: row.held_count,
          ...(replaces && { replaces }),
          ...(clears && { clears }),
        },
      };

export interface Reviewed {
  readonly appliedValues: Map<string, string>;
  edits: Edit[];
  lastEdit: Edit[];
  excluded: Set<number>;
  readonly row: PlannedImport;
  readonly mappings: readonly JsonObject[];
  readonly plans: Map<number, Plan>;
  readonly decisions: Decision[];
  readonly reviews: MemoryReview[];
  readonly outcomes: ReadonlyMap<
    number,
    {
      readonly outcome: string;
      readonly added_record_id: string | null;
      readonly reason_code: string | null;
      readonly left_out_fields: readonly string[] | null;
    }
  >;
}

const NO_MATCH: Match = {
  reason_code: null,
  record_id: null,
  record_revision: null,
  fitted_record_ids: null,
  matched_by: null,
  match_planned: null,
  changes: null,
  refused_choice: null,
  refused_fields: null,
  left_out_fields: null,
};

const changeSchema = z.looseObject({
  kept: z.boolean(),
  field: text,
  replaces: z.boolean().optional(),
  clears: z.boolean().optional(),
  result: text.optional(),
});

export const writesToMatch = ({ planned, changes }: StagedRow) =>
  planned === "fill_in" ||
  (planned === "kept" &&
    (changes ?? []).some((change) => !changeSchema.parse(change).kept));

const COUNTED = new Set([
  "new",
  "fill_in",
  "no_change",
  "kept",
  "needs_decision",
]);

export const householdRows = (
  { rows }: Pick<Plan, "rows">,
  { household_key: key }: StagedRow,
  held: readonly MemoryHold[] = [],
) =>
  key === null
    ? 0
    : new Set([
        ...held.flatMap((hold) =>
          rows.get(hold.row_number)?.household_key === key &&
          (hold.state === "held" ||
            (hold.state === "reviewed" && hold.review?.handedOut))
            ? [hold.record_id]
            : [],
        ),
        ...[...rows.values()].flatMap((other) =>
          other.household_key === key && COUNTED.has(other.planned)
            ? [
                other.planned === "new" || other.record_id === null
                  ? other.content.ordinal
                  : other.record_id,
              ]
            : [],
        ),
      ]).size;

const rowsInHousehold = (
  plan: Pick<Plan, "rows"> | undefined,
  { household_key: key }: StagedRow,
) =>
  key === null
    ? 0
    : [...(plan?.rows.values() ?? [])].filter(
        (other) =>
          other.household_key === key &&
          !["held", "left_out", "needs_fixing"].includes(other.planned),
      ).length;

export function countsOf({ rows }: Plan) {
  const count = (group: string) =>
    [...rows.values()].filter(({ planned }) => planned === group).length;

  return {
    row_count: rows.size,
    new_count: count("new"),
    needs_fixing_count: count("needs_fixing"),
    needs_decision_count: count("needs_decision"),
    fill_in_count: count("fill_in"),
    no_change_count: count("no_change"),
    kept_count: count("kept"),
    left_out_count: count("left_out"),
    held_count: count("held"),
    update_count: [...rows.values()].filter(writesToMatch).length,
  };
}

const emailFieldsSchema = z.object({
  fields: z.array(z.looseObject({ key: text, kind: text })),
});

const addressIn = (
  { planned, content: { effects }, changes }: StagedRow,
  emails: ReadonlySet<string>,
) => {
  const email =
    planned === "new"
      ? effects.find(({ field }) => emails.has(text.parse(field)))?.value
      : (changes ?? []).flatMap((given) => {
          const change = changeSchema.parse(given);

          return !change.kept && emails.has(change.field)
            ? [change.result]
            : [];
        })[0];

  return email?.normalize("NFKC").trim().toLowerCase();
};

const markedSchema = z.object({
  replace: z.array(text).default([]),
  clear: z.array(text).default([]),
});

export const replacedIn = (plan: Pick<Plan, "content">) =>
  markedSchema.parse(columnUse(plan)).replace;

export const clearedIn = (plan: Pick<Plan, "content">) =>
  markedSchema.parse(columnUse(plan)).clear;

type Counted = Readonly<Record<string, number>>;

interface Marked {
  readonly replaces?: Counted;
  readonly clears?: Counted;
}

const peopleWith = (
  written: readonly StagedRow[],
  key: string,
  mark: "clears" | "replaces",
) =>
  new Set(
    written.flatMap(({ planned, record_id: person, changes }) =>
      planned !== "new" &&
      changeSchema
        .array()
        .parse(changes ?? [])
        .some(
          (change) =>
            change.field === key && !change.kept && change[mark] === true,
        )
        ? [person]
        : [],
    ),
  );

export const clearTargets = (plan: Plan) => {
  const fields = clearedIn(plan);

  const written =
    fields.length === 0 ? [] : [...plan.rows.values()].filter(writesToMatch);

  return new Map(
    fields.map((field) => [field, peopleWith(written, field, "clears")]),
  );
};

const markedIn = (
  plan: Plan,
  written: readonly StagedRow[],
  isLeftOut: (key: string) => boolean,
): Marked => {
  const counted = (keys: readonly string[], mark: "clears" | "replaces") =>
    keys.length === 0
      ? undefined
      : Object.fromEntries(
          keys.flatMap((key) =>
            isLeftOut(key) ? [] : [[key, peopleWith(written, key, mark).size]],
          ),
        );

  const replaces = counted(replacedIn(plan), "replaces");
  const clears = counted(clearedIn(plan), "clears");

  return { ...(replaces && { replaces }), ...(clears && { clears }) };
};

export function peopleIn(
  plan: Plan,
  isWritable: (staged: StagedRow) => boolean = () => true,
  isLeftOut: (key: string) => boolean = () => false,
  bindsSource = true,
) {
  const rows = [...plan.rows.values()].filter(isWritable);
  const { fields } = emailFieldsSchema.parse(columnUse(plan));

  const emails = new Set(
    fields.flatMap(({ key, kind }) =>
      kind === "email" && !isLeftOut(key) ? [key] : [],
    ),
  );

  const written = rows.filter(
    (staged) => staged.planned === "new" || writesToMatch(staged),
  );

  const marked = markedIn(plan, written, isLeftOut);

  const adds = new Set<number>();

  const people = written
    .filter((r) => {
      if (r.planned !== "new") {
        return true;
      }

      const repeat =
        (r.relation === "same_person" && emails.size > 0) ||
        (r.relation === "same_source_id" && bindsSource);

      const earlier = repeat ? r.related : undefined;
      const included = earlier === undefined || !adds.has(earlier);
      adds.add(r.content.ordinal);

      if (earlier !== undefined) {
        adds.add(earlier);
      }

      return included;
    })
    .toSorted((one, other) => one.content.ordinal - other.content.ordinal)
    .map((staged) => ({
      person: staged.planned === "new" ? undefined : staged.record_id,
      email:
        staged.addressState === "shares" && staged.basis !== "in_asym"
          ? undefined
          : addressIn(staged, emails),
      source: bindsSource ? (staged.source_id ?? undefined) : undefined,
    }));

  const sharedBy = (key: "email" | "source") => {
    const found = new Map<string, Set<string | null | undefined>>();

    for (const { person, [key]: value } of people) {
      if (value !== undefined) {
        found.set(value, (found.get(value) ?? new Set()).add(person));
      }
    }

    return [...found.values()].filter((persons) => persons.size > 1);
  };

  if (sharedBy("source").length > 0) {
    return { new: 0, updates: 0, source_conflict: true, ...marked };
  }

  const additions = people.filter(({ person }) => person === undefined);
  const byEmail = new Map<string, (typeof additions)[number]>();
  const bySource = new Map<string, (typeof additions)[number]>();

  for (const row of additions) {
    if (row.email !== undefined && !byEmail.has(row.email)) {
      byEmail.set(row.email, row);
    }

    if (row.source !== undefined && !bySource.has(row.source)) {
      bySource.set(row.source, row);
    }
  }

  const holderOf = ({ email }: (typeof additions)[number]) =>
    email === undefined ? undefined : byEmail.get(email);

  const boundOf = ({ source }: (typeof additions)[number]) =>
    source === undefined ? undefined : bySource.get(source);

  const isFirst = (row: (typeof additions)[number]) =>
    (holderOf(row) ?? row) === row && (boundOf(row) ?? row) === row;

  const addsNobody = (row: (typeof additions)[number]) => {
    const holder = holderOf(row);
    const other = boundOf(row);

    return (
      (other !== undefined && isFirst(other)) ||
      (holder !== undefined &&
        isFirst(holder) &&
        (row.source === undefined || holder.source === undefined))
    );
  };

  const isUncertain =
    sharedBy("email").length > 0 ||
    additions.some((row) => !isFirst(row) && !addsNobody(row));

  return {
    new: additions.filter(isFirst).length,
    ...(isUncertain && { uncertain: true }),
    updates: new Set(
      people.flatMap(({ person }) => (person === undefined ? [] : [person])),
    ).size,
    ...marked,
  };
}

const decidedAs = (choice: string, { match_planned: matched }: Match) => {
  if (choice === "add_as_new") {
    return "new";
  }

  return choice === "leave_out" ? "left_out" : (matched ?? "");
};

const lastDecision = (
  { decisions }: Reviewed,
  revision: number,
  number: number,
) =>
  decisions.findLast(
    (made) =>
      made.plan_revision === revision &&
      made.row_number === number &&
      made.choice !== "keeps_address",
  );

const rowsDecidedTogether = (plan: Plan | undefined) =>
  [...(plan?.rows.values() ?? [])].flatMap(({ reason_code: reason, content }) =>
    reason === DECIDED_TOGETHER ? [content.ordinal] : [],
  );

const rowsNamed = (
  plan: Plan | undefined,
  args: Arguments,
  selected: { readonly row: number } | undefined,
): readonly number[] => {
  if (args.p_reason_code === DECIDED_TOGETHER) {
    return rowsDecidedTogether(plan);
  }

  return selected === undefined
    ? z.array(whole).parse(args.p_rows)
    : [selected.row];
};

export const restores = ({
  reason_code: reason,
  decision,
}: Pick<StagedRow, "decision" | "reason_code">) =>
  reason === DECIDED_TOGETHER && decision === "use_match";

export function decide(
  reviewed: Reviewed,
  args: Arguments,
  actorId: string,
): number | undefined {
  const { row, plans, decisions } = reviewed;
  const revision = row.plan_revision ?? 0;
  const plan = plans.get(revision);

  const selected = z
    .tuple([z.object({ row: whole, record_id: text })])
    .safeParse(args.p_rows).data?.[0];

  const isTogether = args.p_reason_code === DECIDED_TOGETHER;
  const numbers = rowsNamed(plan, args, selected);
  const choice = text.parse(args.p_choice);

  const found = numbers.flatMap((number) => {
    const staged = plan?.rows.get(number);

    const option = staged?.match_options?.find(
      (item) => item.record_id === selected?.record_id,
    );

    const multiple = (staged?.fitted_record_ids?.length ?? 0) > 1;

    return staged !== undefined &&
      (selected
        ? choice === "use_match" &&
          args.p_skip_changed === false &&
          multiple &&
          option !== undefined
        : choice !== "use_match" || !multiple) &&
      staged.reason_code === args.p_reason_code &&
      staged.refused_choice !== choice &&
      (choice !== "use_match" || staged.record_id !== null) &&
      (lastDecision(reviewed, revision, number)?.revision ?? null) ===
        args.p_seen_decision
      ? [{ number, staged, option }]
      : [];
  });

  if (
    revision !== args.p_plan_revision ||
    row.confirmed_at !== null ||
    (isTogether && args.p_rows !== numbers.length) ||
    (args.p_skip_changed !== true &&
      new Set(found.map(({ number }) => number)).size !== numbers.length)
  ) {
    return undefined;
  }

  for (const { number, staged, option } of found) {
    if (option) {
      Object.assign(staged, option);
    }

    staged.addressState = undefined;
    staged.basis = undefined;
    staged.seen = undefined;
    staged.decision = choice;
    staged.planned = decidedAs(choice, staged);
    decisions.push({
      plan_revision: revision,
      row_number: number,
      revision: row.revision + 1,
      choice,
      actor_id: actorId,
      operation_id: text.parse(args.p_operation_id),
      carried_from: null,
    });
  }

  if (plan) {
    linkRows(
      reviewed,
      plan,
      found.map((f) => f.staged),
    );
  }

  return found.length;
}

const isExpired = (
  { plans, row }: Pick<Reviewed, "plans" | "row">,
  { content }: StagedRow,
) =>
  (plans.get(row.plan_revision ?? 0)?.held ?? []).some(
    ({ row_number: number, state }) =>
      number === content.ordinal && state === "expired",
  );

const isLeftOutInReview = (
  { reviews, row }: Pick<Reviewed, "reviews" | "row">,
  { content }: StagedRow,
) =>
  reviews.some(
    ({ plan_revision: revision, row_number: number, outcome }) =>
      revision === row.plan_revision &&
      number === content.ordinal &&
      outcome === "left_out",
  );

const broughtIn = ({ reviews, row }: Reviewed, staged: StagedRow) =>
  staged.planned === "held"
    ? reviews.find(
        (line) =>
          line.decision === "bring_in" &&
          line.plan_revision === row.plan_revision &&
          line.row_number === staged.content.ordinal,
      )
    : undefined;

const groupOf = (reviewed: Reviewed, staged: StagedRow) => {
  const line = broughtIn(reviewed, staged);

  if (line) {
    return line.outcome === "kept" || line.outcome === "no_change"
      ? line.outcome
      : "fill_in";
  }

  if (reviewed.outcomes.get(staged.content.ordinal)?.outcome === "kept") {
    return "kept";
  }

  return isExpired(reviewed, staged) || isLeftOutInReview(reviewed, staged)
    ? "left_out"
    : staged.planned;
};

const endedAs = (
  reviewed: Reviewed,
  staged: StagedRow,
  { p_outcome: wanted }: Arguments,
) => {
  const line = broughtIn(reviewed, staged);

  const ended =
    line?.outcome ?? reviewed.outcomes.get(staged.content.ordinal)?.outcome;

  const isOpen =
    ended === undefined && (staged.planned === "new" || writesToMatch(staged));

  return (
    wanted === null ||
    (wanted === "awaiting_resume" && isOpen) ||
    (wanted === "did_not_come_in" &&
      (isOpen ||
        ended === "not_added" ||
        ended === "not_filled_in" ||
        staged.planned === "left_out" ||
        (staged.planned === "held" && !line))) ||
    ended === wanted ||
    (wanted === "kept" && staged.planned === "kept" && !writesToMatch(staged))
  );
};

const cellsOf = ({ planned, content }: StagedRow) =>
  planned === "needs_fixing" || planned === "left_out"
    ? (content.cells ?? content.effects)
    : content.effects;

const cellEdit = z.object({
  row: whole,
  column: whole,
  value: text,
  seen: text,
});

type Edit = z.output<typeof cellEdit>;

export const visible = (staged: StagedRow, edits: readonly Edit[]) => {
  const cells = cellsOf(staged).map((cell) => {
    const latest = edits.findLast(
      (edit) =>
        edit.row === staged.content.ordinal && edit.column === cell.column,
    );

    return { ...cell, value: latest?.value ?? cell.value };
  });

  const fixable = staged.content.problems.flatMap((problem) => {
    const { column } = problem;

    const edit = edits.findLast(
      (each) => each.row === staged.content.ordinal && each.column === column,
    );

    const cell = cells.find((each) => each.column === column);
    const value = edit?.value ?? cell?.value ?? problem.value;

    if (
      !cell &&
      problem.code === "missing_value" &&
      problem.value !== undefined &&
      edit?.value &&
      edit.value !== problem.value
    ) {
      cells.push({ column, field: problem.field, value: edit.value });
    }

    return text.safeParse(value).success
      ? [{ column, value: text.parse(value) }]
      : [];
  });

  cells.sort((a, b) => (a.column ?? 0) - (b.column ?? 0));

  return { cells, fixable: staged.planned === "needs_fixing" ? fixable : [] };
};

export function editRows(reviewed: Reviewed, plan: Plan, args: Arguments) {
  const { row } = reviewed;
  const action = args.p_action;

  if (
    row.revision !== args.p_expected_revision ||
    row.plan_revision !== args.p_plan_revision ||
    row.confirmed_at !== null
  ) {
    return 0;
  }

  if (action === "fix" || action === "replace" || action === "undo") {
    const edits =
      action === "undo"
        ? reviewed.lastEdit.map((edit) => ({
            ...edit,
            seen: edit.value,
            value: edit.seen,
          }))
        : z.array(cellEdit).parse(args.p_changes);

    for (const edit of edits) {
      const staged = plan.rows.get(edit.row);

      if (
        staged?.planned !== "needs_fixing" ||
        !visible(staged, reviewed.edits).fixable.some(
          (cell) => cell.column === edit.column && cell.value === edit.seen,
        )
      ) {
        return 0;
      }
    }

    for (const edit of edits) {
      const staged = plan.rows.get(edit.row);
      const source = staged?.content.correction;

      if (source) {
        const revision = row.revision + 1;
        reviewed.appliedValues.set(
          `${revision}/${edit.row}/${edit.column}`,
          edit.value,
        );
        source.applied = [
          ...(source.applied ?? []).filter((ref) => ref.column !== edit.column),
          { revision, row: edit.row, column: edit.column },
        ];
      }
    }

    reviewed.lastEdit = edits;
    reviewed.edits.push(...edits);

    return edits.length;
  }

  const changes = z
    .object({
      row: whole.optional(),
      column: whole.optional(),
      problem: text.optional(),
    })
    .parse(args.p_changes);

  let count = 0;

  for (const [number, staged] of plan.rows) {
    if (
      action === "restore" &&
      changes.row === number &&
      reviewed.excluded.delete(number)
    ) {
      staged.planned = "needs_fixing";

      if (staged.content.correction) {
        staged.content.correction.excluded = false;
      }

      count += 1;
    } else if (
      staged.planned === "needs_fixing" &&
      ((action === "exclude" && changes.row === number) ||
        (action === "excludeGroup" &&
          staged.content.problems.some(
            (problem) =>
              problem.code === changes.problem &&
              problem.column === changes.column,
          )))
    ) {
      reviewed.excluded.add(number);

      if (staged.content.correction) {
        staged.content.correction.excluded = true;
      }

      staged.planned = "left_out";
      count += 1;
    }
  }

  return count;
}

const searched = (value: string) =>
  value
    .normalize("NFD")
    .replaceAll(/\p{Mark}/gu, "")
    .toLowerCase()
    .replaceAll("ł", "l");

export interface RowsInDoubt {
  readonly after: number;
  readonly upTo: number;
}

export function rowsOf(
  reviewed: Reviewed & {
    readonly leftOut: ReadonlyMap<string, LeftOutField>;
    readonly earlierLosses: readonly EarlierLoss[];
  },
  args: Arguments,
  viewer: string,
  doubt: RowsInDoubt | null = null,
): Json {
  const { row, plans, outcomes } = reviewed;
  const revision = row.plan_revision;

  if (
    row.plan_revision === null ||
    row.plan_revision !== args.p_plan_revision
  ) {
    return { outcome: "changed_elsewhere" };
  }

  const search = text.nullable().parse(args.p_search ?? null) ?? undefined;

  const foundIn = (staged: StagedRow) =>
    visible(staged, reviewed.edits).cells.flatMap(({ column, value }) =>
      search !== undefined && searched(value).includes(searched(search))
        ? [column]
        : [],
    );

  const plan = plans.get(row.plan_revision);
  const rows = plan?.rows ?? new Map<number, StagedRow>();

  const matchesReason = (staged: StagedRow) => {
    if (args.p_reason_code === "related") {
      return staged.related !== undefined;
    }

    if (args.p_reason_code === "same_address") {
      return staged.addressState === "open";
    }

    return (args.p_reason_code ?? staged.reason_code) === staged.reason_code;
  };

  const wanted = [...rows.values()]
    .filter(
      (staged) =>
        staged.content.ordinal > whole.parse(args.p_after_row) &&
        [null, groupOf(reviewed, staged)].includes(
          text.nullable().parse(args.p_group ?? null),
        ) &&
        matchesReason(staged) &&
        (args.p_problem_code === null ||
          staged.content.problems.some(
            ({ code }) => code === args.p_problem_code,
          )) &&
        endedAs(reviewed, staged, args) &&
        (search === undefined ||
          search === `#${staged.content.ordinal}` ||
          foundIn(staged).length > 0),
    )
    .slice(0, whole.parse(args.p_limit));

  return z.json().parse({
    outcome: "found",
    ...(args.p_outcome === "did_not_come_in" &&
      args.p_after_row === 0 && { complete: rows.size === row.row_count }),
    tenant_id: row.tenant_id,
    confirmed: row.confirmed_at !== null,
    revision: row.revision,
    brought_in_count: row.reviewed_count - row.review_left_out_count,
    omitted_identifiers: plan
      ? omittedIdentifiers(
          plan.content,
          reviewed.leftOut,
          reviewed.earlierLosses,
        )
      : {},
    rows: wanted.map((staged) => {
      const last = lastDecision(
        reviewed,
        revision ?? 0,
        staged.content.ordinal,
      );

      const outcome = outcomes.get(staged.content.ordinal);
      const line = broughtIn(reviewed, staged);

      const choice =
        line &&
        plan?.held.find((hold) => hold.row_number === line.row_number)?.review;

      return {
        row: staged.content.ordinal,
        group: groupOf(reviewed, staged),
        brought_in: line !== undefined,
        ...peers(rows, staged, viewer, outcomes),
        expired: isExpired(reviewed, staged),
        left_out_in_review: isLeftOutInReview(reviewed, staged),
        ...visible(staged, reviewed.edits),
        found_in: search === undefined ? null : foundIn(staged),
        ...(staged.content.file_cells && {
          file_cells: staged.content.file_cells,
        }),
        unsure:
          doubt !== null &&
          outcome === undefined &&
          (staged.planned === "new" || writesToMatch(staged)) &&
          staged.position > doubt.after &&
          staged.position <= doubt.upTo,
        added_record_id: outcome?.added_record_id ?? null,
        excluded: reviewed.excluded.has(staged.content.ordinal),
        problems: staged.content.problems,
        reason_code: staged.reason_code,
        record_id: line?.matched_record_id ?? staged.record_id,
        multiple: (staged.fitted_record_ids?.length ?? 0) > 1,
        match_options: staged.match_options ?? [],
        matched_by: staged.matched_by,
        match_planned: staged.match_planned,
        changes: choice?.changes ?? staged.changes,
        refused_choice: staged.refused_choice,
        refused_fields: staged.refused_fields,
        left_out_fields: (line ?? outcome ?? staged).left_out_fields ?? null,
        address_from_service: staged.content.address_from_service,
        decision: staged.decision,
        decision_id: last?.revision ?? null,
        decided_by_viewer: last === undefined ? null : last.actor_id === viewer,
        outcome_code: line?.reason_code ?? outcome?.reason_code ?? null,
        household_rows: householdRows({ rows }, staged),
      };
    }),
  });
}

export function recordsOf(
  reviewed: Reviewed & { readonly leftOut: ReadonlyMap<string, LeftOutField> },
  args: Arguments,
): Json {
  const { row, plans } = reviewed;

  if (
    row.plan_revision === null ||
    row.plan_revision !== args.p_plan_revision
  ) {
    return { outcome: "changed_elsewhere" };
  }

  if (args.p_outcome === "awaiting_resume") {
    const plan = plans.get(row.plan_revision);

    if (!plan || plan.rows.size === 0) {
      return { outcome: "rows_no_longer_kept" };
    }

    const addresses = new Set<string>();
    const related = new Set<number>();
    const ids: string[] = [];

    for (const staged of plan.rows.values()) {
      if (!endedAs(reviewed, staged, args)) {
        continue;
      }

      if (staged.related !== undefined) {
        related.add(staged.related);
      }

      if (
        (staged.addressState || staged.related !== undefined) &&
        staged.addressKey
      ) {
        addresses.add(staged.addressKey);
      }

      if (staged.decision === "use_match" || staged.decision === "add_as_new") {
        if (!staged.fitted_record_ids) {
          return { outcome: "changed_elsewhere" };
        }

        ids.push(...staged.fitted_record_ids);
      } else if (staged.record_id !== null) {
        ids.push(staged.record_id);
      }
    }

    if (addresses.size || related.size) {
      for (const staged of plan.rows.values()) {
        if (
          staged.record_id &&
          (related.has(staged.content.ordinal) ||
            (staged.addressState &&
              staged.addressKey &&
              addresses.has(staged.addressKey)))
        ) {
          ids.push(staged.record_id);
        }
      }
    }

    return {
      outcome: "found",
      tenant_id: row.tenant_id,
      match_ids: ids,
      left_out_fields: [...reviewed.leftOut.values()].flatMap((left) =>
        left.reason_code === "confirmer_cannot_edit" ? [left.field_key] : [],
      ),
    };
  }

  const records = new Map<string, { [name: string]: Json; rows: number }>();

  const rows =
    plans.get(row.plan_revision)?.rows ?? new Map<number, StagedRow>();

  for (const [number, staged] of rows) {
    if (
      [null, groupOf(reviewed, staged)].includes(
        text.nullable().parse(args.p_group ?? null),
      ) &&
      endedAs(reviewed, staged, args)
    ) {
      const line = broughtIn(reviewed, staged);
      const id = line?.matched_record_id ?? staged.record_id;
      const leftOut = (line ?? staged).left_out_fields ?? null;
      const { reason_code: reason, refused_choice: refusedChoice } = staged;

      const excluded = reviewed.excluded.has(number);
      const expired = isExpired(reviewed, staged);
      const leftOutInReview = isLeftOutInReview(reviewed, staged);
      const { address_from_service: address } = staged.content;

      const multiple = (staged.fitted_record_ids?.length ?? 0) > 1;

      const linked = {
        related: staged.related !== undefined,
        address_open: staged.addressState === "open",
        set_records: peers(rows, staged).set_records,
      };

      const key = JSON.stringify([
        linked,
        multiple,
        id,
        reason,
        refusedChoice,
        address,
        excluded,
        leftOut,
        expired,
        leftOutInReview,
        line !== undefined,
      ]);

      records.set(key, {
        ...linked,
        multiple,
        excluded,
        expired,
        left_out_in_review: leftOutInReview,
        brought_in: line !== undefined,
        record_id: id,
        reason_code: reason,
        refused_choice: refusedChoice,
        left_out_fields: leftOut,
        address_from_service: address,
        rows: (records.get(key)?.rows ?? 0) + 1,
        last_row: number,
      });
    }
  }

  return {
    outcome: "found",
    tenant_id: row.tenant_id,
    revision: row.revision,
    brought_in_count: row.reviewed_count - row.review_left_out_count,
    records: [...records.values()],
  };
}

interface Held {
  readonly chunk: number;
  readonly size: number;
}

const refused = (message: string): Answer => ({ code: "22023", message });

interface Carried {
  readonly option?: z.output<typeof matchOption> | undefined;
  readonly choice: string;
  readonly actorId: string;
  readonly from: number;
}

function carriedChoice(
  { row, plans, decisions }: Reviewed,
  staged: StagedRow,
  given: Recorded,
  plan: Plan,
): Carried | null {
  const from = row.reviewed_plan_revision;

  if (
    from === null ||
    given.planned !== "needs_decision" ||
    given.reason_code === DECIDED_TOGETHER
  ) {
    return null;
  }

  const prior = plans.get(from);

  const sameFile =
    prior !== undefined && madeFrom(prior.content).file_id === row.file_id;

  const before = [...(prior?.rows.values() ?? [])].filter(
    (earlier) =>
      (!sameFile || earlier.content.ordinal === staged.content.ordinal) &&
      earlier.content_key === staged.content_key &&
      earlier.reason_code === given.reason_code &&
      isDeepStrictEqual(earlier.left_out_fields, given.left_out_fields) &&
      isDeepStrictEqual(earlier.fitted_record_ids, given.fitted_record_ids),
  );

  const [first] = before;
  const choice = first?.decision;

  const same = [...plan.rows.values()].filter(
    (item) =>
      (!sameFile || item.content.ordinal === staged.content.ordinal) &&
      item.content_key === staged.content_key,
  );

  if (
    choice === undefined ||
    choice === null ||
    choice === given.refused_choice ||
    before.some(
      ({ decision, record_id: id, record_revision: revision }) =>
        decision !== choice ||
        id !== first?.record_id ||
        !(
          (id === given.record_id && revision === given.record_revision) ||
          given.match_options?.some(
            (item) =>
              item.record_id === id && item.record_revision === revision,
          )
        ),
    ) ||
    before.length < same.length
  ) {
    return null;
  }

  const earlier = before[same.indexOf(staged)];

  const made = decisions.findLast(
    ({ plan_revision: revision, row_number: number, choice: madeChoice }) =>
      madeChoice !== "keeps_address" &&
      revision === from &&
      number === earlier?.content.ordinal,
  );

  const option = given.match_options?.find(
    (item) => item.record_id === earlier?.record_id,
  );

  return { choice, actorId: made?.actor_id ?? "", from, option };
}

function recordRows(
  reviewed: Reviewed,
  plan: Plan,
  given: readonly Recorded[],
  inChunk: (staged: StagedRow) => boolean,
): boolean {
  const found = given.flatMap((wanted) => {
    const staged = plan.rows.get(wanted.row_number);

    return staged?.planned === "checking" && inChunk(staged)
      ? [{ wanted, staged }]
      : [];
  });

  if (
    found.length !== given.length ||
    given.some(
      ({ planned, held_record_id: id, held_record_revision: revision }) =>
        [id, revision].some(
          (value) => (value !== null) !== (planned === "held"),
        ),
    ) ||
    given.some(
      ({ reason_code: reason, record_id: id, fitted_record_ids: fitted }) =>
        (reason !== null) !== (fitted !== null) ||
        (id !== null && fitted !== null && !fitted.includes(id)),
    ) ||
    given.some(
      ({ reason_code: reason, refused_choice: refusedChoice, ...row }) =>
        row.left_out_fields !== null &&
        (reason === null ||
          refusedChoice === "add_as_new" ||
          !isDeepStrictEqual(row.left_out_fields, ["email"])),
    )
  ) {
    return false;
  }

  for (const { wanted, staged } of found) {
    const {
      row_number: number,
      planned,
      problems,
      held_record_id: recordId,
      held_record_revision: recordRevision,
      ...match
    } = wanted;

    const carried = carriedChoice(reviewed, staged, wanted, plan);
    Object.assign(staged, match, carried?.option);
    staged.decision = carried?.choice ?? null;
    staged.planned =
      carried === null ? planned : decidedAs(carried.choice, staged);

    if (recordId !== null && recordRevision !== null) {
      plan.held.push({
        plan_revision: reviewed.row.checking_revision ?? 0,
        row_number: number,
        record_id: recordId,
        record_revision: recordRevision,
        state: "held",
        prepared_by: reviewed.row.checking_profile_id ?? "",
      });
    }

    if (planned === "needs_fixing") {
      staged.content = {
        ...staged.content,
        disposition: "needs_correction",
        effects: [],
        cells: staged.content.effects,
        problems: problems ?? [],
      };
    }

    if (carried !== null) {
      reviewed.decisions.push({
        plan_revision: reviewed.row.checking_revision ?? 0,
        row_number: number,
        revision: reviewed.row.revision,
        choice: carried.choice,
        actor_id: carried.actorId,
        operation_id: reviewed.row.checking_operation_id ?? "",
        carried_from: carried.from,
      });
    }
  }

  return true;
}

export const hasCorrections = (plan: Plan) =>
  [...plan.rows.values()].some(
    ({ content }) =>
      content.correction?.excluded === true ||
      (content.correction?.applied?.length ?? 0) > 0,
  );

function sourceOf(reviewed: Reviewed): Json {
  const { row, mappings, plans } = reviewed;
  const previous = plans.get(row.reviewed_plan_revision ?? 0);

  const usePrevious =
    previous &&
    row.edits_set_aside_revision !== row.reviewed_plan_revision &&
    (stillFits(reviewed, previous.mapping) ||
      madeFrom(previous.content).file_id !== row.file_id) &&
    hasCorrections(previous);

  return {
    edit_source: usePrevious ? previous.content : null,
    outcome: "found",
    tenant_id: row.tenant_id,
    file_id: row.file_id,
    file_type: row.file_type,
    decisions_from: row.reviewed_plan_revision,
    option_choices: optionChoices(reviewed),
    mapping: mappings[(row.mapping_version ?? 0) - 1] ?? null,
    column_modes: row.column_modes,
    column_clears: row.column_clears,
  };
}

export const isChecked = ({ row }: Reviewed, context: RequestRow["context"]) =>
  row.checking_revision !== null &&
  row.checking_revision === context.planRevision &&
  row.checking_profile_id === context.actorId &&
  row.checking_stopped === null;

export function planChunk(
  name: string,
  reviewed: Reviewed,
  { chunk, size }: Held,
  args: Arguments,
): Answer {
  const { row, plans } = reviewed;
  const tenant = row.tenant_id;
  const revision = row.checking_revision ?? 0;
  const plan = plans.get(revision);
  const from = (chunk - 2) * size;

  const inChunk = ({ position }: StagedRow) =>
    position > from && position <= from + size;

  switch (name) {
    case "read_import_cell_edits": {
      const after = whole.parse(args.p_after_row);
      const column = whole.parse(args.p_after_column);

      const previous = plans.get(row.reviewed_plan_revision ?? 0);

      const cells = [...(previous?.rows.values() ?? [])]
        .flatMap(({ content }) => {
          const { correction, ordinal } = content;

          if (!correction) {
            return [];
          }

          const refs = correction.applied ?? [];

          return [
            ...refs.map((ref) => ({
              row: ordinal,
              column: ref.column,
              key: correction.key,
              sourceRow: ref.row,
              revision: ref.revision,
              value:
                reviewed.appliedValues.get(
                  `${ref.revision}/${ref.row}/${ref.column}`,
                ) ?? null,
            })),
            ...(correction.excluded
              ? [
                  {
                    row: ordinal,
                    column: 0,
                    key: correction.key,
                    sourceRow: ordinal,
                    revision: row.revision,
                    value: null,
                  },
                ]
              : []),
          ];
        })
        .filter(
          (edit) =>
            edit.row > after || (edit.row === after && edit.column > column),
        )
        .sort((a, b) => a.row - b.row || a.column - b.column)
        .slice(0, 1000);

      return { data: { outcome: "found", tenant_id: tenant, cells } };
    }

    case "read_import_plan_chunk": {
      return {
        data:
          chunk === 1
            ? sourceOf(reviewed)
            : z.json().parse({
                outcome: "found",
                tenant_id: tenant,
                row_count: plan?.count ?? null,
                source: plan === undefined ? null : madeFrom(plan.content),
                rows: [...(plan?.rows.values() ?? [])].flatMap((staged) =>
                  inChunk(staged) && staged.planned === "checking"
                    ? [
                        {
                          row: staged.content.ordinal,
                          source_id: staged.source_id,
                          household_rows: rowsInHousehold(plan, staged),
                          effects: staged.content.effects,
                          matching: staged.content.matching ?? null,
                        },
                      ]
                    : [],
                ),
              }),
      };
    }

    case "open_import_plan": {
      const content = text.parse(args.p_content);
      const parsed = planContentSchema.parse(JSON.parse(content));

      if (chunk !== 1 || parsed.decisionsFrom !== row.reviewed_plan_revision) {
        return refused("not this plan");
      }

      if (plan === undefined) {
        plans.set(revision, {
          mapping: row.mapping_version,
          content,
          count: parsed.rowCount,
          rows: new Map(),
          held: [],
        });
      }

      return {
        data: {
          outcome:
            plan === undefined || plan.content === content
              ? "opened"
              : "out_of_date",
          tenant_id: tenant,
        },
      };
    }

    case "stage_import_plan_rows": {
      if (chunk !== 1 || plan === undefined) {
        return refused("only the first chunk");
      }

      const first = whole.parse(args.p_first_position);

      for (const [index, item] of stagedSchema.parse(args.p_rows).entries()) {
        if (!plan.rows.has(item.content.ordinal)) {
          const planned =
            item.content.disposition === "proposed"
              ? "checking"
              : "needs_fixing";

          if (item.content.correction?.excluded) {
            reviewed.excluded.add(item.content.ordinal);
          }

          plan.rows.set(item.content.ordinal, {
            ...item,
            ...NO_MATCH,
            position: first + index,
            planned: reviewed.excluded.has(item.content.ordinal)
              ? "left_out"
              : planned,
            decision: null,
          });
        }
      }

      return { data: { outcome: "staged", tenant_id: tenant } };
    }

    default: {
      return plan !== undefined &&
        recordRows(reviewed, plan, recordedSchema.parse(args.p_rows), inChunk)
        ? { data: { outcome: "recorded", tenant_id: tenant } }
        : refused("not in this chunk");
    }
  }
}
