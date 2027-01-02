import { OwnApiDownloadError, ownApiDownload } from "@asym/database/own-api";
import {
  AUDITOR_EXPORT_DIGEST_HEADER,
  AUDITOR_EXPORT_NOT_MADE,
} from "@asym/api/admin/accounting/auditor-export-answer";

const ROUTE = "/api/admin/accounting/auditor-export";

class FileIncompleteError extends Error {
  constructor() {
    super("The whole file didn’t arrive, so nothing was saved. Try again.");
    this.name = "FileIncompleteError";
  }
}

async function digestOf(file: Blob) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    await file.arrayBuffer(),
  );

  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export async function downloadYear(year: {
  legalEntityId: string;
  yearStart: string;
  file: "regions" | "zip";
}) {
  let sha256 = "";

  const query = new URLSearchParams({
    legalEntityId: year.legalEntityId,
    yearStart: year.yearStart,
  });

  if (year.file === "regions") {
    query.set("file", year.file);
  }

  await ownApiDownload(`${ROUTE}?${query}`, {
    fileName:
      year.file === "regions"
        ? `regions-${year.yearStart}.csv`
        : `auditor-export-${year.yearStart}.zip`,
    check: async (file, headers) => {
      const made = headers.get(AUDITOR_EXPORT_DIGEST_HEADER);

      if (made === null || made !== (await digestOf(file))) {
        throw new FileIncompleteError();
      }

      sha256 = made;
    },
  });

  return sha256;
}

export const isRefusedYear = (error: Error | null) =>
  error instanceof OwnApiDownloadError && error.status === 409;

const SAID_BY_THE_ROUTE = new Set([409, 422]);

export function failureWords(error: Error) {
  if (error instanceof FileIncompleteError) {
    return error.message;
  }

  if (!(error instanceof OwnApiDownloadError)) {
    return "The connection was lost, so nothing was saved. Try again.";
  }

  if (SAID_BY_THE_ROUTE.has(error.status)) {
    return error.message;
  }

  if (error.proofRequired) {
    return "Confirm your identity to download this file.";
  }

  switch (error.status) {
    case 401: {
      return "Your session has ended. Sign in again, then download the file.";
    }

    case 403: {
      return "Your active assignment can’t download this file. Ask an administrator of this organization.";
    }

    case 404: {
      return "This year wasn’t found. Reload the page and try again.";
    }

    default: {
      return AUDITOR_EXPORT_NOT_MADE;
    }
  }
}
