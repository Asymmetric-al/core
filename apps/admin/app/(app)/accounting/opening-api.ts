import type {
  AccountingBooks,
  BooksAnswers,
  BooksPreparation,
} from "@asym/api/admin/accounting/answer";
import {
  openingFileCheckedSchema,
  openingFileKeptSchema,
  openingFileStartedSchema,
  openingReviewAnswerSchema,
} from "@asym/api/admin/accounting/opening-answer";
import type {
  OpeningFileShows,
  OpeningReview,
} from "@asym/api/admin/accounting/opening-answer";
import type { OpeningPackage } from "@asym/api/admin/accounting/opening-package";
import { ownApiFetch } from "@asym/database/own-api";
import type { QueryClient } from "@tanstack/react-query";
import { z } from "zod";

import {
  ACCOUNTING_QUERY_KEY,
  BOOKS_QUERY_KEY,
  changeBooks,
  loadBooks,
} from "./accounting-api";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/books/opening";

export const OPENING_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "opening"] as const;

export const openingFilePath = (fileId: string) =>
  `${ROUTE}/files/${encodeURIComponent(fileId)}`;

export interface OpeningShown {
  books: AccountingBooks;
  preparation: BooksPreparation;
  review: OpeningReview;
}

export async function loadOpeningReview(
  legalEntityId: string,
  preparation: number,
  signal?: AbortSignal,
) {
  const words = {
    refused: "The opening balances couldn’t be read.",
    unread: "The opening balances couldn’t be read.",
  };

  const query = new URLSearchParams({
    legalEntityId,
    preparation: String(preparation),
  });

  const read = await readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    openingReviewAnswerSchema,
    words,
  );

  if (read.state === "blocked") {
    throw new Error(words.refused);
  }

  return read.review;
}

async function readOpening(signal?: AbortSignal) {
  const answer = await loadBooks(signal);

  const preparation =
    answer.state === "found"
      ? answer.books.preparations.find(
          ({ path, decision }) =>
            path === "opening_package" && decision === null,
        )
      : undefined;

  const review =
    answer.state === "found" && preparation
      ? await loadOpeningReview(
          answer.books.legalEntityId,
          preparation.preparation,
          signal,
        )
      : null;

  return { answer, preparation, review };
}

export async function loadOpening(
  queryClient: QueryClient,
  signal?: AbortSignal,
): Promise<OpeningShown | null> {
  const first = await readOpening(signal);

  const { answer, preparation, review } =
    first.review === null || first.review.state === "open"
      ? first
      : await readOpening(signal);

  queryClient.setQueryData(BOOKS_QUERY_KEY, answer);

  return answer.state === "found" && preparation && review
    ? { books: answer.books, preparation, review }
    : null;
}

export interface OpeningChange {
  legalEntityId: string;
  answers: BooksAnswers & { openingPackage: OpeningPackage };
  expectedPreparation: number;
  attested: boolean;
  attestationSha256: string;
}

export async function saveOpening(body: OpeningChange, commandId: string) {
  await changeBooks({ action: "prepare", body }, commandId);
}

const FILE_TYPES = new Map([
  ["pdf", "application/pdf"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["png", "image/png"],
  ["csv", "text/csv"],
]);

const BYTES = 15 * 1024 * 1024;

const typeOf = ({ name }: File) =>
  FILE_TYPES.get(name.split(".").at(-1)?.toLowerCase() ?? "");

export const OPENING_FILE_ACCEPT = [...FILE_TYPES.keys()]
  .map((extension) => `.${extension}`)
  .join(",");

export function openingFileProblem(file: File | null) {
  if (file === null) {
    return "Choose a file.";
  }

  if (typeOf(file) === undefined) {
    return "Choose a PDF, a photo (JPEG or PNG) or a CSV file.";
  }

  return file.size === 0 || file.size > BYTES
    ? "This file is empty or larger than 15 MB."
    : undefined;
}

const UPLOAD_FAILED =
  "The file couldn’t be uploaded. Check your connection and try again.";

const FILE_MESSAGES = new Map([
  [
    "too_many_unfinished_uploads",
    "You have 20 uploads that aren’t finished yet. Try again in three hours.",
  ],
  ["file_not_uploaded", "The file didn’t arrive. Try again."],
  [
    "file_content_differs",
    "What is in this file isn’t what its name says. Save it again and choose it again.",
  ],
  ["file_size_not_allowed", "This file is empty or larger than 15 MB."],
]);

const coded = z.object({ code: z.string() });

const codeOf = (error: Error) =>
  error instanceof RefusedWriteError
    ? coded.safeParse(error.payload).data?.code
    : undefined;

export const isOpeningFileMissing = (error: Error) =>
  codeOf(error) === "file_missing";

async function saidPlainly<Answer>(step: () => Promise<Answer>) {
  try {
    return await step();
  } catch (error) {
    const code = error instanceof Error ? codeOf(error) : undefined;
    const said = FILE_MESSAGES.get(code ?? "");

    throw said === undefined ? error : new Error(said, { cause: error });
  }
}

const post = (path: string, body: RouteBody) =>
  ownApiFetch(`${ROUTE}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export async function uploadOpeningFile(file: File) {
  const words = { refused: UPLOAD_FAILED, unknown: UPLOAD_FAILED };
  const contentType = typeOf(file) ?? "";

  const { fileId, uploadUrl } = await saidPlainly(() =>
    writeRoute(
      () => post("files", { byteSize: file.size, contentType }),
      openingFileStartedSchema,
      words,
    ),
  );

  const stored = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": contentType },
    body: file,
  }).catch(() => null);

  if (!stored?.ok) {
    throw new Error(UPLOAD_FAILED);
  }

  await saidPlainly(() =>
    writeRoute(
      () => post("files/check", { fileId }),
      openingFileCheckedSchema,
      words,
    ),
  );

  return fileId;
}

export const keepOpeningFile = (body: {
  legalEntityId: string;
  fileId: string;
  shows: OpeningFileShows;
  label: string;
}) =>
  writeRoute(() => post("files/keep", body), openingFileKeptSchema, {
    refused: "The file wasn’t kept.",
    unknown:
      "We couldn’t tell whether the file was kept. You can try again: it won’t be kept twice.",
  });
