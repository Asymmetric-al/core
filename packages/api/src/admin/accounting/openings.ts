import { NextResponse } from "next/server";
import { z } from "zod";

import { fileDownloadResponse } from "../../files/download";
import { FILE_KINDS } from "../../files/kinds";
import { fileUploadsOpen } from "../../files/uploads-open";
import { ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  checkPrivateFile,
  openPrivateFile,
  startPrivateFile,
} from "../../storage/media-store";
import { BOOKS_BLOCKED, BOOKS_CHANGED } from "./answer";
import {
  OPENING_FILE_REFUSED,
  openingFileCheckedSchema,
} from "./opening-answer";
import { createOpeningService } from "./opening-service";
import {
  NO_STORE,
  answerChange,
  failed,
  notFound,
  refuse,
  scopeOf,
} from "./responses";

import type { OpeningReviewAnswer } from "./opening-answer";

const KIND = "opening_evidence";

const FILE_NAMES = {
  "application/pdf": "opening-evidence.pdf",
  "image/jpeg": "opening-evidence.jpg",
  "image/png": "opening-evidence.png",
  "text/csv": "opening-evidence.csv",
} as const;

const RIGHTS = {
  capability: "accounting.manage_setup",
  roleClasses: ["staff"],
} as const;

const startSchema = z.strictObject({
  byteSize: z.number().int().nonnegative(),
  contentType: z.enum(FILE_KINDS[KIND].contentTypes),
});

const fileIdSchema = z.guid();

const invalid = () =>
  refuse(400, "invalid", "Check the request and try again.");

const answer = (body: OpeningReviewAnswer) =>
  NextResponse.json(body, { headers: NO_STORE });

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createOpeningService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    const result = await service.getReview(
      scopeOf(request.nextUrl.searchParams),
    );

    switch (result.outcome) {
      case "not_permitted_or_not_found": {
        return notFound();
      }

      case "unavailable": {
        return failed(
          "admin.accounting.read_opening",
          result.cause,
          "The opening balances couldn’t be read. Try again.",
        );
      }

      case "found": {
        return answer({
          state: "found",
          review: { ...result.review, filesCanBeAdded: fileUploadsOpen() },
        });
      }

      case "blocked": {
        return answer({ state: "blocked", reason: result.reason });
      }

      default: {
        return result satisfies never;
      }
    }
  },
  { capability: "accounting.view", roleClasses: ["staff"] },
);

export const FILE = withOperation(async ({ request, sessionClient }) => {
  const asked = startSchema.safeParse(await ensureJsonBody(request));

  return asked.success
    ? NextResponse.json(
        await startPrivateFile(sessionClient, KIND, {
          ...asked.data,
          fileName: FILE_NAMES[asked.data.contentType],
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

  return NextResponse.json(openingFileCheckedSchema.parse(asked.data), {
    headers: NO_STORE,
  });
}, RIGHTS);

export const FILE_KEEP = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const service = createOpeningService(
      { tenantId: auth.tenantId, correlationId: requestId },
      sessionClient,
    );

    return answerChange(
      "admin.accounting.keep_opening_evidence",
      await service.keepFile(await ensureJsonBody(request)),
      {
        refused: OPENING_FILE_REFUSED,
        stale: BOOKS_CHANGED,
        blocked: BOOKS_BLOCKED,
      },
    );
  },
  RIGHTS,
);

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
