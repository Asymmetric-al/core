import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessSubject } from "./data-tools-access";
import type { DataToolsKey } from "./data-tools-levels";
import type {
  ImportCaller,
  ImportCommandPorts,
  MadeDecision,
  ReviewCaller,
} from "./import-commands";
import { openCleanFile, readFileStart } from "./import-files";
import type { FileStart } from "./import-files";
import { LIVE_IMPORT_OWNERS, MATCH_REASONS } from "./import-owners";
import type { PeopleField } from "./import-owners";
import {
  createImportRecords,
  PROBLEM_CODES,
  ROW_OUTCOMES,
  SEPARATORS,
} from "./import-records";
import type {
  ImportKind,
  ImportMapping,
  ImportRecord,
  WaitsFor,
} from "./import-records";
import {
  accessEnds,
  addPeople,
  CHECK_STOPPED_WORDS,
  CHOICE_WORDS,
  choiceNotPossible,
  columnName,
  CORRECT_FOR_CHOICE,
  GROUP_WORDS,
  HELD_ROW_WORDS,
  IMPORT_WORDS,
  KEPT_WORDS,
  KIND_WORDS,
  MATCHED_BY_WORDS,
  NOT_STARTED_WORDS,
  notOpenRows,
  PROBLEM_WORDS,
  REASON_WORDS,
  REFUSAL_WORDS,
  STATUS_WORDS,
  WAITING_WORDS,
  waitingAfter,
} from "./import-words";
import { OUTCOMES } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import { REVIEW_GROUPS, ROW_CHOICES } from "./plan-groups";
import type { ReviewGroup, RowChoice } from "./plan-groups";
import {
  isListed,
  readGroupSight,
  reviewPages,
  seesMatch,
} from "./record-sight";
import type { Sights } from "./record-sight";
import { choicesOf, createReviewRecords } from "./review-records";
import type { ReviewRecord, ReviewRow, RowsWanted } from "./review-records";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import {
  checkTarget,
  NO_SWITCH_PAUSE,
  staffSwitchReader,
} from "./switch-state";
import { identifier } from "./telemetry";

const PAGE_ROWS = 100;

const problemsSchema = z.strictObject({
  importId: z.guid(),
  afterRow: z.int().nonnegative().default(0),
});

const outcomesSchema = problemsSchema.extend({
  outcome: z.enum(ROW_OUTCOMES),
});

const rowsSchema = problemsSchema.extend({
  planRevision: z.int().positive(),
  group: z.enum(REVIEW_GROUPS),
  reason: z.enum(MATCH_REASONS).optional(),
  problem: z.enum(PROBLEM_CODES).optional(),
  search: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((word) => !word.includes("\0"))
    .optional(),
});

const fileStartSchema = z.strictObject({
  importId: z.guid(),
  separator: z.enum(SEPARATORS).optional(),
  encoding: z.literal("windows-1252").optional(),
});

export interface OfferedKind {
  readonly kind: ImportKind;
  readonly label: string;
}

export type CheckView =
  | {
      readonly state: "running";
      readonly startedAt: string;
      readonly working: boolean;
    }
  | {
      readonly state: "stopped";
      readonly happened: string;
      readonly nextStep: string;
    };

function nextStepOf(
  code: OutcomeCode,
  hasOwnWords: boolean,
  mayPrepare: boolean,
): string {
  if (!mayPrepare) {
    return NOT_STARTED_WORDS.askForNew;
  }

  if (code === "file_not_safe") {
    return NOT_STARTED_WORDS.otherFile;
  }

  return hasOwnWords ? NOT_STARTED_WORDS.nextStep : OUTCOMES[code].nextStep;
}

function noticeOf(
  { status, stopped }: ImportRecord,
  mayPrepare: boolean,
): string | undefined {
  if (stopped !== undefined) {
    const { reason, nextStep } = OUTCOMES[stopped];

    if (status === "stopped") {
      const words: Partial<Record<OutcomeCode, string>> =
        NOT_STARTED_WORDS.happened;

      const own = words[stopped];

      return `${own ?? reason} ${NOT_STARTED_WORDS.nothingAdded} ${nextStepOf(stopped, own !== undefined, mayPrepare)}`;
    }

    return `${reason} ${nextStep}`;
  }

  return status === "importing" ? IMPORT_WORDS.canLeave : undefined;
}

export interface ImportView {
  readonly outcome: "found";
  readonly id: string;
  readonly name: string;
  readonly kind: OfferedKind;
  readonly status: {
    readonly code: ImportRecord["status"];
    readonly label: string;
  };
  readonly revision: number;
  readonly confirmed: boolean;
  readonly check: CheckView | undefined;
  readonly plan: ImportRecord["plan"];
  readonly groups: readonly {
    readonly group: ReviewGroup;
    readonly label: string;
    readonly rows: number;
  }[];
  readonly outcomes: { readonly written: number; readonly notWritten: number };
  readonly whatChanged:
    | readonly {
        readonly group: ReviewGroup;
        readonly label: string;
        readonly before: number;
        readonly now: number;
      }[]
    | undefined;
  readonly confirm: string | undefined;
  readonly accessEnds: string | undefined;
  readonly confirmUnchecked: boolean;
  readonly notice: string | undefined;
  readonly prepared:
    | {
        readonly hasFile: boolean;
        readonly fileName: string | null | undefined;
        readonly mapping: ImportMapping | undefined;
        readonly fields: readonly Pick<
          PeopleField,
          "key" | "label" | "required"
        >[];
      }
    | undefined;
}

export interface ProblemView {
  readonly outcome: "found";
  readonly label: string;
  readonly rows: readonly {
    readonly row: number;
    readonly problems: readonly {
      readonly column: number;
      readonly field: string | null;
      readonly happened: string;
      readonly nextStep: string;
    }[];
  }[];
  readonly nextAfterRow: number | undefined;
}

type Offered = Omit<MadeDecision, "id">;

export interface RowView {
  readonly row: number;
  readonly group: ReviewGroup;
  readonly cells:
    | readonly {
        readonly column: number;
        readonly label: string;
        readonly value: string;
      }[]
    | undefined;
  readonly problems: readonly {
    readonly label: string;
    readonly happened: string;
    readonly nextStep: string;
  }[];
  readonly reason:
    | {
        readonly code: string;
        readonly happened: string;
        readonly nextStep: string;
      }
    | undefined;
  readonly notice: string | undefined;
  readonly match:
    | { readonly record: string; readonly how: string | undefined }
    | undefined;
  readonly changes:
    | readonly {
        readonly label: string;
        readonly now: string | undefined;
        readonly inYourFile: string | undefined;
        readonly result: string | undefined;
        readonly note: string | undefined;
      }[]
    | undefined;
  readonly decision: MadeDecision | undefined;
  readonly choices: readonly Offered[] | undefined;
  readonly notPossible:
    | readonly (Offered & {
        readonly happened: string;
        readonly nextStep: string;
      })[]
    | undefined;
}

interface NotOpen {
  readonly rows: number;
  readonly label: string;
}

interface ReasonView {
  readonly code: string;
  readonly happened: string;
  readonly nextStep: string;
  readonly rows: number;
  readonly choices:
    | readonly (Offered & { readonly rows: number })[]
    | undefined;
}

export interface RowsView {
  readonly outcome: "found";
  readonly rows: readonly RowView[];
  readonly nextAfterRow: number | undefined;
  readonly notOpen: NotOpen | undefined;
  readonly reasons: readonly ReasonView[] | undefined;
}

export interface OutcomeView {
  readonly outcome: "found";
  readonly rows: readonly {
    readonly row: number;
    readonly happened: string;
    readonly nextStep?: string;
  }[];
  readonly nextAfterRow: number | undefined;
  readonly notOpen: NotOpen | undefined;
}

const nextAfter = (rows: readonly { readonly ordinal: number }[]) =>
  rows.length === PAGE_ROWS ? rows.at(-1)?.ordinal : undefined;

function checkOf(
  { check }: ImportRecord,
  working: boolean,
): CheckView | undefined {
  if (check === undefined) {
    return undefined;
  }

  const { startedAt, stopped } = check;

  if (stopped === undefined) {
    return { state: "running", startedAt, working };
  }

  const own: Partial<
    Record<
      OutcomeCode,
      { readonly happened: string; readonly nextStep: string }
    >
  > = CHECK_STOPPED_WORDS;

  const { reason, nextStep } = OUTCOMES[stopped];

  return {
    state: "stopped",
    ...(own[stopped] ?? { happened: reason, nextStep }),
  };
}

function changedIn({
  plan,
  replaced,
  confirmed,
}: ImportRecord): ImportView["whatChanged"] {
  if (plan === undefined || replaced === undefined || confirmed) {
    return undefined;
  }

  const changed = REVIEW_GROUPS.flatMap((group) => {
    const before = replaced[group];
    const now = plan.groups[group];

    return before === now
      ? []
      : [{ group, label: GROUP_WORDS[group], before, now }];
  });

  return changed.length === 0 ? undefined : changed;
}

const shownStatus = ({ status, plan }: ImportRecord): ImportRecord["status"] =>
  status === "ready_to_review" && plan === undefined ? "checking_file" : status;

function matchOf(
  { record_id: id, matched_by: by }: ReviewRow,
  sights: Sights,
): RowView["match"] {
  const sight = id === null ? undefined : sights.get(id);

  return sight?.sight === "seen"
    ? {
        record: sight.label,
        how: by === null ? undefined : MATCHED_BY_WORDS[by],
      }
    : undefined;
}

const joined = (
  values: readonly { readonly field: string | null; readonly value: string }[],
  key: string,
) => {
  const found = values.flatMap(({ field, value }) =>
    field === key ? [value] : [],
  );

  return found.length === 0 ? undefined : found.join(", ");
};

function changesOf(
  { record_id: id, changes, cells }: ReviewRow,
  sights: Sights,
  labelOf: (field: string) => string,
): RowView["changes"] {
  const sight = id === null ? undefined : sights.get(id);

  if (changes === null || sight?.sight !== "seen") {
    return undefined;
  }

  return changes.map((change) => {
    const now = joined(sight.now, change.field);

    return {
      label: labelOf(change.field),
      now,
      inYourFile: joined(cells, change.field),
      result: change.kept ? now : change.result,
      note: change.kept ? KEPT_WORDS : undefined,
    };
  });
}

const offered = (choice: RowChoice): Offered => ({
  choice,
  label: CHOICE_WORDS[choice],
});

const notPossibleIn = (
  { refused_choice: choice, refused_fields: fields }: ReviewRow,
  labels: ReadonlyMap<string, string>,
): NonNullable<RowView["notPossible"]> =>
  choice === null
    ? []
    : [
        {
          ...offered(choice),
          happened: choiceNotPossible(
            (fields ?? []).flatMap((field) => labels.get(field) ?? []),
          ),
          nextStep: CORRECT_FOR_CHOICE,
        },
      ];

function reasonsOf(
  records: readonly ReviewRecord[],
  mayDecide: boolean,
): readonly ReasonView[] {
  return MATCH_REASONS.flatMap((code) => {
    const found = records.filter(({ reason_code: reason }) => reason === code);

    const count = (counted: readonly ReviewRecord[]) =>
      counted.reduce((sum, { rows }) => sum + rows, 0);

    return found.length === 0
      ? []
      : [
          {
            code,
            ...REASON_WORDS[code],
            rows: count(found),
            choices: mayDecide
              ? ROW_CHOICES.map((choice) => ({
                  ...offered(choice),
                  rows: count(
                    found.filter((record) =>
                      choicesOf(record).includes(choice),
                    ),
                  ),
                }))
              : undefined,
          },
        ];
  });
}

function rowView(
  row: ReviewRow,
  sights: Sights,
  { seesCells, mayDecide }: { seesCells: boolean; mayDecide: boolean },
  labels: ReadonlyMap<string, string>,
): RowView {
  const { decision, decision_id: decisionId } = row;
  const reason = seesMatch(row, sights) ? row.reason_code : null;
  const offers = reason !== null && mayDecide;

  const labelOf = (field: string | null, column: number) =>
    (field === null ? undefined : labels.get(field)) ?? columnName(column);

  return {
    row: row.row,
    group: row.group,
    cells: seesCells
      ? row.cells.map(({ field, column, value }) => ({
          column,
          label: labelOf(field, column),
          value,
        }))
      : undefined,
    problems: seesCells
      ? row.problems.map(({ code, field, column }) => ({
          label: labelOf(field, column),
          ...PROBLEM_WORDS[code],
        }))
      : [],
    reason:
      reason === null ? undefined : { code: reason, ...REASON_WORDS[reason] },
    notice: row.group === "held" ? HELD_ROW_WORDS : undefined,
    match: matchOf(row, sights),
    changes: seesCells
      ? changesOf(row, sights, (field) => labels.get(field) ?? field)
      : undefined,
    decision:
      reason !== null && decision !== null && decisionId !== null
        ? { id: decisionId, ...offered(decision) }
        : undefined,
    choices: offers ? choicesOf(row).map(offered) : undefined,
    notPossible: offers ? notPossibleIn(row, labels) : undefined,
  };
}

export function createImportQueries({
  owners = LIVE_IMPORT_OWNERS,
  access,
  registry,
  openReview = openImportReview,
  switchPause = NO_SWITCH_PAUSE,
}: ImportCommandPorts = {}) {
  const { decide } = createDataToolsAccess(access);

  const refusedFor = async (
    subject: AccessSubject,
    key: DataToolsKey,
  ): Promise<Refused | undefined> => {
    const decision = await decide(subject, { key });

    if (decision.allowed) {
      return undefined;
    }

    return refuse(
      decision.reason === "not_held"
        ? "access_refused"
        : "temporarily_unavailable",
    );
  };

  const readRight = async (
    subject: AccessSubject,
    key: DataToolsKey,
  ): Promise<
    { readonly outcome: "read"; readonly isHeld: boolean } | Refused
  > => {
    const refused = await refusedFor(subject, key);

    return refused?.code === "temporarily_unavailable"
      ? refused
      : { outcome: "read", isHeld: refused === undefined };
  };

  const whyWaiting = async (
    { subject: { tenantId }, client }: ImportCaller,
    { kind, actingPersonId }: ImportRecord,
    waitsFor: WaitsFor | null,
    timeZone: string,
  ): Promise<string> => {
    const target = await checkTarget(
      staffSwitchReader(client),
      tenantId,
      kind,
      registry,
    );

    if (!target.on) {
      return target.code === "switch_unreadable"
        ? WAITING_WORDS.kindUnreadable
        : WAITING_WORDS.kindOff;
    }

    if (await switchPause(tenantId)) {
      return WAITING_WORDS.switchPause;
    }

    if (waitsFor !== null) {
      const { kind: running, started_at: startedAt } = waitsFor;

      return running === null || startedAt === null
        ? WAITING_WORDS.afterAnother
        : waitingAfter(
            {
              person: waitsFor.started_by,
              kind: running,
              startedAt: new Date(startedAt),
            },
            timeZone,
          );
    }

    const right =
      actingPersonId === undefined
        ? undefined
        : await refusedFor(
            {
              tenantId: identifier(tenantId),
              personId: identifier(actingPersonId),
            },
            "imports.run",
          );

    return right?.code === "temporarily_unavailable"
      ? WAITING_WORDS.rightsUnreadable
      : WAITING_WORDS.soon;
  };

  const fieldsFor = async (subject: AccessSubject) => {
    const catalog = await owners?.peopleFields(subject);

    return (catalog?.fields ?? []).map(({ key, label, required }) => ({
      key,
      label,
      required,
    }));
  };

  const readListed = async (
    { subject, assignment }: ReviewCaller,
    wanted: Omit<RowsWanted, "limit"> & { readonly group: ReviewGroup },
  ) => {
    const review = createReviewRecords(
      openReview(assignment),
      subject.tenantId,
    );

    const { group, afterRow, reason, problem, search } = wanted;

    const isWhole = [reason, problem, search].every(
      (filter) => filter === undefined,
    );

    let sight: ReturnType<typeof readGroupSight> | undefined;

    const readSight = async () =>
      await (sight ??= readGroupSight(review, owners, subject, wanted));

    const reasoned =
      group === "needs_decision" && isWhole && afterRow === 0
        ? await readSight()
        : undefined;

    if (reasoned?.outcome === "refused") {
      return reasoned;
    }

    const listed: { readonly row: ReviewRow; readonly sights: Sights }[] = [];
    let confirmed = false;

    for await (const page of reviewPages(review, owners, subject, {
      ...wanted,
      limit: PAGE_ROWS,
    })) {
      if (page.outcome === "refused") {
        return page;
      }

      const { rows, sights, isLast } = page;
      ({ confirmed } = page);

      listed.push(
        ...rows
          .filter((row) => isListed(row, sights))
          .slice(0, PAGE_ROWS - listed.length)
          .map((row) => ({ row, sights })),
      );

      if (listed.length === PAGE_ROWS || isLast) {
        break;
      }

      const known = await readSight();

      if (known.outcome === "refused") {
        return known;
      }

      if (known.lastRow <= (rows.at(-1)?.row ?? 0)) {
        break;
      }
    }

    const isFull = listed.length === PAGE_ROWS;
    const known = isFull || !isWhole ? undefined : await readSight();

    if (known?.outcome === "refused") {
      return known;
    }

    const notListed = known?.notListed ?? 0;

    return {
      outcome: "found",
      confirmed,
      listed,
      reasoned: reasoned?.visible,
      nextAfterRow: isFull ? listed.at(-1)?.row.row : undefined,
      notOpen:
        notListed === 0
          ? undefined
          : { rows: notListed, label: notOpenRows(group, notListed) },
    } as const;
  };

  return {
    async offeredKinds({
      subject,
      client,
    }: ImportCaller): Promise<readonly OfferedKind[] | Refused> {
      if (owners === undefined) {
        return [];
      }

      const prepare = await readRight(subject, "imports.prepare");

      if (prepare.outcome === "refused") {
        return prepare;
      }

      if (!prepare.isHeld) {
        return [];
      }

      const { on } = await checkTarget(
        staffSwitchReader(client),
        subject.tenantId,
        "people_import",
        registry,
      );

      return on
        ? [{ kind: "people_import", label: KIND_WORDS.people_import }]
        : [];
    },

    async readImport(
      caller: ImportCaller,
      importId: string,
    ): Promise<ImportView | Refused> {
      const { subject, client } = caller;
      const refused = await refusedFor(subject, "imports.view");

      if (refused !== undefined) {
        return refused;
      }

      if (!z.guid().safeParse(importId).success) {
        return refuse("import_not_found");
      }

      const found = await createImportRecords(client, subject.tenantId).read(
        importId,
      );

      if (found.outcome === "refused") {
        return found;
      }

      const { import: record, mapping } = found;
      const { plan, kind, confirmed } = record;
      const status = shownStatus(record);

      const ready =
        !confirmed &&
        plan !== undefined &&
        plan.new > 0 &&
        plan.needsFixing === 0 &&
        plan.groups.needs_decision === 0;

      const mayRun = ready
        ? await decide(subject, { key: "imports.run" })
        : undefined;

      const mayStart = mayRun?.allowed === true;
      const prepare = await readRight(subject, "imports.prepare");

      if (prepare.outcome === "refused") {
        return prepare;
      }

      return {
        outcome: "found",
        id: record.id,
        name: record.name,
        kind: { kind, label: KIND_WORDS[kind] },
        status: { code: status, label: STATUS_WORDS[status] },
        revision: record.revision,
        confirmed,
        check: checkOf(record, found.check_opened),
        plan,
        groups:
          plan === undefined
            ? []
            : REVIEW_GROUPS.map((group) => ({
                group,
                label: GROUP_WORDS[group],
                rows: plan.groups[group],
              })),
        outcomes: { written: record.written, notWritten: record.notWritten },
        whatChanged: changedIn(record),
        confirm: ready && mayStart ? addPeople(plan.new) : undefined,
        accessEnds:
          mayStart && mayRun.endsAt !== null
            ? accessEnds(mayRun.endsAt, found.time_zone)
            : undefined,
        confirmUnchecked:
          mayRun?.allowed === false && mayRun.reason !== "not_held",
        notice:
          record.status === "waiting_to_start"
            ? `${await whyWaiting(caller, record, found.waits_for, found.time_zone)} ${IMPORT_WORDS.canLeave}`
            : noticeOf(record, prepare.isHeld),
        prepared: prepare.isHeld
          ? {
              hasFile: record.file !== undefined,
              fileName: record.file?.name,
              mapping: mapping ?? undefined,
              fields:
                mapping === null || confirmed ? [] : await fieldsFor(subject),
            }
          : undefined,
      };
    },

    async readFileStart(
      { subject, client }: ImportCaller,
      given: Json,
    ): Promise<FileStart | Refused> {
      const refused = await refusedFor(subject, "imports.prepare");

      if (refused !== undefined) {
        return refused;
      }

      const request = fileStartSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      if (owners === undefined) {
        return refuse("people_import_not_ready");
      }

      const { importId, ...options } = request.data;

      const found = await createImportRecords(client, subject.tenantId).read(
        importId,
      );

      if (found.outcome === "refused") {
        return found;
      }

      const file = await openCleanFile(owners, found.import, []);

      return "outcome" in file ? file : await readFileStart(file, options);
    },

    async readProblems(
      { subject, client }: ImportCaller,
      given: Json,
    ): Promise<ProblemView | Refused> {
      const refused = await refusedFor(subject, "imports.prepare");

      if (refused !== undefined) {
        return refused;
      }

      const request = problemsSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const { importId, afterRow } = request.data;

      const found = await createImportRecords(
        client,
        subject.tenantId,
      ).readProblems(importId, afterRow, PAGE_ROWS);

      if (found.outcome === "refused") {
        return found;
      }

      return {
        outcome: "found",
        label: IMPORT_WORDS.needsFixing,
        rows: found.rows.map(({ ordinal, problems }) => ({
          row: ordinal,
          problems: problems.map(({ code, column, field }) => ({
            column,
            field,
            ...PROBLEM_WORDS[code],
          })),
        })),
        nextAfterRow: nextAfter(found.rows),
      };
    },

    async readRows(
      caller: ReviewCaller,
      given: Json,
    ): Promise<RowsView | Refused> {
      const { subject } = caller;
      const refused = await refusedFor(subject, "imports.view");

      if (refused !== undefined) {
        return refused;
      }

      const request = rowsSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const prepare = await readRight(subject, "imports.prepare");

      if (prepare.outcome === "refused") {
        return prepare;
      }

      const { isHeld: seesCells } = prepare;
      const { search, problem } = request.data;

      if (!seesCells && (search !== undefined || problem !== undefined)) {
        return refuse("access_refused");
      }

      const found = await readListed(caller, request.data);

      if (found.outcome === "refused") {
        return found;
      }

      const fields = seesCells ? await fieldsFor(subject) : [];
      const labels = new Map(fields.map(({ key, label }) => [key, label]));
      const mayDecide = seesCells && !found.confirmed;

      return {
        outcome: "found",
        rows: found.listed.map(({ row, sights }) =>
          rowView(row, sights, { seesCells, mayDecide }, labels),
        ),
        nextAfterRow: found.nextAfterRow,
        notOpen: found.notOpen,
        reasons: found.reasoned && reasonsOf(found.reasoned, mayDecide),
      };
    },

    async readOutcomes(
      caller: ReviewCaller,
      given: Json,
    ): Promise<OutcomeView | Refused> {
      const { subject, client } = caller;
      const refused = await refusedFor(subject, "imports.view");

      if (refused !== undefined) {
        return refused;
      }

      const request = outcomesSchema.safeParse(given);

      if (!request.success) {
        return refuse("request_refused");
      }

      const { importId, outcome, afterRow } = request.data;

      const read = await createImportRecords(client, subject.tenantId).read(
        importId,
      );

      if (read.outcome === "refused") {
        return read;
      }

      const { plan } = read.import;

      const found =
        plan === undefined
          ? undefined
          : await readListed(caller, {
              importId,
              planRevision: plan.revision,
              group: "new",
              outcome,
              afterRow,
            });

      if (found?.outcome === "refused") {
        return found;
      }

      return {
        outcome: "found",
        rows: (found?.listed ?? []).map(
          ({ row: { row, outcome_code: code } }) => ({
            row,
            ...(code === null
              ? { happened: IMPORT_WORDS.added }
              : REFUSAL_WORDS[code]),
          }),
        ),
        nextAfterRow: found?.nextAfterRow,
        notOpen: found?.notOpen,
      };
    },
  };
}
