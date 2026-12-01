import { promises as dns } from "node:dns";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

import {
  DOMAIN_PROBE_DIGEST_HEADER,
  DOMAIN_PROBE_HEADER,
} from "@asym/auth/domain-probe";

import { EXPECTED_PROJECT_IDS, joinDnsTxtChunks } from "./host-validator";
import { readAuthSender } from "../auth/auth-mail";

import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { TLSSocket } from "node:tls";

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

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}

export type ProbeLookupFn = (
  host: string,
) => Promise<ReadonlyArray<ResolvedAddress>>;

export type ProbeHttpsRequestFn = (
  options: RequestOptions,
  callback?: (res: IncomingMessage) => void,
) => ClientRequest;

export interface ProbeTransportOptions {
  lookup?: ProbeLookupFn;
  request?: ProbeHttpsRequestFn;
  timeoutMs?: number;
  maxBodyBytes?: number;
}

export const PROBE_TIMEOUT_MS = 8_000;
export const MAX_PROBE_BODY_BYTES = 4_096;

function isPublicIpv4Octets(
  a: number,
  b: number,
  c: number,
  d: number,
): boolean {
  if (
    a < 0 ||
    a > 255 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return false;
  }
  if (a === 0) return false;
  if (a === 10) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  if (a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 0 && c === 0) return false;
  if (a === 192 && b === 0 && c === 2) return false;
  if (a === 192 && b === 168) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  if (a >= 224) return false;
  return true;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (!Number.isInteger(value) || value < 0 || value > 255) return null;
    nums.push(value);
  }
  return [nums[0]!, nums[1]!, nums[2]!, nums[3]!];
}

function parseIpv6Groups(ip: string): number[] | null {
  if (ip.includes("%")) return null;
  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (segment: string): number[] | null => {
    if (segment === "") return [];
    const tokens = segment.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return null;
        const v4 = parseIpv4(token);
        if (!v4) return null;
        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(doubleColonParts[0]!);
  const right = parseSegmentList(doubleColonParts[1]!);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

function isPublicIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);
  if (!g) return false;

  const allZero = g.every((value) => value === 0);
  if (allZero) return false;
  if (g.slice(0, 7).every((value) => value === 0) && g[7] === 1) return false;

  if (g.slice(0, 5).every((value) => value === 0) && g[5] === 0xffff) {
    return isPublicIpv4Octets(
      g[6]! >> 8,
      g[6]! & 0xff,
      g[7]! >> 8,
      g[7]! & 0xff,
    );
  }
  if (g.slice(0, 6).every((value) => value === 0)) return false;
  if (
    g.slice(0, 4).every((value) => value === 0) &&
    g[4] === 0xffff &&
    g[5] === 0
  ) {
    return false;
  }
  if (
    g[0] === 0x0064 &&
    g[1] === 0xff9b &&
    g[2] === 0 &&
    g[3] === 0 &&
    g[4] === 0 &&
    g[5] === 0
  ) {
    return false;
  }
  if (g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0x0001) return false;
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  if (g[0] === 0x2001 && (g[1]! & 0xfff0) === 0x0010) return false;
  if (g[0] === 0x2002) {
    return isPublicIpv4Octets(
      g[1]! >> 8,
      g[1]! & 0xff,
      g[2]! >> 8,
      g[2]! & 0xff,
    );
  }
  if ((g[0]! & 0xfe00) === 0xfc00) return false;
  if ((g[0]! & 0xffc0) === 0xfe80) return false;
  if ((g[0]! & 0xffc0) === 0xfec0) return false;
  if ((g[0]! & 0xff00) === 0xff00) return false;
  return true;
}

export function isPublicIpAddress(ip: string): boolean {
  if (typeof ip !== "string" || ip.length === 0) return false;
  const kind = net.isIP(ip);
  if (kind === 4) {
    const octets = parseIpv4(ip);
    return octets ? isPublicIpv4Octets(...octets) : false;
  }
  if (kind === 6) {
    return isPublicIpv6(ip);
  }
  return false;
}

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

async function defaultProbeLookup(
  host: string,
): Promise<ReadonlyArray<ResolvedAddress>> {
  const results = await dns.lookup(host, { all: true, verbatim: true });
  return results
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({
      address: entry.address,
      family: entry.family as 4 | 6,
    }));
}

async function resolvePinnedPublicAddress(
  host: string,
  lookup: ProbeLookupFn,
): Promise<
  { ok: true; target: ResolvedAddress } | { ok: false; reason: string }
> {
  let addresses: ReadonlyArray<ResolvedAddress>;
  try {
    addresses = await lookup(host);
  } catch {
    return {
      ok: false,
      reason: "Domain name could not be resolved to a public IP address.",
    };
  }
  if (!addresses || addresses.length === 0) {
    return {
      ok: false,
      reason: "Domain name did not resolve to any IP address.",
    };
  }
  for (const entry of addresses) {
    if (!isPublicIpAddress(entry.address)) {
      return {
        ok: false,
        reason:
          "Domain resolves to a non-public IP address and cannot be probed.",
      };
    }
  }
  return { ok: true, target: addresses[0]! };
}

function makePinnedLookup(
  target: ResolvedAddress,
): NonNullable<RequestOptions["lookup"]> {
  return ((
    _hostname: string,
    options: unknown,
    callback: (...args: unknown[]) => void,
  ) => {
    const wantsAll =
      typeof options === "object" &&
      options !== null &&
      "all" in options &&
      Boolean((options as { all?: unknown }).all);
    if (wantsAll) {
      callback(null, [{ address: target.address, family: target.family }]);
      return;
    }
    callback(null, target.address, target.family);
  }) as NonNullable<RequestOptions["lookup"]>;
}

function readHeaderString(
  headers: IncomingMessage["headers"],
  name: string,
): string | null {
  const value = headers[name.toLowerCase()];
  if (typeof value === "string") return value;
  if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  return null;
}

export function createDefaultProbeTransportPort(
  options?: ProbeTransportOptions,
): DomainProbeTransportPort {
  const lookup = options?.lookup ?? defaultProbeLookup;
  const httpsRequest =
    options?.request ?? (https.request as ProbeHttpsRequestFn);
  const timeoutMs = options?.timeoutMs ?? PROBE_TIMEOUT_MS;
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_PROBE_BODY_BYTES;

  return {
    async fetchSignedProbe({ url, host, probeHeader }) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return { ok: false, reason: "Probe URL is invalid." };
      }
      if (parsedUrl.protocol !== "https:") {
        return { ok: false, reason: "Probe URL must use HTTPS." };
      }

      const resolved = await resolvePinnedPublicAddress(host, lookup);
      if (!resolved.ok) {
        return resolved;
      }

      return new Promise<SignedProbeResponse>((resolve) => {
        let settled = false;
        const finish = (answer: SignedProbeResponse) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(answer);
        };

        const req = httpsRequest(
          {
            protocol: "https:",
            hostname: host,
            port: parsedUrl.port ? Number(parsedUrl.port) : 443,
            path: `${parsedUrl.pathname}${parsedUrl.search}`,
            method: "GET",
            agent: false,
            lookup: makePinnedLookup(resolved.target),
            servername: host,
            rejectUnauthorized: true,
            checkServerIdentity: (_hostname, cert) =>
              tls.checkServerIdentity(host, cert),
            headers: {
              host,
              [DOMAIN_PROBE_HEADER]: probeHeader,
              accept: "application/json",
            },
          },
          (res) => {
            const socket = res.socket as TLSSocket | undefined;
            const tlsValid = Boolean(socket?.authorized);
            const cert = socket?.getPeerCertificate?.();
            const tlsHostMatched =
              tlsValid &&
              Boolean(cert && Object.keys(cert).length > 0) &&
              tls.checkServerIdentity(host, cert) === undefined;

            if (!tlsValid || !tlsHostMatched) {
              res.destroy();
              req.destroy();
              finish({
                ok: false,
                reason: "TLS certificate is not valid for this host.",
              });
              return;
            }

            const status = res.statusCode ?? 0;
            const headerDigest = readHeaderString(
              res.headers,
              DOMAIN_PROBE_DIGEST_HEADER,
            );
            if (status !== 200) {
              res.resume();
              res.destroy();
              finish({
                ok: true,
                status,
                digest: null,
                tlsValid,
                tlsHostMatched,
              });
              return;
            }

            const chunks: Buffer[] = [];
            let totalBytes = 0;

            res.on("data", (chunk: Buffer | string) => {
              const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
              totalBytes += buf.byteLength;
              if (totalBytes > maxBodyBytes) {
                res.destroy();
                req.destroy();
                finish({
                  ok: false,
                  reason: "Probe response exceeded the maximum allowed size.",
                });
                return;
              }
              chunks.push(buf);
            });

            res.on("end", () => {
              let bodyDigest: string | null = null;
              try {
                const raw = Buffer.concat(chunks).toString("utf8");
                const parsed = JSON.parse(raw) as { digest?: unknown } | null;
                bodyDigest =
                  typeof parsed?.digest === "string" ? parsed.digest : null;
              } catch {
                bodyDigest = null;
              }
              const digest =
                headerDigest && bodyDigest && headerDigest === bodyDigest
                  ? bodyDigest
                  : null;
              finish({
                ok: true,
                status,
                digest,
                tlsValid,
                tlsHostMatched,
              });
            });

            res.on("error", () => {
              finish({
                ok: false,
                reason: "Probe response stream failed.",
              });
            });
          },
        );

        const timer = setTimeout(() => {
          req.destroy();
          finish({ ok: false, reason: "Probe request failed or timed out." });
        }, timeoutMs);

        req.on("error", () => {
          finish({ ok: false, reason: "Probe request failed or timed out." });
        });

        req.end();
      });
    },

    async checkStaffSignInPage({ url, host }) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        return { ok: false, status: 0 };
      }
      if (parsedUrl.protocol !== "https:") {
        return { ok: false, status: 0 };
      }

      const resolved = await resolvePinnedPublicAddress(host, lookup);
      if (!resolved.ok) {
        return { ok: false, status: 0 };
      }

      return new Promise<{ ok: boolean; status: number }>((resolve) => {
        let settled = false;
        const finish = (answer: { ok: boolean; status: number }) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(answer);
        };

        const req = httpsRequest(
          {
            protocol: "https:",
            hostname: host,
            port: parsedUrl.port ? Number(parsedUrl.port) : 443,
            path: `${parsedUrl.pathname}${parsedUrl.search}`,
            method: "GET",
            agent: false,
            lookup: makePinnedLookup(resolved.target),
            servername: host,
            rejectUnauthorized: true,
            checkServerIdentity: (_hostname, cert) =>
              tls.checkServerIdentity(host, cert),
            headers: { host },
          },
          (res) => {
            const status = res.statusCode ?? 0;
            res.resume();
            res.destroy();
            finish({ ok: status === 200, status });
          },
        );

        const timer = setTimeout(() => {
          req.destroy();
          finish({ ok: false, status: 0 });
        }, timeoutMs);

        req.on("error", () => {
          finish({ ok: false, status: 0 });
        });

        req.end();
      });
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
