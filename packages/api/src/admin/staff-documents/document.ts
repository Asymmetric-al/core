import { NextResponse } from "next/server";
import { z } from "zod";

import { finishStaffDocumentSchema } from "./contract";
import { fileAnswer } from "../../files/commands";
import { fileDownloadResponse } from "../../files/download";
import { ensureJsonBody } from "../../shared/http-errors";
import { requireRouteUuid } from "../../shared/route-uuid";
import { withOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";
import { checkPrivateFile, openPrivateFile } from "../../storage/media-store";

const namedFileSchema = z.object({ file_id: z.string() });

async function fileIdOf(context: OperationRouteContext | undefined) {
  const params = await context?.params;

  return requireRouteUuid(String(params?.fileId));
}

export const GET = withOperation(
  async ({ sessionClient }, context) =>
    fileDownloadResponse(
      await openPrivateFile(
        sessionClient,
        "staff_document",
        await fileIdOf(context),
      ),
    ),
  { capability: "admin.dashboard.access" },
);

export const POST = withOperation(
  async ({ request, sessionClient }, context) => {
    const fileId = await fileIdOf(context);

    const { title } = finishStaffDocumentSchema.parse(
      await ensureJsonBody(request),
    );

    await checkPrivateFile(sessionClient, "staff_document", fileId);

    fileAnswer(
      await sessionClient.rpc("add_staff_document", {
        p_file_id: fileId,
        p_title: title,
      }),
      namedFileSchema,
    );

    return NextResponse.json({ fileId }, { status: 201 });
  },
  { capability: "people.manage_members" },
);

export const DELETE = withOperation(
  async ({ sessionClient }, context) => {
    fileAnswer(
      await sessionClient.rpc("remove_staff_document", {
        p_file_id: await fileIdOf(context),
      }),
      namedFileSchema,
    );

    return new NextResponse(null, { status: 204 });
  },
  { capability: "people.manage_members" },
);
