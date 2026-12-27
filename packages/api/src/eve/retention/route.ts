import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

import { incompleteRunMessage } from "./answer";
import type {
  EveRetentionAnswer,
  EveRetentionClearAnswer,
  EveRetentionDownloadAnswer,
  EveRetentionExpiryAnswer,
  EveRetentionHoldAnswer,
  EveRetentionIncompleteRunAnswer,
} from "./answer";
import {
  clearEveRetentionHold,
  createEveReplayDownload,
  runEveRetentionExpiry,
  setEveRetentionHold,
  storeEveReplayArtifact,
} from "./control";
import { mutateEveRetentionSchema } from "./schema";
import { loadEveRetentionAdminView } from "./store";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import {
  createEveReplayArtifactSignedUrl,
  removeEveReplayArtifactObject,
  removeExpiredEveReplayArtifactObject,
  uploadEveReplayArtifactObject,
} from "../../storage/media-store";
import { assertNever } from "../value-guards";

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      return NextResponse.json({
        ...(await loadEveRetentionAdminView({
          sessionClient,
          tenantId: auth.tenantId,
          ownerProfileId: auth.profileId,
        })),
        requestId,
      } satisfies EveRetentionAnswer);
    } catch (error) {
      return toErrorResponse(error, "Failed to load Eve retention.", requestId);
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export function createEveRetentionPost(readAuth: typeof getAuthContext) {
  return withOperation(
    async ({ auth, request, requestId, sessionClient, isPlatformOperator }) => {
      try {
        const mutation = mutateEveRetentionSchema.parse(
          await ensureJsonBody(request),
        );

        switch (mutation.action) {
          case "store_artifact": {
            const result = await storeEveReplayArtifact({
              artifactKind: mutation.artifactKind,
              content: mutation.content,
              redactedSummary: mutation.redactedSummary,
              runId: mutation.runId,
              sessionClient,
              storage: {
                upload: (uploadInput) =>
                  uploadEveReplayArtifactObject(auth, uploadInput),
                remove: (removeInput) =>
                  removeEveReplayArtifactObject(auth, removeInput),
              },
            });

            return NextResponse.json({ result, requestId });
          }

          case "download_artifact": {
            const result = await createEveReplayDownload({
              auth,
              sessionClient,
              createSignedUrl: (signInput) =>
                createEveReplayArtifactSignedUrl(auth, signInput),
              ...mutation,
            });

            return NextResponse.json({
              result,
              requestId,
            } satisfies EveRetentionDownloadAnswer);
          }

          case "set_hold": {
            const result = {
              holdId: await setEveRetentionHold({
                holdType: mutation.holdType,
                reason: mutation.reason,
                scopeType: mutation.scopeType,
                sessionClient,
                targetId: mutation.targetId,
              }),
            };

            return NextResponse.json({
              result,
              requestId,
            } satisfies EveRetentionHoldAnswer);
          }

          case "clear_hold": {
            await clearEveRetentionHold({
              holdId: mutation.holdId,
              reason: mutation.reason,
              sessionClient,
            });

            return NextResponse.json({
              result: { cleared: true },
              requestId,
            } satisfies EveRetentionClearAnswer);
          }

          case "run_expiry": {
            const run = await runEveRetentionExpiry({
              auth,
              platformOperator: await isPlatformOperator(),
              sessionClient,
              removeStorageObject: (storageBucket, storagePath) =>
                removeExpiredEveReplayArtifactObject({
                  storageBucket,
                  storagePath,
                }),
              ...mutation,
            });

            if (run.failedSteps.length > 0) {
              return NextResponse.json(
                {
                  error: incompleteRunMessage(run.failedSteps),
                  result: run,
                  requestId,
                } satisfies EveRetentionIncompleteRunAnswer,
                { status: 500 },
              );
            }

            return NextResponse.json({
              result: run,
              requestId,
            } satisfies EveRetentionExpiryAnswer);
          }

          default: {
            return assertNever(mutation);
          }
        }
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to apply Eve retention action.",
          requestId,
        );
      }
    },
    { tenantAdministrator: true, platformOperator: true },
    { readAuth },
  );
}

export const POST = createEveRetentionPost(getAuthContext);
