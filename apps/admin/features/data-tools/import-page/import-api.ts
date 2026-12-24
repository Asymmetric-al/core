import {
  FILE_HEADERS,
  fileStartAnswer,
  importAnswer,
  kindsAnswer,
  outcomesAnswer,
  problemsAnswer,
  refusalAnswer,
  savedAnswer,
} from "@asym/api/admin/imports-migration/import-answers";
import type {
  RefusalAnswer,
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

export const importKey = (importId: string, hidden: boolean) =>
  ["data-tools", "import", importId, { hidden }] as const;

export const kindsKey = ["data-tools", "import-kinds"] as const;

const read = async <Schema extends z.ZodType>(
  address: string,
  schema: Schema,
  signal: AbortSignal,
): Promise<z.output<Schema>> =>
  await writeRouteWithRefusal(
    () => ownApiFetch(address, { signal }),
    schema,
    refusalAnswer,
    { refused: PAGE_WORDS.notLoaded, unknown: PAGE_WORDS.notLoaded },
  );

const change = async (
  address: string,
  init: Pick<RequestInit, "body" | "headers">,
) =>
  await writeRoute(
    () => ownApiFetch(address, { ...init, method: "POST" }),
    savedAnswer,
    { refused: PAGE_WORDS.notDone, unknown: PAGE_WORDS.notKnown },
  );

type Body = Readonly<
  Record<
    string,
    | string
    | number
    | readonly { readonly column: number; readonly field: string | null }[]
  >
>;

const post = async (address: string, body: Body) =>
  await change(address, {
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export interface Edit {
  readonly importId: string;
  readonly operationId: string;
  readonly expectedRevision: number;
}

export interface ColumnChoice {
  readonly column: number;
  readonly field: string | null;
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

export const readProblems = async (
  importId: string,
  afterRow: number,
  signal: AbortSignal,
) =>
  await read(
    `${importRoute(importId)}/problems?afterRow=${afterRow}`,
    problemsAnswer,
    signal,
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
) =>
  await post(`${importRoute(importId)}/header-row`, {
    ...edit,
    headerRow,
    separator,
  });

export const confirmColumns = async (
  { importId, ...edit }: Edit,
  columns: readonly ColumnChoice[],
) => await post(`${importRoute(importId)}/columns`, { ...edit, columns });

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
