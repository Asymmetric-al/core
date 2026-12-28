import { NextResponse } from "next/server";
import { z } from "zod";

import { ApiHttpError, ensureJsonBody } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { probeCmsUpload } from "../../storage/media-store";
import { preparationAction } from "./receipt";
import { readCmsUploads } from "./reads";

import type { uploadReceipt, UploadStatus } from "./receipt";

import type { AuthenticatedContext } from "@asym/auth/context";

const operation = z.guid().transform((value) => value.toLowerCase());

async function currentStatus(
  auth: AuthenticatedContext,
  entry: z.infer<typeof uploadReceipt>,
): Promise<UploadStatus> {
  if (entry.status !== "uploading") {
    return {
      ...entry,
      status: entry.status,
      next: preparationAction(entry.status),
    };
  }

  const status = await probeCmsUpload(auth, entry.assetId);

  const actions = {
    waiting: "send",
    uploaded: "finish",
    unknown: "check",
  } as const;

  return { ...entry, status, next: actions[status] };
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const operationId = operation
      .nullable()
      .parse(request.nextUrl.searchParams.get("operationId"));

    const entries = await readCmsUploads(sessionClient, auth.tenantId, {
      operationId,
    });

    const uploads: UploadStatus[] = [];

    for (let index = 0; index < entries.length; index += 4) {
      const batch = entries.slice(index, index + 4);

      uploads.push(
        ...(await Promise.all(
          batch.map((entry) => currentStatus(auth, entry)),
        )),
      );
    }

    return NextResponse.json(
      { uploads },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  },
  { capability: "web_studio.edit", roleClasses: ["staff"] },
);

export const POST = withOperation(
  async ({ auth, request, sessionClient }) => {
    const { operationId } = z
      .object({ operationId: operation })
      .strict()
      .parse(await ensureJsonBody(request));

    const { data, error } = await sessionClient.rpc(
      "abandon_cms_media_upload",
      {
        p_tenant_id: auth.tenantId,
        p_operation_id: operationId,
      },
    );

    if (error) {
      throw new ApiHttpError(
        error.code === "P0002" || error.code === "42501" ? 404 : 503,
        "We couldn’t check whether the upload stopped.",
      );
    }

    return NextResponse.json({ status: data });
  },
  { capability: "web_studio.edit", roleClasses: ["staff"] },
);
