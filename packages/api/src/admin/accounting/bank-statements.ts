import { NextResponse } from "next/server";
import { z } from "zod";

import { FILE_KINDS } from "../../files/kinds";
import { fileDownloadResponse } from "../../files/download";
import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  checkPrivateFile,
  openPrivateFile,
  readUploadedPrivateFile,
  startPrivateFile,
} from "../../storage/media-store";
import { BANK_REFUSED, bankFileCheckedSchema } from "./bank-answer";
import { createBankStatementService } from "./bank-statement-service";
import { BANK_ANSWERS } from "./bank-words";
import { NO_STORE, answerChange, failed, notFound, refuse } from "./responses";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type {
  BankCheckAnswer,
  BankColumnsAnswer,
  BankImportAnswer,
} from "./bank-answer";
import type { BankFiles } from "./bank-statement-service";

const KIND = "bank_statement";

const [CONTENT_TYPE] = FILE_KINDS[KIND].contentTypes;

const FILE_NAME = "bank-statement.csv";

const RIGHTS = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const startSchema = z.strictObject({
  byteSize: z.number().int().nonnegative(),
});

const fileIdSchema = z.guid();

const invalid = () =>
  refuse(400, "invalid", "Check the request and try again.");

const answer = (body: BankColumnsAnswer | BankCheckAnswer | BankImportAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

const uploadsOf = (session: RequestSessionClient): BankFiles => ({
  async open(fileId) {
    try {
      return {
        outcome: "opened",
        file: await readUploadedPrivateFile(session, KIND, fileId),
      };
    } catch (error) {
      if (error instanceof ApiHttpError && error.code === "file_already_kept") {
        return { outcome: "kept" };
      }

      return error instanceof ApiHttpError && [404, 409].includes(error.status)
        ? { outcome: "missing" }
        : { outcome: "unavailable", cause: error };
    }
  },
});

export const FILE = withOperation(async ({ request, sessionClient }) => {
  const asked = startSchema.safeParse(await ensureJsonBody(request));

  return asked.success
    ? NextResponse.json(
        await startPrivateFile(sessionClient, KIND, {
          ...asked.data,
          fileName: FILE_NAME,
          contentType: CONTENT_TYPE,
        }),
        { headers: NO_STORE },
      )
    : invalid();
}, RIGHTS);

export const FILE_CHECK = withOperation(async ({ request, sessionClient }) => {
  const asked = z
    .strictObject({ fileId: fileIdSchema })
    .safeParse(await ensureJsonBody(request));

  if (!asked.success) {
    return invalid();
  }

  await checkPrivateFile(sessionClient, KIND, asked.data.fileId);

  return NextResponse.json(bankFileCheckedSchema.parse(asked.data), {
    headers: NO_STORE,
  });
}, RIGHTS);

export const FILE_DOWNLOAD = withOperation(
  async ({ routeContext, sessionClient }) => {
    const params = await routeContext?.params;
    const fileId = fileIdSchema.safeParse(params?.fileId);

    return fileId.success
      ? fileDownloadResponse(
          await openPrivateFile(sessionClient, KIND, fileId.data),
        )
      : notFound();
  },
  { capability: "admin.dashboard.access", roleClasses: ["staff"] },
);

export const COLUMNS = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankStatementService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
      uploadsOf(sessionClient),
    );

    const result = await service.readColumns(await ensureJsonBody(request));

    switch (result.outcome) {
      case "answered": {
        return answer(result.answer);
      }

      case "invalid": {
        return "reason" in result
          ? refuse(422, result.reason, BANK_REFUSED[result.reason])
          : invalid();
      }

      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_statement_columns",
          result.cause,
          "The file couldn’t be read. Try again.",
        );
      }

      default: {
        return result satisfies never;
      }
    }
  },
  RIGHTS,
);

export const CHECK = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankStatementService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
      uploadsOf(sessionClient),
    );

    const result = await service.checkStatement(await ensureJsonBody(request));

    switch (result.outcome) {
      case "ready": {
        return answer({
          state: "ready",
          readBack: result.readBack,
          comparison: result.comparison,
        });
      }

      case "unreadable": {
        return answer({ state: "unreadable", problem: result.problem });
      }

      case "problems": {
        return answer({ state: "problems", problems: result.problems });
      }

      case "already_imported": {
        return answer({
          state: "already_imported",
          statementId: result.statementId,
        });
      }

      case "row_here_twice": {
        const { outcome: state, ...held } = result;

        return answer({ state, ...held });
      }

      case "unavailable": {
        return failed(
          "admin.accounting.check_statement",
          result.cause,
          "The file couldn’t be compared with what is here. Try again.",
        );
      }

      case "blocked":
      case "invalid":
      case "not_permitted_or_not_found":
      case "semantic_conflict":
      case "stale":
      case "unconfirmed": {
        return answerChange(
          "admin.accounting.check_statement",
          result,
          BANK_ANSWERS,
        );
      }

      default: {
        return result satisfies never;
      }
    }
  },
  RIGHTS,
);

export const STATEMENT = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createBankStatementService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
      uploadsOf(sessionClient),
    );

    const result = await service.importStatement(await ensureJsonBody(request));

    switch (result.outcome) {
      case "applied":
      case "exact_replay": {
        const { outcome: _outcome, ...imported } = result;

        return answer({ state: "imported", ...imported });
      }

      case "unreadable": {
        return answer({ state: "unreadable", problem: result.problem });
      }

      case "problems": {
        return answer({ state: "problems", problems: result.problems });
      }

      case "already_imported": {
        return answer({
          state: "already_imported",
          statementId: result.statementId,
        });
      }

      case "row_here_twice": {
        const { outcome: state, ...held } = result;

        return answer({ state, ...held });
      }

      case "blocked":
      case "invalid":
      case "not_permitted_or_not_found":
      case "semantic_conflict":
      case "stale":
      case "unavailable":
      case "unconfirmed": {
        return answerChange(
          "admin.accounting.import_statement",
          result,
          BANK_ANSWERS,
        );
      }

      default: {
        return result satisfies never;
      }
    }
  },
  RIGHTS,
);
