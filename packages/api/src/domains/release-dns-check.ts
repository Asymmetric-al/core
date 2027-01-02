import { BlockList, isIP } from "node:net";

import { isLegacyPlatformHost } from "@asym/auth/verified-name";

import { expectedPointingRecords } from "./host-validator";

import type { DnsAddressLookup, DomainDnsPort } from "./ports";

const PROVIDER_NETWORKS = [
  ["76.76.21.0", 24, "ipv4"],
  ["66.33.60.0", 24, "ipv4"],
  ["198.169.1.0", 24, "ipv4"],
  ["198.169.2.0", 24, "ipv4"],
  ["216.198.79.0", 24, "ipv4"],
  ["216.230.84.0", 24, "ipv4"],
  ["216.230.86.0", 24, "ipv4"],
  ["216.150.16.0", 24, "ipv4"],
  ["216.150.1.0", 24, "ipv4"],
  ["64.239.123.0", 24, "ipv4"],
  ["64.239.109.0", 24, "ipv4"],
  ["64.29.17.0", 24, "ipv4"],
  ["143.13.0.0", 16, "ipv4"],
  ["155.121.0.0", 16, "ipv4"],
  ["2607:db00::", 32, "ipv6"],
  ["76.223.126.88", 32, "ipv4"],
] as const;

const PROVIDER_NAME =
  /(?:^|\.)(?:vercel-dns(?:-\d+)?\.com|vercel\.app|vercel\.com|now\.sh)$/;

const PROVIDER_NAME_TARGET = "cname.vercel-dns.com";
const MAX_CNAME_HOPS = 10;

const family = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

function hostingAddresses(platform: DnsAddressLookup): BlockList {
  const hosting = new BlockList();

  for (const [network, prefix, type] of PROVIDER_NETWORKS) {
    hosting.addSubnet(network, prefix, type);
  }

  for (const address of [...platform.a, ...platform.aaaa]) {
    hosting.addAddress(address, family(address));
  }

  return hosting;
}

const canonicalName = (name: string) =>
  name.trim().toLowerCase().replace(/\.$/, "");

export type ReleaseDnsAnswer =
  | { kind: "not_pointing"; found: DnsAddressLookup }
  | { kind: "pointing" }
  | { kind: "unresolved_chain" }
  | { kind: "lookup_failed" };

async function walkAliases(
  host: string,
  dns: Pick<DomainDnsPort, "resolveAddress">,
  env: Record<string, string | undefined>,
): Promise<ReleaseDnsAnswer> {
  const platform = await dns.resolveAddress(PROVIDER_NAME_TARGET);

  if (platform.a.length + platform.aaaa.length === 0) {
    return { kind: "lookup_failed" };
  }

  const hosting = hostingAddresses(platform);

  const published = new Set(
    expectedPointingRecords(host).map((record) => record.value),
  );

  const seen = new Set([host]);
  const a = new Set<string>();
  const aaaa = new Set<string>();

  for (const name of seen) {
    const found = await dns.resolveAddress(name);
    const addresses = [...found.a, ...found.aaaa];
    const targets = found.cname.map(canonicalName);

    if (addresses.some((address) => isIP(address) === 0)) {
      return { kind: "lookup_failed" };
    }

    if (
      addresses.some((address) => hosting.check(address, family(address))) ||
      targets.some(
        (target) =>
          published.has(target) ||
          PROVIDER_NAME.test(target) ||
          isLegacyPlatformHost(target, env),
      )
    ) {
      return { kind: "pointing" };
    }

    for (const target of targets) {
      if (seen.has(target) || seen.size > MAX_CNAME_HOPS) {
        return { kind: "unresolved_chain" };
      }

      seen.add(target);
    }

    for (const address of found.a) {
      a.add(address);
    }

    for (const address of found.aaaa) {
      aaaa.add(address);
    }
  }

  return {
    kind: "not_pointing",
    found: { a: [...a], aaaa: [...aaaa], cname: [...seen].slice(1) },
  };
}

export async function checkReleaseDns(
  host: string,
  dns: Pick<DomainDnsPort, "resolveAddress">,
  env: Record<string, string | undefined>,
): Promise<ReleaseDnsAnswer> {
  try {
    return await walkAliases(canonicalName(host), dns, env);
  } catch {
    return { kind: "lookup_failed" };
  }
}
