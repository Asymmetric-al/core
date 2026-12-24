import {
  BANK_CHANGED,
  bankAccountAddedSchema,
  bankCheckAnswerSchema,
  bankColumnsAnswerSchema,
  bankEvidenceAnswerSchema,
  bankEvidenceChangedSchema,
  bankFileCheckedSchema,
  bankFileStartedSchema,
  bankImportAnswerSchema,
  bankStatementWithdrawnSchema,
} from "@asym/api/admin/accounting/bank-answer";
import type {
  BankDirection,
  BankFileLayout,
  BankReading,
} from "@asym/api/admin/accounting/bank-answer";
import { ownApiFetch } from "@asym/database/own-api";
import { z } from "zod";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";

import {
  RefusedWriteError,
  readRoute,
  writeRoute,
} from "@/features/mission-control/route-answer";
import type { RouteBody } from "@/features/mission-control/route-answer";

const ROUTE = "/api/admin/accounting/bank";

export const BANK_QUERY_KEY = [...ACCOUNTING_QUERY_KEY, "bank"] as const;

export const statementFilePath = (fileId: string) =>
  `${ROUTE}/files/${encodeURIComponent(fileId)}`;

export interface BankFilters {
  bankAccountId?: string;
  statementId?: string;
  earlier?: "shown";
}

export interface BankPlace {
  beforeDate: string;
  beforeId: string;
}

export async function loadBank(
  legalEntityId: string,
  filters: BankFilters,
  before: BankPlace | null,
  signal?: AbortSignal,
) {
  const words = {
    refused: "Your bank activity couldn’t be read.",
    unread: "Your bank activity couldn’t be read.",
  };

  const query = new URLSearchParams({
    legalEntityId,
    ...filters,
    ...before,
  });

  const answer = await readRoute(
    () => ownApiFetch(`${ROUTE}?${query}`, { signal }),
    bankEvidenceAnswerSchema,
    words,
  );

  if (answer.state === "blocked") {
    throw new Error(words.refused);
  }

  return answer.evidence;
}

const post = (path: string, body: RouteBody) =>
  ownApiFetch(`${ROUTE}/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const RETRY = "You can try again: it won’t be saved twice.";

export interface StatementAsked {
  legalEntityId: string;
  bankAccountId: string;
  fileId: string;
  reading: BankReading;
  replacesStatementId: string | null;
}

export type BankChange =
  | {
      kind: "account";
      body: {
        legalEntityId: string;
        label: string;
        last4: string | null;
        currency: string;
      };
    }
  | {
      kind: "confirm";
      body: {
        legalEntityId: string;
        bankAccountId: string;
        bankDate: string;
        direction: BankDirection;
        amountMinor: number;
        explanation: string;
        replacesObservationId: string | null;
      };
    }
  | {
      kind: "withdraw_confirmation";
      body: { legalEntityId: string; observationId: string; reason: string };
    }
  | {
      kind: "withdraw_statement";
      body: { legalEntityId: string; statementId: string; reason: string };
    }
  | {
      kind: "import";
      body: StatementAsked & {
        comparisonSha256: string;
        acceptsChanges: boolean;
      };
    };

export type BankChanged =
  | { kind: "account"; bankAccountId: string }
  | { kind: "confirm"; savedBefore: boolean }
  | { kind: "withdraw_confirmation" }
  | {
      kind: "withdraw_statement";
      withdrawnCount: number;
      restoredCount: number;
    }
  | { kind: "already_imported"; statementId: string }
  | {
      kind: "imported";
      statementId: string;
      newCount: number;
      changedCount: number;
      alreadyCount: number;
      leftOutCount: number;
    };

async function sendImport(
  body: Extract<BankChange, { kind: "import" }>["body"],
  commandId: string,
): Promise<BankChanged> {
  const imported = await writeRoute(
    () => post("statements", { ...body, commandId }),
    bankImportAnswerSchema,
    {
      refused: "The statement wasn’t imported.",
      unknown:
        "We couldn’t tell whether the statement was imported. You can try again: it won’t be imported twice.",
    },
  );

  switch (imported.state) {
    case "imported": {
      return { ...imported, kind: "imported" };
    }

    case "already_imported": {
      return { kind: "already_imported", statementId: imported.statementId };
    }

    case "row_here_twice":
    case "problems":
    case "unreadable": {
      throw new RefusedWriteError(BANK_CHANGED, 409, { code: "stale" });
    }

    default: {
      return imported satisfies never;
    }
  }
}

export async function changeBank(
  { kind, body }: BankChange,
  commandId: string,
): Promise<BankChanged> {
  switch (kind) {
    case "account": {
      const { bankAccountId } = await writeRoute(
        () => post("accounts", { ...body, commandId }),
        bankAccountAddedSchema,
        {
          refused: "The bank account wasn’t added.",
          unknown: `We couldn’t tell whether the bank account was added. ${RETRY}`,
        },
      );

      return { kind, bankAccountId };
    }

    case "confirm": {
      const { outcome } = await writeRoute(
        () => post("confirmations", { ...body, commandId }),
        bankEvidenceChangedSchema,
        {
          refused: "Your confirmation wasn’t saved.",
          unknown: `We couldn’t tell whether your confirmation was saved. ${RETRY}`,
        },
      );

      return { kind, savedBefore: outcome === "exact_replay" };
    }

    case "withdraw_confirmation": {
      await writeRoute(
        () => post("confirmations/withdraw", { ...body, commandId }),
        bankEvidenceChangedSchema,
        {
          refused: "The confirmation wasn’t withdrawn.",
          unknown:
            "We couldn’t tell whether the confirmation was withdrawn. You can try again.",
        },
      );

      return { kind };
    }

    case "withdraw_statement": {
      const { withdrawnCount, restoredCount } = await writeRoute(
        () => post("statements/withdraw", { ...body, commandId }),
        bankStatementWithdrawnSchema,
        {
          refused: "The statement wasn’t withdrawn.",
          unknown:
            "We couldn’t tell whether the statement was withdrawn. You can try again.",
        },
      );

      return { kind, withdrawnCount, restoredCount };
    }

    case "import": {
      return await sendImport(body, commandId);
    }

    default: {
      return kind satisfies never;
    }
  }
}

const UPLOAD_FAILED =
  "The file couldn’t be uploaded. Check your connection and try again.";

const FILE_MESSAGES = new Map([
  [
    "too_many_unfinished_uploads",
    "You have 20 uploads that aren’t imported yet. Finish an import that is open in another tab, or try again in three hours.",
  ],
  ["file_not_uploaded", "The file didn’t arrive. Try again."],
  [
    "file_content_differs",
    "This isn’t a plain CSV file. Export the statement as CSV and choose it again.",
  ],
  [
    "file_size_not_allowed",
    "This file is empty or too large. Export a shorter period and import the parts one by one.",
  ],
]);

const coded = z.object({ code: z.string() });

const codeOf = (error: Error) =>
  error instanceof RefusedWriteError
    ? coded.safeParse(error.payload).data?.code
    : undefined;

export const isFileMissing = (error: Error) => codeOf(error) === "file_missing";

async function saidPlainly<Answer>(step: () => Promise<Answer>) {
  try {
    return await step();
  } catch (error) {
    const code = error instanceof Error ? codeOf(error) : undefined;
    const said = FILE_MESSAGES.get(code ?? "");

    throw said === undefined ? error : new Error(said, { cause: error });
  }
}

export async function uploadStatement(file: File) {
  const words = { refused: UPLOAD_FAILED, unknown: UPLOAD_FAILED };

  const { fileId, uploadUrl } = await saidPlainly(() =>
    writeRoute(
      () => post("files", { byteSize: file.size }),
      bankFileStartedSchema,
      words,
    ),
  );

  const stored = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": "text/csv" },
    body: file,
  }).catch(() => null);

  if (!stored?.ok) {
    throw new Error(UPLOAD_FAILED);
  }

  await saidPlainly(() =>
    writeRoute(
      () => post("files/check", { fileId }),
      bankFileCheckedSchema,
      words,
    ),
  );

  return fileId;
}

const NOT_READ = {
  refused: "The file couldn’t be read. Try again.",
  unknown: "The file couldn’t be read. Try again.",
};

export const readStatementColumns = (body: {
  legalEntityId: string;
  fileId: string;
  layout: Partial<BankFileLayout>;
}) =>
  writeRoute(
    () => post("statements/columns", body),
    bankColumnsAnswerSchema,
    NOT_READ,
  );

export const checkStatement = (body: StatementAsked) =>
  writeRoute(
    () => post("statements/check", { ...body }),
    bankCheckAnswerSchema,
    NOT_READ,
  );
