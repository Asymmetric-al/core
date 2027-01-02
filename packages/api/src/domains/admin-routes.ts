import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { NextResponse } from "next/server";

import {
  adminActivateDomainBodySchema,
  adminAddDomainBodySchema,
  adminCancelAttemptBodySchema,
  adminCheckDomainBodySchema,
  adminFenceBodySchema,
  adminReplacePrimaryBodySchema,
  decorateDomainView,
  findMatchingAttempt,
  homeDesignationClosed,
  isWebsiteName,
  parseJsonBody,
  parseTenantOnboardingEnvelope,
  parseTenantOnboardingPayload,
  tenantOnboardingEnvelopeSchema,
  withDomainNoStore,
} from "./contract";
import type { DomainRpcClient, ParsedTenantOnboarding } from "./contract";
import {
  normalizeDomainHost,
  validateDomainHostForOnboarding,
} from "./host-validator";
import {
  verifyAndClaimAttempt,
  verifyAndRecordLiveProofs,
} from "./onboarding-service";
import { createDefaultDomainOnboardingPorts } from "./ports";
import {
  refuseUnprovedActivation,
  replaceSitePrimary,
} from "./primary-replacement";
import type { DomainOnboardingPorts } from "./ports";
import {
  databaseStaffRefusal,
  isStaffRefusal,
  staffRefusalResponse,
} from "../identity/staff-refusal";
import { withOperation } from "../shared/with-operation";
import type { OperationRouteContext } from "../shared/with-operation";

import type { DomainWorkerRpcClient } from "../identity/domains";
import type { NextRequest } from "next/server";

const SITES_CAPABILITY = "sites.manage" as const;

type RouteHandler = (
  request: NextRequest,
  routeContext?: OperationRouteContext,
) => Promise<NextResponse>;

export interface AdminDomainRouteHandlers {
  listGET: RouteHandler;
  addPOST: RouteHandler;
  checkPOST: RouteHandler;
  cancelPOST: RouteHandler;
  homePOST: RouteHandler;
  activatePOST: RouteHandler;
  fencePOST: RouteHandler;
  replacePOST: RouteHandler;
}

function mapCommandError(
  error: { code?: string; message?: string },
  requestId: string,
): NextResponse {
  const staffRefusal = databaseStaffRefusal(error);

  if (staffRefusal) {
    return staffRefusal;
  }

  if (error.code === "42501") {
    if (error.message?.includes("domain onboarding is not enabled")) {
      return NextResponse.json(
        {
          error: "Domain onboarding is not enabled for this organization yet.",
          code: "ONBOARDING_CLOSED",
          requestId,
        },
        { status: 403 },
      );
    }

    return NextResponse.json(
      {
        error: "You do not have permission for this domain action.",
        code: "FORBIDDEN",
        requestId,
      },
      { status: 403 },
    );
  }

  if (error.code === "P0002") {
    return NextResponse.json(
      {
        error: "Domain or verification attempt not found.",
        code: "NOT_FOUND",
        requestId,
      },
      { status: 404 },
    );
  }

  if (error.code === "22023" || error.code === "22004") {
    return NextResponse.json(
      { error: "Invalid domain settings.", code: "INVALID_INPUT", requestId },
      { status: 400 },
    );
  }

  if (
    error.code === "23505" ||
    error.code === "23514" ||
    error.code === "55000"
  ) {
    return NextResponse.json(
      {
        error: "This domain action cannot be completed in the current state.",
        code: "CONFLICT",
        requestId,
      },
      { status: 409 },
    );
  }

  return NextResponse.json(
    { error: "Domain request failed.", code: "INTERNAL_ERROR", requestId },
    { status: 500 },
  );
}

type TenantOnboardingRead =
  | { ok: true; data: ParsedTenantOnboarding }
  | { ok: false; response: NextResponse };

interface DomainRpcResult {
  data: unknown;
  error: { code?: string; message?: string } | null;
}

interface ActivateDomainOps {
  readOnboarding: (
    tenantId: string,
    requestId: string,
  ) => Promise<TenantOnboardingRead>;
  activate: (tenantId: string, host: string) => Promise<DomainRpcResult>;
}

interface ActivateDomainInputBase {
  auth: {
    tenantId: string;
    userId: string;
    assignmentId: string | null;
  };
  host: string;
  ports: DomainOnboardingPorts;
  env: Record<string, string | undefined>;
  requestId: string;
  workerClient?: DomainWorkerRpcClient;
}

function unreadableOnboardingResponse(requestId: string): NextResponse {
  return NextResponse.json(
    {
      error: "Could not read domain onboarding state.",
      code: "INTERNAL_ERROR",
      requestId,
    },
    { status: 500 },
  );
}

async function readTenantOnboardingFromSession(
  sessionClient: SupabaseClient<Database>,
  tenantId: string,
  requestId: string,
): Promise<TenantOnboardingRead> {
  const { data, error } = await sessionClient.rpc(
    "read_tenant_domain_onboarding",
    {
      p_tenant_id: tenantId,
    },
  );

  if (error) {
    return {
      ok: false,
      response: mapCommandError(error, requestId),
    };
  }

  const parsed = parseTenantOnboardingPayload(data);

  if (!parsed.ok) {
    return {
      ok: false,
      response: unreadableOnboardingResponse(requestId),
    };
  }

  return { ok: true, data: parsed.data };
}

async function runAdminActivateDomain(
  input: ActivateDomainInputBase,
  ops: ActivateDomainOps,
): Promise<NextResponse> {
  const hostCheck = validateDomainHostForOnboarding(input.host, input.env);

  if (!hostCheck.ok) {
    return NextResponse.json(
      {
        error: hostCheck.message,
        code: hostCheck.code,
        requestId: input.requestId,
      },
      { status: 400 },
    );
  }

  const read = await ops.readOnboarding(input.auth.tenantId, input.requestId);

  if (!read.ok) {
    return read.response;
  }

  if (!read.data.onboarding_enabled) {
    return NextResponse.json(
      {
        error: "Domain onboarding is not enabled for this organization yet.",
        code: "ONBOARDING_CLOSED",
        requestId: input.requestId,
      },
      { status: 403 },
    );
  }

  const domain = read.data.domains.find((item) => item.host === hostCheck.host);

  if (!domain) {
    return NextResponse.json(
      {
        error: "Claimed domain not found.",
        code: "NOT_FOUND",
        requestId: input.requestId,
      },
      { status: 404 },
    );
  }

  if (!isWebsiteName(domain)) {
    return NextResponse.json(
      {
        error: "Only a website name can be activated.",
        code: "PROOF_RECORD_FAILED",
        missingProof: "routing",
        requestId: input.requestId,
      },
      { status: 409 },
    );
  }

  const unproved = await refuseUnprovedActivation({
    tenantId: input.auth.tenantId,
    domain,
    actor: {
      kind: "human",
      userId: input.auth.userId,
      assignmentId: input.auth.assignmentId,
    },
    ports: input.ports,
    env: input.env,
    requestId: input.requestId,
    workerClient: input.workerClient,
  });

  if (unproved) {
    return unproved;
  }

  const { data, error } = await ops.activate(
    input.auth.tenantId,
    hostCheck.host,
  );

  if (error) {
    return mapCommandError(error, input.requestId);
  }

  return NextResponse.json(data, { status: 200 });
}

export async function executeAdminActivateDomain(
  input: ActivateDomainInputBase & { client: DomainRpcClient },
): Promise<NextResponse> {
  return await runAdminActivateDomain(input, {
    readOnboarding: async (tenantId, requestId) => {
      const { data, error } = await input.client.rpc(
        "read_tenant_domain_onboarding",
        {
          p_tenant_id: tenantId,
        },
      );

      if (error) {
        return {
          ok: false,
          response: mapCommandError(error, requestId),
        };
      }

      const envelope = tenantOnboardingEnvelopeSchema.safeParse(data);

      if (!envelope.success) {
        return {
          ok: false,
          response: unreadableOnboardingResponse(requestId),
        };
      }

      return {
        ok: true,
        data: parseTenantOnboardingEnvelope(envelope.data),
      };
    },
    activate: async (tenantId, host) =>
      await input.client.rpc("activate_domain", {
        p_tenant_id: tenantId,
        p_host: host,
      }),
  });
}

export function createAdminDomainRouteHandlers(options?: {
  ports?: DomainOnboardingPorts;
  env?: Record<string, string | undefined>;
}): AdminDomainRouteHandlers {
  const ports = options?.ports ?? createDefaultDomainOnboardingPorts();
  const getEnv = () => options?.env ?? process.env;

  const listGET = withDomainNoStore(
    withOperation(
      async ({ auth, sessionClient, requestId }) => {
        const read = await readTenantOnboardingFromSession(
          sessionClient,
          auth.tenantId,
          requestId,
        );

        if (!read.ok) {
          return read.response;
        }

        return NextResponse.json(
          {
            onboarding_enabled: read.data.onboarding_enabled,
            home_primary_domain: read.data.home_primary_domain,
            domains: read.data.domains.map(decorateDomainView),
            attempts: read.data.attempts,
            omitted_rows: read.data.omitted_rows,
          },
          { status: 200 },
        );
      },
      { capability: SITES_CAPABILITY },
    ),
  );

  const addPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminAddDomainBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        const hostCheck = validateDomainHostForOnboarding(
          body.data.host,
          getEnv(),
        );

        if (!hostCheck.ok) {
          return NextResponse.json(
            { error: hostCheck.message, code: hostCheck.code, requestId },
            { status: 400 },
          );
        }

        const { data, error } = await sessionClient.rpc(
          "start_domain_verification",
          rpcArgs("start_domain_verification", {
            p_tenant_id: auth.tenantId,
            p_host: hostCheck.host,
            p_site_id: body.data.siteId ?? null,
            p_surfaces: [...body.data.surfaces],
            p_environment: body.data.environment,
          }),
        );

        if (error) {
          return mapCommandError(error, requestId);
        }

        return NextResponse.json(data, { status: 201 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const checkPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminCheckDomainBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        if (
          !body.data.attemptId &&
          !body.data.host &&
          body.data.generation === undefined
        ) {
          return NextResponse.json(
            {
              error: "Specify a domain or verification attempt to check.",
              code: "INVALID_INPUT",
              requestId,
            },
            { status: 400 },
          );
        }

        const read = await readTenantOnboardingFromSession(
          sessionClient,
          auth.tenantId,
          requestId,
        );

        if (!read.ok) {
          return read.response;
        }

        if (!read.data.onboarding_enabled) {
          return NextResponse.json(
            {
              error:
                "Domain onboarding is not enabled for this organization yet.",
              code: "ONBOARDING_CLOSED",
              requestId,
            },
            { status: 403 },
          );
        }

        const normalizedHost = body.data.host
          ? normalizeDomainHost(body.data.host)
          : null;

        if (normalizedHost && !normalizedHost.ok) {
          return NextResponse.json(
            {
              error: normalizedHost.message,
              code: normalizedHost.code,
              requestId,
            },
            { status: 400 },
          );
        }

        const host = normalizedHost?.ok ? normalizedHost.host : null;

        const attempt = findMatchingAttempt(
          read.data.attempts,
          body.data.attemptId,
          host,
        );

        const domain = read.data.domains.find((item) => {
          if (body.data.attemptId && body.data.generation === undefined) {
            return false;
          }

          if (
            body.data.generation !== undefined &&
            item.generation !== body.data.generation
          ) {
            return false;
          }

          if (host !== null && item.host !== host) {
            return false;
          }

          return host !== null || body.data.generation !== undefined;
        });

        if (!attempt && !domain) {
          return NextResponse.json(
            {
              error: "Domain or verification attempt not found.",
              code: "NOT_FOUND",
              requestId,
            },
            { status: 404 },
          );
        }

        if (attempt && !domain) {
          const attemptHostCheck = validateDomainHostForOnboarding(
            attempt.host,
            getEnv(),
          );

          if (!attemptHostCheck.ok) {
            return NextResponse.json(
              {
                error: attemptHostCheck.message,
                code: attemptHostCheck.code,
                requestId,
              },
              { status: 400 },
            );
          }

          const outcome = await verifyAndClaimAttempt({
            attempt,
            ports,
            touchCheck: async () => {
              const { error } = await sessionClient.rpc(
                "touch_domain_verification_check",
                {
                  p_tenant_id: auth.tenantId,
                  p_attempt_id: attempt.id,
                },
              );

              if (!error) {
                return { ok: true };
              }

              if (error.code === "42501" && isStaffRefusal(error.hint)) {
                return {
                  ok: false,
                  status: error.hint === "SESSION_EXPIRED" ? 401 : 403,
                  code: error.hint,
                  message: "Staff verification required.",
                };
              }

              return {
                ok: false,
                status: error.code === "42501" ? 403 : 409,
                code: error.code === "42501" ? "FORBIDDEN" : "CONFLICT",
                message: "Domain verification authority check failed.",
              };
            },
          });

          if (!outcome.ok && isStaffRefusal(outcome.code)) {
            return staffRefusalResponse(outcome.code);
          }

          return NextResponse.json(outcome, {
            status: outcome.ok ? 200 : outcome.status,
          });
        }

        if (!domain) {
          return NextResponse.json(
            {
              error: "Domain or verification attempt not found.",
              code: "NOT_FOUND",
              requestId,
            },
            { status: 404 },
          );
        }

        const outcome = await verifyAndRecordLiveProofs({
          domain,
          actor: {
            kind: "human",
            userId: auth.userId,
            assignmentId: auth.assignment?.assignmentId ?? null,
          },
          ports,
          env: getEnv(),
        });

        return NextResponse.json(outcome, {
          status: outcome.ok ? 200 : outcome.status,
        });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const cancelPOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminCancelAttemptBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        const { data, error } = await sessionClient.rpc(
          "cancel_domain_verification",
          {
            p_tenant_id: auth.tenantId,
            p_attempt_id: body.data.attemptId,
          },
        );

        if (error) {
          return mapCommandError(error, requestId);
        }

        return NextResponse.json(data, { status: 200 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const homePOST = withDomainNoStore(
    withOperation(async ({ requestId }) => homeDesignationClosed(requestId), {
      freshProof: true,
      capability: SITES_CAPABILITY,
    }),
  );

  const activatePOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminActivateDomainBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        return await runAdminActivateDomain(
          {
            auth: {
              tenantId: auth.tenantId,
              userId: auth.userId,
              assignmentId: auth.assignment?.assignmentId ?? null,
            },
            host: body.data.host,
            ports,
            env: getEnv(),
            requestId,
          },
          {
            readOnboarding: async (tenantId, reqId) =>
              await readTenantOnboardingFromSession(
                sessionClient,
                tenantId,
                reqId,
              ),
            activate: async (tenantId, host) =>
              await sessionClient.rpc("activate_domain", {
                p_tenant_id: tenantId,
                p_host: host,
              }),
          },
        );
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const fencePOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminFenceBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        const host = normalizeDomainHost(body.data.host);

        if (!host.ok) {
          return NextResponse.json(
            { error: host.message, code: host.code, requestId },
            { status: 400 },
          );
        }

        const { data, error } = await sessionClient.rpc("fence_site_domain", {
          p_tenant_id: auth.tenantId,
          p_host: host.host,
          p_generation: body.data.generation,
          p_kind: body.data.kind,
          p_reason: body.data.reason,
        });

        return error
          ? mapCommandError(error, requestId)
          : NextResponse.json(data, { status: 200 });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  const replacePOST = withDomainNoStore(
    withOperation(
      async ({ auth, request, sessionClient, requestId }) => {
        const body = await parseJsonBody(
          request,
          adminReplacePrimaryBodySchema,
          requestId,
        );

        if (!body.ok) {
          return body.response;
        }

        const read = await readTenantOnboardingFromSession(
          sessionClient,
          auth.tenantId,
          requestId,
        );

        if (!read.ok) {
          return read.response;
        }

        return await replaceSitePrimary({
          tenantId: auth.tenantId,
          onboarding: read.data,
          body: body.data,
          actor: {
            kind: "human",
            userId: auth.userId,
            assignmentId: auth.assignment?.assignmentId ?? null,
          },
          ports,
          env: getEnv(),
          requestId,
          command: (args) =>
            sessionClient.rpc("replace_site_primary_domain", args),
          mapError: mapCommandError,
        });
      },
      { freshProof: true, capability: SITES_CAPABILITY },
    ),
  );

  return {
    listGET,
    addPOST,
    checkPOST,
    cancelPOST,
    homePOST,
    activatePOST,
    fencePOST,
    replacePOST,
  };
}

const defaultHandlers = createAdminDomainRouteHandlers();

export const listGET = defaultHandlers.listGET;
export const addPOST = defaultHandlers.addPOST;
export const checkPOST = defaultHandlers.checkPOST;
export const cancelPOST = defaultHandlers.cancelPOST;
export const homePOST = defaultHandlers.homePOST;
export const activatePOST = defaultHandlers.activatePOST;
export const fencePOST = defaultHandlers.fencePOST;
export const replacePOST = defaultHandlers.replacePOST;
