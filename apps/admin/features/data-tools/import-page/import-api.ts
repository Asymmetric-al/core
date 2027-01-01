import type {
  ClearAction,
  ColumnMode,
  LeftOutReason,
} from "@asym/api/admin/imports-migration/column-labels";
import {
  broughtInAnswer,
  confirmedAnswer,
  editedAnswer,
  editRefusalAnswer,
  decidedAnswer,
  ENDS_THE_UPLOAD,
  FILE_BUCKET,
  fileStartAnswer,
  heldRowsAnswer,
  importAnswer,
  kindsAnswer,
  outcomesAnswer,
  refusalAnswer,
  rowsAnswer,
  savedAnswer,
  SEARCH_HEADER,
  valuesAnswer,
  uploadAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import type {
  ImportAnswer,
  ImportColumnAnswer,
  RefusalAnswer,
  RowsAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { listAnswer } from "@asym/api/admin/imports-migration/import-list-answer";
import {
  PAGE_WORDS,
  SIGNED_OUT,
} from "@asym/api/admin/imports-migration/import-words";
import {
  changedReversalAnswer,
  preparedReversalAnswer,
  reversalAnswer,
  reversalItemsAnswer,
} from "@asym/api/admin/imports-migration/reversal-answers";
import type { ReversalCounts } from "@asym/api/admin/imports-migration/reversal-answers";
import { ownApiFetch } from "@asym/database/own-api";
import { putToSignedAddress } from "@asym/database/signed-upload";
import { z } from "zod";

import {
  readRoute,
  RefusedWriteError,
  writeRoute,
  writeRouteWithRefusal,
  writeRouteNoContent,
} from "@/features/mission-control/route-answer";
import type { DownloadForm } from "./use-download";

const ROUTE = "/api/admin/data-tools";

const importRoute = (importId: string) =>
  `${ROUTE}/imports/${encodeURIComponent(importId)}`;

export const importScope = (importId: string) =>
  ["data-tools", "import", importId] as const;

export const importKey = (importId: string, hidden: boolean) =>
  [...importScope(importId), { hidden }] as const;

export const resultRowsKey = (importId: string, hidden: boolean) =>
  [...importKey(importId, hidden), "results"] as const;

export const reversalKey = (importId: string, hidden: boolean) =>
  [...importKey(importId, hidden), "reversal"] as const;

export const rowsKey = (importId: string, hidden: boolean) =>
  [...importKey(importId, hidden), "rows"] as const;

export const listKey = (query: string, hidden: boolean) =>
  ["data-tools", "imports-list", hidden, query] as const;

export const kindsKey = ["data-tools", "import-kinds"] as const;

const read = async <Schema extends z.ZodType>(
  address: string,
  schema: Schema,
  signal: AbortSignal,
  headers: Readonly<Record<string, string>> = {},
): Promise<z.output<Schema>> =>
  await writeRouteWithRefusal(
    () => ownApiFetch(address, { signal, headers }),
    schema,
    refusalAnswer,
    { refused: PAGE_WORDS.notLoaded, unknown: PAGE_WORDS.notLoaded },
  );

const CHANGE_FAILED = {
  refused: PAGE_WORDS.notDone,
  unknown: PAGE_WORDS.notKnown,
} as const;

export type ImportSource = { readonly id: string } | { readonly name: string };

type Body = Readonly<
  Record<
    string,
    | string
    | number
    | boolean
    | null
    | undefined
    | readonly HeldChoice[]
    | readonly ColumnChoice[]
    | readonly string[]
    | ImportSource
    | ReversalCounts
  >
>;

const jsonOf = (body: Body) => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const post = async (address: string, body: Body) =>
  await writeRoute(
    () => ownApiFetch(address, { ...jsonOf(body), method: "POST" }),
    savedAnswer,
    CHANGE_FAILED,
  );

export interface Edit {
  readonly importId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
}

type ShownRules = NonNullable<ImportColumnAnswer["rules"]>;

export interface GivenRules extends Omit<ShownRules, "override"> {
  readonly override?:
    | { readonly reason: string }
    | { readonly kept: true }
    | undefined;
}

export interface ColumnChoice {
  readonly column: number;
  readonly field: string | null;
  readonly rules?: GivenRules;
  readonly chosen?: true;
  readonly reason?: LeftOutReason;
}

export const readKinds = async (signal: AbortSignal) =>
  await readRoute(
    () => ownApiFetch(`${ROUTE}/import-kinds`, { signal }),
    kindsAnswer,
    { refused: PAGE_WORDS.notLoaded, unread: PAGE_WORDS.notLoaded },
    (payload) => {
      const refusal = refusalAnswer.safeParse(payload).data;

      return refusal ? `${refusal.error} ${refusal.nextStep}` : null;
    },
  );

export const readImports = async (query: string, signal: AbortSignal) =>
  await read(`${ROUTE}/imports${query}`, listAnswer, signal);

export const readImport = async (importId: string, signal: AbortSignal) =>
  await read(importRoute(importId), importAnswer, signal);

export async function readFileStart(
  {
    importId,
    fileId,
    expectedRevision,
    sheet,
  }: {
    importId: string;
    fileId: string;
    expectedRevision: number;
    sheet: number | null;
  },
  separator: Separator | null,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({
    fileId,
    expectedRevision: String(expectedRevision),
  });

  if (sheet !== null) {
    query.set("sheet", String(sheet));
  } else if (separator !== null) {
    query.set("separator", separator);
  }

  return await read(
    `${importRoute(importId)}/file?${query}`,
    fileStartAnswer,
    signal,
  );
}

export type ReviewRow = RowsAnswer["rows"][number];

export type RowGroup = ReviewRow["group"];

export type Offered = NonNullable<ReviewRow["choices"]>[number];

export interface RowsWanted {
  readonly planRevision: number;
  readonly group: RowGroup;
  reason?: string;
  problem?: string;
  search?: string;
}

export async function readValues(
  importId: string,
  column: number,
  afterRow: number,
  search: string,
  signal: AbortSignal,
  spellingAfter = 0,
) {
  const query = new URLSearchParams({
    column: String(column),
    afterRow: String(afterRow),
  });

  if (spellingAfter > 0) {
    query.set("spellingAfter", String(spellingAfter));
  }

  return await read(
    `${importRoute(importId)}/values?${query}`,
    valuesAnswer,
    signal,
    search === "" ? {} : { [SEARCH_HEADER]: encodeURIComponent(search) },
  );
}

export async function readRows(
  importId: string,
  { planRevision, search, ...wanted }: RowsWanted,
  afterRow: number,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({
    ...wanted,
    planRevision: `${planRevision}`,
    afterRow: `${afterRow}`,
  });

  return await read(
    `${importRoute(importId)}/rows?${query}`,
    rowsAnswer,
    signal,
    search === undefined ? {} : { [SEARCH_HEADER]: encodeURIComponent(search) },
  );
}

export type DecisionAsked =
  | {
      readonly row: number;
      readonly keepsAddress: true;
      readonly seenAddress: number;
      readonly operationId: string;
      readonly planRevision: number;
    }
  | ({
      readonly operationId: string;
      readonly planRevision: number;
      readonly choice: Offered["choice"];
    } & (
      | {
          readonly row: number;
          readonly seenDecision: number | null;
          readonly recordId?: string | undefined;
        }
      | { readonly reason: string; readonly seenRevision: number }
    ));

export const decideRows = async (importId: string, asked: DecisionAsked) =>
  await writeRoute(
    () =>
      ownApiFetch(`${importRoute(importId)}/decisions`, {
        ...jsonOf(asked),
        method: "POST",
      }),
    decidedAnswer,
    CHANGE_FAILED,
  );

export type RowOutcome =
  | "added"
  | "not_added"
  | "filled_in"
  | "not_filled_in"
  | "kept";

export const readOutcomes = async (
  importId: string,
  outcome: RowOutcome,
  afterRow: number,
  signal: AbortSignal,
) =>
  await read(
    `${importRoute(importId)}/outcomes?outcome=${outcome}&afterRow=${afterRow}`,
    outcomesAnswer,
    signal,
  );

export const readHeldRows = async (
  importId: string,
  planRevision: number,
  afterRow: number,
  signal: AbortSignal,
) =>
  await read(
    `${importRoute(importId)}/held-rows?planRevision=${planRevision}&afterRow=${afterRow}`,
    heldRowsAnswer,
    signal,
  );

export interface HeldChoice {
  readonly row: number;
  readonly previewId: string;
}

export const bringInHeldRows = async (
  importId: string,
  asked: {
    readonly operationId: string;
    readonly planRevision: number;
    readonly items: readonly HeldChoice[];
  },
) =>
  await writeRoute(
    () =>
      ownApiFetch(`${importRoute(importId)}/held-rows`, {
        ...jsonOf({ ...asked, choice: "bring_in" }),
        method: "POST",
      }),
    broughtInAnswer,
    CHANGE_FAILED,
  );

export const stopHeldReview = async (
  importId: string,
  planRevision: number,
  requestId: string,
) =>
  await post(`${importRoute(importId)}/held-rows`, {
    choice: "stop",
    planRevision,
    requestId,
  });

export const leaveOutHeldRow = async (
  importId: string,
  asked: {
    readonly operationId: string;
    readonly planRevision: number;
    readonly row: number;
  },
) =>
  await post(`${importRoute(importId)}/held-rows`, {
    ...asked,
    choice: "leave_out",
  });

export const startImport = async (kind: string, operationId: string) =>
  await post(`${ROUTE}/imports`, { kind, operationId });

export const renameImport = async (
  importId: string,
  body: {
    readonly operationId: string;
    readonly expectedVersion: number;
    readonly name: string;
  },
) => await post(`${importRoute(importId)}/name`, body);

const fileRoute = (
  importId: string,
  query: Readonly<Record<string, string>> = {},
) => `${importRoute(importId)}/file?${new URLSearchParams(query)}`;

const isRefusal = (status: number) =>
  status >= 400 && status < 500 && status !== 408;

const hasWords = async (response: Response) => {
  try {
    return z.looseObject({}).safeParse(await response.clone().json()).success;
  } catch {
    return false;
  }
};

const upload = async (ask: () => Promise<Response>) =>
  await writeRoute(
    async () => {
      const response = await ask();
      const { status } = response;

      return isRefusal(status) && !(await hasWords(response))
        ? Response.json({}, { status })
        : response;
    },
    uploadAnswer,
    CHANGE_FAILED,
  );

export const startUpload = async (
  { importId, ...edit }: Edit,
  file: File,
  signal: AbortSignal,
) =>
  await upload(() =>
    ownApiFetch(`${importRoute(importId)}/file`, {
      ...jsonOf({ ...edit, fileName: file.name, sizeBytes: file.size }),
      method: "POST",
      signal,
    }),
  );

export const nextPart = async (
  importId: string,
  uploadId: string,
  signal: AbortSignal,
) =>
  await upload(() =>
    ownApiFetch(`${importRoute(importId)}/file`, {
      ...jsonOf({ uploadId }),
      method: "PUT",
      signal,
    }),
  );

export const sendPart = async (
  address: string,
  part: ArrayBuffer,
  signal: AbortSignal,
) =>
  await putToSignedAddress(address, {
    bucket: FILE_BUCKET,
    contentType: "application/octet-stream",
    body: part,
    signal,
  });

export const cancelUpload = async (importId: string, uploadId: string) =>
  await writeRoute(
    () => ownApiFetch(fileRoute(importId, { uploadId }), { method: "DELETE" }),
    savedAnswer,
    CHANGE_FAILED,
  );

export type ReadPlace =
  | { readonly separator: Separator }
  | { readonly sheet: number };

export const readFileAgain = async (
  { importId, ...edit }: Edit & { readonly readRevision: number },
  uploadId: string,
  place?: ReadPlace,
) =>
  await post(`${importRoute(importId)}/file/read`, {
    ...edit,
    uploadId,
    ...place,
  });

export const confirmLetters = async (importId: string, uploadId: string) =>
  await post(`${importRoute(importId)}/file/letters`, { uploadId });

export const confirmHeaderRow = async (
  { importId, ...edit }: Edit,
  headerRow: number,
  place: ReadPlace,
  resetEdits = false,
) =>
  await post(`${importRoute(importId)}/header-row`, {
    ...edit,
    headerRow,
    ...place,
    ...(resetEdits && { resetEdits }),
  });

export const confirmColumns = async (
  { importId, ...edit }: Edit,
  columns: readonly ColumnChoice[],
  source: ImportSource | undefined,
  addressService: boolean | undefined,
  resetEdits = false,
  remembered?: { readonly id: string; readonly version: number },
) =>
  await post(`${importRoute(importId)}/columns`, {
    ...edit,
    columns,
    ...(source && { rememberSource: true }),
    ...(remembered && { remembered }),
    ...(resetEdits && { resetEdits }),
    addressService,
    ...(source !== undefined && { source }),
  });

const patch = async (address: string, body: Body) =>
  await writeRoute(
    () => ownApiFetch(address, { ...jsonOf(body), method: "PATCH" }),
    savedAnswer,
    CHANGE_FAILED,
  );

export const chooseValue = async (
  { importId, ...edit }: Edit,
  column: number,
  row: number,
  optionId: string | null,
) =>
  await patch(`${importRoute(importId)}/values`, {
    ...edit,
    column,
    row,
    optionId,
  });

export const saveColumns = async (
  { importId, ...edit }: Edit,
  columns: readonly ColumnChoice[],
  source: ImportSource | undefined,
  addressService: boolean | undefined,
  resetEdits: boolean,
) =>
  await patch(`${importRoute(importId)}/columns`, {
    ...edit,
    columns,
    source,
    addressService,
    ...(resetEdits && { resetEdits }),
  });

export const saveRowPick = async (
  { importId, ...edit }: Edit,
  picked: { readonly headerRow?: number; readonly separator?: Separator },
) => await patch(`${importRoute(importId)}/header-row`, { ...edit, ...picked });

export const chooseMode = async (
  { importId, ...edit }: Edit,
  choice: {
    readonly planRevision: number;
    readonly column: number;
    readonly mode: ColumnMode;
  },
) => await post(`${importRoute(importId)}/mode`, { ...edit, ...choice });

export const clearColumn = async (
  { importId, ...edit }: Edit,
  {
    planRevision,
    column,
    action,
    values,
  }: {
    readonly planRevision: number;
    readonly column: number;
    readonly action: ClearAction;
    readonly values?: number | undefined;
  },
) =>
  await post(`${importRoute(importId)}/clear`, {
    ...edit,
    planRevision,
    column,
    action,
    ...(values !== undefined && { values }),
  });

export const checkRows = async ({ importId, ...edit }: Edit) =>
  await post(`${importRoute(importId)}/plan`, { ...edit });

export const confirmImport = async (
  { importId, ...edit }: Edit,
  planRevision: number,
  notWritten: readonly string[],
) =>
  await writeRoute(
    () =>
      ownApiFetch(`${importRoute(importId)}/confirm`, {
        ...jsonOf({ ...edit, planRevision, notWritten }),
        method: "POST",
      }),
    confirmedAnswer,
    CHANGE_FAILED,
  );

export const discardImport = async ({ importId, ...edit }: Edit) =>
  await post(`${importRoute(importId)}/discard`, { ...edit });

export const resumeImport = async ({ importId, ...edit }: Edit) =>
  await post(`${importRoute(importId)}/resume`, { ...edit });

export const endImport = async (
  importId: string,
  wish: NonNullable<ImportAnswer["end"]>["wish"],
  operationId: string,
) => await post(`${importRoute(importId)}/end`, { operationId, wish });

export const readReversal = async (importId: string, signal: AbortSignal) =>
  await read(`${importRoute(importId)}/reversal`, reversalAnswer, signal);

export interface ReversalItemsWanted {
  readonly reversalId: string;
  readonly version: number;
  readonly bucket: string | null;
  readonly family: string | null;
  readonly reason: string | null;
}

export async function readReversalItems(
  importId: string,
  { reversalId, version, bucket, family, reason }: ReversalItemsWanted,
  after: string | null,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ reversalId, version: `${version}` });

  for (const [name, value] of Object.entries({
    bucket,
    family,
    reason,
    after,
  })) {
    if (value !== null) {
      query.set(name, value);
    }
  }

  return await read(
    `${importRoute(importId)}/reversal/items?${query}`,
    reversalItemsAnswer,
    signal,
  );
}

export const prepareReversal = async ({ importId, ...edit }: Edit) =>
  await writeRoute(
    () =>
      ownApiFetch(`${importRoute(importId)}/reversal/prepare`, {
        ...jsonOf({ ...edit }),
        method: "POST",
      }),
    preparedReversalAnswer,
    CHANGE_FAILED,
  );

export interface ReversalEdit {
  readonly importId: string;
  readonly operationId: string;
  readonly reversalId: string;
  readonly expectedVersion: number;
  readonly expectedImportRevision: number;
}

const changeReversal = async (
  step: "confirm" | "resume" | "stop",
  { importId, ...edit }: ReversalEdit,
  counts?: ReversalCounts,
) =>
  await writeRoute(
    () =>
      ownApiFetch(`${importRoute(importId)}/reversal/${step}`, {
        ...jsonOf({ ...edit, counts }),
        method: "POST",
      }),
    changedReversalAnswer,
    CHANGE_FAILED,
  );

export const confirmReversal = async (
  edit: ReversalEdit,
  counts: ReversalCounts,
) => await changeReversal("confirm", edit, counts);

export const stopReversal = async (edit: ReversalEdit) =>
  await changeReversal("stop", edit);

export const resumeReversal = async (edit: ReversalEdit) =>
  await changeReversal("resume", edit);

export const isOutage = (error: Error): boolean =>
  !(error instanceof RefusedWriteError) || error.status >= 500;

const SIGN_IN_NEEDED: RefusalAnswer = {
  error: SIGNED_OUT.happened,
  code: "sign_in_needed",
  nextStep: SIGNED_OUT.nextStep,
};

export function refusalOf(error: Error | null): RefusalAnswer | undefined {
  if (!(error instanceof RefusedWriteError)) {
    return undefined;
  }

  return (
    refusalAnswer.safeParse(error.payload).data ??
    (error.status === 401 ? SIGN_IN_NEEDED : undefined)
  );
}

const ENDING: ReadonlySet<string | undefined> = new Set([
  ...ENDS_THE_UPLOAD,
  "import_not_found",
]);

export const endsTheUpload = (error: Error): boolean =>
  ENDING.has(refusalOf(error)?.code);

const OUT_OF_DATE: ReadonlySet<string | undefined> = new Set([
  "changed_elsewhere",
  "import_ended",
  "already_running",
  "rows_no_longer_kept",
  "import_has_started_saving",
  "held_row_not_found",
  "held_row_already_reviewed",
  "not_reviewed_in_time",
  "review_hidden",
]);

export const isOutOfDate = (error: Error | null): boolean =>
  OUT_OF_DATE.has(refusalOf(error)?.code);

export type RowEdit =
  | { action: "fix"; row: number; column: number; seen: string; value: string }
  | {
      action: "replace";
      column: number;
      find: string;
      replacement: string;
      whole: boolean;
      matchCase: boolean;
      preview: boolean;
    }
  | { action: "exclude" | "restore"; row: number }
  | { action: "excludeGroup"; column: number; problem: string }
  | { action: "undo"; undoOperationId: string };

export const editRows = async (
  { importId, ...edit }: Edit,
  planRevision: number,
  request: RowEdit,
) =>
  await writeRouteWithRefusal(
    () =>
      ownApiFetch(`${importRoute(importId)}/edits`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...request, ...edit, planRevision }),
      }),
    editedAnswer,
    editRefusalAnswer,
    CHANGE_FAILED,
  );

export const changedAt = (error: Error | null) =>
  error instanceof RefusedWriteError
    ? editRefusalAnswer.safeParse(error.payload).data?.present?.changedAt
    : undefined;

async function downloadFile(
  address: string,
  body: Body,
  fileName: string,
  signal: AbortSignal,
) {
  const response = await ownApiFetch(address, {
    ...jsonOf(body),
    method: "POST",
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    await writeRouteNoContent(
      async () => await Promise.resolve(response),
      CHANGE_FAILED,
    );

    return;
  }

  const file = await response.blob();
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);

  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
}

export const downloadRows = async (
  importId: string,
  planRevision: number,
  group: string | undefined,
  signal: AbortSignal,
) => {
  await downloadFile(
    `${importRoute(importId)}/download`,
    { planRevision, group },
    "import-rows.xlsx",
    signal,
  );
};

export const downloadResults = async (
  importId: string,
  wanted: {
    readonly planRevision: number;
    readonly results: RowOutcome | undefined;
    readonly form: DownloadForm;
  },
  signal: AbortSignal,
) => {
  await downloadFile(
    `${importRoute(importId)}/download-results`,
    wanted,
    `import-results.${wanted.form}`,
    signal,
  );
};
