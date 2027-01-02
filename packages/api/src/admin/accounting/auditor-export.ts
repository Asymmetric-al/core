import { isSameOriginDownload } from "@asym/auth/request-headers";
import { NextResponse } from "next/server";

import { logApiError } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  AUDITOR_EXPORT_BLOCKED,
  AUDITOR_EXPORT_DIGEST_HEADER,
  AUDITOR_EXPORT_NOT_MADE,
  AUDITOR_EXPORT_REFUSED,
  auditorExportFaultWords,
  missingMonthWords,
} from "./auditor-export-answer";
import { createAuditorExportService } from "./auditor-export-service";
import { NO_STORE, failed, notFound, refuse, scopeOf } from "./responses";

import type { MadeExport } from "./auditor-export-service";

const OPERATION = "admin.accounting.auditor_export";

function streamOf(made: MadeExport) {
  const chunks = made.bytes();

  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await chunks.next();

          if (done === true) {
            controller.close();
          } else {
            controller.enqueue(value);
          }
        } catch (error) {
          logApiError(OPERATION, error);
          controller.error(error);
        }
      },
      async cancel() {
        await chunks.return();
      },
    },
    { highWaterMark: 0 },
  );
}

export const GET = withOperation(
  async ({ audit, auth, request, requestId, sessionClient }) => {
    if (!isSameOriginDownload(request)) {
      return refuse(
        403,
        "same_origin_required",
        "Open “For your auditor” in Reports and download the file there.",
      );
    }

    const result = await createAuditorExportService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    ).makeExport(scopeOf(request.nextUrl.searchParams));

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "blocked": {
        return refuse(
          409,
          result.reason,
          AUDITOR_EXPORT_BLOCKED[result.reason],
        );
      }

      case "refused": {
        return refuse(
          409,
          result.reason,
          [
            AUDITOR_EXPORT_REFUSED[result.reason],
            ...missingMonthWords(result.months),
          ].join(" "),
        );
      }

      case "unproven": {
        return refuse(
          422,
          "books_unproven",
          auditorExportFaultWords(result.faults),
        );
      }

      case "unavailable": {
        return failed(OPERATION, result.cause, AUDITOR_EXPORT_NOT_MADE);
      }

      case "made": {
        break;
      }

      default: {
        return result satisfies never;
      }
    }

    try {
      await audit.logExport(
        "accounting_year_exported",
        "accounting_year",
        `${result.legalEntityId}:${result.yearStart}`,
        {
          legal_entity_id: result.legalEntityId,
          starts_on: result.yearStart,
          ends_on: result.yearEnd,
          close: result.closeSequence,
          sha256: result.sha256,
          bytes: result.size,
          file: result.fileName,
        },
      );
    } catch (error) {
      return failed(
        OPERATION,
        error,
        "The download couldn’t be recorded, so nothing was downloaded. Try again.",
      );
    }

    return new NextResponse(streamOf(result), {
      headers: {
        ...NO_STORE,
        "Content-Disposition": `attachment; filename="${result.fileName}"`,
        "Content-Length": String(result.size),
        "Content-Type":
          result.fileName === "regions.csv"
            ? "text/csv; charset=utf-8"
            : "application/zip",
        "X-Content-Type-Options": "nosniff",
        [AUDITOR_EXPORT_DIGEST_HEADER]: result.sha256,
      },
    });
  },
  { capability: "accounting.view", roleClasses: ["staff"], freshProof: true },
);
