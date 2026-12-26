import { NextResponse } from "next/server";
import { z } from "zod";

import type {
  EveModelPolicyAnswer,
  EveModelPolicyVersionsAnswer,
} from "./answer";
import {
  activateEveModelPolicy,
  createEveModelBudgetOverride,
  createEveModelPolicyDraft,
  evaluateEveModelPolicyDraft,
  rollbackEveModelPolicy,
} from "./control";
import { canManageEveModelPolicy } from "./permissions";
import {
  createEveModelPolicyDraftSchema,
  mutateEveModelPolicySchema,
} from "./schema";
import { loadEveModelPolicyCatalog, loadEveModelPolicyVersions } from "./store";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { AuthenticatedContext } from "@asym/auth/context";

const olderVersionsCursorSchema = z
  .string()
  .regex(/^[1-9]\d{0,8}$/, "beforeVersion must be a positive version.")
  .transform(Number);

const modelPolicyOperations = {
  canManageEveModelPolicy,
  createEveModelPolicyDraft,
  evaluateEveModelPolicyDraft,
  activateEveModelPolicy,
  rollbackEveModelPolicy,
  createEveModelBudgetOverride,
};

export function createEveModelPolicyRoutes(
  operations: typeof modelPolicyOperations,
) {
  async function loadAdminView(input: {
    auth: AuthenticatedContext;
    platformOperator: boolean;
    sessionClient: RequestSessionClient;
  }) {
    const [canManage, catalog] = await Promise.all([
      operations.canManageEveModelPolicy(input),
      loadEveModelPolicyCatalog({
        sessionClient: input.sessionClient,
        tenantId: input.auth.tenantId,
      }),
    ]);

    return {
      canManage,
      policies: catalog.policies,
      nextBeforeVersion: catalog.nextBeforeVersion,
      budgetOverrides: catalog.budgetOverrides,
      activePolicy: catalog.activePolicy ?? undefined,
    };
  }

  const GET = withOperation(
    async ({ auth, request, sessionClient, requestId, isPlatformOperator }) => {
      try {
        const platformOperator = await isPlatformOperator();
        const beforeVersion = request.nextUrl.searchParams.get("beforeVersion");

        if (beforeVersion !== null) {
          return NextResponse.json({
            ...(await loadEveModelPolicyVersions({
              sessionClient,
              tenantId: auth.tenantId,
              beforeVersion: olderVersionsCursorSchema.parse(beforeVersion),
            })),
            requestId,
          } satisfies EveModelPolicyVersionsAnswer);
        }

        return NextResponse.json({
          ...(await loadAdminView({ auth, sessionClient, platformOperator })),
          requestId,
        } satisfies EveModelPolicyAnswer);
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to load Eve model policy.",
          requestId,
        );
      }
    },
    { tenantAdministrator: true, platformOperator: true },
  );

  const POST = withOperation(
    async ({ auth, request, sessionClient, requestId, isPlatformOperator }) => {
      try {
        const parsed = createEveModelPolicyDraftSchema.parse(
          await ensureJsonBody(request),
        );

        // A platform operator manages model policy too (AL-2675 WP2c: the
        // shared operator check, not the super_admin role name).
        const platformOperator = await isPlatformOperator();

        const policyId = await operations.createEveModelPolicyDraft({
          auth,
          platformOperator,
          sessionClient,
          policy: parsed.policy,
        });

        return NextResponse.json(
          {
            ...(await loadAdminView({ auth, sessionClient, platformOperator })),
            mutation: { action: "draft", policyId },
            requestId,
          } satisfies EveModelPolicyAnswer,
          { status: 201 },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to draft Eve model policy.",
          requestId,
        );
      }
    },
    { tenantAdministrator: true, platformOperator: true },
  );

  const PATCH = withOperation(
    async ({ auth, request, sessionClient, requestId, isPlatformOperator }) => {
      try {
        const mutation = mutateEveModelPolicySchema.parse(
          await ensureJsonBody(request),
        );

        const platformOperator = await isPlatformOperator();
        let overrideId: string | undefined;

        if (mutation.action === "evaluate") {
          await operations.evaluateEveModelPolicyDraft({
            auth,
            platformOperator,
            sessionClient,
            policyId: mutation.policyId,
          });
        } else if (mutation.action === "activate") {
          await operations.activateEveModelPolicy({
            auth,
            platformOperator,
            sessionClient,
            ...mutation,
          });
        } else if (mutation.action === "rollback") {
          await operations.rollbackEveModelPolicy({
            auth,
            platformOperator,
            sessionClient,
            ...mutation,
          });
        } else {
          overrideId = await operations.createEveModelBudgetOverride({
            auth,
            platformOperator,
            sessionClient,
            ...mutation,
          });
        }

        return NextResponse.json({
          ...(await loadAdminView({ auth, sessionClient, platformOperator })),
          mutation: { action: mutation.action, overrideId },
          requestId,
        } satisfies EveModelPolicyAnswer);
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to update Eve model policy.",
          requestId,
        );
      }
    },
    { tenantAdministrator: true, platformOperator: true },
  );

  return { GET, POST, PATCH };
}

export const { GET, POST, PATCH } = createEveModelPolicyRoutes(
  modelPolicyOperations,
);
