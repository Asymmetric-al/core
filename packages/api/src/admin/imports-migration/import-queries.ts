import { importProfiles } from "@asym/lib/import/profiles";
import type { ImportProfiles } from "@asym/lib/import/profiles";
import { isCountry, offeredBlankTokens } from "@asym/lib/import/cells";
import type { Json } from "@asym/database/types";
import { z } from "zod";

import { openImportReview } from "../../identity/tenant-guard";
import { templateKey } from "./column-matcher";
import { clearedFields, columnsToWrite, withModes } from "./column-modes";
import { fileVisibility, isAddressKind, isYes, readAs } from "./column-use";
import {
  columnModesView,
  idReport,
  leftOutView,
  mappingView,
  overridesView,
  protectedIn,
  valuesChangedView,
} from "./column-views";
import type {
  ColumnModeView,
  IdReportView,
  LeftOutView,
  MappingView,
  ModesViewer,
  OverrideView,
  ValuesChanged,
} from "./column-views";
import { createDataToolsAccess } from "./data-tools-access";
import type { AccessSubject, RightEnd } from "./data-tools-access";
import type { DataToolsKey } from "./data-tools-levels";
import { readTogether, TOGETHER_GROUPS } from "./decide-together";
import type { TogetherSight } from "./decide-together";
import type {
  ImportCaller,
  ImportCommandPorts,
  MadeDecision,
  ReviewCaller,
} from "./import-commands";
import { historyView, latestChangeIn, whyBuiltAgain } from "./import-history";
import type { HistoryEntry, LatestChange } from "./import-history";
import {
  discardOf,
  LIST_WORDS,
  momentIn,
  renamedOf,
  resultOf,
} from "./import-list-words";
import type { Renamed } from "./import-list-words";
import { progressOf } from "./import-progress";
import { createFileRecords, readFileValues } from "./import-file-records";
import type {
  FileRestrictions,
  FileSheet,
  StoredFile,
} from "./import-file-records";
import {
  holdsSheets,
  openCleanFile,
  readFileStart,
  tooManyRows,
} from "./import-files";
import type { FileStart } from "./import-files";
import {
  askedAbout,
  blockingFields,
  checkResume,
  remainingIn,
  isWriteWithheld,
  optionFieldFor,
  lockedAmong,
  lockedRestrictions,
  fitsSeen,
  restoredPeople,
  visibleFits,
  visibleWrites,
} from "./field-rights";
import type { LockedRestrictions } from "./field-rights";
import { LIVE_IMPORT_OWNERS, MATCH_REASONS } from "./import-owners";
import type { MatchReason, PeopleField, RowReason } from "./import-owners";
import {
  createImportRecords,
  didNotComeIn,
  isClearOpen,
  needsBesideRun,
  PROBLEM_CODES,
  ROW_OUTCOMES,
  SEPARATORS,
} from "./import-records";
import type {
  FoundImport,
  ImportKind,
  ImportMapping,
  ImportRecord,
  RowOutcome,
  RowsThatDidNotComeIn,
  WaitsFor,
} from "./import-records";
import {
  READING_CHANGED,
  READING_WORDS,
  accessEnds,
  ADDITION_WORDS,
  cannotConfirmWithout,
  CLEAR_WORDS,
  alsoFromService,
  CHECK_STOPPED_WORDS,
  choiceLabel,
  choiceNotPossible,
  columnName,
  CORRECT_FOR_CHOICE,
  cameFromRow,
  EMAIL_LEFT_OUT_WORDS,
  ENCODING_WORDS,
  END_WORDS,
  ENDED_WORDS,
  FILE_STATE_WORDS,
  FILE_STOPPED_WORDS,
  DUPLICATE_WORDS,
  DUPLICATE_UNFINISHED,
  EXPIRED_ROW_WORDS,
  FILING_ACCESS_LOST,
  FILING_UNFINISHED,
  FILING_WORDS,
  GROUP_WORDS,
  HELD_REVIEW_WORDS,
  REVIEW_RETURNED,
  reviewProgressWords,
  HELD_ROW_WORDS,
  IMPORT_WORDS,
  KIND_WORDS,
  lockedColumnLabel,
  lostWhileWriting,
  MATCHED_BY_WORDS,
  NOT_RESTRICTED_WORDS,
  NOT_STARTED_WORDS,
  nextAfterStop,
  NOT_WRITTEN_WORDS,
  notOpenRows,
  ONE_SHEET,
  sheetNumber,
  peopleFit,
  peopleRestored,
  permissionLost,
  problemWords,
  REASON_WORDS,
  RESTORE_WORDS,
  SHARED_ADDRESS_WORDS,
  relatedWords,
  separateRows,
  relatedCount,
  emailLeftOut,
  holderWithoutEmail,
  sharingWords,
  householdWords,
  REFUSAL_WORDS,
  REPLACE_WORDS,
  restrictionsNotSaved,
  rowNotWritten,
  rowsNotWritten,
  SOURCE_CONFLICT_WORDS,
  startClearing,
  startReplacing,
  startWords,
  stepWithoutEmail,
  STATUS_WORDS,
  WAITING_WORDS,
  waitingFor,
  wasNotWritten,
  willNotBeWritten,
  WITHHELD_ROW_WORDS,
} from "./import-words";
import type { ProtectedColumn } from "./import-words";
import { OUTCOMES, rowLimitReason } from "./outcome-codes";
import type { OutcomeCode } from "./outcome-codes";
import {
  DECIDED_TOGETHER,
  REVIEW_GROUPS,
  ROW_CHOICES,
  TOGETHER_CHOICES,
} from "./plan-groups";
import type { ReviewGroup, RowChoice } from "./plan-groups";
import {
  isListed,
  linkSchema,
  readDuplicateSights,
  readGroupSight,
  readSights,
  reviewPages,
  seesMatch,
} from "./record-sight";
import type { DuplicateSight, Sights } from "./record-sight";
import {
  choicesOf,
  createReviewRecords,
  groupChoices,
  isDecidedTogether,
  rowsOf,
} from "./review-records";
import type {
  HeldStatus,
  OmittedIdentifiers,
  OmittedRows,
  ReviewRecord,
  ReviewRow,
  RowsWanted,
} from "./review-records";
import {
  asksForNoContact,
  cellLabels,
  hiddenFieldsIn,
  PAGE_ROWS,
  shownCells,
} from "./row-cells";
import type { KnownFields } from "./row-cells";
import { changesOf, isAlone } from "./row-changes";
import type { ShownChange } from "./row-changes";
import { refuse } from "./source-binding-ports";
import type { Refused } from "./source-binding-ports";
import { sourceFields, sourceLabel } from "./source-names";
import { listSourceNamespaces } from "./source-namespaces";
import {
  checkTarget,
  NO_SWITCH_PAUSE,
  staffSwitchReader,
} from "./switch-state";
import { identifier } from "./telemetry";

const problemsSchema = z.strictObject({
  importId: z.guid(),
  afterRow: z.int32().nonnegative().default(0),
});

const valuesSchema = problemsSchema.extend({
  column: z.int32().positive(),
  search: z.string().trim().max(200).optional(),
  spellingAfter: z.int32().nonnegative().default(0),
});

const outcomesSchema = problemsSchema.extend({
  outcome: z.enum(ROW_OUTCOMES),
});

const rowsSchema = problemsSchema.extend({
  planRevision: z.int32().positive(),
  group: z.enum(REVIEW_GROUPS),
  reason: z.enum([...MATCH_REASONS, "same_address", "related"]).optional(),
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
  fileId: z.guid(),
  expectedRevision: z.int32().positive(),
  separator: z.enum(SEPARATORS).optional(),
  sheet: z.int32().positive().optional(),
});

const seenSchema = z.object({
  importId: z.guid(),
  expectedRevision: z.int().optional(),
  planRevision: z.int().optional(),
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

interface Advice {
  readonly happened: string;
  readonly nextStep: string;
}

export interface FileView {
  readonly readRevision: number;
  readonly id: string;
  readonly state:
    | "waiting"
    | "reading"
    | "read"
    | "separator_needed"
    | "sheet_needed"
    | "stopped"
    | "refused"
    | "infected";
  readonly advice: Advice | undefined;
  readonly readAgain: boolean;
  readonly otherSeparator: boolean;
  readonly separator: StoredFile["separator"];
  readonly sheets: readonly FileSheet[];
  readonly sheet: number | undefined;
  readonly summary:
    | {
        readonly rows: number;
        readonly allRows?: number | undefined;
        readonly columns: number;
        readonly sheet: string;
        readonly text: string | undefined;
        readonly formulas: number | undefined;
      }
    | undefined;
  readonly letters: { readonly samples: readonly string[] } | undefined;
}

const isEveryRowDecided = ({
  plan,
  written,
  notWritten,
  filledIn,
  notFilledIn,
  keptOutcomes,
}: ImportRecord): boolean =>
  plan !== undefined &&
  written + notWritten + filledIn + notFilledIn + keptOutcomes >=
    plan.new + plan.updates;

const ENDED_BEFORE_SAVING: ReadonlySet<ImportRecord["status"]> = new Set([
  "stopped",
  "failed",
]);

const WHY_ENDED: Readonly<Partial<Record<OutcomeCode, string>>> = {
  ...NOT_STARTED_WORDS.happened,
  cancelled_by_person: ENDED_WORDS.cancelled,
  stopped_by_person: ENDED_WORDS.byPerson,
  not_switched_on: ENDED_WORDS.kindOff,
  repeated_failure: ENDED_WORDS.failure,
  write_not_confirmed: ENDED_WORDS.notConfirmed,
};

function whyEnded(
  { status, endedAt }: ImportRecord,
  stopped: OutcomeCode,
  person: string | null,
  timeZone: string,
): string {
  if (stopped === "authority_lost" && status !== "stopped") {
    return permissionLost(
      person,
      endedAt === undefined ? undefined : new Date(endedAt),
      timeZone,
    );
  }

  return WHY_ENDED[stopped] ?? OUTCOMES[stopped].reason;
}

const HAS_OWN_NEXT_STEP: ReadonlySet<OutcomeCode> = new Set([
  "authority_lost",
  "cancelled_by_person",
  "changed_elsewhere",
  "check_out_of_date",
  "repeated_failure",
  "stopped_by_person",
]);

const mayHaveSavedMore = ({
  status,
  stopped,
  partSaved,
}: ImportRecord): boolean =>
  status === "needs_attention" &&
  (partSaved || stopped === "write_not_confirmed");

interface NoticeFacts {
  readonly mayPrepare: boolean;
  readonly isReversible: boolean;
  readonly rowsAreGone: boolean;
  readonly person: string | null;
  readonly timeZone: string;
}

function endedNotice(
  record: ImportRecord,
  stopped: OutcomeCode,
  { mayPrepare, isReversible, person, timeZone }: NoticeFacts,
): string {
  const { status, written, filledIn, keptSaved, partSaved } = record;
  const why = whyEnded(record, stopped, person, timeZone);

  if (ENDED_BEFORE_SAVING.has(status)) {
    const nothing =
      stopped === "cancelled_by_person"
        ? []
        : [
            status === "failed"
              ? ENDED_WORDS.nothingSaved
              : NOT_STARTED_WORDS.nothingAdded,
          ];

    return [
      why,
      ...nothing,
      nextAfterStop(
        stopped,
        HAS_OWN_NEXT_STEP.has(stopped)
          ? NOT_STARTED_WORDS.nextStep
          : OUTCOMES[stopped].nextStep,
        mayPrepare,
      ),
    ].join(" ");
  }

  const part = partSaved ? [ENDED_WORDS.partSaved] : [];

  const stays =
    written + filledIn + keptSaved > 0 ||
    record.reviewSaved ||
    mayHaveSavedMore(record)
      ? [ENDED_WORDS.savedStay, ...(isReversible ? [ENDED_WORDS.takeBack] : [])]
      : [];

  return [why, ...part, ...stays].join(" ");
}

const unnamed = (found: FoundImport): FoundImport => ({
  ...found,
  started_by_name: null,
  history: found.history.map((step) => ({ ...step, name: null })),
  last_rename: found.last_rename && {
    ...found.last_rename,
    renamed_by_name: null,
  },
  stopped_for: null,
  waits_for: found.waits_for && { ...found.waits_for, started_by: null },
});

const pickedFor = (
  { fileChoice, confirmed }: ImportRecord,
  file: StoredFile | undefined,
): PickedView | undefined =>
  !confirmed &&
  fileChoice !== undefined &&
  fileChoice.fileId === file?.id &&
  fileChoice.readRevision === file.readRevision
    ? { headerRow: fileChoice.headerRow, separator: fileChoice.separator }
    : undefined;

function noticeOf(
  record: ImportRecord,
  facts: NoticeFacts,
): string | undefined {
  const { status, stopped } = record;

  if (status === "importing") {
    return IMPORT_WORDS.canLeave;
  }

  if (status === "stopping") {
    return ENDED_WORDS.stopping;
  }

  const said = [
    stopped === undefined || isEveryRowDecided(record)
      ? undefined
      : endedNotice(record, stopped, facts),
    facts.rowsAreGone ? IMPORT_WORDS.rowsDeleted : undefined,
  ].filter((sentence) => sentence !== undefined);

  return said.length === 0 ? undefined : said.join(" ");
}

export interface OfferedEnd {
  readonly wish: "cancel" | "stop";
  readonly label: string;
  readonly note: string;
}

const RUNNING: ReadonlySet<ImportRecord["status"]> = new Set([
  "waiting_to_start",
  "importing",
]);

function endFor({
  status,
  hasStartedSaving,
}: ImportRecord): OfferedEnd | undefined {
  if (!RUNNING.has(status)) {
    return undefined;
  }

  const wish = hasStartedSaving ? "stop" : "cancel";

  return { wish, ...END_WORDS[wish] };
}

interface SourcesView {
  readonly fields: readonly string[];
  readonly known: readonly { readonly id: string; readonly label: string }[];
  readonly chosen: string | undefined;
}

interface PickedView {
  readonly headerRow: number | undefined;
  readonly separator: StoredFile["separator"];
}

export interface ImportView {
  readonly startedBy: string;
  readonly history: readonly HistoryEntry[];
  readonly rebuilt: string | undefined;
  readonly discard: ReturnType<typeof discardOf>;
  readonly mayDiscard: boolean;
  readonly renamed: Renamed | null;
  readonly rename: { readonly version: number } | null;
  readonly followOnly: boolean;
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
  readonly summary: ReturnType<typeof resultOf>["outcomes"];
  readonly finishedAt: string | null;
  readonly reversalDeadline: string | null;
  readonly reversalHint: string | null;
  readonly reviewDeadline: string | null;
  readonly reviewEnded: boolean;
  readonly notReviewedInTime: number;
  readonly leftOutInReview: number;
  readonly reviewsHeld?: true;
  readonly ownReviews?: readonly ReviewProgress[];
  readonly stopReviewId?: string;
  readonly peopleLink?: { readonly path: string };
  readonly resultsDownload?: true;
  readonly didNotComeIn?: RowsThatDidNotComeIn;
  readonly outcomes: {
    readonly written: number;
    readonly notWritten: number;
    readonly filledIn: number;
    readonly notFilledIn: number;
    readonly kept: number;
    readonly allKept: number;
    readonly inReview?: number;
  };
  readonly whatChanged:
    | readonly {
        readonly group: ReviewGroup;
        readonly label: string;
        readonly before: number;
        readonly now: number;
      }[]
    | undefined;
  readonly readingChanged: boolean;
  readonly valuesChanged: readonly ValuesChanged[] | undefined;
  readonly confirm: string | undefined;
  readonly confirmWarns: boolean;
  readonly accessEnds: string | undefined;
  readonly confirmUnchecked: boolean;
  readonly resume?: { readonly remaining: number } | undefined;
  readonly end: OfferedEnd | undefined;
  readonly endUnchecked: boolean;
  readonly notice: string | undefined;
  readonly filing: boolean;
  readonly rowsUnsure: boolean;
  readonly overrides: readonly OverrideView[];
  readonly leftOut: readonly LeftOutView[];
  readonly columnModes: readonly ColumnModeView[];
  readonly notWritten: readonly {
    readonly field: string;
    readonly happened: string;
  }[];
  readonly cannotConfirm: Advice | undefined;
  readonly confirmNote: string | undefined;
  readonly prepared:
    | {
        readonly file: FileView | undefined;
        readonly hasValueChoices?: true;
        readonly maySeeFileName: boolean;
        readonly hasFile: boolean;
        readonly fileName: string | null | undefined;
        readonly mapping: MappingView | undefined;
        readonly picked: PickedView | undefined;
        readonly fields: readonly (Pick<
          PeopleField,
          "key" | "label" | "required"
        > & {
          readonly address: boolean;
          readonly kind: string;
          readonly blankTokens: readonly string[];
        })[];
        readonly lockedFields: readonly string[];
        readonly sources?: SourcesView | undefined;
        readonly idReport: readonly IdReportView[];
        readonly country: string | undefined;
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
  readonly sharedAddress?: ReturnType<typeof sharedAddressView>;
  readonly related?: {
    group?: ReviewGroup;
    row: number;
    relation: string;
    summary: string;
    household?: string;
  };
  readonly row: number;
  readonly group: ReviewGroup;
  readonly excluded?: boolean;
  readonly repairs?: {
    column: number;
    label: string;
    code: string;
    value: string | null;
  }[];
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
  readonly address:
    | { readonly happened: string; readonly nextStep: string }
    | undefined;
  readonly notice: string | undefined;
  readonly match:
    | { readonly record: string; readonly how: string | undefined }
    | undefined;
  readonly matches?: readonly {
    readonly id: string;
    readonly record: string;
    readonly chosen: boolean;
    readonly changes: RowView["changes"];
    readonly restricted: boolean;
  }[];
  readonly fits: string | undefined;
  readonly changes: readonly ShownChange[] | undefined;
  readonly decision: MadeDecision | undefined;
  readonly choices:
    | readonly (Offered & { readonly noticeIfChosen?: string })[]
    | undefined;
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
  readonly decided?: string;
  readonly address: string | undefined;
  readonly choices:
    | readonly (Offered & { readonly rows: number })[]
    | undefined;
}

export interface RowsView {
  readonly related?: { label: string; action: string };
  readonly seesCells: boolean;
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
    readonly notes: readonly string[];
    readonly duplicate?: {
      readonly happened: string;
      readonly nextStep: string;
      readonly path: string;
    };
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

const totalOf = (values: Readonly<Record<string, number>> | undefined) =>
  values && Object.values(values).reduce((total, people) => total + people, 0);

const wordsFor = (key: DataToolsKey) =>
  key === "imports.clear_values" ? CLEAR_WORDS : REPLACE_WORDS;

const NO_MODES: Pick<ImportView, "columnModes" | "valuesChanged"> = {
  columnModes: [],
  valuesChanged: undefined,
};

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

const outcomeAdvice = (code: OutcomeCode): Advice => ({
  happened: OUTCOMES[code].reason,
  nextStep: OUTCOMES[code].nextStep,
});

function stateOf(
  { state, type, sheets, stopped, rowCount, profile }: StoredFile,
  isReading: boolean,
  profiles: ImportProfiles,
): Pick<FileView, "state" | "advice" | "readAgain" | "otherSeparator"> {
  const nothing = { readAgain: false, otherSeparator: false };

  if (state === "infected" || state === "refused") {
    return {
      ...nothing,
      state,
      advice: outcomeAdvice(
        state === "infected" ? "file_infected" : "file_not_safe",
      ),
    };
  }

  if (stopped === "separator_needed") {
    return {
      state: stopped,
      advice: outcomeAdvice(stopped),
      readAgain: false,
      otherSeparator: true,
    };
  }

  if (stopped === "sheet_needed") {
    return {
      ...nothing,
      state: stopped,
      advice:
        sheets?.length === 1
          ? FILE_STATE_WORDS.hiddenSheet
          : outcomeAdvice(stopped),
    };
  }

  if (stopped === "nothing_to_add" && (sheets ?? []).length > 1) {
    return {
      ...nothing,
      state: "stopped",
      advice: FILE_STATE_WORDS.emptySheet,
    };
  }

  if (stopped === "rows_exceeded") {
    const { bounds } = profiles.exact(profile.id, profile.version);

    return {
      ...nothing,
      state: "stopped",
      advice: {
        happened: rowLimitReason(bounds.maxRows),
        nextStep: OUTCOMES.rows_exceeded.nextStep,
      },
    };
  }

  if (stopped === "file_over_limits" && type !== "xlsx") {
    return {
      state: "stopped",
      advice: FILE_STATE_WORDS.tooMuch,
      readAgain: false,
      otherSeparator: true,
    };
  }

  if (stopped !== undefined) {
    const own: Partial<Record<OutcomeCode, Advice>> = FILE_STOPPED_WORDS;

    return {
      ...nothing,
      state: "stopped",
      advice: own[stopped] ?? outcomeAdvice(stopped),
      readAgain: own[stopped] !== undefined,
    };
  }

  if (rowCount !== undefined) {
    return { ...nothing, state: "read", advice: undefined };
  }

  if (!isReading) {
    return {
      ...nothing,
      state: "stopped",
      advice:
        state === "clean"
          ? FILE_STATE_WORDS.asleep
          : FILE_STATE_WORDS.notChecked,
      readAgain: true,
    };
  }

  const now = state === "clean" ? "reading" : "waiting";

  return { ...nothing, state: now, advice: FILE_STATE_WORDS[now] };
}

function summaryOf(
  { rowCount, columnEnds, encoding, sheets, sheet, formulaCells }: StoredFile,
  mapping: ImportMapping | null,
  dataRows: number | undefined,
): FileView["summary"] {
  if (rowCount === undefined || columnEnds === undefined) {
    return undefined;
  }

  const counts = {
    rows: dataRows ?? rowCount,
    ...(dataRows !== undefined && { allRows: rowCount }),
    columns: columnEnds.length,
  };

  if (sheet !== undefined) {
    return {
      ...counts,
      sheet:
        sheets?.find(({ ordinal }) => ordinal === sheet)?.name ??
        mapping?.sheet?.name ??
        sheetNumber(sheet),
      text: undefined,
      formulas: formulaCells,
    };
  }

  return encoding === undefined
    ? undefined
    : {
        ...counts,
        sheet: ONE_SHEET,
        text: ENCODING_WORDS[encoding],
        formulas: undefined,
      };
}

function fileView(
  file: StoredFile,
  isReading: boolean,
  mapping: ImportMapping | null,
  dataRows: number | undefined,
  profiles: ImportProfiles,
): FileView {
  const { id, separator, sheets, sheet, rowCount } = file;

  return {
    id,
    readRevision: z.int().positive().parse(file.readRevision),
    ...stateOf(file, isReading, profiles),
    separator,
    sheets: sheets ?? [],
    sheet,
    summary: summaryOf(file, mapping, dataRows),
    letters:
      rowCount === undefined || file.encodingConfirmed
        ? undefined
        : { samples: file.samples ?? [] },
  };
}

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

const COUNTED_IN_HOUSEHOLD: ReadonlySet<ReviewGroup> = new Set([
  "needs_decision",
  "new",
  "fill_in",
  "no_change",
  "kept",
]);

const isRestricted = ({ record_id: id }: ReviewRow, sights: Sights) =>
  asksForNoContact(id === null ? undefined : sights.get(id));

interface NotEditable {
  readonly fields: readonly PeopleField[];
  readonly locked: readonly PeopleField[];
}

const offered = (choice: RowChoice, reason?: MatchReason | null): Offered => ({
  choice,
  label: choiceLabel(choice, reason),
});

const notPossibleIn = (
  {
    reason_code: reason,
    refused_choice: choice,
    refused_fields: fields,
  }: ReviewRow,
  labels: KnownFields,
): NonNullable<RowView["notPossible"]> =>
  choice === null ||
  reason === "address_from_service" ||
  reason === DECIDED_TOGETHER
    ? []
    : [
        {
          ...offered(choice),
          happened: choiceNotPossible(
            (fields ?? []).flatMap((field) => labels.get(field)?.label ?? []),
          ),
          nextStep: CORRECT_FOR_CHOICE,
        },
      ];

const leavesEmailOut = ({
  left_out_fields: leftOut,
}: Pick<ReviewRow, "left_out_fields">) => leftOut?.includes("email") === true;

const isOtherReason = (reason: MatchReason) =>
  reason !== "address_from_service";

const serviceNote = (
  reason: MatchReason,
  records: readonly ReviewRecord[],
): string | undefined => {
  const rows = isOtherReason(reason)
    ? rowsOf(records.filter((record) => record.address_from_service))
    : 0;

  return rows === 0 ? undefined : alsoFromService(rows);
};

interface Reasoned {
  readonly group: ReviewGroup | undefined;
  readonly records: readonly ReviewRecord[];
  readonly together: TogetherSight | undefined;
}

function choiceMadeIn({ group, records }: Reasoned): RowChoice | undefined {
  if (group === "left_out") {
    return "leave_out";
  }

  return group === "fill_in" ||
    records.some((record) => isDecidedTogether(record) && record.address_open)
    ? "use_match"
    : undefined;
}

function togetherView(
  reasoned: Reasoned,
  mayDecide: boolean,
): readonly ReasonView[] {
  const { group, together } = reasoned;

  if (together === undefined) {
    return [];
  }

  const records = together.visible;
  const isWhole = together.unlisted.length === 0;
  const offers = mayDecide && isWhole;

  if (group !== "needs_decision" && !offers) {
    return [];
  }

  const { happened, nextStep } = REASON_WORDS[DECIDED_TOGETHER];
  const made = choiceMadeIn(reasoned);
  const rows = rowsOf(records);

  const others = offers
    ? TOGETHER_CHOICES.filter((choice) => choice !== made)
    : [];

  return [
    {
      code: DECIDED_TOGETHER,
      happened,
      nextStep: isWhole ? nextStep : RESTORE_WORDS.notAllOpen,
      rows,
      ...(made && { decided: choiceLabel(made, DECIDED_TOGETHER) }),
      address: serviceNote(DECIDED_TOGETHER, records),
      choices: mayDecide
        ? others.map((choice) => ({
            ...offered(choice, DECIDED_TOGETHER),
            rows,
          }))
        : undefined,
    },
  ];
}

function reasonsOf(
  reasoned: Reasoned,
  mayDecide: boolean,
  hasEmails: boolean,
): readonly ReasonView[] {
  const { group, records } = reasoned;

  if (group !== "needs_decision") {
    return togetherView(reasoned, mayDecide);
  }

  const open = rowsOf(records.filter((record) => record.address_open));

  const shared: ReasonView[] =
    open === 0
      ? []
      : [
          {
            code: "same_address",
            happened: SHARED_ADDRESS_WORDS.happened,
            nextStep: SHARED_ADDRESS_WORDS.nextStep,
            rows: open,
            address: undefined,
            choices: undefined,
          },
        ];

  return [
    ...shared,
    ...MATCH_REASONS.flatMap((code): readonly ReasonView[] => {
      if (code === DECIDED_TOGETHER) {
        return togetherView(reasoned, mayDecide);
      }

      const found = records.filter(
        ({ reason_code: reason, address_open: waiting }) =>
          !waiting && reason === code,
      );

      return found.length === 0
        ? []
        : [
            {
              code,
              ...REASON_WORDS[code],
              ...(mayDecide &&
                hasEmails &&
                found.some((record) =>
                  groupChoices(record).includes("add_as_new"),
                ) && {
                  nextStep: stepWithoutEmail(REASON_WORDS[code].nextStep),
                }),
              rows: rowsOf(found),
              address: serviceNote(code, found),
              choices: mayDecide
                ? ROW_CHOICES.map((choice) => ({
                    ...offered(choice),
                    rows: rowsOf(
                      found.filter((record) =>
                        groupChoices(record).includes(choice),
                      ),
                    ),
                  }))
                : undefined,
            },
          ];
    }),
  ];
}

const isFoundByHidden = (
  { found_in: foundIn, row }: ReviewRow,
  search: string | undefined,
  hidden: ReadonlySet<number>,
) =>
  search !== undefined &&
  search !== `#${row}` &&
  hidden.size > 0 &&
  (foundIn ?? []).every((column) => hidden.has(column));

const rowNotice = (
  {
    expired,
    group,
    left_out_in_review: isReviewed,
    brought_in: broughtIn,
  }: ReviewRow,
  notice: string | undefined,
) => {
  if (expired) {
    return EXPIRED_ROW_WORDS;
  }

  if (isReviewed) {
    return HELD_REVIEW_WORDS.leftOut;
  }

  if (broughtIn) {
    return HELD_REVIEW_WORDS.reviewed;
  }

  return group === "held" ? HELD_ROW_WORDS : notice;
};

const omittedIn = (omitted: OmittedRows, row: number) =>
  omitted?.find(
    ({ first_row: first, last_row: last }) =>
      first <= row && (last === null || row <= last),
  );

const omittedAt = (omitted: OmittedRows, row: number) =>
  omitted === null || omittedIn(omitted, row) !== undefined;

function sharedAddressView(
  {
    state,
    basis,
    seen,
    rows,
    first_rows: firstRows,
    first_groups: firstGroups,
    holder_row: holderRow,
    yours,
  }: NonNullable<ReviewRow["address"]>,
  ownGroup: ReviewGroup,
  row: number,
  {
    mayDecide,
    locked,
    emailOmitted,
    showsValues,
  }: {
    mayDecide: boolean;
    locked: boolean;
    emailOmitted: OmittedRows;
    showsValues: boolean;
  },
) {
  const words = SHARED_ADDRESS_WORDS;

  const withoutHolder =
    holderRow !== null && omittedAt(emailOmitted, holderRow);

  const omitted = omittedAt(emailOmitted, row) || withoutHolder;
  const canChoose = mayDecide && !locked && !omitted;

  const summary = () => {
    if (locked) {
      return words.hidden;
    }

    if (emailOmitted === null) {
      return words.omitted;
    }

    const own = omittedIn(emailOmitted, row);

    if (own !== undefined) {
      return emailLeftOut(own.first_row, own.last_row);
    }

    return withoutHolder
      ? holderWithoutEmail(holderRow)
      : sharingWords(row, state, firstRows, rows, holderRow);
  };

  return {
    state,
    ownGroup,
    seen,
    firstRows,
    ...(firstGroups && { firstGroups }),
    holderRow: locked || omitted ? null : holderRow,
    yours: !locked && !omitted && yours === true,
    summary: summary(),
    ...(canChoose &&
      state === "open" && { action: words.choose, explain: words.explain }),
    ...(canChoose &&
      state === "shares" &&
      basis === "chosen" && { action: words.change }),
    ...(showsValues &&
      !locked &&
      !omitted &&
      state === "holds" &&
      basis &&
      basis !== "chosen" && { evidence: words[basis] }),
  };
}

function relatedNumber(
  related: NonNullable<ReviewRow["related"]>,
  omitted: OmittedIdentifiers,
  row: number,
) {
  const at = related.first_repeat ?? row;

  const [first] = [
    omittedAt(omitted.source_id, at) ? null : related.source_row,
    omittedAt(omitted.email, at) ? null : related.email_row,
  ]
    .filter((n): n is number => typeof n === "number")
    .sort((a, b) => a - b);

  return first ?? related.row;
}

function rowView(
  row: ReviewRow,
  sights: Sights,
  {
    seesCells,
    mayDecide,
    showsValues,
    omitted,
    emailClosed,
    lacking,
  }: {
    seesCells: boolean;
    mayDecide: boolean;
    showsValues: boolean;
    omitted: OmittedIdentifiers;
    emailClosed: boolean;
    lacking: LockedRestrictions;
  },
  fields: KnownFields,
  protectedColumns: readonly ProtectedColumn[],
  fitting: ReadonlyMap<number, number>,
  locked: ReadonlySet<string>,
  hidden: ReadonlySet<number>,
): RowView {
  const { decision, decision_id: decisionId } = row;
  const withheld = isWriteWithheld(row, fitting);
  const comparesMatch = decision !== "add_as_new" && decision !== "leave_out";
  const reason = seesMatch(row, sights) ? row.reason_code : null;
  const offers = reason !== null && mayDecide;
  const people = reason === null ? 0 : (fitting.get(row.row) ?? 0);

  const hiddenFields = hiddenFieldsIn(row.cells, hidden);

  const matches =
    offers && row.multiple
      ? (row.match_options ?? []).flatMap((option) => {
          const sight = sights.get(option.record_id);

          if (sight?.sight !== "seen") {
            return [];
          }

          const candidate = { ...row, ...option, group: option.match_planned };

          return [
            {
              id: option.record_id,
              record: sight.label,
              chosen:
                decision === "use_match" && row.record_id === option.record_id,
              restricted: isRestricted(candidate, sights),
              changes:
                seesCells && !withheld
                  ? changesOf(
                      candidate,
                      sights,
                      fields,
                      locked,
                      blockingFields(
                        candidate,
                        [...fields.values()],
                        locked,
                        lacking,
                      ).length > 0,
                      hiddenFields,
                    )
                  : undefined,
            },
          ];
        })
      : undefined;

  const labelOf = cellLabels(fields, hidden);

  const blocked = seesCells
    ? blockingFields(row, [...fields.values()], locked, lacking)
    : [];

  const without =
    blocked.length === 0
      ? undefined
      : rowNotWritten([
          ...new Set(blocked.map((key) => fields.get(key)?.label ?? key)),
        ]);

  const notices = withheld
    ? [WITHHELD_ROW_WORDS]
    : [
        ...(without === undefined ? [] : [without]),
        ...(showsValues &&
        comparesMatch &&
        !matches &&
        isRestricted(row, sights)
          ? [ADDITION_WORDS.doNotContact]
          : []),
        ...(showsValues &&
        COUNTED_IN_HOUSEHOLD.has(row.group) &&
        isAlone(row, fields, locked)
          ? [ADDITION_WORDS.householdAlone]
          : []),
      ];

  const choices = offers
    ? choicesOf(row).filter(
        (choice) => choice !== "use_match" || matches?.length !== 0,
      )
    : undefined;

  const tellsEmail =
    reason !== null &&
    !withheld &&
    fitting.has(row.row) &&
    !locked.has("email") &&
    leavesEmailOut(row);

  const emailNoticeFor = (choice: RowChoice | null) => {
    if (choice === "add_as_new") {
      return [EMAIL_LEFT_OUT_WORDS.beforeConfirm];
    }

    return choices?.includes("add_as_new")
      ? [EMAIL_LEFT_OUT_WORDS.beforeChoice]
      : [];
  };

  const noticeFor = (choice: RowChoice | null) => {
    const said = [...notices, ...(tellsEmail ? emailNoticeFor(choice) : [])];

    return said.length === 0 ? undefined : said.join(" ");
  };

  const notice = noticeFor(decision);

  const separate =
    (row.related?.relation === "same_source_id" &&
      omittedAt(omitted.source_id, row.row)) ||
    (row.related?.relation === "same_person" &&
      omittedAt(omitted.email, row.row));

  const other =
    row.related && !separate
      ? relatedNumber(row.related, omitted, row.row)
      : row.related?.row;

  const planned =
    row.decision === "add_as_new" ? "new" : (row.match_planned ?? "new");

  const changes =
    seesCells && comparesMatch && !withheld
      ? changesOf(row, sights, fields, locked, blocked.length > 0, hiddenFields)
      : undefined;

  const isOnlyRestored = isDecidedTogether(row) && changes?.length === 0;

  return {
    row: row.row,
    group: row.group,
    ...(row.address && {
      sharedAddress: sharedAddressView(
        row.address,
        row.address.state === "open" ? planned : row.group,
        row.row,
        {
          mayDecide,
          locked: emailClosed,
          emailOmitted: omitted.email,
          showsValues,
        },
      ),
    }),
    ...(row.related &&
      other !== undefined && {
        related: {
          row: other,
          ...(other === row.related.row &&
            row.related.group && { group: row.related.group }),
          relation: row.related.relation,
          summary: separate
            ? separateRows(other, row.related.relation)
            : relatedWords(
                other,
                other === row.related.row ? row.related.relation : "repeat",
              ),
          ...(showsValues &&
            other === row.related.row &&
            row.related.same_household && {
              household: householdWords(row.related.row),
            }),
        },
      }),
    ...(mayDecide && row.excluded && { excluded: true }),
    ...(mayDecide &&
      row.group === "needs_fixing" &&
      row.fixable !== undefined && {
        repairs: row.problems.map(({ code, field, column }) => ({
          code,
          column,
          label: labelOf(field, column),
          value:
            hidden.has(column) || (field !== null && locked.has(field))
              ? null
              : (row.fixable?.find((cell) => cell.column === column)?.value ??
                null),
        })),
      }),
    cells: seesCells ? shownCells(row.cells, fields, hidden) : undefined,
    problems: seesCells
      ? row.problems.map((problem) => {
          const label = labelOf(problem.field, problem.column);

          return { label, ...problemWords(problem, label, protectedColumns) };
        })
      : [],
    reason:
      reason === null || withheld
        ? undefined
        : { code: reason, ...REASON_WORDS[reason] },
    address:
      !withheld &&
      reason !== null &&
      isOtherReason(reason) &&
      row.address_from_service
        ? REASON_WORDS.address_from_service
        : undefined,
    notice: rowNotice(row, notice),
    match: matchOf(row, sights),
    ...(matches && { matches }),
    fits: people > 1 ? peopleFit(people) : undefined,
    changes: isOnlyRestored ? undefined : changes,
    decision:
      reason !== null && decision !== null && decisionId !== null
        ? { id: decisionId, ...offered(decision, reason) }
        : undefined,
    choices: choices?.map((choice) => {
      const noticeIfChosen = noticeFor(choice);

      return noticeIfChosen === undefined || noticeIfChosen === notice
        ? offered(choice)
        : { ...offered(choice), noticeIfChosen };
    }),
    notPossible: offers ? notPossibleIn(row, fields) : undefined,
  };
}

export const LISTED_UNDER: Readonly<
  Record<RowOutcome, Pick<RowsWanted, "group" | "outcome">>
> = {
  added: { group: "new", outcome: "added" },
  not_added: { group: "new", outcome: "not_added" },
  filled_in: { group: "fill_in", outcome: "filled_in" },
  not_filled_in: { outcome: "not_filled_in" },
  kept: { group: "kept", outcome: "kept" },
};

const ABOUT_ADDING: ReadonlySet<RowReason> = new Set([
  "owner_refused",
  "changed_since_check",
  "restriction_not_saved",
]);

const FOUND_IN_ASYM: ReadonlySet<RowReason | null> = new Set([
  "email_taken",
  "changed_since_check",
] as const);

const reasonWords = (code: RowReason, outcome: RowOutcome) => {
  if (outcome === "not_added" || !ABOUT_ADDING.has(code)) {
    return REFUSAL_WORDS[code];
  }

  return outcome === "not_filled_in" && code === "restriction_not_saved"
    ? NOT_RESTRICTED_WORDS
    : NOT_WRITTEN_WORDS;
};

interface ReviewProgress {
  readonly row: number;
  readonly state: "open" | "stored" | "came_back";
  readonly says: string;
}

type ReviewLine = HeldStatus["rows"][number];

const isOpenReview = ({ state, code }: ReviewLine) =>
  state === "held" && code === null;

function reviewProgress(line: ReviewLine): ReviewProgress {
  const {
    row,
    state,
    code,
    outcome,
    reason_code: reason,
    saved_with_kept: saved,
  } = line;

  const words = reviewProgressWords(row);

  if (state === "expired") {
    return { row, state: "came_back", says: EXPIRED_ROW_WORDS };
  }

  if (code !== null) {
    return {
      row,
      state: "came_back",
      says: [words.held, REVIEW_RETURNED[code]].join(" "),
    };
  }

  if (isOpenReview(line)) {
    return { row, state: "open", says: words.open };
  }

  if (outcome === "not_filled_in" || reason !== null) {
    const why =
      reason === null
        ? NOT_WRITTEN_WORDS
        : reasonWords(reason, "not_filled_in");

    return {
      row,
      state: "stored",
      says: [words.incomplete, why.happened, why.nextStep].join(" "),
    };
  }

  if (outcome === "kept") {
    return {
      row,
      state: "stored",
      says: saved ? words.partlyKept : words.kept,
    };
  }

  const says = outcome === "filled_in" ? words.saved : words.unchanged;

  return { row, state: "stored", says };
}

const unsavedRestrictions = (
  { cells, outcome_code: code }: ReviewRow,
  outcome: RowOutcome,
  fields: KnownFields,
) => {
  const isUnwritten =
    outcome === "not_added"
      ? FOUND_IN_ASYM.has(code)
      : outcome === "not_filled_in" && code === "changed_since_check";

  if (!isUnwritten) {
    return [];
  }

  const labels = cells.flatMap(({ field, value }) => {
    const known = field === null ? undefined : fields.get(field);

    return known?.kind === "restriction" && isYes(value) ? [known.label] : [];
  });

  return labels.length === 0 ? [] : [restrictionsNotSaved(labels)];
};

function leftOutNotes(
  row: ReviewRow,
  omitted: OmittedIdentifiers,
  fitting: ReadonlyMap<number, number>,
) {
  if (!leavesEmailOut(row)) {
    return [];
  }

  const { address } = row;

  if (address?.state !== "shares" || address.basis === "in_asym") {
    return [
      fitting.has(row.row)
        ? EMAIL_LEFT_OUT_WORDS.inResults
        : EMAIL_LEFT_OUT_WORDS.inResultsAlone,
    ];
  }

  return [
    address.holder_row !== null && omittedAt(omitted.email, address.holder_row)
      ? EMAIL_LEFT_OUT_WORDS.inResultsAlone
      : EMAIL_LEFT_OUT_WORDS.shared,
  ];
}

function outcomeRow(
  row: ReviewRow,
  outcome: RowOutcome,
  sights: Sights,
  {
    fields,
    seesCells,
    showsValues,
    omitted,
    fitting,
    restoredIn,
  }: {
    fields: KnownFields;
    seesCells: boolean;
    showsValues: boolean;
    omitted: OmittedIdentifiers;
    fitting: ReadonlyMap<number, number>;
    restoredIn: ReadonlySet<number>;
  },
): OutcomeView["rows"][number] {
  const { outcome_code: code } = row;
  const reason = code === null ? null : reasonWords(code, outcome);
  const tellsCells = seesCells && showsValues;
  const restored = restoredIn.has(row.row) ? [RESTORE_WORDS.restored] : [];

  const notes = [
    ...leftOutNotes(row, omitted, fitting),
    ...(tellsCells ? unsavedRestrictions(row, outcome, fields) : []),
    ...(tellsCells && isAlone(row, fields)
      ? [ADDITION_WORDS.householdAlone]
      : []),
    ...(showsValues && isRestricted(row, sights)
      ? [ADDITION_WORDS.doNotContact]
      : []),
  ];

  if (outcome === "not_added" || outcome === "not_filled_in") {
    if (code === "same_person_in_file" && row.related) {
      return {
        row: row.row,
        happened: cameFromRow(relatedNumber(row.related, omitted, row.row)),
        notes,
      };
    }

    return {
      row: row.row,
      ...(reason ?? NOT_WRITTEN_WORDS),
      notes: [...restored, ...notes],
    };
  }

  const done = {
    added: IMPORT_WORDS.added,
    filled_in: IMPORT_WORDS.filledIn,
    kept: GROUP_WORDS.kept,
  };

  return {
    row: row.row,
    happened: done[outcome],
    notes: [
      ...restored,
      ...(reason === null ? [] : [`${reason.happened} ${reason.nextStep}`]),
      ...notes,
    ],
  };
}

interface Duplicates {
  readonly shown: ReadonlyMap<number, DuplicateSight | "unfinished">;
  readonly fitting: ReadonlyMap<number, number>;
}

const NO_DUPLICATES: Duplicates = { shown: new Map(), fitting: new Map() };

const outcomesOf = ({ import: record, outcomes }: FoundImport) => ({
  written: outcomes?.added ?? 0,
  notWritten: outcomes?.not_added ?? 0,
  filledIn: outcomes?.filled_in ?? 0,
  notFilledIn: outcomes?.not_filled_in ?? 0,
  kept: record.keptOutcomes,
  ...(record.inReview > 0 && { inReview: record.inReview }),
});

const statusOf = (code: FoundImport["shown_status"]) => ({
  code,
  label: STATUS_WORDS[code],
});

export interface ImportStatusView {
  readonly status: ReturnType<typeof statusOf>;
  readonly progress: string | undefined;
}

const confirmWords = (people: NonNullable<FoundImport["people"]>) =>
  people.uncertain
    ? IMPORT_WORDS.writeAccessible
    : startWords(people.new, people.updates);

const firstEnd = (
  runEndsAt: Date | null,
  other: RightEnd | null,
): RightEnd | null =>
  runEndsAt !== null && (other === null || runEndsAt <= other.at)
    ? { key: "imports.run", at: runEndsAt }
    : other;

export function createImportQueries({
  owners = LIVE_IMPORT_OWNERS,
  profiles = importProfiles,
  access,
  registry,
  openReview = openImportReview,
  switchPause = NO_SWITCH_PAUSE,
}: ImportCommandPorts = {}) {
  const { decide, decideManage, decideNeeds, decideResultsDownload } =
    createDataToolsAccess(access);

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

  const refusedOneImport = async (subject: AccessSubject) => {
    const denied = await refusedFor(subject, "imports.prepare");

    return denied?.code === "access_refused"
      ? await refusedFor(subject, "imports.view")
      : denied;
  };

  const openImport = async (
    { subject, client }: ImportCaller,
    importId: string,
  ): Promise<FoundImport | Refused> => {
    const refused = await refusedOneImport(subject);

    if (refused !== undefined) {
      return refused;
    }

    return z.guid().safeParse(importId).success
      ? await createImportRecords(client, subject.tenantId).read(importId)
      : refuse("import_not_found");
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

  const wordsForOff = (code: OutcomeCode): string => {
    if (code === "correction_path_missing") {
      return WAITING_WORDS.noCorrection;
    }

    return code === "switch_unreadable"
      ? WAITING_WORDS.kindUnreadable
      : WAITING_WORDS.kindOff;
  };

  const whyWaiting = async (
    { subject: { tenantId }, client }: ImportCaller,
    { kind, actingPersonId }: ImportRecord,
    needs: FoundImport["needs"],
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
      return wordsForOff(target.code);
    }

    if (await switchPause(tenantId)) {
      return WAITING_WORDS.switchPause;
    }

    if (waitsFor !== null) {
      return waitingFor(waitsFor, timeZone);
    }

    const right =
      actingPersonId === undefined
        ? undefined
        : await decideNeeds(
            {
              tenantId: identifier(tenantId),
              personId: identifier(actingPersonId),
            },
            needs,
          );

    return right?.allowed === false && right.reason !== "not_held"
      ? WAITING_WORDS.rightsUnreadable
      : WAITING_WORDS.soon;
  };

  const noticeFor = async (
    caller: ImportCaller,
    {
      import: record,
      mapping,
      needs,
      waits_for: waitsFor,
      stopped_for: person,
      time_zone: zone,
    }: FoundImport,
    asked: {
      readonly filing: boolean | "unfinished" | "authority_lost";
      readonly mayPrepare: boolean;
      readonly isReversible: boolean;
    },
  ): Promise<string | undefined> => {
    if (record.status === "waiting_to_start") {
      return `${await whyWaiting(caller, record, needs, waitsFor, zone)} ${IMPORT_WORDS.canLeave}`;
    }

    const { mayPrepare, isReversible } = asked;

    const notice = noticeOf(record, {
      mayPrepare,
      isReversible,
      rowsAreGone: record.confirmed && mayPrepare && mapping === null,
      person,
      timeZone: zone,
    });

    if (asked.filing === false) {
      return notice;
    }

    const words =
      asked.filing === true
        ? FILING_WORDS
        : { authority_lost: FILING_ACCESS_LOST, unfinished: FILING_UNFINISHED }[
            asked.filing
          ];

    return notice === undefined ? words : `${notice} ${words}`;
  };

  const sourcesFor = async (
    { subject, client }: ImportCaller,
    { sourceNamespaceId }: ImportRecord,
  ): Promise<SourcesView | Refused | undefined> => {
    if (owners === undefined) {
      return undefined;
    }

    const fields = sourceFields(await owners.peopleFields(subject));
    const listed = await listSourceNamespaces(client, subject.tenantId);

    return listed.outcome === "refused"
      ? listed
      : {
          fields,
          known: listed.sources.map(({ id, namespace }) => ({
            id,
            label: sourceLabel(namespace),
          })),
          chosen: sourceNamespaceId,
        };
  };

  const filingState = async (
    { subject, assignment }: ReviewCaller,
    { id, status, written }: ImportRecord,
  ): Promise<boolean | "unfinished" | "authority_lost" | Refused> => {
    if (
      written === 0 ||
      !["done", "needs_attention", "stopped", "failed"].includes(status)
    ) {
      return false;
    }

    const found = await createReviewRecords(
      openReview(assignment),
      subject.tenantId,
    ).readDuplicates(id, []);

    if (found.outcome === "refused") {
      return found;
    }

    return (
      found.filing_stopped ?? (found.unfinished ? "unfinished" : found.waiting)
    );
  };

  const duplicatesOf = async (
    { subject, assignment }: ReviewCaller,
    importId: string,
    listed: readonly { readonly row: ReviewRow }[],
  ): Promise<Duplicates | Refused> => {
    const rows = listed.flatMap(({ row: { row, reason_code: reason } }) =>
      reason === null ? [] : [row],
    );

    if (rows.length === 0) {
      return NO_DUPLICATES;
    }

    const found = await createReviewRecords(
      openReview(assignment),
      subject.tenantId,
    ).readDuplicates(importId, rows);

    if (found.outcome === "refused") {
      return found;
    }

    const shown = new Map<number, DuplicateSight | "unfinished">(
      await readDuplicateSights(owners, subject, found.rows),
    );

    for (const row of found.unfiled) {
      shown.set(row, "unfinished");
    }

    const without = new Set(
      listed.flatMap(({ row }) => (leavesEmailOut(row) ? [row.row] : [])),
    );

    const fitting = await fitsSeen(
      owners,
      subject,
      found.fitted.filter(({ row }) => without.has(row)),
    );

    return { shown, fitting };
  };

  const fieldsFor = async (subject: AccessSubject) =>
    (await owners?.peopleFields(subject))?.fields ?? [];

  const startOf = async (
    { client, subject, assignment }: ReviewCaller,
    { import: record, people, replaces, clears }: FoundImport,
    locked: readonly PeopleField[],
    fields: readonly PeopleField[],
    prepares: boolean,
  ): Promise<
    Pick<ImportView, "cannotConfirm" | "confirm" | "confirmNote"> | Refused
  > => {
    const nothing = {
      confirm: undefined,
      confirmNote: undefined,
      cannotConfirm: undefined,
    };

    if (people === null) {
      return nothing;
    }

    const { id } = record;

    const visible = await visibleWrites(
      createReviewRecords(openReview(assignment), subject.tenantId),
      owners,
      subject,
      record,
      fields,
      new Set(locked.map(({ key }) => key)),
    );

    if (visible.outcome === "refused") {
      return visible;
    }

    if (visible.outcome === "none") {
      const { reason: happened, nextStep } = OUTCOMES.no_writable_rows;

      return { ...nothing, cannotConfirm: { happened, nextStep } };
    }

    let writable: typeof people & { readonly not_writable: number } = {
      ...people,
      replaces,
      clears,
      not_writable: 0,
    };

    if (
      locked.length > 0 &&
      (visible.outcome === "all" ||
        people.source_conflict ||
        replaces !== undefined ||
        clears !== undefined)
    ) {
      const counted = await createImportRecords(
        client,
        subject.tenantId,
      ).countWritable(
        id,
        locked.map(({ key }) => key),
      );

      if (counted.outcome === "refused") {
        return counted;
      }

      writable = counted.people;
    }

    if (writable.source_conflict) {
      const { reason: happened, nextStep } = OUTCOMES.rows_need_fixing;

      return {
        ...nothing,
        cannotConfirm:
          prepares && visible.outcome === "all"
            ? SOURCE_CONFLICT_WORDS
            : { happened, nextStep },
      };
    }

    const changing = (start: string) => {
      const isUpTo = visible.outcome === "some";
      const replaced = totalOf(writable.replaces);
      const cleared = totalOf(writable.clears);

      const replacing =
        replaced === undefined
          ? start
          : startReplacing(start, replaced, isUpTo);

      return cleared === undefined
        ? replacing
        : startClearing(replacing, cleared, isUpTo, replaced !== undefined);
    };

    const restored =
      visible.restored === 0 ? [] : [peopleRestored(visible.restored)];

    if (visible.outcome === "some") {
      return {
        ...nothing,
        confirm: changing(IMPORT_WORDS.writeAccessible),
        confirmNote: restored[0],
      };
    }

    const { new: added, updates, not_writable: left } = writable;

    const notes = [...restored, ...(left === 0 ? [] : [rowsNotWritten(left)])];

    return added + updates === 0
      ? {
          ...nothing,
          cannotConfirm: cannotConfirmWithout(locked.map(({ label }) => label)),
        }
      : {
          ...nothing,
          confirm: changing(confirmWords(writable)),
          confirmNote: notes.length === 0 ? undefined : notes.join(" "),
        };
  };

  const notWrittenFor = async (
    subject: AccessSubject,
    {
      import: record,
      confirmationMapping: mapping,
      left_out_fields: recorded,
    }: FoundImport,
  ): Promise<
    Pick<ImportView, "cannotConfirm" | "notWritten"> & NotEditable
  > => {
    const isReviewed =
      !record.confirmed &&
      record.plan !== undefined &&
      mapping?.confirmed === true;

    if (owners === undefined || (!isReviewed && recorded.length === 0)) {
      return {
        notWritten: [],
        cannotConfirm: undefined,
        fields: [],
        locked: [],
      };
    }

    const { fields } = await owners.peopleFields(subject);

    if (!isReviewed) {
      const labels = new Map(fields.map(({ key, label }) => [key, label]));

      return {
        notWritten: recorded.flatMap((left) => {
          const field = left.field_key;
          const label = labels.get(field) ?? field;

          if (left.reason_code === "confirmer_cannot_edit") {
            return [{ field, happened: wasNotWritten(label) }];
          }

          const { first_row: first, last_row: last } = left;

          return last !== null && last !== undefined && last < first
            ? []
            : [{ field, happened: lostWhileWriting(label, first, last) }];
        }),
        cannotConfirm: undefined,
        fields,
        locked: [],
      };
    }

    const mapped = new Set([
      ...columnsToWrite(mapping.columns, fields).map(({ field }) => field),
      ...clearedFields(mapping.columns, fields),
    ]);

    const used = fields.filter(({ key }) => mapped.has(key));
    const locked = await lockedAmong(owners, subject, used);
    const needed = locked.filter(({ required }) => required);
    const isAll = locked.length > 0 && locked.length === used.length;

    return {
      notWritten: locked.map(({ key, label }) => ({
        field: key,
        happened: willNotBeWritten(label),
      })),
      cannotConfirm:
        needed.length > 0 || isAll
          ? cannotConfirmWithout(
              (needed.length > 0 ? needed : locked).map(({ label }) => label),
            )
          : undefined,
      fields,
      locked,
    };
  };

  const valuesRight = async (subject: AccessSubject, key: DataToolsKey) => {
    const right = await decide(subject, { key });

    if (right.allowed) {
      return "held";
    }

    return right.reason === "not_held" ? "not_held" : "unreadable";
  };

  const modesFor = async (
    subject: AccessSubject,
    {
      import: record,
      confirmationMapping: mapping,
      replaces,
      clears,
      clears_since: clearsSince,
      clears_confirmed: clearsConfirmed,
    }: FoundImport,
    prepares: boolean,
    seesFile: boolean,
  ) => {
    if (owners === undefined || mapping === null) {
      return NO_MODES;
    }

    const { fields } = await owners.peopleFields(subject);
    const locked = await lockedAmong(owners, subject, fields);

    const rightTo = async (key: DataToolsKey) =>
      prepares && !record.confirmed
        ? await valuesRight(subject, key)
        : undefined;

    const viewer: ModesViewer = {
      seesFile,
      isOpen: !record.confirmed,
      isChecked: record.plan?.needsCheck !== true,
      replaces,
      mayReplace: await rightTo("imports.replace_values"),
      clears,
      clearsSince,
      clearsConfirmed,
      mayClear: await rightTo("imports.clear_values"),
    };

    const columnModes = columnModesView(mapping, fields, locked, viewer);

    return {
      columnModes,
      valuesChanged: valuesChangedView(
        columnModes,
        mapping.columns,
        record.replaced,
        viewer,
      ),
    };
  };

  const preparedFor = async (
    subject: AccessSubject,
    record: ImportRecord,
    mapping: ImportMapping | null,
    showFileName: boolean,
    timeZone: string,
    fileName: string | null,
    restrictions: FileRestrictions,
  ) => {
    const { confirmed } = record;
    const isOpen = mapping !== null && !confirmed;

    const known =
      isOpen || restrictions.length > 0 ? await fieldsFor(subject) : [];

    const closed =
      owners === undefined ? [] : await lockedAmong(owners, subject, known);

    const fields = isOpen ? known : [];
    const locked = isOpen ? closed : [];

    const country = isOpen
      ? await owners?.ministryCountry?.(subject)
      : undefined;

    const { hidden, all } = fileVisibility(
      mapping,
      restrictions,
      known,
      new Set(closed.map(({ key }) => key)),
    );

    return {
      hideSamples: all || hidden.size > 0,
      details: {
        maySeeFileName: showFileName,
        hasFile: record.file !== undefined,
        fileName: showFileName ? fileName : null,
        mapping:
          mapping === null
            ? undefined
            : mappingView(
                mapping,
                record,
                fields,
                { personId: subject.personId, timeZone },
                locked,
                hidden,
              ),
        fields: fields.flatMap((field) =>
          locked.includes(field)
            ? []
            : [
                {
                  key: field.key,
                  label: field.label,
                  required: field.required,
                  address: isAddressKind(field.kind),
                  kind:
                    field.kind === "restriction"
                      ? field.kind
                      : readAs(field.kind),
                  blankTokens: offeredBlankTokens(readAs(field.kind)),
                },
              ],
        ),
        lockedFields: locked.flatMap((field) =>
          field.required ? [lockedColumnLabel(field)] : [],
        ),
        idReport: isOpen
          ? idReport(mapping, fields).filter(
              ({ column }) => !hidden.has(column),
            )
          : [],
        country:
          country !== undefined && isCountry(country) ? country : undefined,
      } satisfies Omit<
        NonNullable<ImportView["prepared"]>,
        "file" | "picked" | "sources"
      >,
    };
  };

  const readListed = async (
    { subject, assignment }: ReviewCaller,
    wanted: Omit<RowsWanted, "limit">,
    hidden: ReadonlySet<number> = new Set(),
  ) => {
    const review = createReviewRecords(
      openReview(assignment),
      subject.tenantId,
    );

    const { group, afterRow, reason, problem, search, outcome } = wanted;

    const isWhole = [reason, problem, search].every(
      (filter) => filter === undefined,
    );

    let sight: ReturnType<typeof readGroupSight> | undefined;

    const readSight = async () =>
      await (sight ??= readGroupSight(review, owners, subject, wanted));

    const isReasoned = isWhole && afterRow === 0 && outcome === undefined;

    const undecided =
      isReasoned && group === "needs_decision" ? await readSight() : undefined;

    if (undecided?.outcome === "refused") {
      return undecided;
    }

    const listed: { readonly row: ReviewRow; readonly sights: Sights }[] = [];
    let confirmed = false;
    let omittedIdentifiers: OmittedIdentifiers = {};

    for await (const page of reviewPages(review, owners, subject, {
      ...wanted,
      limit: PAGE_ROWS,
    })) {
      if (page.outcome === "refused") {
        return page;
      }

      const { rows, sights, isLast } = page;
      ({ confirmed, omittedIdentifiers } = page);

      listed.push(
        ...rows
          .filter(
            (row) =>
              isListed(row, sights) && !isFoundByHidden(row, search, hidden),
          )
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

    const known =
      (isFull && afterRow > 0) || !isWhole ? undefined : await readSight();

    if (known?.outcome === "refused") {
      return known;
    }

    const notListed = isFull ? 0 : (known?.notListed ?? 0);

    const isDecided =
      isReasoned && !confirmed && (group === "fill_in" || group === "left_out");

    const reasoned =
      undecided ??
      (isDecided && known?.visible.some(isDecidedTogether) ? known : undefined);

    const together = reasoned?.visible.some(isDecidedTogether)
      ? await readTogether(
          async (inGroup) =>
            inGroup === group
              ? reasoned
              : await readGroupSight(review, owners, subject, {
                  importId: wanted.importId,
                  planRevision: wanted.planRevision,
                  group: inGroup,
                }),
          TOGETHER_GROUPS.filter((one) => one === group),
        )
      : undefined;

    if (together?.outcome === "refused") {
      return together;
    }

    return {
      outcome: "found",
      confirmed,
      omittedIdentifiers,
      listed,
      reasoned: reasoned && { group, records: reasoned.visible, together },
      related:
        afterRow === 0
          ? (known?.visible.reduce((n, r) => n + (r.related ? r.rows : 0), 0) ??
            0)
          : 0,
      nextAfterRow: isFull ? listed.at(-1)?.row.row : undefined,
      notOpen:
        notListed === 0
          ? undefined
          : { rows: notListed, label: notOpenRows(group ?? "new", notListed) },
    } as const;
  };

  const resumeFor = async (
    caller: ReviewCaller,
    found: FoundImport,
  ): Promise<Pick<ImportView, "resume"> & { readonly ask?: string }> => {
    const hasLeft = remainingIn(found.import) > 0;

    if (found.reversal_confirmed) {
      return hasLeft || found.review_deadline !== null
        ? { ask: IMPORT_WORDS.closedByReversal }
        : {};
    }

    if (owners === undefined || !hasLeft) {
      return {};
    }

    const { subject, assignment, client } = caller;
    const right = await decide(subject, { key: "imports.run" });

    if (!right.allowed) {
      return {};
    }

    const target = await checkTarget(
      staffSwitchReader(client),
      subject.tenantId,
      found.import.kind,
      registry,
    );

    if (!target.on) {
      return {};
    }

    const checked = await checkResume(
      createReviewRecords(openReview(assignment), subject.tenantId),
      owners,
      subject,
      found,
    );

    if (checked.outcome === "refused") {
      const { advice } = checked;

      return advice === undefined
        ? {}
        : { ask: [advice.happened, advice.nextStep].join(" ") };
    }

    const more = await decideNeeds(subject, needsBesideRun(found));

    if (more.allowed) {
      return { resume: { remaining: checked.remaining } };
    }

    return more.reason === "not_held"
      ? { ask: wordsFor(more.key).askToContinue }
      : {};
  };

  const mayReviewHeld = async (
    { subject, client }: ImportCaller,
    {
      import: { kind },
      review_deadline: deadline,
      review_ended: ended,
      reversal_confirmed: isReversed,
    }: FoundImport,
  ) =>
    owners !== undefined &&
    deadline !== null &&
    !ended &&
    !isReversed &&
    (
      await checkTarget(
        staffSwitchReader(client),
        subject.tenantId,
        kind,
        registry,
      )
    ).on;

  const latestReview = async (
    { assignment, subject }: ReviewCaller,
    { import: record, rows_kept: kept, review_deadline: deadline }: FoundImport,
  ): Promise<Pick<ImportView, "ownReviews" | "stopReviewId"> | Refused> => {
    if (
      owners === undefined ||
      !kept ||
      !record.confirmed ||
      !record.plan ||
      record.kind !== "people_import" ||
      (deadline === null &&
        record.broughtIn === 0 &&
        record.notReviewedInTime === 0)
    ) {
      return {};
    }

    const records = createReviewRecords(
      openReview(assignment),
      subject.tenantId,
    );

    const status = await records.readHeldStatus(
      record.id,
      record.plan.revision,
    );

    if (status.outcome === "refused") {
      return status;
    }

    if (!status.request_id || !status.rows.length) {
      return {};
    }

    const sights = await readSights(owners, subject, status.rows);

    const visible = (line: ReviewLine) =>
      sights.get(line.record_id)?.sight === "seen";

    const ownReviews = status.rows.filter(visible).map(reviewProgress);
    const open = status.rows.filter(isOpenReview);

    return {
      ...(ownReviews.length > 0 && { ownReviews }),
      ...(open.length > 0 &&
        open.every(visible) && { stopReviewId: status.request_id }),
    };
  };

  const peopleLinkFor = async (
    { subject }: ImportCaller,
    { import: { id }, people_saved: saved }: FoundImport,
  ): Promise<{ readonly path: string } | undefined> => {
    if (!saved || owners?.peopleOf === undefined) {
      return undefined;
    }

    try {
      const link = linkSchema.parse(await owners.peopleOf(subject, id));

      return link.sight === "seen" ? { path: link.path } : undefined;
    } catch {
      return undefined;
    }
  };

  const offersResults = async (
    subject: AccessSubject,
    { people_saved: saved, rows_kept: kept }: FoundImport,
    hidden: boolean,
  ) =>
    owners !== undefined &&
    saved &&
    kept &&
    !hidden &&
    (await decideResultsDownload(subject)).allowed;

  const snapshot = async (
    caller: ReviewCaller,
    importId: string,
    { hidden = false }: { readonly hidden?: boolean },
  ): Promise<ImportView | Refused | undefined> => {
    const { subject, client } = caller;
    const summary = await openImport(caller, importId);

    if (summary.outcome === "refused") {
      return summary;
    }

    const { import: record, shown_status: status } = summary;
    const { plan, kind, confirmed } = record;
    const readingChanged = summary.reading_changed;

    const prepare = await readRight(subject, "imports.prepare");

    if (prepare.outcome === "refused") {
      return prepare;
    }

    const prepares = prepare.isHeld && record.prepares;

    const file =
      prepares && record.file !== undefined
        ? await readFileValues(
            openReview(caller.assignment),
            subject.tenantId,
            record.id,
            record.file.id,
          )
        : undefined;

    if (file?.outcome === "refused") {
      return file.code === "import_not_found" ? undefined : file;
    }

    if (
      file !== undefined &&
      (file.importRevision !== record.revision ||
        file.fileId !== record.file?.id ||
        (file.file !== undefined && file.file.id !== file.fileId))
    ) {
      return undefined;
    }

    const mapping =
      file === undefined || file.mapping === null
        ? null
        : {
            ...file.mapping,
            columns: withModes(
              file.mapping.columns,
              record.columnModes,
              record.columnClears,
            ),
          };

    const found = {
      ...summary,
      mapping,
      confirmationMapping:
        file === undefined ? summary.confirmationMapping : mapping,
    };

    const ready =
      !confirmed &&
      plan !== undefined &&
      !readingChanged &&
      !plan.needsCheck &&
      plan.new + plan.updates > 0 &&
      plan.needsFixing === 0 &&
      plan.groups.needs_decision === 0;

    const run = await decide(subject, { key: "imports.run" });
    const mayRun = ready ? run : undefined;
    const extraNeeds = needsBesideRun(found);

    const extraRights =
      mayRun?.allowed === true
        ? await decideNeeds(subject, extraNeeds)
        : undefined;

    const { fields, locked, ...left } = await notWrittenFor(subject, found);

    const unconfirmed =
      extraRights?.allowed === true &&
      isClearOpen(
        found,
        locked.map(({ key }) => key),
      )
        ? {
            happened: CLEAR_WORDS.notConfirmed,
            nextStep: CLEAR_WORDS.confirmIt,
          }
        : undefined;

    const start =
      extraRights?.allowed === true &&
      left.cannotConfirm === undefined &&
      unconfirmed === undefined
        ? await startOf(caller, found, locked, fields, prepares)
        : undefined;

    if (start !== undefined && "outcome" in start) {
      return start;
    }

    const ends =
      mayRun?.allowed === true &&
      extraRights?.allowed === true &&
      left.cannotConfirm === undefined &&
      unconfirmed === undefined &&
      start?.cannotConfirm === undefined
        ? firstEnd(mayRun.endsAt, extraRights.ends)
        : null;

    const sources =
      prepares && mapping !== null && !confirmed
        ? await sourcesFor(caller, record)
        : undefined;

    if (sources !== undefined && "outcome" in sources) {
      return sources;
    }

    const filing = await filingState(caller, record);
    const possibleEnd = endFor(record);

    const mayEnd = possibleEnd === undefined ? undefined : run;

    if (
      filing !== true &&
      filing !== false &&
      filing !== "unfinished" &&
      filing !== "authority_lost"
    ) {
      return filing;
    }

    const now = access?.now() ?? new Date();

    const results = resultOf(
      { ...found, finished_at: record.endedAt },
      found.time_zone,
      now,
    );

    const manage = await decideManage(subject);

    const discarded = status === "discarded";

    const latestMapping = [...found.history]
      .reverse()
      .find(
        ({ kind: step }) =>
          step === "value_saved" ||
          step === "columns_confirmed" ||
          step === "columns_saved" ||
          step === "header_confirmed" ||
          step === "file_recorded" ||
          step === "file_read_again",
      );

    const display =
      prepares && !discarded
        ? await preparedFor(
            subject,
            record,
            mapping,
            manage.allowed,
            found.time_zone,
            file?.fileName ?? null,
            file?.restrictions ?? [],
          )
        : undefined;

    const prepared = display
      ? {
          ...(!hidden &&
            mapping?.confirmed &&
            latestMapping?.kind === "value_saved" && {
              hasValueChoices: true as const,
            }),
          ...display.details,
          file:
            file?.file &&
            fileView(
              display.hideSamples
                ? { ...file.file, samples: undefined }
                : file.file,
              file.reading,
              mapping,
              plan?.rows ??
                (mapping === null
                  ? undefined
                  : file.headerCounts[mapping.headerRow]),
              profiles,
            ),
          picked: pickedFor(record, file?.file),
          sources,
        }
      : undefined;

    const fileState = prepared?.file?.state;

    if (
      status === "draft" &&
      (fileState === "waiting" || fileState === "reading")
    ) {
      return undefined;
    }

    const named = hidden ? unnamed(found) : found;
    const history = prepares || run.allowed ? named.history : [];

    const { columnModes, valuesChanged } =
      plan === undefined || discarded || !(prepares || run.allowed)
        ? NO_MODES
        : await modesFor(subject, found, prepares, prepares && !hidden);

    const mayTakeBack = (key: DataToolsKey) =>
      prepares &&
      !hidden &&
      columnModes.every(({ mode, mayChoose, clear }) =>
        key === "imports.clear_values"
          ? clear?.isOn !== true || clear.may.includes("take_back")
          : mode !== "replace" || mayChoose,
      );

    const notHeld =
      extraRights?.allowed === false && extraRights.reason === "not_held"
        ? {
            happened: wordsFor(extraRights.key).notHeld,
            nextStep: mayTakeBack(extraRights.key)
              ? wordsFor(extraRights.key).chooseOrAsk
              : wordsFor(extraRights.key).ask,
          }
        : undefined;

    const { ask, resume } = await resumeFor(caller, found);

    const notice = await noticeFor(caller, named, {
      filing,
      mayPrepare: prepares,
      isReversible: results.reversalHint !== null,
    });

    const peopleLink = await peopleLinkFor(caller, found);
    const missing = didNotComeIn(found.outcomes);

    const latest =
      manage.allowed && !hidden ? await latestReview(caller, found) : {};

    if ("outcome" in latest) {
      return latest;
    }

    return {
      outcome: "found",
      id: record.id,
      name: record.name,
      startedBy: named.started_by_name ?? LIST_WORDS.noStarterName,
      history: historyView(history, found.time_zone, found.needs),
      rebuilt: plan && whyBuiltAgain(history),
      discard: discardOf(
        { ...found, row_count: record.discardedRows },
        found.time_zone,
        now,
      ),
      mayDiscard:
        prepares &&
        !hidden &&
        !confirmed &&
        !discarded &&
        Boolean(found.discard_at) &&
        owners !== undefined &&
        (
          await checkTarget(
            staffSwitchReader(client),
            subject.tenantId,
            kind,
            registry,
          )
        ).on,
      renamed: renamedOf(named.last_rename, found.time_zone),
      rename:
        manage.allowed && !hidden && !discarded
          ? { version: found.last_rename?.version ?? 0 }
          : null,
      followOnly: !prepares && !run.allowed && run.reason === "not_held",
      kind: { kind, label: KIND_WORDS[kind] },
      status: statusOf(status),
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
      summary: results.outcomes,
      finishedAt: results.finishedAt,
      reversalDeadline: results.reversalDeadline,
      reversalHint: results.reversalHint,
      reviewDeadline:
        found.review_deadline === null || found.reversal_confirmed
          ? null
          : momentIn(found.review_deadline, found.time_zone),
      reviewEnded: found.review_ended,
      ...latest,
      notReviewedInTime: record.notReviewedInTime,
      leftOutInReview: record.leftOutInReview,
      ...(manage.allowed &&
        (await mayReviewHeld(caller, found)) && { reviewsHeld: true as const }),
      ...(peopleLink !== undefined && { peopleLink }),
      ...(prepares &&
        !hidden &&
        found.rows_kept &&
        missing.rows > 0 && { didNotComeIn: missing }),
      ...((await offersResults(subject, found, hidden)) && {
        resultsDownload: true as const,
      }),
      outcomes: {
        ...outcomesOf(found),
        allKept:
          found.outcomes?.kept ??
          (plan === undefined
            ? 0
            : plan.groups.kept -
              (plan.updates - plan.groups.fill_in + record.inReview)),
      },
      whatChanged: changedIn(record),
      readingChanged,
      valuesChanged,
      confirm: start?.confirm,
      confirmWarns:
        start?.confirm !== undefined &&
        extraNeeds.includes("imports.replace_values"),
      confirmNote: start?.confirmNote,
      accessEnds:
        ends === null
          ? undefined
          : accessEnds(ends.at, found.time_zone, ends.key),
      confirmUnchecked: [mayRun, extraRights].some(
        (right) => right?.allowed === false && right.reason !== "not_held",
      ),
      notice: ask === undefined ? notice : [notice, ask].join(" ").trim(),
      filing: filing === true,
      rowsUnsure: mayHaveSavedMore(record) && !isEveryRowDecided(record),
      resume,
      end: mayEnd?.allowed === true ? possibleEnd : undefined,
      endUnchecked: mayEnd?.allowed === false && mayEnd.reason !== "not_held",
      overrides:
        prepares || run.allowed
          ? overridesView(
              found.confirmationMapping,
              { personId: subject.personId, timeZone: found.time_zone },
              prepared?.mapping,
            )
          : [],
      leftOut:
        mapping === null || !prepares
          ? []
          : leftOutView(mapping, prepared?.mapping),
      columnModes,
      notWritten: left.notWritten,
      cannotConfirm: readingChanged
        ? {
            happened: READING_CHANGED.happened,
            nextStep: prepares ? READING_CHANGED.nextStep : READING_WORDS.ask,
          }
        : (left.cannotConfirm ??
          notHeld ??
          unconfirmed ??
          start?.cannotConfirm),
      prepared,
    };
  };

  return {
    async readStatus(
      caller: ImportCaller,
      importId: string,
    ): Promise<ImportStatusView | Refused> {
      const found = await openImport(caller, importId);

      if (found.outcome === "refused") {
        return found;
      }

      const { plan, confirmed } = found.import;
      const status = statusOf(found.shown_status);

      const { words } = progressOf({
        status,
        confirmed,
        plan: plan ?? null,
        outcomes: outcomesOf(found),
      });

      return { status, progress: words };
    },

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
      caller: ReviewCaller,
      importId: string,
      shown: { readonly hidden?: boolean } = {},
    ): Promise<ImportView | Refused> {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const view = await snapshot(caller, importId, shown);

        if (view !== undefined) {
          return view;
        }
      }

      return refuse("unexpected_failure");
    },

    async changedSince(
      { subject, client }: ImportCaller,
      given: Json,
      { hidden = false }: { readonly hidden?: boolean } = {},
    ): Promise<Omit<LatestChange, "revision"> | undefined> {
      const seen = seenSchema.safeParse(given).data;

      if (seen === undefined) {
        return undefined;
      }

      const rights = await Promise.all(
        (["imports.prepare", "imports.run"] as const).map(
          async (key) => await decide(subject, { key }),
        ),
      );

      if (!rights.some(({ allowed }) => allowed)) {
        return undefined;
      }

      const found = await createImportRecords(client, subject.tenantId).read(
        seen.importId,
      );

      if (found.outcome === "refused") {
        return undefined;
      }

      const { history, time_zone: timeZone } = hidden ? unnamed(found) : found;
      const latest = latestChangeIn(history, timeZone);

      if (latest === undefined) {
        return undefined;
      }

      const { revision, ...changed } = latest;
      const { expectedRevision = revision, planRevision } = seen;
      const { plan } = found.import;

      const isOlderReview =
        planRevision !== undefined &&
        (plan === undefined || planRevision < plan.revision);

      return expectedRevision < revision || isOlderReview ? changed : undefined;
    },

    async readFileStart(
      { subject, client, assignment }: ReviewCaller,
      given: Json,
    ): Promise<(FileStart & { readonly withheld?: true }) | Refused> {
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

      const { importId, fileId, expectedRevision, separator, sheet } =
        request.data;

      const files = createFileRecords(client, subject.tenantId);
      const review = openReview(assignment);

      const found = await readFileValues(
        review,
        subject.tenantId,
        importId,
        fileId,
      );

      if (found.outcome === "refused") {
        if (found.code !== "import_not_found") {
          return found;
        }

        const current = await files.read(importId);

        return current.outcome === "refused"
          ? current
          : refuse("changed_elsewhere");
      }

      if (
        found.fileId !== fileId ||
        found.importRevision !== expectedRevision ||
        sheet !== found.file?.sheet ||
        (found.file?.type === "xlsx" && separator !== undefined) ||
        (sheet !== undefined && separator !== undefined)
      ) {
        return refuse("changed_elsewhere");
      }

      const file = await openCleanFile(
        owners,
        found.file,
        [],
        undefined,
        profiles,
      );

      if ("outcome" in file) {
        return file;
      }

      if (file.stored.stopped === "rows_exceeded") {
        return tooManyRows(file);
      }

      const preview = holdsSheets(file)
        ? await files.firstRows(review, importId, file.stored)
        : await readFileStart(file, separator);

      if ("outcome" in preview && preview.outcome === "refused") {
        return preview;
      }

      const start =
        "separator" in preview
          ? preview
          : { separator: null, rows: preview.rows };

      if (found.mapping === null && found.restrictions.length === 0) {
        return start;
      }

      const fields = await fieldsFor(subject);
      const locked = await lockedAmong(owners, subject, fields);

      const active =
        file.stored.columnEnds?.flatMap((end, index) =>
          end > 0 ? [index + 1] : [],
        ) ?? [];

      const header =
        sheet !== undefined && found.mapping?.sheet?.ordinal === sheet
          ? start.rows.find(({ row }) => row === found.mapping?.headerRow)
          : undefined;

      const possibleHeaders = header === undefined ? start.rows : [header];

      const { hidden, all } = fileVisibility(
        found.mapping,
        found.restrictions,
        fields,
        new Set(locked.map(({ key }) => key)),
        {
          separator: start.separator,
          sheet: sheet ?? null,
          columnsNamed: (heading) =>
            possibleHeaders.flatMap(({ cells }) =>
              cells.flatMap((cell, index) => {
                const column = active[index];

                return column !== undefined && templateKey(cell) === heading
                  ? [column]
                  : [];
              }),
            ),
        },
      );

      if (!all && hidden.size === 0) {
        return start;
      }

      return {
        separator: start.separator,
        ...(all && { withheld: true as const }),
        rows: start.rows.map(({ row, cells }) => ({
          row,
          cells: cells.map((cell, index) => {
            const column = active[index];

            return all || column === undefined || hidden.has(column)
              ? ""
              : cell;
          }),
        })),
      };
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
          problems: problems.map((problem) => ({
            column: problem.column,
            field: problem.field,
            ...problemWords(problem, columnName(problem.column)),
          })),
        })),
        nextAfterRow: nextAfter(found.rows),
      };
    },

    async readValues(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: { readonly hidden?: boolean } = {},
    ) {
      const { subject, assignment } = caller;
      const denied = await refusedFor(subject, "imports.prepare");

      if (denied !== undefined || hidden) {
        return denied ?? refuse("access_refused");
      }

      const request = valuesSchema.safeParse(given).data;

      if (request === undefined) {
        return refuse("request_refused");
      }

      if (owners === undefined) {
        return refuse("people_import_not_ready");
      }

      const found = await openImport(caller, request.importId);

      if (found.outcome === "refused") {
        return found;
      }

      if (!found.import.prepares || found.import.file === undefined) {
        return refuse("access_refused");
      }

      const file = await readFileValues(
        openReview(assignment),
        subject.tenantId,
        request.importId,
        found.import.file.id,
      );

      if (file.outcome === "refused") {
        return file;
      }

      if (file.importRevision !== found.import.revision) {
        return refuse("changed_elsewhere");
      }

      const field = await optionFieldFor(owners, subject, file, request.column);

      if (field.outcome === "refused") {
        return field;
      }

      const single = request.spellingAfter > 0;
      const pageSize = single ? 1 : 50;

      const review = createReviewRecords(
        openReview(assignment),
        subject.tenantId,
      );

      const page = await review.readValues(request, single ? 1 : pageSize + 1);

      if (page.outcome === "refused") {
        return page;
      }

      if (
        page.revision !== found.import.revision ||
        page.values.some((value) => value.field !== field.key)
      ) {
        return refuse("changed_elsewhere");
      }

      const available = new Set(field.options.map((option) => option.id));

      const values = page.values.slice(0, pageSize).map((value) => {
        const { row, rows, source, optionId, decided } = value;

        const current =
          decided && (optionId === null || available.has(optionId));

        return {
          row,
          rows,
          source,
          spellings: value.spellings,
          otherSpellings: value.other_spellings,
          decided: current,
          optionId: current ? optionId : null,
        };
      });

      return {
        outcome: "found" as const,
        revision: page.revision,
        label: field.label,
        options: field.options,
        values,
        nextAfterRow:
          !single && page.values.length > pageSize
            ? values.at(-1)?.row
            : undefined,
      };
    },

    async readRows(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: { readonly hidden?: boolean } = {},
    ): Promise<RowsView | Refused> {
      const { subject, client } = caller;
      const refused = await refusedOneImport(subject);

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

      const read = prepare.isHeld
        ? await createImportRecords(client, subject.tenantId).read(
            request.data.importId,
          )
        : undefined;

      if (read?.outcome === "refused") {
        return read;
      }

      const seesCells = read?.import.prepares === true;
      const { search, problem } = request.data;

      if (!seesCells && (search !== undefined || problem !== undefined)) {
        return refuse("access_refused");
      }

      const values =
        !seesCells || read?.import.file === undefined
          ? undefined
          : await readFileValues(
              openReview(caller.assignment),
              subject.tenantId,
              request.data.importId,
              read.import.file.id,
            );

      if (values?.outcome === "refused") {
        return values;
      }

      if (
        values !== undefined &&
        values.importRevision !== read?.import.revision
      ) {
        return refuse("changed_elsewhere");
      }

      const mapping = values?.mapping ?? null;
      const fields = seesCells ? await fieldsFor(subject) : [];

      const locked = new Set(
        owners === undefined
          ? []
          : (await lockedAmong(owners, subject, fields)).map(({ key }) => key),
      );

      const { hidden: hiddenOnes } = fileVisibility(
        mapping,
        values?.restrictions ?? [],
        fields,
        locked,
      );

      for (const { column, field } of mapping?.columns ?? []) {
        if (
          field &&
          locked.has(field) &&
          fields.some((f) => f.key === field && f.kind === "email")
        ) {
          hiddenOnes.add(column);
        }
      }

      const found = await readListed(caller, request.data, hiddenOnes);

      if (found.outcome === "refused") {
        return found;
      }

      const protectedColumns =
        mapping === null
          ? []
          : protectedIn(
              {
                ...mapping,
                columns: mapping.columns.filter(
                  ({ column }) => !hiddenOnes.has(column),
                ),
              },
              hidden,
            );

      const review = createReviewRecords(
        openReview(caller.assignment),
        subject.tenantId,
      );

      const fitting = await visibleFits(
        review,
        owners,
        subject,
        request.data,
        found.listed.flatMap(({ row }) =>
          row.reason_code === null ? [] : [row.row],
        ),
      );

      if ("outcome" in fitting) {
        return fitting;
      }

      const known = new Map(fields.map((field) => [field.key, field]));
      const mayDecide = seesCells && !found.confirmed;
      const lockedHere = mayDecide ? locked : new Set<string>();

      const lacking = await lockedRestrictions(
        review,
        request.data,
        askedAbout(found.listed.map(({ row }) => row)),
        fields,
        lockedHere,
      );

      if ("outcome" in lacking) {
        return lacking;
      }

      const closedKinds = new Set(
        fields.flatMap(({ key, kind }) => (locked.has(key) ? [kind] : [])),
      );

      const omitted = found.confirmed
        ? found.omittedIdentifiers
        : {
            ...((!seesCells || closedKinds.has("source_id")) && {
              source_id: null,
            }),
            ...((!seesCells || closedKinds.has("email")) && { email: null }),
          };

      const emailClosed = !seesCells || closedKinds.has("email");

      const hasEmails =
        mapping?.columns.some(
          ({ field }) => field !== null && known.get(field)?.kind === "email",
        ) === true;

      return {
        outcome: "found",
        seesCells,
        rows: found.listed.map(({ row, sights }) =>
          rowView(
            row,
            sights,
            {
              seesCells,
              mayDecide,
              showsValues: !hidden,
              omitted,
              emailClosed,
              lacking,
            },
            known,
            protectedColumns,
            fitting,
            lockedHere,
            hiddenOnes,
          ),
        ),
        nextAfterRow: found.nextAfterRow,
        notOpen: found.notOpen,
        ...(found.related > 0 && {
          related: {
            label: relatedCount(found.related),
            action: SHARED_ADDRESS_WORDS.related,
          },
        }),
        reasons:
          found.reasoned && reasonsOf(found.reasoned, mayDecide, hasEmails),
      };
    },

    async readOutcomes(
      caller: ReviewCaller,
      given: Json,
      { hidden = false }: { readonly hidden?: boolean } = {},
    ): Promise<OutcomeView | Refused> {
      const { subject, client } = caller;
      const refused = await refusedOneImport(subject);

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

      if (!read.import.confirmed) {
        const denied = await refusedFor(subject, "imports.view");

        if (denied) {
          return denied;
        }
      }

      const { plan } = read.import;

      const found =
        plan === undefined
          ? undefined
          : await readListed(caller, {
              importId,
              planRevision: plan.revision,
              ...LISTED_UNDER[outcome],
              afterRow,
            });

      if (found?.outcome === "refused") {
        return found;
      }

      const fields = new Map(
        (await fieldsFor(subject)).map((field) => [field.key, field]),
      );

      const prepare = await readRight(subject, "imports.prepare");

      if (prepare.outcome === "refused") {
        return prepare;
      }

      const seesCells = prepare.isHeld && read.import.prepares;
      const listed = found?.listed ?? [];
      const omitted = found?.omittedIdentifiers ?? {};

      const duplicates =
        outcome === "added"
          ? await duplicatesOf(caller, importId, listed)
          : NO_DUPLICATES;

      if ("outcome" in duplicates) {
        return duplicates;
      }

      const { shown, fitting } = duplicates;

      const restored = await createReviewRecords(
        openReview(caller.assignment),
        subject.tenantId,
      ).readRestrictions(
        { importId, planRevision: plan?.revision ?? 0 },
        { people: restoredPeople(listed.map(({ row }) => row)), rows: [] },
      );

      if (restored.outcome === "refused") {
        return restored;
      }

      const restoredIn = new Set(
        restored.people.flatMap(({ restored_in: rows }) => rows),
      );

      return {
        outcome: "found",
        rows: listed.map(({ row, sights }) => {
          const duplicate = shown.get(row.row);

          const result = outcomeRow(row, outcome, sights, {
            fields,
            omitted,
            seesCells,
            showsValues: !hidden,
            fitting,
            restoredIn,
          });

          if (duplicate === "unfinished") {
            return {
              ...result,
              notes: [...result.notes, DUPLICATE_UNFINISHED],
            };
          }

          return {
            ...result,
            ...(duplicate !== undefined && {
              duplicate: {
                ...DUPLICATE_WORDS[duplicate.kind],
                path: duplicate.path,
              },
            }),
          };
        }),
        nextAfterRow: found?.nextAfterRow,
        notOpen: found?.notOpen,
      };
    },
  };
}
