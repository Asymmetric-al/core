import type { RpcArgs } from "@asym/database/types";
import { NextResponse } from "next/server";

import { normalizeDomainHost } from "./host-validator";
import { verifyAndRecordLiveProofs } from "./onboarding-service";
import type { DomainWorkerRpcClient } from "../identity/domains";
import type { DomainOnboardingPorts } from "./ports";
import type { DomainRecord } from "./records";

interface LiveProofFailureBody {
  error: string;
  code: string;
  missingProof: string;
  requestId: string;
  hostingProviderVerification?: {
    label: "Verify with the hosting provider";
    recordName: string;
    recordValue: string;
  };
}

interface ActivationProofInput {
  tenantId: string;
  domain: DomainRecord;
  actor: Parameters<typeof verifyAndRecordLiveProofs>[0]["actor"];
  ports: DomainOnboardingPorts;
  env: Record<string, string | undefined>;
  requestId: string;
  workerClient?: DomainWorkerRpcClient;
}

function refusal(
  status: number,
  code: string,
  error: string,
  requestId: string,
): NextResponse {
  return NextResponse.json({ error, code, requestId }, { status });
}

export async function refuseUnprovedActivation(
  input: ActivationProofInput,
): Promise<NextResponse | null> {
  const { requestId } = input;

  const mailReady = await input.ports.authMail.isTenantMailReady(
    input.tenantId,
  );

  if (!mailReady) {
    return refusal(
      409,
      "MAIL_SENDER_NOT_READY",
      "Connect and authenticate this organization's own email sender before activating a domain.",
      requestId,
    );
  }

  const liveCheck = await verifyAndRecordLiveProofs({
    domain: input.domain,
    actor: input.actor,
    ports: input.ports,
    recheckControl: true,
    env: input.env,
    workerClient: input.workerClient,
  });

  if (liveCheck.ok) {
    return null;
  }

  const body: LiveProofFailureBody = {
    error: liveCheck.message,
    code: liveCheck.code,
    missingProof: liveCheck.missingProof,
    requestId,
  };

  if (liveCheck.hostingProviderVerification) {
    body.hostingProviderVerification = liveCheck.hostingProviderVerification;
  }

  return NextResponse.json(body, {
    status: liveCheck.status === 503 ? 503 : 409,
  });
}

interface CommandError {
  code?: string;
  message?: string;
}

export async function replaceSitePrimary(
  input: Omit<ActivationProofInput, "domain"> & {
    onboarding: {
      onboarding_enabled: boolean;
      domains: readonly DomainRecord[];
    };
    body: {
      siteId: string;
      host: string;
      generation: number;
      oldHost: string | null;
      fenceOldAs: "replacement" | "loss" | null;
      reason: string | null;
    };
    command: (args: RpcArgs<"replace_site_primary_domain">) => PromiseLike<{
      data: unknown;
      error: CommandError | null;
    }>;
    mapError: (error: CommandError, requestId: string) => NextResponse;
  },
): Promise<NextResponse> {
  const { body, onboarding, command, mapError, ...proofs } = input;
  const { requestId, tenantId } = proofs;

  const host = normalizeDomainHost(body.host);

  if (!host.ok) {
    return refusal(400, host.code, host.message, requestId);
  }

  const oldHost =
    body.oldHost === null ? null : normalizeDomainHost(body.oldHost);

  if (oldHost && !oldHost.ok) {
    return refusal(400, oldHost.code, oldHost.message, requestId);
  }

  const domain = onboarding.domains.find(
    (item) => item.host === host.host && item.generation === body.generation,
  );

  if (!domain) {
    return refusal(404, "NOT_FOUND", "Claimed domain not found.", requestId);
  }

  if (domain.state !== "ready" && domain.state !== "active") {
    return refusal(
      409,
      "CONFLICT",
      "Only a ready or active domain can become the website's primary domain.",
      requestId,
    );
  }

  if (domain.state === "ready") {
    if (!onboarding.onboarding_enabled) {
      return refusal(
        403,
        "ONBOARDING_CLOSED",
        "Domain onboarding is not enabled for this organization yet.",
        requestId,
      );
    }

    const unproved = await refuseUnprovedActivation({ ...proofs, domain });

    if (unproved) {
      return unproved;
    }
  }

  const { data, error } = await command({
    p_tenant_id: tenantId,
    p_site_id: body.siteId,
    p_host: domain.host,
    p_generation: domain.generation,
    p_old_host: oldHost?.host ?? null,
    p_fence_kind: body.fenceOldAs,
    p_reason: body.reason,
  });

  return error
    ? mapError(error, requestId)
    : NextResponse.json(data, { status: 200 });
}
