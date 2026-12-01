import { promises as dns } from "node:dns";
import tls from "node:tls";

import {
  DOMAIN_PROBE_DIGEST_HEADER,
  DOMAIN_PROBE_HEADER,
} from "@asym/auth/domain-probe";

import { EXPECTED_PROJECT_IDS, joinDnsTxtChunks } from "./host-validator";
import { readAuthSender } from "../auth/auth-mail";

export interface DnsAddressLookup {
  a: string[];
  aaaa: string[];
  cname: string[];
}

export interface DomainDnsPort {
  resolveTxt(recordName: string): Promise<string[]>;
  resolveAddress(host: string): Promise<DnsAddressLookup>;
}

export type HostingAttachmentReadback =
  | { kind: "not_attached" }
  | { kind: "unavailable"; reason: string }
  | {
      kind: "attached";
      projectId: string;
      verificationTxt: { name: string; value: string } | null;
    };

export interface HostingProjectReadbackPort {
  readAttachment(
    host: string,
    expectedProject: "donor",
  ): Promise<HostingAttachmentReadback>;
}

export type SignedProbeResponse =
  | {
      ok: true;
      status: number;
      digest: string | null;
      tlsValid: boolean;
      tlsHostMatched: boolean;
    }
  | { ok: false; reason: string };

export interface DomainProbeTransportPort {
  fetchSignedProbe(input: {
    url: string;
    host: string;
    probeHeader: string;
  }): Promise<SignedProbeResponse>;
  checkStaffSignInPage(input: {
    url: string;
    host: string;
  }): Promise<{ ok: boolean; status: number }>;
}

export interface DomainAuthMailPort {
  isTenantMailReady(tenantId: string): Promise<boolean>;
}

export interface DomainOnboardingPorts {
  dns: DomainDnsPort;
  projectReadback: HostingProjectReadbackPort;
  probeTransport: DomainProbeTransportPort;
  authMail: DomainAuthMailPort;
}

const PROBE_TIMEOUT_MS = 8_000;

async function safeDnsList<T>(fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await fn();
  } catch {
    return [];
  }
}

export function createNodeDnsPort(): DomainDnsPort {
  return {
    async resolveTxt(recordName: string): Promise<string[]> {
      const records = await safeDnsList(() => dns.resolveTxt(recordName));
      return records.map((chunks) => joinDnsTxtChunks(chunks));
    },
    async resolveAddress(host: string): Promise<DnsAddressLookup> {
      const [a, aaaa, cname] = await Promise.all([
        safeDnsList(() => dns.resolve4(host)),
        safeDnsList(() => dns.resolve6(host)),
        safeDnsList(() => dns.resolveCname(host)),
      ]);
      return { a, aaaa, cname };
    },
  };
}

export function createManualAttachmentReadbackPort(): HostingProjectReadbackPort {
  return {
    async readAttachment(
      _host: string,
      expectedProject: "donor",
    ): Promise<HostingAttachmentReadback> {
      return {
        kind: "attached",
        projectId: EXPECTED_PROJECT_IDS[expectedProject],
        verificationTxt: null,
      };
    },
  };
}

function checkTlsForHost(
  host: string,
): Promise<{ tlsValid: boolean; tlsHostMatched: boolean }> {
  return new Promise((resolve) => {
    const socket = tls.connect(
      {
        host,
        port: 443,
        servername: host,
        rejectUnauthorized: true,
        timeout: PROBE_TIMEOUT_MS,
      },
      () => {
        const authorized = socket.authorized;
        const cert = socket.getPeerCertificate();
        const hostCheck =
          authorized && cert && Object.keys(cert).length > 0
            ? tls.checkServerIdentity(host, cert) === undefined
            : false;
        socket.end();
        resolve({ tlsValid: authorized, tlsHostMatched: hostCheck });
      },
    );
    socket.on("timeout", () => {
      socket.destroy();
      resolve({ tlsValid: false, tlsHostMatched: false });
    });
    socket.on("error", () => {
      socket.destroy();
      resolve({ tlsValid: false, tlsHostMatched: false });
    });
  });
}

export function createDefaultProbeTransportPort(): DomainProbeTransportPort {
  return {
    async fetchSignedProbe({ url, host, probeHeader }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      try {
        const tlsCheck = await checkTlsForHost(host);
        if (!tlsCheck.tlsValid || !tlsCheck.tlsHostMatched) {
          return {
            ok: false,
            reason: "TLS certificate is not valid for this host.",
          };
        }
        const response = await fetch(url, {
          method: "GET",
          redirect: "manual",
          headers: {
            [DOMAIN_PROBE_HEADER]: probeHeader,
            accept: "application/json",
          },
          signal: controller.signal,
        });
        const headerDigest = response.headers.get(DOMAIN_PROBE_DIGEST_HEADER);
        let bodyDigest: string | null = null;
        if (response.status === 200) {
          const parsed = (await response.json().catch(() => null)) as {
            digest?: unknown;
          } | null;
          bodyDigest =
            typeof parsed?.digest === "string" ? parsed.digest : null;
        }
        const digest =
          headerDigest && bodyDigest && headerDigest === bodyDigest
            ? bodyDigest
            : null;
        return {
          ok: true,
          status: response.status,
          digest,
          tlsValid: tlsCheck.tlsValid,
          tlsHostMatched: tlsCheck.tlsHostMatched,
        };
      } catch {
        return { ok: false, reason: "Probe request failed or timed out." };
      } finally {
        clearTimeout(timer);
      }
    },
    async checkStaffSignInPage({ url }) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
      try {
        const response = await fetch(url, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal,
        });
        return {
          ok: response.status === 200,
          status: response.status,
        };
      } catch {
        return { ok: false, status: 0 };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createDefaultAuthMailPort(): DomainAuthMailPort {
  return {
    async isTenantMailReady(tenantId: string): Promise<boolean> {
      const sender = await readAuthSender(tenantId);
      return sender !== null;
    },
  };
}

export function createDefaultDomainOnboardingPorts(): DomainOnboardingPorts {
  return {
    dns: createNodeDnsPort(),
    projectReadback: createManualAttachmentReadbackPort(),
    probeTransport: createDefaultProbeTransportPort(),
    authMail: createDefaultAuthMailPort(),
  };
}
