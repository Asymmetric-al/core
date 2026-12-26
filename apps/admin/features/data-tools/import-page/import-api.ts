import {
  decidedAnswer,
  editedAnswer,
  editRefusalAnswer,
  FILE_HEADERS,
  fileStartAnswer,
  importAnswer,
  kindsAnswer,
  outcomesAnswer,
  refusalAnswer,
  rowsAnswer,
  savedAnswer,
  SEARCH_HEADER,
} from "@asym/api/admin/imports-migration/import-answers";
import type {
  ImportColumnAnswer,
  RefusalAnswer,
  RowsAnswer,
  Separator,
} from "@asym/api/admin/imports-migration/import-answers";
import { PAGE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { ownApiFetch } from "@asym/database/own-api";
import type { z } from "zod";

import {
  RefusedWriteError,
  writeRoute,
  writeRouteWithRefusal,
} from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/data-tools";

const importRoute = (importId: string) =>
  `${ROUTE}/imports/${encodeURIComponent(importId)}`;

export const importScope = (importId: string) =>
  ["data-tools", "import", importId] as const;

export const importKey = (importId: string, hidden: boolean) =>
  [...importScope(importId), { hidden }] as const;

export const rowsKey = (importId: string, hidden: boolean) =>
  [...importKey(importId, hidden), "rows"] as const;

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

const change = async (
  address: string,
  init: Pick<RequestInit, "body" | "headers">,
) =>
  await writeRoute(
    () => ownApiFetch(address, { ...init, method: "POST" }),
    savedAnswer,
    CHANGE_FAILED,
  );

type Body = Readonly<
  Record<string, string | number | boolean | null | readonly ColumnChoice[]>
>;

const jsonOf = (body: Body) => ({
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const post = async (address: string, body: Body) =>
  await change(address, jsonOf(body));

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
}

export const readKinds = async (signal: AbortSignal) =>
  await read(`${ROUTE}/import-kinds`, kindsAnswer, signal);

export const readImport = async (importId: string, signal: AbortSignal) =>
  await read(importRoute(importId), importAnswer, signal);

export async function readFileStart(
  importId: string,
  separator: Separator | null,
  signal: AbortSignal,
) {
  const query =
    separator === null ? "" : `?${new URLSearchParams({ separator })}`;

  return await read(
    `${importRoute(importId)}/file${query}`,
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

export type DecisionAsked = {
  readonly operationId: string;
  readonly planRevision: number;
  readonly choice: Offered["choice"];
} & (
  | { readonly row: number; readonly seenDecision: number | null }
  | { readonly reason: string; readonly seenRevision: number }
);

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

export type RowOutcome = "added" | "not_added";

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

export const startImport = async (kind: string, operationId: string) =>
  await post(`${ROUTE}/imports`, { kind, operationId });

export const sendFile = async (
  { importId, operationId, expectedRevision }: Edit,
  file: File,
) =>
  await change(
    `${importRoute(importId)}/file?${new URLSearchParams({ operationId, expectedRevision: `${expectedRevision}` })}`,
    {
      headers: {
        "content-type": "application/octet-stream",
        [FILE_HEADERS.name]: encodeURIComponent(file.name),
        [FILE_HEADERS.size]: `${file.size}`,
      },
      body: file,
    },
  );

export const confirmHeaderRow = async (
  { importId, ...edit }: Edit,
  headerRow: number,
  separator: Separator,
  resetEdits = false,
) =>
  await post(`${importRoute(importId)}/header-row`, {
    ...edit,
    headerRow,
    separator,
    ...(resetEdits && { resetEdits }),
  });

export const confirmColumns = async (
  { importId, ...edit }: Edit,
  columns: readonly ColumnChoice[],
  resetEdits = false,
) =>
  await post(`${importRoute(importId)}/columns`, {
    ...edit,
    columns,
    ...(resetEdits && { resetEdits }),
  });

export const checkRows = async ({ importId, ...edit }: Edit) =>
  await post(`${importRoute(importId)}/plan`, { ...edit });

export const confirmImport = async (
  importId: string,
  operationId: string,
  planRevision: number,
) =>
  await post(`${importRoute(importId)}/confirm`, { operationId, planRevision });

export const isOutage = (error: Error): boolean =>
  !(error instanceof RefusedWriteError) || error.status >= 500;

export const refusalOf = (error: Error | null): RefusalAnswer | undefined =>
  error instanceof RefusedWriteError
    ? refusalAnswer.safeParse(error.payload).data
    : undefined;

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
