import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import { isIP } from "node:net";
import tls from "node:tls";

import {
  expectedPointingRecords,
  validateDomainHostForOnboarding,
} from "./host-validator";
import {
  createDefaultProbeTransportPort,
  createNodeDnsPort,
  isPublicIpAddress,
  PROBE_TIMEOUT_MS,
} from "./ports";
import type { DomainDnsPort, RefusalProbeAnswer } from "./ports";
import { isRefused, REFUSAL_PROBES } from "./website-refusals";

interface Control {
  name: string;
  digest: string;
}

interface WebsitePorts {
  resolveTxt: DomainDnsPort["resolveTxt"];
  probe: (input: {
    host: string;
    url: string;
    method: "GET" | "POST";
    address?: string;
  }) => Promise<RefusalProbeAnswer>;
}

interface CutoverPorts extends WebsitePorts {
  resolveAddress: DomainDnsPort["resolveAddress"];
  certificate: (
    host: string,
    address: string,
  ) => Promise<{ subject: string; expiresAt: string }>;
}

async function inspectCertificate(host: string, address: string) {
  return await new Promise<{ subject: string; expiresAt: string }>(
    (resolve, reject) => {
      const socket = tls.connect({
        host: address,
        port: 443,
        servername: host,
        rejectUnauthorized: true,
      });

      const timer = setTimeout(() => {
        socket.destroy(new Error("Certificate check timed out"));
      }, PROBE_TIMEOUT_MS);

      socket.once("secureConnect", () => {
        const cert = socket.getPeerCertificate();
        const problem = tls.checkServerIdentity(host, cert);
        const expiry = Date.parse(cert.valid_to);

        if (!socket.authorized || problem || !Number.isFinite(expiry)) {
          reject(new Error("Certificate does not verify for the website"));
        } else {
          resolve({
            subject: cert.subjectaltname || String(cert.subject?.CN ?? ""),
            expiresAt: new Date(expiry).toISOString(),
          });
        }

        socket.destroy();
      });
      socket.once("error", reject);
      socket.once("close", () => clearTimeout(timer));
    },
  );
}

export function websitePorts(): CutoverPorts {
  const resolver = new Resolver({ timeout: 2000, tries: 2 });

  const dns = createNodeDnsPort({
    resolveTxt: (name) => resolver.resolveTxt(name),
    resolve4: (name) => resolver.resolve4(name),
    resolve6: (name) => resolver.resolve6(name),
    resolveCname: (name) => resolver.resolveCname(name),
  });

  const transport = createDefaultProbeTransportPort();

  return {
    ...dns,
    certificate: inspectCertificate,
    probe(input) {
      if (!input.address) {
        return transport.probeRefusal(input);
      }

      const address = input.address;

      const pinned = createDefaultProbeTransportPort({
        lookup: async () => [{ address, family: isIP(address) === 6 ? 6 : 4 }],
      });

      return pinned.probeRefusal(input);
    },
  };
}

export async function checkWebsite(
  host: string,
  control: Control | null,
  io: WebsitePorts,
  address?: string,
) {
  const check = (method: "GET" | "POST", path: string) =>
    io
      .probe({ host, url: `https://${host}${path}`, method, address })
      .catch(() => ({ kind: "failed" as const, reason: "HTTPS unavailable" }));

  const [matches, root, refusals] = await Promise.all([
    control && control.name === `_asym-verify.${host}`
      ? io
          .resolveTxt(control.name)
          .then((records) =>
            records.some(
              (value) =>
                createHash("sha256").update(value).digest("hex") ===
                control.digest,
            ),
          )
          .catch(() => false)
      : false,
    check("GET", "/"),
    Promise.all(REFUSAL_PROBES.map(({ method, path }) => check(method, path))),
  ]);

  return {
    control: matches,
    https:
      root.kind === "answered" &&
      root.status === 200 &&
      root.setCookieCount === 0,
    refusals: refusals.every(isRefused),
  };
}

export async function inspectCutover(
  input: { host: string; address: string; control?: Control },
  io = websitePorts(),
  now = Date.now(),
) {
  const parsed = validateDomainHostForOnboarding(input.host);

  if (!parsed.ok || !isPublicIpAddress(input.address)) {
    throw new Error(
      "Supply an organization website hostname and a public destination IP.",
    );
  }

  const { host } = parsed;

  const [records, certificate, health] = await Promise.all([
    io.resolveAddress(host).catch(() => null),
    io.certificate(host, input.address).catch(() => null),
    checkWebsite(host, input.control ?? null, io, input.address),
  ]);

  const pointed =
    !!records &&
    (records.a.includes(input.address) ||
      records.aaaa.includes(input.address) ||
      expectedPointingRecords(host).some(
        (r) =>
          r.type === "CNAME" &&
          records.cname.some(
            (name) => name.toLowerCase().replace(/\.$/, "") === r.value,
          ),
      ));

  const dns = pointed || health.control;

  return {
    host,
    address: input.address,
    dns,
    certificate,
    https: health.https,
    refusals: health.refusals,
    ok:
      dns &&
      !!certificate?.subject &&
      Date.parse(certificate.expiresAt) > now &&
      health.https &&
      health.refusals,
  };
}
