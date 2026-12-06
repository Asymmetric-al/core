import { NextResponse } from "next/server";

import {
  type EveRetentionAnswer,
  type EveRetentionClearAnswer,
  type EveRetentionExpiryAnswer,
  type EveRetentionIncompleteRunAnswer,
  incompleteRunMessage,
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
import { withPlatformOperation } from "../../shared/with-operation";

export const GET = withPlatformOperation(
  async ({ auth, requestId, supabaseAdmin }) => {
    try {
      return NextResponse.json({
        ...(await loadEveRetentionAdminView({
          supabaseAdmin,
          tenantId: auth.tenantId,
          ownerProfileId: auth.profileId,
        })),
        requestId,
      } satisfies EveRetentionAnswer);
    } catch (error) {
      return toErrorResponse(error, "Failed to load Eve retention.", requestId);
    }
  },
  { tenantAdministrator: true },
);

export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin, isPlatformOperator }) => {
    try {
      const mutation = mutateEveRetentionSchema.parse(
        await ensureJsonBody(request),
      );
      let result: unknown;
      switch (mutation.action) {
        case "store_artifact":
          result = await storeEveReplayArtifact({
            auth,
            supabaseAdmin,
            ...mutation,
          });
          break;
        case "download_artifact":
          result = await createEveReplayDownload({
            auth,
            supabaseAdmin,
            ...mutation,
          });
          break;
        case "set_hold":
          result = {
            holdId: await setEveRetentionHold({
              auth,
              supabaseAdmin,
              ...mutation,
            }),
          };
          break;
        case "clear_hold":
          await clearEveRetentionHold({ auth, supabaseAdmin, ...mutation });
          return NextResponse.json({
            result: { cleared: true },
            requestId,
          } satisfies EveRetentionClearAnswer);
        case "run_expiry": {
          const run = await runEveRetentionExpiry({
            auth,
            platformOperator: await isPlatformOperator(),
            supabaseAdmin,
            ...mutation,
          });
          if (run.failedSteps.length > 0)
            return NextResponse.json(
              {
                error: incompleteRunMessage(run.failedSteps),
                result: run,
                requestId,
              } satisfies EveRetentionIncompleteRunAnswer,
              { status: 500 },
            );
          return NextResponse.json({
            result: run,
            requestId,
          } satisfies EveRetentionExpiryAnswer);
        }
      }
      return NextResponse.json({ result, requestId });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to apply Eve retention action.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true },
);
