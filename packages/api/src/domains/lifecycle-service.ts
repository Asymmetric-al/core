import type { Json, RpcArgs } from "@asym/database/types";

import { checkReleaseDns } from "./release-dns-check";

import type { DomainOnboardingPorts } from "./ports";
import type { DomainRecord } from "./records";

export type ReleaseRefusalCode =
  | "NOT_FENCED"
  | "DNS_STILL_POINTING"
  | "DNS_CHAIN_UNRESOLVED"
  | "DNS_LOOKUP_FAILED"
  | "STILL_ATTACHED"
  | "HOSTING_CHECK_UNAVAILABLE"
  | "HOSTING_REMOVAL_UNCONFIRMED";

interface ReleaseRefusal {
  ok: false;
  status: 409 | 503;
  code: ReleaseRefusalCode;
  message: string;
}

const REFUSALS = {
  NOT_FENCED: {
    status: 409,
    message: "Only a fenced domain can be released. Fence it first.",
  },
  DNS_STILL_POINTING: {
    status: 409,
    message:
      "DNS for this domain still points to Core's hosting. Remove the records, then try again. The domain stays fenced.",
  },
  DNS_CHAIN_UNRESOLVED: {
    status: 409,
    message:
      "The CNAME records for this domain loop or run past ten names, so nothing proves where it points. Correct the records, then try again. The domain stays fenced.",
  },
  DNS_LOOKUP_FAILED: {
    status: 503,
    message:
      "DNS could not be read, so nothing proves that this domain points elsewhere. The domain stays fenced. Please try again.",
  },
  STILL_ATTACHED: {
    status: 409,
    message:
      "The hosting provider still has this domain attached. Remove it there, then try again. The domain stays fenced.",
  },
  HOSTING_CHECK_UNAVAILABLE: {
    status: 503,
    message:
      "The hosting provider did not answer, so nothing proves that this domain was removed. The domain stays fenced. Please try again.",
  },
  HOSTING_REMOVAL_UNCONFIRMED: {
    status: 409,
    message:
      "Core cannot read this domain's state at the hosting provider, and an operator's own record is not proof of removal. The domain stays fenced.",
  },
} as const satisfies Record<
  ReleaseRefusalCode,
  Omit<ReleaseRefusal, "ok" | "code">
>;

function refuse(code: ReleaseRefusalCode): ReleaseRefusal {
  return { ok: false, code, ...REFUSALS[code] };
}

export type ReleasableDomain = Pick<
  DomainRecord,
  "host" | "generation" | "expected_project" | "state"
>;

interface ReleaseRpcClient {
  rpc: (
    fn: "release_fenced_site_domain",
    args: RpcArgs<"release_fenced_site_domain">,
  ) => PromiseLike<{
    data: Json | null;
    error: { code?: string; message?: string } | null;
  }>;
}

export type ReleaseOutcome =
  | { ok: true; released: Json | null }
  | ReleaseRefusal
  | { ok: false; commandError: { code?: string; message?: string } };

export async function releaseFencedDomain(input: {
  client: ReleaseRpcClient;
  tenantId: string;
  domain: ReleasableDomain;
  reason: string;
  ports: {
    dns: Pick<DomainOnboardingPorts["dns"], "resolveAddress">;
    projectReadback: DomainOnboardingPorts["projectReadback"];
  };
  env?: Record<string, string | undefined>;
}): Promise<ReleaseOutcome> {
  const { client, tenantId, domain, reason, ports, env = process.env } = input;

  if (domain.state !== "fenced") {
    return refuse("NOT_FENCED");
  }

  const observedAt = new Date().toISOString();
  const dns = await checkReleaseDns(domain.host, ports.dns, env);

  if (dns.kind === "lookup_failed") {
    return refuse("DNS_LOOKUP_FAILED");
  }

  if (dns.kind === "unresolved_chain") {
    return refuse("DNS_CHAIN_UNRESOLVED");
  }

  if (dns.kind === "pointing") {
    return refuse("DNS_STILL_POINTING");
  }

  const attachment = await ports.projectReadback
    .readAttachment(domain.host, domain.expected_project)
    .catch(() => ({ kind: "unavailable" as const }));

  if (attachment.kind === "attached") {
    return refuse("STILL_ATTACHED");
  }

  if (attachment.kind === "unavailable") {
    return refuse("HOSTING_CHECK_UNAVAILABLE");
  }

  if (attachment.kind === "manual_operator_record") {
    return refuse("HOSTING_REMOVAL_UNCONFIRMED");
  }

  const { data, error } = await client.rpc("release_fenced_site_domain", {
    p_tenant_id: tenantId,
    p_host: domain.host,
    p_generation: domain.generation,
    p_reason: reason,
    p_observed_at: observedAt,
    p_evidence: {
      dns: {
        result: dns.kind,
        ...dns.found,
      },
      hosting: {
        kind: attachment.kind,
        expected_project: domain.expected_project,
      },
    },
  });

  return error
    ? { ok: false, commandError: error }
    : { ok: true, released: data };
}
