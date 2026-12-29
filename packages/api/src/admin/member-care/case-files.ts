import {
  addSealedCareFileSchema,
  addedSealedCareFileSchema,
  sealedCareFilesSchema,
  startSealedCareFileSchema,
  startedSealedCareFileSchema,
} from "@asym/database/sealed-care";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  sealedCareAnswer,
  sealedCareBody,
  sealedCareId,
  sealedCareNotFound,
} from "./sealed-care";
import { fileRefusal, isKnownRefusal } from "../../files/commands";
import { fileDownloadResponse } from "../../files/download";
import { fileUploadsOpen } from "../../files/uploads-open";
import { withOperation } from "../../shared/with-operation";
import {
  checkPrivateFile,
  openPrivateFile,
  startPrivateFile,
} from "../../storage/media-store";

type IdRoute = { params: Promise<{ id: string }> };

const KIND = "sealed_care_file";

const STORED_NAME = "case-file";

const CARE_ACCESS = { capability: "care.access" } as const;

const pageSchema = z.union([
  z.object({ before: z.iso.datetime({ offset: true }), id: z.guid() }),
  z.object({
    before: z.undefined().optional(),
    id: z.undefined().optional(),
  }),
]);

async function routeId(context: IdRoute | undefined) {
  return sealedCareId((await context?.params)?.id);
}

export const POST_START = withOperation(async ({ request, sessionClient }) => {
  const input = await sealedCareBody(request, startSealedCareFileSchema);

  return input.ok
    ? NextResponse.json(
        startedSealedCareFileSchema.parse(
          await startPrivateFile(sessionClient, KIND, {
            ...input.body,
            fileName: STORED_NAME,
          }),
        ),
        { status: 201, headers: SESSION_CACHE_HEADERS },
      )
    : input.response;
}, CARE_ACCESS);

export const GET_FILE = withOperation<IdRoute>(
  async ({ sessionClient }, context) => {
    const id = await routeId(context);

    return id === null
      ? sealedCareNotFound()
      : fileDownloadResponse(await openPrivateFile(sessionClient, KIND, id));
  },
  CARE_ACCESS,
);

export const GET_OF_CASE = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await routeId(context);

    const page = pageSchema.safeParse(
      Object.fromEntries(request.nextUrl.searchParams),
    );

    return id === null || !page.success
      ? sealedCareNotFound()
      : await sealedCareAnswer(
          "case-files",
          sessionClient.rpc("sealed_care_case_files", {
            p_case_id: id,
            p_before: page.data.before ?? null,
            p_before_id: page.data.id ?? null,
          }),
          sealedCareFilesSchema.transform((files) => ({
            ...files,
            filesCanBeAdded: fileUploadsOpen(),
          })),
          { failure: "Couldn’t load the files of this case." },
        );
  },
  CARE_ACCESS,
);

export const POST_TO_CASE = withOperation<IdRoute>(
  async ({ request, sessionClient }, context) => {
    const id = await routeId(context);

    if (id === null) {
      return sealedCareNotFound();
    }

    const input = await sealedCareBody(request, addSealedCareFileSchema);

    if (!input.ok) {
      return input.response;
    }

    const canCheck = fileUploadsOpen();

    if (canCheck) {
      await checkPrivateFile(sessionClient, KIND, input.body.fileId);
    }

    const added = await sessionClient.rpc("add_sealed_care_file", {
      p_case_id: id,
      p_file_id: input.body.fileId,
      p_file_name: input.body.fileName,
    });

    if (!canCheck && added.error?.message === "file_not_checked") {
      throw fileRefusal({ code: "55000", message: "file_uploads_closed" });
    }

    if (added.error && isKnownRefusal(added.error.message)) {
      throw fileRefusal(added.error);
    }

    return await sealedCareAnswer(
      "add-case-file",
      Promise.resolve(added),
      addedSealedCareFileSchema,
      { failure: "Couldn’t save the file.", status: 201 },
    );
  },
  CARE_ACCESS,
);
