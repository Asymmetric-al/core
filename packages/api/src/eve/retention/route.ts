import { requestScopeOf, type AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";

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
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
  type RequestSessionClient,
} from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";

const RUN_INCOMPLETE = {
  artifacts: "replay artifacts",
  records: "audit events and run summaries",
  unowned_records: "records of no organization",
  notification_records: "notification records",
  launch_manifests: "launch manifests",
} as const;

function incompleteRunMessage(
  steps: ReadonlyArray<keyof typeof RUN_INCOMPLETE>,
) {
  return `The retention run did not finish every step: ${steps
    .map((step) => RUN_INCOMPLETE[step])
    .join(", ")}.`;
}

async function callerSession(
  auth: AuthenticatedContext,
  request: Request,
): Promise<
  | { ok: true; sessionClient: RequestSessionClient }
  | { ok: false; response: NextResponse }
> {
  const scope = requestScopeOf(auth);
  if (!scope)
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Active assignment required" },
        { status: 403 },
      ),
    };
  if (!requestCarriesSupabaseSession(request))
    return {
      ok: false,
      response: NextResponse.json(
        { error: "A Supabase session is required.", code: "SESSION_REQUIRED" },
        { status: 401 },
      ),
    };
  return {
    ok: true,
    sessionClient: await createRequestSessionClient(request, scope),
  };
}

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
      });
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
        case "store_artifact": {
          const caller = await callerSession(auth, request);
          if (!caller.ok) return caller.response;
          result = await storeEveReplayArtifact({
            artifactKind: mutation.artifactKind,
            content: mutation.content,
            redactedSummary: mutation.redactedSummary,
            runId: mutation.runId,
            sessionClient: caller.sessionClient,
            supabaseAdmin,
          });
          break;
        }
        case "download_artifact":
          result = await createEveReplayDownload({
            auth,
            supabaseAdmin,
            ...mutation,
          });
          break;
        case "set_hold": {
          const caller = await callerSession(auth, request);
          if (!caller.ok) return caller.response;
          result = {
            holdId: await setEveRetentionHold({
              holdType: mutation.holdType,
              reason: mutation.reason,
              scopeType: mutation.scopeType,
              sessionClient: caller.sessionClient,
              targetId: mutation.targetId,
            }),
          };
          break;
        }
        case "clear_hold": {
          const caller = await callerSession(auth, request);
          if (!caller.ok) return caller.response;
          await clearEveRetentionHold({
            holdId: mutation.holdId,
            reason: mutation.reason,
            sessionClient: caller.sessionClient,
          });
          result = { cleared: true };
          break;
        }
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
              },
              { status: 500 },
            );
          result = run;
          break;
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
