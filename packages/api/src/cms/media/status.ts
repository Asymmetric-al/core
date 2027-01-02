import { budgetLimit } from "@asym/lib/cms/capacity-profile";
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

type Receipt = z.infer<typeof uploadReceipt>;

const PROBES_AT_ONCE = budgetLimit("picture.parallelProbes");
const PROBE_BUDGET_MS = budgetLimit("picture.probeTime");

const probeActions = {
  waiting: "send",
  uploaded: "finish",
  unknown: "check",
} as const;

export async function uploadStatuses(
  auth: AuthenticatedContext,
  entries: readonly Receipt[],
  limit = AbortSignal.timeout(PROBE_BUDGET_MS),
  probe = probeCmsUpload,
): Promise<UploadStatus[]> {
  if (!Number.isSafeInteger(PROBES_AT_ONCE) || PROBES_AT_ONCE < 1) {
    throw new ApiHttpError(503, "We couldn’t check your uploads. Try again.");
  }

  const overdue = new Promise<"unknown">((resolve) => {
    limit.addEventListener("abort", () => resolve("unknown"), { once: true });
  });

  const currentStatus = async (entry: Receipt): Promise<UploadStatus> => {
    if (entry.status !== "uploading") {
      return {
        ...entry,
        status: entry.status,
        next: preparationAction(entry.status),
      };
    }

    const status = limit.aborted
      ? "unknown"
      : await Promise.race([probe(auth, entry.assetId, limit), overdue]);

    return { ...entry, status, next: probeActions[status] };
  };

  const uploads: UploadStatus[] = [];

  for (let index = 0; index < entries.length; index += PROBES_AT_ONCE) {
    const batch = entries.slice(index, index + PROBES_AT_ONCE);

    uploads.push(
      ...(await Promise.all(batch.map((entry) => currentStatus(entry)))),
    );
  }

  return uploads;
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const operationId = operation
      .nullable()
      .parse(request.nextUrl.searchParams.get("operationId"));

    const entries = await readCmsUploads(sessionClient, auth.tenantId, {
      operationId,
    });

    return NextResponse.json(
      { uploads: await uploadStatuses(auth, entries) },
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
