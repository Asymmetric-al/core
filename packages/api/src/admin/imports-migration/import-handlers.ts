import type { Json, JsonObject } from "@asym/database/types";
import { offeredBlankTokens } from "@asym/lib/import/cells";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { ensureJsonBody } from "../../shared/http-errors";
import { hasToken } from "./column-labels";
import { isText } from "../../shared/json-coerce";
import type { ColumnView } from "./column-views";
import type { AccessSubject } from "./data-tools-access";
import { SEARCH_HEADER, separatorSchema } from "./import-answers";
import type {
  BroughtInAnswer,
  ConfirmedAnswer,
  DecidedAnswer,
  FileStartAnswer,
  HeldRowsResponse,
  ImportAnswer,
  KindsAnswer,
  OutcomesAnswer,
  ProblemsAnswer,
  RowsAnswer,
  SavedAnswer,
  ValuesAnswer,
  UploadAnswer,
} from "./import-answers";
import { createHeldReview } from "./held-review";
import type { HeldRowsView } from "./held-review";
import { createImportCommands } from "./import-commands";
import type {
  CommandResult,
  ConfirmResult,
  DecidedResult,
  ImportCaller,
  ImportCommandPorts,
  ReviewCaller,
} from "./import-commands";
import type { UploadResult } from "./import-file-commands";
import type { JobResult } from "./import-job-request";
import { createImportQueries } from "./import-queries";
import type {
  ImportView,
  OutcomeView,
  ProblemView,
  RowsView,
} from "./import-queries";
import type { FileStart } from "./import-files";
import type { Saved } from "./import-records";
import { refusal } from "./outcome-codes";
import type { EditResult } from "./plan-edits";
import type { ResultsExport } from "./results-download";
import type {
  ChangedReversalAnswer,
  PreparedReversalAnswer,
  ReversalAnswer,
  ReversalItemsAnswer,
} from "./reversal-answers";
import { createReversalCommands } from "./reversal-commands";
import type { ChangedReversal, PreparedReversal } from "./reversal-commands";
import { createReversalQueries } from "./reversal-queries";
import type { ReversalQueryPorts } from "./reversal-queries";
import type { Refused } from "./source-binding-ports";
import type { ImportsOperationContext } from "./with-imports-operation";
import { sendJob } from "./telemetry";

export interface ImportHandlerPorts
  extends ImportCommandPorts, ReversalQueryPorts {
  readonly hidesValues: (
    request: NextRequest,
    subject: AccessSubject,
  ) => Promise<boolean>;
  readonly later: (task: () => Promise<boolean>) => void;
  readonly dispatch?: Parameters<typeof sendJob>[1];
}

export interface ImportRequest extends ImportCaller {
  readonly request: NextRequest;
}

export interface ReviewRequest extends ReviewCaller {
  readonly request: NextRequest;
}

const CONTENT_TYPES = {
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  csv: "text/csv; charset=utf-8",
} as const;

const fileAnswer = (
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  name: string,
  form: keyof typeof CONTENT_TYPES,
) =>
  new NextResponse(stream, {
    headers: {
      "cache-control": "private, no-store",
      "content-type": CONTENT_TYPES[form],
      "content-disposition": `attachment; filename="${name}.${form}"`,
      "x-content-type-options": "nosniff",
    },
  });

const IMPORT_ADDRESS = /^\/api\/admin\/data-tools\/imports\/([^/]+)/;

const objectSchema = z.record(z.string(), z.json());

const encodedSchema = z.string().transform((encoded, context) => {
  try {
    return decodeURIComponent(encoded);
  } catch {
    context.addIssue({ code: "custom", message: "Not readable" });

    return z.NEVER;
  }
});

const fileTypeSchema = z
  .string()
  .transform((name) => name.split(".").at(-1)?.toLowerCase())
  .pipe(z.enum(["csv", "tsv", "txt", "xlsx"]));

const OTHER_SPREADSHEETS = /\.(?:ods|xls|xlsb|xlsm|xltm|xltx)$/i;

const wrongName = (fileName: Json | undefined) => {
  if (!isText(fileName)) {
    return "request_refused";
  }

  return OTHER_SPREADSHEETS.test(fileName.trim())
    ? "excel_format_not_readable"
    : "file_type_not_readable";
};

type Refusable =
  | CommandResult
  | EditResult
  | DecidedResult
  | JobResult
  | ConfirmResult
  | UploadResult
  | ImportView
  | FileStart
  | HeldRowsView
  | PreparedReversal
  | ChangedReversal
  | ProblemView
  | RowsView
  | OutcomeView;

const isRefused = (answer: Refusable): answer is Extract<Refusable, Refused> =>
  "outcome" in answer && answer.outcome === "refused";

function requireAccepted<Answer extends Refusable>(
  answer: Answer,
): asserts answer is Exclude<Answer, Refused> {
  if (isRefused(answer)) {
    const present = "present" in answer ? answer.present : answer.advice;

    throw refusal(
      answer.code,
      present && { ...present },
      "rowLimit" in answer ? answer.rowLimit : undefined,
    );
  }
}

const importIdOf = ({ nextUrl }: NextRequest) =>
  IMPORT_ADDRESS.exec(nextUrl.pathname)?.[1] ?? "";

function foundImport(request: NextRequest): string {
  const importId = importIdOf(request);

  if (!z.guid().safeParse(importId).success) {
    throw refusal("import_not_found");
  }

  return importId;
}

async function givenIn(request: NextRequest): Promise<JsonObject> {
  const given = objectSchema.safeParse(await ensureJsonBody(request));

  if (!given.success) {
    throw refusal("request_refused");
  }

  return given.data;
}

export function searchIn({ headers, nextUrl }: NextRequest) {
  const search = encodedSchema.nullable().safeParse(headers.get(SEARCH_HEADER));

  if (!search.success || nextUrl.searchParams.has("search")) {
    throw refusal("request_refused");
  }

  return search.data;
}

const afterRowOf = ({ nextUrl }: NextRequest) =>
  Number(nextUrl.searchParams.get("afterRow") ?? 0);

const answerWith = (body: Json, status = 200) =>
  NextResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" },
  });

const madeDecisionSchema = z.object({ choice: z.string() });

const savedImport = ({ import: { id, revision } }: Saved): SavedAnswer => ({
  importId: id,
  revision,
});

const savedAs = (saved: Saved) => answerWith(savedImport(saved));

type ShownMapping = NonNullable<
  NonNullable<ImportAnswer["prepared"]>["mapping"]
>;

function shownColumn(
  { header, dates, rules, examples, ...column }: ColumnView,
  hidden: boolean,
  offered: readonly string[],
): ShownMapping["columns"][number] {
  const override = rules?.override;

  return {
    ...column,
    header: hidden && column.proposedAs !== "same_name" ? "" : header,
    examples: hidden ? [] : [...(examples ?? [])],
    dates: dates && {
      ...dates,
      choices: dates.choices.map((choice) =>
        hidden ? { ...choice, cell: null, reads: null } : { ...choice },
      ),
    },
    rules: rules && {
      ...rules,
      blankTokens: rules.blankTokens?.filter(
        (token) => !hidden || hasToken(offered, token),
      ),
      override: override && {
        ...override,
        reason: hidden ? null : override.reason,
      },
    },
  };
}

const shownMapping = (
  { mapping, fields }: NonNullable<ImportView["prepared"]>,
  hidden: boolean,
): ShownMapping | null => {
  if (mapping === undefined) {
    return null;
  }

  const offered = new Map(
    fields.map((field) => [field.key, field.blankTokens]),
  );

  return {
    ...mapping,
    separator: mapping.separator ?? null,
    sheet: mapping.sheet?.ordinal ?? null,
    columns: mapping.columns.map((column) =>
      shownColumn(
        column,
        hidden,
        offered.get(column.field ?? "") ?? offeredBlankTokens("text"),
      ),
    ),
  };
};

function shownFile(
  { file, fileName }: NonNullable<ImportView["prepared"]>,
  hidden: boolean,
): NonNullable<ImportAnswer["prepared"]>["file"] {
  return file === undefined
    ? null
    : {
        ...file,
        name: hidden ? null : (fileName ?? null),
        advice: file.advice ?? null,
        separator: file.separator ?? null,
        sheets: file.sheets.map((sheet) => ({
          ...sheet,
          name: hidden ? null : sheet.name,
        })),
        sheet: file.sheet ?? null,
        summary:
          file.summary === undefined
            ? null
            : {
                ...file.summary,
                sheet:
                  hidden && file.sheet !== undefined
                    ? null
                    : file.summary.sheet,
                text: file.summary.text ?? null,
                formulas: file.summary.formulas ?? null,
              },
        letters:
          file.letters === undefined
            ? null
            : { samples: hidden ? null : [...file.letters.samples] },
      };
}

function shownImport(
  {
    outcome: _,
    prepared,
    history,
    rebuilt,
    kind,
    plan,
    groups,
    check,
    whatChanged,
    valuesChanged,
    overrides,
    leftOut,
    columnModes,
    notWritten,
    cannotConfirm,
    confirmNote,
    ownReviews,
    stopReviewId,
    ...view
  }: ImportView,
  hidden: boolean,
): ImportAnswer {
  const shown = (text: string | null) => (hidden ? null : text);

  return {
    ...view,
    ...(!hidden && ownReviews && { ownReviews: [...ownReviews], stopReviewId }),
    hidden,
    name: shown(view.name),
    kind: kind.label,
    history: history.map((entry) => ({ ...entry })),
    rebuilt: rebuilt ?? null,
    check: check ?? null,
    groups: [...groups],
    overrides: overrides.map((override) => ({
      ...override,
      header: shown(override.header),
      reason: shown(override.reason),
    })),
    leftOut: leftOut.map((column) => ({
      ...column,
      header: shown(column.header),
    })),
    columnModes: columnModes.map((column) => ({
      ...column,
      header: shown(column.header),
      modes: [...column.modes],
      clear: column.clear && { ...column.clear, may: [...column.clear.may] },
    })),
    notWritten: [...notWritten],
    cannotConfirm: cannotConfirm ?? null,
    confirmNote: confirmNote ?? null,
    plan:
      plan === undefined
        ? null
        : {
            revision: plan.revision,
            rows: plan.rows,
            new: plan.new,
            updates: plan.updates,
            needsFixing: plan.needsFixing,
            ...(plan.needsCheck && { needsCheck: true }),
          },
    whatChanged:
      whatChanged === undefined
        ? null
        : whatChanged.map((changed) => ({ ...changed })),
    readingChanged: view.readingChanged,
    ...(valuesChanged && {
      valuesChanged: valuesChanged.map((changed) => ({ ...changed })),
    }),
    confirm: view.confirm ?? null,
    confirmWarns: view.confirmWarns,
    accessEnds: view.accessEnds ?? null,
    confirmUnchecked: view.confirmUnchecked,
    notice: view.notice ?? null,
    resume: view.resume ?? null,
    end: view.end ?? null,
    endUnchecked: view.endUnchecked,
    prepared:
      prepared === undefined
        ? null
        : {
            ...(prepared.hasValueChoices &&
              !hidden && { hasValueChoices: true as const }),
            maySeeFileName: prepared.maySeeFileName && !hidden,
            file: shownFile(prepared, hidden),
            mapping: shownMapping(prepared, hidden),
            picked:
              prepared.picked === undefined
                ? null
                : {
                    headerRow: prepared.picked.headerRow ?? null,
                    separator: prepared.picked.separator ?? null,
                  },
            fields: prepared.fields.map((field) => ({
              ...field,
              blankTokens: [...field.blankTokens],
            })),
            lockedFields: [...prepared.lockedFields],
            ...(prepared.sources !== undefined && {
              sources: {
                fields: [...prepared.sources.fields],
                known: [...prepared.sources.known],
                chosen: prepared.sources.chosen ?? null,
              },
            }),
            idReport: prepared.idReport.map(({ column, header, problems }) => ({
              column,
              header: shown(header),
              problems: [...problems],
            })),
            country: prepared.country,
          },
  };
}

const shownChanges = (changes: RowsView["rows"][number]["changes"]) =>
  changes?.map(({ label, now, inYourFile, result, note, clears }) => ({
    label,
    now: now ?? null,
    inYourFile: inYourFile ?? null,
    result: result ?? null,
    note: note ?? null,
    ...(clears && { clears }),
  })) ?? null;

const hiddenFlag = (hidden: boolean) =>
  hidden ? { valuesHidden: true as const } : {};

const shownRow =
  (hidden: boolean) =>
  ({
    cells,
    repairs,
    matches,
    match,
    changes,
    reason,
    decision,
    choices,
    notPossible,
    problems,
    ...row
  }: RowsView["rows"][number]): RowsAnswer["rows"][number] => ({
    ...row,
    ...(!hidden && repairs && { repairs }),
    cells: hidden || cells === undefined ? null : [...cells],
    problems: problems.map((problem) => ({ ...problem })),
    reason: reason ?? null,
    match:
      hidden || match === undefined
        ? null
        : { record: match.record, how: match.how ?? null },
    ...(!hidden &&
      matches && {
        matches: matches.map(({ changes: differences, ...person }) => ({
          ...person,
          changes: shownChanges(differences),
        })),
      }),
    changes: hidden ? null : shownChanges(changes),
    decision: decision ?? null,
    choices:
      choices === undefined
        ? null
        : choices.filter(
            ({ choice }) => !hidden || !matches || choice !== "use_match",
          ),
    notPossible: notPossible === undefined ? null : [...notPossible],
  });

export function createImportHandlers({
  hidesValues,
  later,
  dispatch,
  ...ports
}: ImportHandlerPorts) {
  const commands = createImportCommands(ports);
  const queries = createImportQueries(ports);
  const review = createHeldReview(ports);
  const reversals = createReversalCommands(ports);
  const reversalQueries = createReversalQueries(ports);

  const sendLater = ({ job }: Pick<Exclude<JobResult, Refused>, "job">) => {
    if (job !== undefined) {
      later(async () => await sendJob(job, dispatch));
    }
  };

  const requireCurrent = async <Answer extends Refusable>(
    asked: ImportRequest,
    given: JsonObject,
    answer: Answer,
  ): Promise<Exclude<Answer, Refused>> => {
    const present = "present" in answer ? answer.present : undefined;

    if (
      isRefused(answer) &&
      answer.code === "changed_elsewhere" &&
      !madeDecisionSchema.safeParse(present).success
    ) {
      const changed = await queries.changedSince(asked, given, {
        hidden: await hidesValues(asked.request, asked.subject),
      });

      if (changed !== undefined) {
        throw refusal(answer.code, changed);
      }
    }

    requireAccepted(answer);

    return answer;
  };

  const savedFor = async (
    asked: ImportRequest,
    target: JsonObject,
    result: CommandResult,
  ): Promise<NextResponse> =>
    answerWith(savedImport(await requireCurrent(asked, target, result)));

  const changeReversal =
    (press: (caller: ReviewCaller, given: Json) => Promise<ChangedReversal>) =>
    async (asked: ReviewRequest): Promise<NextResponse> => {
      const importId = foundImport(asked.request);

      const changed = await press(asked, {
        ...(await givenIn(asked.request)),
        importId,
      });

      requireAccepted(changed);
      sendLater(changed);

      const { outcome, reversalId, version } = changed;

      return answerWith({
        outcome,
        reversalId,
        version,
      } satisfies ChangedReversalAnswer);
    };

  const uploadedAs = async (
    asked: ImportRequest,
    target: JsonObject,
    answer: UploadResult,
  ): Promise<NextResponse> => {
    const result = await requireCurrent(asked, target, answer);
    sendLater(result);

    const { import: record, upload } = result;

    return answerWith({
      importId: record.id,
      revision: record.revision,
      uploadId: upload.id,
      receivedBytes: upload.receivedBytes,
      finished: upload.finished,
      nextPart: upload.nextPart ?? null,
    } satisfies UploadAnswer);
  };

  const change =
    (
      command:
        | "chooseMode"
        | "chooseValue"
        | "clearColumn"
        | "confirmColumns"
        | "confirmHeader"
        | "confirmLetters"
        | "saveColumns"
        | "saveFileChoice",
    ) =>
    async (asked: ReviewRequest): Promise<NextResponse> => {
      const importId = foundImport(asked.request);
      const given = await givenIn(asked.request);

      const target = { ...given, importId };

      return await savedFor(
        asked,
        target,
        command === "chooseValue" ||
          command === "confirmColumns" ||
          command === "saveColumns"
          ? await commands[command](
              asked,
              target,
              await hidesValues(asked.request, asked.subject),
            )
          : await commands[command](asked, target),
      );
    };

  const startJob = async <Result extends JobResult>(
    asked: ImportRequest,
    start: (given: JsonObject) => Promise<Result>,
  ): Promise<Exclude<Result, Refused>> => {
    const importId = foundImport(asked.request);
    const target = { ...(await givenIn(asked.request)), importId };

    const started = await requireCurrent(asked, target, await start(target));

    sendLater(started);

    return started;
  };

  return {
    async kinds(asked: ImportRequest): Promise<NextResponse> {
      const kinds = await queries.offeredKinds(asked);

      if ("outcome" in kinds) {
        throw refusal(kinds.code);
      }

      return answerWith({
        kinds: kinds.map(({ kind, label }) => ({ kind, label })),
      } satisfies KindsAnswer);
    },

    async start(asked: ImportRequest): Promise<NextResponse> {
      const started = await commands.start(asked, await givenIn(asked.request));
      requireAccepted(started);

      return savedAs(started);
    },

    async view(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const hidden = await hidesValues(asked.request, asked.subject);
      const view = await queries.readImport(asked, importId, { hidden });
      requireAccepted(view);

      return answerWith({
        ...shownImport(view, hidden),
        ...(reversalQueries.isConnected &&
          view.reversalDeadline !== null && { reversal: true as const }),
      } satisfies ImportAnswer);
    },

    async startUpload(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const given = await givenIn(asked.request);
      const type = fileTypeSchema.safeParse(given.fileName);

      if (!type.success) {
        throw refusal(wrongName(given.fileName));
      }

      const target = { ...given, importId };

      return await uploadedAs(
        asked,
        target,
        await commands.startUpload(asked, { ...target, fileType: type.data }),
      );
    },

    async nextPart(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const target = { ...(await givenIn(asked.request)), importId };

      return await uploadedAs(
        asked,
        target,
        await commands.nextPart(asked, target),
      );
    },

    async cancelUpload(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      const target = {
        importId,
        uploadId: asked.request.nextUrl.searchParams.get("uploadId"),
      };

      return await savedFor(
        asked,
        target,
        await commands.cancelUpload(asked, target),
      );
    },

    async fileStart(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      const { searchParams } = asked.request.nextUrl;

      const separator = separatorSchema
        .nullable()
        .safeParse(searchParams.get("separator"));

      const sheet = searchParams.get("sheet");

      if (!separator.success) {
        throw refusal("request_refused");
      }

      const start = await queries.readFileStart(asked, {
        importId,
        fileId: searchParams.get("fileId"),
        expectedRevision: Number(searchParams.get("expectedRevision")),
        ...(separator.data !== null && { separator: separator.data }),
        ...(sheet !== null && { sheet: Number(sheet) }),
      });

      requireAccepted(start);

      const hidden = await hidesValues(asked.request, asked.subject);

      return answerWith({
        separator: start.separator,
        ...(start.withheld && { withheld: start.withheld }),
        rows: start.rows.map(({ row, cells }) => ({
          row,
          cells: hidden || start.withheld ? null : [...cells],
          count: cells.length,
        })),
      } satisfies FileStartAnswer);
    },

    async readAgain(asked: ImportRequest): Promise<NextResponse> {
      return savedAs(
        await startJob(
          asked,
          async (given) => await commands.readAgain(asked, given),
        ),
      );
    },

    letters: change("confirmLetters"),
    headerRow: change("confirmHeader"),
    columns: change("confirmColumns"),
    chooseValue: change("chooseValue"),
    saveColumns: change("saveColumns"),
    saveFileChoice: change("saveFileChoice"),
    mode: change("chooseMode"),
    clear: change("clearColumn"),

    async problems(asked: ImportRequest): Promise<NextResponse> {
      const page = await queries.readProblems(asked, {
        importId: foundImport(asked.request),
        afterRow: afterRowOf(asked.request),
      });

      requireAccepted(page);

      return answerWith({
        rows: page.rows.map(({ row, problems }) => ({
          row,
          problems: problems.map((problem) => ({ ...problem })),
        })),
        nextAfterRow: page.nextAfterRow ?? null,
      } satisfies ProblemsAnswer);
    },

    async values(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const { searchParams } = asked.request.nextUrl;
      const search = searchIn(asked.request);
      const hidden = await hidesValues(asked.request, asked.subject);
      const rawSpellingAfter = searchParams.get("spellingAfter");

      let spellingAfter: number | undefined;

      if (rawSpellingAfter !== null) {
        spellingAfter =
          rawSpellingAfter === "" ? Number.NaN : Number(rawSpellingAfter);
      }

      const page = await queries.readValues(
        asked,
        {
          ...Object.fromEntries(searchParams),
          importId,
          column: Number(searchParams.get("column")),
          afterRow: afterRowOf(asked.request),
          ...(search !== null && { search }),
          ...(spellingAfter !== undefined && { spellingAfter }),
        },
        { hidden },
      );

      if (page.outcome === "refused") {
        throw refusal(page.code);
      }

      return answerWith({
        revision: page.revision,
        label: page.label,
        options: page.options.map(({ id, label }) => ({ id, label })),
        values: page.values,
        nextAfterRow: page.nextAfterRow ?? null,
      } satisfies ValuesAnswer);
    },

    async rows(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const { searchParams } = asked.request.nextUrl;
      const search = searchIn(asked.request);
      const hidden = await hidesValues(asked.request, asked.subject);

      if (hidden && search !== null) {
        throw refusal("search_hidden");
      }

      const page = await queries.readRows(
        asked,
        {
          ...Object.fromEntries([
            ...searchParams,
            ...(search === null ? [] : [["search", search] as const]),
          ]),
          importId,
          planRevision: Number(searchParams.get("planRevision")),
          afterRow: afterRowOf(asked.request),
        },
        { hidden },
      );

      requireAccepted(page);

      return answerWith({
        hidden,
        ...hiddenFlag(hidden),
        ...(!page.seesCells && { cellsWithheld: true as const }),
        ...(page.related && { related: page.related }),
        rows: page.rows.map(shownRow(hidden)),
        nextAfterRow: page.nextAfterRow ?? null,
        notOpen: page.notOpen === undefined ? null : { ...page.notOpen },
        reasons:
          page.reasons?.map(({ choices, ...reason }) => ({
            ...reason,
            choices: choices?.map((choice) => ({ ...choice })) ?? null,
          })) ?? null,
      } satisfies RowsAnswer);
    },

    async heldRows(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      const page = await review.list(
        asked,
        {
          importId,
          planRevision: Number(
            asked.request.nextUrl.searchParams.get("planRevision"),
          ),
          afterRow: afterRowOf(asked.request),
        },
        { hidden: await hidesValues(asked.request, asked.subject) },
      );

      requireAccepted(page);

      const { outcome: _, ...shown } = page;

      return answerWith(shown satisfies HeldRowsResponse);
    },

    async leaveOutHeldRow(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      const given: JsonObject = { ...(await givenIn(asked.request)), importId };

      const options = {
        hidden: await hidesValues(asked.request, asked.subject),
      };

      if (given.choice === "bring_in") {
        const saved = await review.bringIn(asked, given, options);
        requireAccepted(saved);
        sendLater(saved);

        return answerWith({
          ...savedImport(saved),
          refused: saved.refused,
        } satisfies BroughtInAnswer);
      }

      const saved =
        given.choice === "stop"
          ? await review.stop(asked, given, options)
          : await review.leaveOut(asked, given, options);

      requireAccepted(saved);

      return savedAs(saved);
    },

    async downloadRows(
      asked: ReviewRequest,
      audit: ImportsOperationContext["audit"],
    ): Promise<NextResponse> {
      const { request, subject } = asked;

      if (await hidesValues(request, subject)) {
        throw refusal("access_refused");
      }

      const result = await commands.downloadRows(
        asked,
        { ...(await givenIn(request)), importId: foundImport(request) },
        audit,
        request.signal,
      );

      if (result.outcome === "refused") {
        throw refusal(result.code);
      }

      return fileAnswer(result.stream, "import-rows", "xlsx");
    },

    async downloadResults(
      asked: ReviewRequest,
      exporting: ResultsExport,
    ): Promise<NextResponse> {
      const { request, subject } = asked;

      if (await hidesValues(request, subject)) {
        throw refusal("access_refused");
      }

      const given = {
        ...(await givenIn(request)),
        importId: foundImport(request),
      };

      const result = await commands.downloadResults(
        asked,
        given,
        exporting,
        request.signal,
      );

      if (result.outcome === "refused") {
        throw refusal(result.code);
      }

      return fileAnswer(result.stream, "import-results", result.form);
    },

    async editRows(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      if (await hidesValues(asked.request, asked.subject)) {
        throw refusal("access_refused");
      }

      const target = { ...(await givenIn(asked.request)), importId };

      const result = await requireCurrent(
        asked,
        target,
        await commands.editRows(asked, target, asked.request.signal),
      );

      return answerWith({
        importId: result.import.id,
        revision: result.import.revision,
        changed: result.changed,
        ...(result.overBudget && { overBudget: true }),
        ...(result.operationRevision !== undefined && {
          operationRevision: result.operationRevision,
        }),
      });
    },

    async decide(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const given = await givenIn(asked.request);

      const decision = { ...given, importId };

      const decide = () => {
        if (given.keepsAddress === true) {
          return commands.decideHolder(asked, decision);
        }

        return given.row === undefined
          ? commands.decideReason(asked, decision)
          : commands.decideRow(asked, decision);
      };

      const result = await requireCurrent(asked, decision, await decide());

      return answerWith({
        importId: result.import.id,
        revision: result.import.revision,
        decided: result.decided,
        others: result.others,
        notPossible: result.notPossible,
      } satisfies DecidedAnswer);
    },

    async plan(asked: ReviewRequest): Promise<NextResponse> {
      return savedAs(
        await startJob(
          asked,
          async (given) => await commands.buildPlan(asked, given),
        ),
      );
    },

    async confirm(asked: ReviewRequest): Promise<NextResponse> {
      const confirmed = await startJob(
        asked,
        async (given) => await commands.confirm(asked, given),
      );

      return answerWith({
        ...savedImport(confirmed),
        started: confirmed.started,
      } satisfies ConfirmedAnswer);
    },

    async resume(asked: ReviewRequest): Promise<NextResponse> {
      return savedAs(
        await startJob(
          asked,
          async (given) => await commands.resume(asked, given),
        ),
      );
    },

    async discard(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      if (await hidesValues(asked.request, asked.subject)) {
        throw refusal("access_refused");
      }

      const given = await givenIn(asked.request);
      const closed = await commands.discard(asked, { ...given, importId });
      requireAccepted(closed);

      return savedAs(closed);
    },

    async rename(asked: ImportRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      if (await hidesValues(asked.request, asked.subject)) {
        throw refusal("access_refused");
      }

      const given = await givenIn(asked.request);

      const renamed = await commands.rename(asked, { ...given, importId });
      requireAccepted(renamed);

      return savedAs(renamed);
    },

    async end(asked: ImportRequest): Promise<NextResponse> {
      return savedAs(
        await startJob(
          asked,
          async (given) => await commands.end(asked, given),
        ),
      );
    },

    async prepareReversal(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);

      const prepared = await reversals.prepare(asked, {
        ...(await givenIn(asked.request)),
        importId,
      });

      requireAccepted(prepared);
      sendLater(prepared);

      const { reversalId, version, state } = prepared;

      return answerWith({
        reversalId,
        version,
        state,
      } satisfies PreparedReversalAnswer);
    },

    confirmReversal: changeReversal(reversals.confirm),
    stopReversal: changeReversal(reversals.stop),
    resumeReversal: changeReversal(reversals.resume),

    async reversal(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const hidden = await hidesValues(asked.request, asked.subject);

      const summary = await reversalQueries.summary(asked, importId, {
        hidden,
      });

      if (summary.outcome === "refused") {
        throw refusal(summary.code);
      }

      return answerWith({
        ...hiddenFlag(hidden),
        ...summary.shown,
      } satisfies ReversalAnswer);
    },

    async reversalItems(asked: ReviewRequest): Promise<NextResponse> {
      const importId = foundImport(asked.request);
      const hidden = await hidesValues(asked.request, asked.subject);

      const page = await reversalQueries.items(
        asked,
        {
          ...Object.fromEntries(asked.request.nextUrl.searchParams),
          importId,
        },
        { hidden },
      );

      if (page.outcome === "refused") {
        throw refusal(page.code);
      }

      return answerWith({
        ...hiddenFlag(hidden),
        rows: page.items.map((item) => ({ ...item })),
        nextAfterRow: page.next,
      } satisfies ReversalItemsAnswer);
    },

    async outcomes(asked: ReviewRequest): Promise<NextResponse> {
      const hidden = await hidesValues(asked.request, asked.subject);

      const page = await queries.readOutcomes(
        asked,
        {
          importId: foundImport(asked.request),
          outcome: asked.request.nextUrl.searchParams.get("outcome"),
          afterRow: afterRowOf(asked.request),
        },
        { hidden },
      );

      requireAccepted(page);

      return answerWith({
        ...hiddenFlag(hidden),
        rows: page.rows.map(
          ({ row, happened, nextStep, notes, duplicate }) => ({
            row,
            happened,
            nextStep: nextStep ?? null,
            notes: [...notes],
            ...(duplicate !== undefined && { duplicate: { ...duplicate } }),
          }),
        ),
        nextAfterRow: page.nextAfterRow ?? null,
        notOpen: page.notOpen === undefined ? null : { ...page.notOpen },
      } satisfies OutcomesAnswer);
    },
  };
}
