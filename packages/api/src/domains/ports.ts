import { promises as dns } from "node:dns";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

import {
  DOMAIN_PROBE_DIGEST_HEADER,
  DOMAIN_PROBE_HEADER,
} from "@asym/auth/domain-probe";
import { z } from "zod";

import { joinDnsTxtChunks } from "./host-validator";

import type { ExpectedProjectKey } from "./host-validator";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { TLSSocket } from "node:tls";

export interface DnsAddressLookup {
  a: string[];
  aaaa: string[];
  cname: string[];
}

export interface DomainDnsPort {
  resolveTxt: (recordName: string) => Promise<string[]>;
  resolveAddress: (host: string) => Promise<DnsAddressLookup>;
}

export type HostingAttachmentReadback =
  | { kind: "manual_operator_record" }
  | { kind: "not_attached" }
  | { kind: "unavailable"; reason: string }
  | {
      kind: "attached";
      projectId: string;
      verificationTxt: { name: string; value: string } | null;
    };

export interface HostingProjectReadbackPort {
  readAttachment: (
    host: string,
    expectedProject: ExpectedProjectKey,
  ) => Promise<HostingAttachmentReadback>;
}

export type SignedProbeResponse =
  | {
      ok: true;
      status: number;
      digest: string | null;
      tlsValid: boolean;
      tlsHostMatched: boolean;
    }
  | { ok: false; reason: string; outage?: true };

export type RefusalProbeAnswer =
  | {
      kind: "answered";
      status: number;
      cacheControl: string | null;
      setCookieCount: number;
      location: string | null;
    }
  | { kind: "failed"; reason: string }
  | { kind: "lookup_outage" };

export interface DomainProbeTransportPort {
  fetchSignedProbe: (input: {
    url: string;
    host: string;
    probeHeader: string;
    signal?: AbortSignal;
  }) => Promise<SignedProbeResponse>;
  probeRefusal: (input: {
    url: string;
    host: string;
    method: "GET" | "POST";
    signal?: AbortSignal;
  }) => Promise<RefusalProbeAnswer>;
}

export interface DomainAuthMailPort {
  isTenantMailReady: (tenantId: string) => Promise<boolean>;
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
) => Promise<readonly ResolvedAddress[]>;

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

export const PROBE_TIMEOUT_MS = 8000;
const DEADLINE_PASSED_REASON = "The check's deadline passed.";
export const MAX_PROBE_BODY_BYTES = 4096;

function ipv4ToUint32(a: number, b: number, c: number, d: number): number {
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

function inIpv4Cidr(ip: number, base: number, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (0xff_ff_ff_ff << (32 - prefixLen)) >>> 0;

  return (ip & mask) >>> 0 === (base & mask) >>> 0;
}

const IPV4_IANA_SPECIAL_PURPOSE: readonly (readonly [number, number])[] = [
  [ipv4ToUint32(0, 0, 0, 0), 8],
  [ipv4ToUint32(10, 0, 0, 0), 8],
  [ipv4ToUint32(100, 64, 0, 0), 10],
  [ipv4ToUint32(127, 0, 0, 0), 8],
  [ipv4ToUint32(169, 254, 0, 0), 16],
  [ipv4ToUint32(172, 16, 0, 0), 12],
  [ipv4ToUint32(192, 0, 0, 0), 24],
  [ipv4ToUint32(192, 0, 2, 0), 24],
  [ipv4ToUint32(192, 31, 196, 0), 24],
  [ipv4ToUint32(192, 52, 193, 0), 24],
  [ipv4ToUint32(192, 88, 99, 0), 24],
  [ipv4ToUint32(192, 168, 0, 0), 16],
  [ipv4ToUint32(192, 175, 48, 0), 24],
  [ipv4ToUint32(198, 18, 0, 0), 15],
  [ipv4ToUint32(198, 51, 100, 0), 24],
  [ipv4ToUint32(203, 0, 113, 0), 24],
  [ipv4ToUint32(224, 0, 0, 0), 4],
  [ipv4ToUint32(240, 0, 0, 0), 4],
];

function isPublicIpv4Octets(
  a: number,
  b: number,
  c: number,
  d: number,
): boolean {
  if (
    a < 1 ||
    a > 223 ||
    b < 0 ||
    b > 255 ||
    c < 0 ||
    c > 255 ||
    d < 0 ||
    d > 255
  ) {
    return false;
  }

  const value = ipv4ToUint32(a, b, c, d);

  for (const [base, prefixLen] of IPV4_IANA_SPECIAL_PURPOSE) {
    if (inIpv4Cidr(value, base, prefixLen)) {
      return false;
    }
  }

  return true;
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");

  if (parts.length !== 4) {
    return null;
  }

  const nums: number[] = [];

  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }

    const value = Number(part);

    if (!Number.isInteger(value) || value < 0 || value > 255) {
      return null;
    }

    nums.push(value);
  }

  const [a, b, c, d] = nums;

  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    return null;
  }

  return [a, b, c, d];
}

function parseIpv6Groups(ip: string): number[] | null {
  if (ip.includes("%")) {
    return null;
  }

  const lower = ip.toLowerCase();
  const doubleColonParts = lower.split("::");

  if (doubleColonParts.length > 2) {
    return null;
  }

  const parseSegmentList = (segment: string): number[] | null => {
    if (segment === "") {
      return [];
    }

    const tokens = segment.split(":");
    const groups: number[] = [];

    for (const [i, token] of tokens.entries()) {
      if (token.includes(".")) {
        if (i !== tokens.length - 1) {
          return null;
        }

        const v4 = parseIpv4(token);

        if (!v4) {
          return null;
        }

        groups.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) {
          return null;
        }

        groups.push(Number.parseInt(token, 16));
      }
    }

    return groups;
  };

  const [firstPart = "", secondPart] = doubleColonParts;

  if (secondPart === undefined) {
    const groups = parseSegmentList(firstPart);

    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSegmentList(firstPart);
  const right = parseSegmentList(secondPart);

  if (!left || !right) {
    return null;
  }

  const missing = 8 - (left.length + right.length);

  if (missing < 1) {
    return null;
  }

  return [...left, ...Array.from({ length: missing }, () => 0), ...right];
}

function ipv6GroupsToBigInt(groups: readonly number[]): bigint {
  let value = 0n;

  for (const group of groups) {
    value = (value << 16n) | BigInt(group);
  }

  return value;
}

function inIpv6Cidr(value: bigint, base: bigint, prefixLen: number): boolean {
  const shift = BigInt(128 - prefixLen);

  return value >> shift === base >> shift;
}

const IPV6_GLOBAL_UNICAST_BASE = ipv6GroupsToBigInt([
  0x20_00, 0, 0, 0, 0, 0, 0, 0,
]);

const IPV6_IANA_SPECIAL_PURPOSE_IN_GLOBAL_UNICAST: readonly (readonly [
  bigint,
  number,
])[] = [
  [ipv6GroupsToBigInt([0x20_01, 0x00_00, 0, 0, 0, 0, 0, 0]), 23],
  [ipv6GroupsToBigInt([0x20_01, 0x0d_b8, 0, 0, 0, 0, 0, 0]), 32],
  [ipv6GroupsToBigInt([0x20_02, 0x00_00, 0, 0, 0, 0, 0, 0]), 16],
  [ipv6GroupsToBigInt([0x26_20, 0x00_4f, 0x80_00, 0, 0, 0, 0, 0]), 48],
  [ipv6GroupsToBigInt([0x3f_ff, 0x00_00, 0, 0, 0, 0, 0, 0]), 20],
];

function isPublicIpv6(ip: string): boolean {
  const g = parseIpv6Groups(ip);

  if (!g) {
    return false;
  }

  const value = ipv6GroupsToBigInt(g);

  if (!inIpv6Cidr(value, IPV6_GLOBAL_UNICAST_BASE, 3)) {
    return false;
  }

  for (const [base, prefixLen] of IPV6_IANA_SPECIAL_PURPOSE_IN_GLOBAL_UNICAST) {
    if (inIpv6Cidr(value, base, prefixLen)) {
      return false;
    }
  }

  return true;
}

const nonEmptyStringSchema = z.string().min(1);
const errorWithCodeSchema = z.object({ code: z.string() });
const probeBodySchema = z.object({ digest: z.string() });

function isTlsSocket(
  socket: IncomingMessage["socket"] | null | undefined,
): socket is TLSSocket {
  return socket !== null && socket !== undefined && "authorized" in socket;
}

export function isPublicIpAddress(ip: string): boolean {
  if (!nonEmptyStringSchema.safeParse(ip).success) {
    return false;
  }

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

export interface NodeDnsResolvers {
  resolveTxt?: (hostname: string) => Promise<string[][]>;
  resolve4?: (hostname: string) => Promise<string[]>;
  resolve6?: (hostname: string) => Promise<string[]>;
  resolveCname?: (hostname: string) => Promise<string[]>;
}

const DNS_MISSING_RECORD_CODES = new Set(["ENODATA", "ENOTFOUND"]);

function isDnsMissingRecordError(cause: unknown): boolean {
  const parsed = errorWithCodeSchema.safeParse(cause);

  return parsed.success && DNS_MISSING_RECORD_CODES.has(parsed.data.code);
}

async function resolveDnsRecordsOrEmpty<T>(
  fn: () => Promise<T[]>,
): Promise<T[]> {
  try {
    return await fn();
  } catch (error) {
    if (isDnsMissingRecordError(error)) {
      return [];
    }

    throw error;
  }
}

export function createNodeDnsPort(resolvers?: NodeDnsResolvers): DomainDnsPort {
  const resolveTxtFn =
    resolvers?.resolveTxt ?? ((hostname: string) => dns.resolveTxt(hostname));

  const resolve4Fn =
    resolvers?.resolve4 ?? ((hostname: string) => dns.resolve4(hostname));

  const resolve6Fn =
    resolvers?.resolve6 ?? ((hostname: string) => dns.resolve6(hostname));

  const resolveCnameFn =
    resolvers?.resolveCname ??
    ((hostname: string) => dns.resolveCname(hostname));

  return {
    async resolveTxt(recordName: string): Promise<string[]> {
      const records = await resolveDnsRecordsOrEmpty(() =>
        resolveTxtFn(recordName),
      );

      return records.map((chunks) => joinDnsTxtChunks(chunks));
    },
    async resolveAddress(host: string): Promise<DnsAddressLookup> {
      const [a, aaaa, cname] = await Promise.all([
        resolveDnsRecordsOrEmpty(() => resolve4Fn(host)),
        resolveDnsRecordsOrEmpty(() => resolve6Fn(host)),
        resolveDnsRecordsOrEmpty(() => resolveCnameFn(host)),
      ]);

      return { a, aaaa, cname };
    },
  };
}

export function createManualAttachmentReadbackPort(): HostingProjectReadbackPort {
  return {
    async readAttachment(): Promise<HostingAttachmentReadback> {
      return { kind: "manual_operator_record" };
    },
  };
}

export type NodeAddressLookupFn = (
  host: string,
) => Promise<{ address: string; family: number }[]>;

export function createNodeProbeLookup(
  lookupFn?: NodeAddressLookupFn,
): ProbeLookupFn {
  const lookupAll =
    lookupFn ??
    ((host: string) => dns.lookup(host, { all: true, order: "verbatim" }));

  return async (host) => {
    const results = await resolveDnsRecordsOrEmpty(() => lookupAll(host));

    return results.flatMap((entry) =>
      entry.family === 4 || entry.family === 6
        ? [{ address: entry.address, family: entry.family }]
        : [],
    );
  };
}

async function lookupWithin(
  host: string,
  lookup: ProbeLookupFn,
  timeoutMs: number,
): Promise<readonly ResolvedAddress[]> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("The address lookup timed out.")),
      timeoutMs,
    );
  });

  try {
    return await Promise.race([lookup(host), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

export async function resolvePinnedPublicAddress(
  host: string,
  lookup: ProbeLookupFn,
  timeoutMs: number,
): Promise<
  | { ok: true; target: ResolvedAddress }
  | { ok: false; reason: string; outage?: true }
> {
  let addresses: readonly ResolvedAddress[];

  try {
    addresses = await lookupWithin(host, lookup, timeoutMs);
  } catch {
    return {
      ok: false,
      reason: "The address lookup did not answer.",
      outage: true,
    };
  }

  const first = addresses[0];

  if (!first) {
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

  return { ok: true, target: first };
}

export function makePinnedLookup(
  target: ResolvedAddress,
): NonNullable<RequestOptions["lookup"]> {
  return (_hostname, options, done) => {
    if (options.all) {
      done(null, [{ address: target.address, family: target.family }]);

      return;
    }

    done(null, target.address, target.family);
  };
}

function readHeaderString(
  headers: IncomingMessage["headers"],
  name: string,
): string | null {
  const value = headers[name.toLowerCase()];

  if (value === undefined) {
    return null;
  }

  if (Array.isArray(value)) {
    return value[0] ?? null;
  }

  return value;
}

export function createDefaultProbeTransportPort(
  options?: ProbeTransportOptions,
): DomainProbeTransportPort {
  const lookup = options?.lookup ?? createNodeProbeLookup();

  const httpsRequest = options?.request ?? https.request;

  const timeoutMs = options?.timeoutMs ?? PROBE_TIMEOUT_MS;
  const maxBodyBytes = options?.maxBodyBytes ?? MAX_PROBE_BODY_BYTES;

  return {
    async fetchSignedProbe({ url, host, probeHeader, signal }) {
      let parsedUrl: URL;

      try {
        parsedUrl = new URL(url);
      } catch {
        return { ok: false, reason: "Probe URL is invalid." };
      }

      if (parsedUrl.protocol !== "https:") {
        return { ok: false, reason: "Probe URL must use HTTPS." };
      }

      const resolved = await resolvePinnedPublicAddress(
        host,
        lookup,
        timeoutMs,
      );

      if (!resolved.ok) {
        return resolved;
      }

      if (signal?.aborted) {
        return { ok: false, reason: DEADLINE_PASSED_REASON };
      }

      return await new Promise<SignedProbeResponse>((resolve) => {
        let settled = false;

        const finish = (answer: SignedProbeResponse) => {
          if (settled) {
            return;
          }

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
            const socket = isTlsSocket(res.socket) ? res.socket : undefined;
            const tlsValid = Boolean(socket?.authorized);
            const cert = socket?.getPeerCertificate?.();

            const tlsHostMatched =
              tlsValid &&
              cert !== undefined &&
              Object.keys(cert).length > 0 &&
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
                const raw = Buffer.concat(chunks).toString("utf-8");
                const parsed = probeBodySchema.safeParse(JSON.parse(raw));
                bodyDigest = parsed.success ? parsed.data.digest : null;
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

    async probeRefusal({ url, host, method, signal }) {
      let parsedUrl: URL;

      try {
        parsedUrl = new URL(url);
      } catch {
        return { kind: "failed", reason: "Refusal URL is invalid." };
      }

      if (parsedUrl.protocol !== "https:") {
        return { kind: "failed", reason: "Refusal URL must use HTTPS." };
      }

      const resolved = await resolvePinnedPublicAddress(
        host,
        lookup,
        timeoutMs,
      );

      if (!resolved.ok) {
        return resolved.outage
          ? { kind: "lookup_outage" }
          : { kind: "failed", reason: resolved.reason };
      }

      if (signal?.aborted) {
        return { kind: "failed", reason: DEADLINE_PASSED_REASON };
      }

      return await new Promise<RefusalProbeAnswer>((resolve) => {
        let settled = false;

        const finish = (answer: RefusalProbeAnswer) => {
          if (settled) {
            return;
          }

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
            method,
            agent: false,
            lookup: makePinnedLookup(resolved.target),
            servername: host,
            rejectUnauthorized: true,
            checkServerIdentity: (_hostname, cert) =>
              tls.checkServerIdentity(host, cert),
            headers:
              method === "POST"
                ? {
                    host,
                    accept: "application/json",
                    "content-type": "application/json",
                    "content-length": "2",
                  }
                : { host, accept: "text/html" },
          },
          (res) => {
            const socket = isTlsSocket(res.socket) ? res.socket : undefined;
            const tlsValid = Boolean(socket?.authorized);
            const cert = socket?.getPeerCertificate?.();

            const tlsHostMatched =
              tlsValid &&
              cert !== undefined &&
              Object.keys(cert).length > 0 &&
              tls.checkServerIdentity(host, cert) === undefined;

            const setCookie = res.headers["set-cookie"];

            const setCookieCount = Array.isArray(setCookie)
              ? setCookie.length
              : 0;

            const answer: RefusalProbeAnswer =
              tlsValid && tlsHostMatched
                ? {
                    kind: "answered",
                    status: res.statusCode ?? 0,
                    cacheControl: readHeaderString(
                      res.headers,
                      "cache-control",
                    ),
                    setCookieCount,
                    location: readHeaderString(res.headers, "location"),
                  }
                : {
                    kind: "failed",
                    reason: "TLS certificate is not valid for this host.",
                  };

            res.resume();
            res.destroy();
            req.destroy();
            finish(answer);
          },
        );

        const timer = setTimeout(() => {
          req.destroy();
          finish({ kind: "failed", reason: "Refusal request timed out." });
        }, timeoutMs);

        req.on("error", () => {
          finish({ kind: "failed", reason: "Refusal request failed." });
        });

        if (method === "POST") {
          req.write("{}");
        }

        req.end();
      });
    },
  };
}

export function createDefaultAuthMailPort(): DomainAuthMailPort {
  return {
    async isTenantMailReady(tenantId: string): Promise<boolean> {
      const { readAuthSender } = await import("../auth/auth-mail");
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
