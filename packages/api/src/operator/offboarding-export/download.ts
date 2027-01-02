import { NextResponse } from "next/server";
import { z } from "zod";

import { refuseUnlessCoreName } from "../../auth/core-name-only";
import { isNextPrerenderControlFlowError } from "../../shared/prerender-control-flow";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import { openTenantExportStorage } from "../../storage/media-store";
import { onlyTheRecordedBytes } from "../../storage/private-file-store";
import type { ExportOwner } from "../../storage/tenant-export-key";
import type { TenantExportStorage } from "../../storage/tenant-export-store";

import { downloadAnswerSchema } from "./contract";
import type { ArchivePart } from "./contract";
import { commandAnswer, OffboardingCommandError } from "./run-step";

interface DownloadRouteContext {
  params: Promise<{ exportId: string }>;
}

function refusal(status: number, code: string, error: string): NextResponse {
  return NextResponse.json(
    { error, code },
    { status, headers: { "cache-control": "no-store" } },
  );
}

const signInFirst = () =>
  refusal(401, "UNAUTHENTICATED", "Sign in to download this export.");

const notFound = () => refusal(404, "NOT_FOUND", "Export not found.");

function commandRefusal({ code, hint }: OffboardingCommandError) {
  if (code !== "42501") {
    return null;
  }

  return hint === "FRESH_PROOF_REQUIRED"
    ? refusal(
        403,
        hint,
        "Sign in again with your password, then download the export within ten minutes.",
      )
    : signInFirst();
}

async function openPart(
  storage: TenantExportStorage,
  owner: ExportOwner,
  part: ArchivePart,
) {
  const body = await storage.readArchivePart(part.key, owner);

  if (!body) {
    throw new Error("A part of a finished export's archive is missing.");
  }

  return body.pipeThrough(onlyTheRecordedBytes(part.bytes, part.sha256));
}

async function openArchive(
  storage: TenantExportStorage,
  owner: ExportOwner,
  [first, ...others]: readonly ArchivePart[],
): Promise<ReadableStream<Uint8Array>> {
  if (!first) {
    throw new Error("A finished export has no archive.");
  }

  let active = (await openPart(storage, owner, first)).getReader();
  let cancelled = false;

  return new ReadableStream({
    async pull(controller) {
      let next = await active.read();

      while (next.done) {
        const part = others.shift();

        if (cancelled || !part) {
          break;
        }

        active = (await openPart(storage, owner, part)).getReader();

        if (cancelled) {
          await active.cancel();

          return;
        }

        next = await active.read();
      }

      if (cancelled) {
        return;
      }

      if (next.done) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    async cancel(reason) {
      cancelled = true;
      await active.cancel(reason);
    },
  });
}

async function download(
  request: Request,
  { params }: DownloadRouteContext,
  openStorage: typeof openTenantExportStorage,
): Promise<NextResponse> {
  if (!requestCarriesSupabaseSession(request)) {
    return signInFirst();
  }

  const exportId = z.guid().safeParse((await params).exportId);

  if (!exportId.success) {
    return notFound();
  }

  const session = await createRequestSessionClient(request, null);
  const { error: loginError } = await session.auth.getUser();

  if (loginError) {
    return signInFirst();
  }

  const file = commandAnswer(
    await session.rpc("read_offboarding_export_for_download", {
      p_export_id: exportId.data,
    }),
    downloadAnswerSchema,
  );

  if (!file) {
    return notFound();
  }

  const storage = await openStorage(session);

  const body = await openArchive(
    storage,
    { tenantId: file.tenant_id, exportId: file.export_id },
    file.archive_parts,
  );

  return new NextResponse(
    body.pipeThrough(
      onlyTheRecordedBytes(file.archive_size_bytes, file.archive_sha256),
    ),
    {
      headers: {
        "cache-control": "no-store",
        "content-disposition": `attachment; filename="organization-export-${file.export_id}.tar"`,
        "content-length": String(file.archive_size_bytes),
        "content-security-policy": "default-src 'none'; sandbox",
        "content-type": "application/x-tar",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      },
    },
  );
}

export function createOffboardingDownloadRoute(
  openStorage: typeof openTenantExportStorage,
) {
  return async (
    request: Request,
    context: DownloadRouteContext,
  ): Promise<NextResponse> => {
    try {
      return (
        refuseUnlessCoreName(request) ??
        (await download(request, context, openStorage))
      );
    } catch (error) {
      if (isNextPrerenderControlFlowError(error)) {
        throw error;
      }

      const refused =
        error instanceof OffboardingCommandError ? commandRefusal(error) : null;

      if (refused) {
        return refused;
      }

      console.error("An organization export could not be sent.", error);

      return refusal(
        503,
        "UNAVAILABLE",
        "The export cannot be downloaded right now. Try again.",
      );
    }
  };
}

export const GET = createOffboardingDownloadRoute(openTenantExportStorage);
