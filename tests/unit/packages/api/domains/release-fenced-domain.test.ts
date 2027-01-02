import { expect, test, vi } from "vitest";

import { releaseFencedDomain } from "../../../../../packages/api/src/domains/lifecycle-service";
import {
  createManualAttachmentReadbackPort,
  createNodeDnsPort,
} from "../../../../../packages/api/src/domains/ports";

import type { DnsAddressLookup } from "../../../../../packages/api/src/domains/ports";

const NONE: DnsAddressLookup = { a: [], aaaa: [], cname: [] };
const HOSTING: DnsAddressLookup = { ...NONE, a: ["198.51.100.7"] };

function release(
  found: DnsAddressLookup,
  options: {
    host?: string;
    platform?: DnsAddressLookup;
    names?: Record<string, DnsAddressLookup>;
    readback?: Parameters<
      typeof releaseFencedDomain
    >[0]["ports"]["projectReadback"];
  } = {},
) {
  const host = options.host ?? "give.hope-missions.org";
  const rpc = vi.fn(async () => ({ data: { host }, error: null }));

  return {
    rpc,
    answer: releaseFencedDomain({
      client: { rpc },
      tenantId: "00000000-0000-4000-8000-0000000000a1",
      domain: {
        host,
        generation: 4,
        expected_project: "donor",
        state: "fenced",
      },
      reason: "Gone",
      ports: {
        dns: {
          resolveAddress: async (name) => {
            if (name === host) {
              return found;
            }

            return name === "cname.vercel-dns.com"
              ? (options.platform ?? HOSTING)
              : (options.names?.[name] ?? NONE);
          },
        },
        projectReadback: options.readback ?? {
          readAttachment: async () => ({ kind: "not_attached" }),
        },
      },
    }),
  };
}

test.each([
  ["no records at all", NONE],
  ["an address elsewhere", { ...NONE, a: ["8.8.8.8"] }],
  ["a name elsewhere", { ...NONE, cname: ["host.example.net."] }],
  [
    "a name that only looks like the provider's",
    { ...NONE, cname: ["notvercel-dns.com"] },
  ],
])("releases a name with %s", async (_, found) => {
  const { answer, rpc } = release(found);
  await expect(answer).resolves.toMatchObject({ ok: true });
  expect(rpc).toHaveBeenCalledOnce();
});

test.each([
  ["the record Core published", { ...NONE, a: ["76.76.21.21"] }],
  [
    "another address of the provider's published network",
    { ...NONE, a: ["76.76.21.98"] },
  ],
  [
    "an address the provider answers with today",
    { ...NONE, a: ["198.51.100.7"] },
  ],
  ["the name Core published", { ...NONE, cname: ["cname.vercel-dns.com"] }],
  [
    "the same name in capitals with its dot",
    { ...NONE, cname: ["CNAME.Vercel-DNS.com."] },
  ],
  [
    "a name the provider makes for one project",
    { ...NONE, cname: ["abc123.vercel-dns-017.com"] },
  ],
  ["a deployment's own name", { ...NONE, cname: ["core-donor.vercel.app"] }],
  ["one record of several", { ...NONE, a: ["8.8.8.8", "76.76.21.21"] }],
])("holds a name whose DNS still has %s", async (_, found) => {
  const { answer, rpc } = release(found);
  await expect(answer).resolves.toMatchObject({
    ok: false,
    status: 409,
    code: "DNS_STILL_POINTING",
  });
  expect(rpc).not.toHaveBeenCalled();
});

test("holds a name when the provider's own addresses can't be read", async () => {
  const { answer, rpc } = release(NONE, { platform: NONE });
  await expect(answer).resolves.toMatchObject({
    ok: false,
    status: 503,
    code: "DNS_LOOKUP_FAILED",
  });
  expect(rpc).not.toHaveBeenCalled();
});

test("holds a name when the provider check throws, or Core has none", async () => {
  const thrown = release(NONE, {
    readback: {
      readAttachment: async () => {
        throw new Error("socket closed");
      },
    },
  });

  await expect(thrown.answer).resolves.toMatchObject({
    code: "HOSTING_CHECK_UNAVAILABLE",
  });

  const manual = release(NONE, {
    readback: createManualAttachmentReadbackPort(),
  });

  await expect(manual.answer).resolves.toMatchObject({
    code: "HOSTING_REMOVAL_UNCONFIRMED",
  });
  expect(thrown.rpc).not.toHaveBeenCalled();
  expect(manual.rpc).not.toHaveBeenCalled();
});

const cname = (target: string): DnsAddressLookup => ({
  ...NONE,
  cname: [target],
});

test.each([
  "216.198.79.1",
  "216.198.79.65",
  "64.29.17.1",
  "64.29.17.65",
  "66.33.60.35",
  "66.33.60.67",
  "76.76.21.123",
  "216.150.1.1",
  "216.150.16.1",
  "198.169.1.129",
  "198.169.2.129",
  "216.230.84.193",
  "216.230.86.193",
  "64.239.109.193",
  "64.239.123.193",
  "143.13.0.1",
  "155.121.255.254",
  "76.223.126.88",
])("holds a name at the provider's address %s", async (address) => {
  const { answer, rpc } = release({ ...NONE, a: ["8.8.8.8", address] });
  await expect(answer).resolves.toMatchObject({ code: "DNS_STILL_POINTING" });
  expect(rpc).not.toHaveBeenCalled();
});

test.each(["2607:db00::1", "::ffff:216.198.79.1", "::ffff:d8c6:4f01"])(
  "holds a name at the provider's IPv6 address %s",
  async (address) => {
    const { answer, rpc } = release({ ...NONE, aaaa: [address] });
    await expect(answer).resolves.toMatchObject({ code: "DNS_STILL_POINTING" });
    expect(rpc).not.toHaveBeenCalled();
  },
);

test("compares an IPv6 address by value, not by spelling", async () => {
  const { answer } = release(
    { ...NONE, aaaa: ["2001:4860:0:0:0:0:0:8888"] },
    { platform: { ...HOSTING, aaaa: ["2001:4860::8888"] } },
  );

  await expect(answer).resolves.toMatchObject({ code: "DNS_STILL_POINTING" });
});

test.each(["216.198.78.255", "216.198.80.0", "64.29.16.1", "143.14.0.1"])(
  "releases a name at %s, beside the provider's networks",
  async (address) => {
    const { answer } = release({ ...NONE, a: [address] });
    await expect(answer).resolves.toMatchObject({ ok: true });
  },
);

test.each([
  [
    "a provider name",
    {
      "alias.example.org": cname("ABC.Vercel-DNS-017.com."),
    },
  ],
  [
    "a name of Core's own",
    {
      "alias.example.org": cname("Donors.Asymmetric.AL."),
    },
  ],
  [
    "a host at the provider's address",
    {
      "alias.example.org": cname("other-host.example.net"),
      "other-host.example.net": { ...NONE, a: ["216.198.79.1"] },
    },
  ],
])("holds a name whose alias leads to %s", async (_, names) => {
  const { answer, rpc } = release(cname("Alias.Example.org."), {
    host: "site.example.org",
    names,
  });

  await expect(answer).resolves.toMatchObject({
    status: 409,
    code: "DNS_STILL_POINTING",
  });
  expect(rpc).not.toHaveBeenCalled();
});

test("holds a name when only the second of two aliases leads to the provider", async () => {
  const { answer, rpc } = release(
    { ...NONE, cname: ["neutral.example.net", "alias.example.net"] },
    {
      names: {
        "neutral.example.net": { ...NONE, a: ["203.0.113.10"] },
        "alias.example.net": cname("core-donor.vercel.app"),
      },
    },
  );

  await expect(answer).resolves.toMatchObject({
    status: 409,
    code: "DNS_STILL_POINTING",
  });
  expect(rpc).not.toHaveBeenCalled();
});

test("reads an alias to a neutral host with no records as not pointing", async () => {
  const { answer, rpc } = release(cname("gone.example.net"));

  await expect(answer).resolves.toMatchObject({ ok: true });
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "release_fenced_site_domain",
    expect.objectContaining({
      p_evidence: {
        dns: {
          result: "not_pointing",
          a: [],
          aaaa: [],
          cname: ["gone.example.net"],
        },
        hosting: { kind: "not_attached", expected_project: "donor" },
      },
    }),
  );
});

const longChain = (hops: number) =>
  Object.fromEntries(
    Array.from({ length: hops }, (_, index) => [
      `hop${index + 1}.example.net`,
      index + 1 === hops
        ? { ...NONE, a: ["203.0.113.10"] }
        : cname(`hop${index + 2}.example.net`),
    ]),
  );

test.each([
  ["loop", "b.example.org", { "b.example.org": cname("A.example.org.") }],
  ["run past ten hops", "hop1.example.net", longChain(11)],
])("holds a name whose aliases %s", async (_, first, names) => {
  const { answer, rpc } = release(cname(first), {
    host: "a.example.org",
    names,
  });

  await expect(answer).resolves.toMatchObject({
    ok: false,
    status: 409,
    code: "DNS_CHAIN_UNRESOLVED",
  });
  expect(rpc).not.toHaveBeenCalled();
});

test("releases a name whose aliases end elsewhere within ten hops, and records them all", async () => {
  const { answer, rpc } = release(cname("Hop1.example.net."), {
    names: longChain(10),
  });

  await expect(answer).resolves.toMatchObject({ ok: true });
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "release_fenced_site_domain",
    expect.objectContaining({
      p_evidence: {
        dns: {
          result: "not_pointing",
          a: ["203.0.113.10"],
          aaaa: [],
          cname: Array.from(
            { length: 10 },
            (_, index) => `hop${index + 1}.example.net`,
          ),
        },
        hosting: { kind: "not_attached", expected_project: "donor" },
      },
    }),
  );
});

test.each(["ESERVFAIL", "ETIMEOUT", "EREFUSED"])(
  "holds a name when a lookup further down the chain answers %s",
  async (code) => {
    const missing = async () => {
      throw Object.assign(new Error("ENODATA"), { code: "ENODATA" });
    };

    const rpc = vi.fn(async () => ({ data: null, error: null }));

    const answer = releaseFencedDomain({
      client: { rpc },
      tenantId: "00000000-0000-4000-8000-0000000000a1",
      domain: {
        host: "site.example.org",
        generation: 4,
        expected_project: "donor",
        state: "fenced",
      },
      reason: "Gone",
      ports: {
        dns: createNodeDnsPort({
          resolve4: async (name) =>
            name === "cname.vercel-dns.com" ? ["76.76.21.21"] : await missing(),
          resolve6: missing,
          resolveCname: async (name) => {
            if (name === "site.example.org") {
              return ["alias.example.org"];
            }

            return name === "alias.example.org"
              ? await Promise.reject(Object.assign(new Error(code), { code }))
              : await missing();
          },
        }),
        projectReadback: {
          readAttachment: async () => ({ kind: "not_attached" }),
        },
      },
    });

    await expect(answer).resolves.toMatchObject({
      status: 503,
      code: "DNS_LOOKUP_FAILED",
    });
    expect(rpc).not.toHaveBeenCalled();
  },
);

test.each(["A", "AAAA"])(
  "holds a name when the %s lookup of an alias in the middle of the chain fails",
  async (failing) => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));

    const missing = async () => {
      throw Object.assign(new Error("ENODATA"), { code: "ENODATA" });
    };

    const lookup = (type: string) => async (name: string) => {
      if (name === "middle.example.org" && type === failing) {
        throw Object.assign(new Error("ESERVFAIL"), { code: "ESERVFAIL" });
      }

      return name === "cname.vercel-dns.com" && type === "A"
        ? ["76.76.21.21"]
        : await missing();
    };

    const aliases = new Map([
      ["site.example.org", "middle.example.org"],
      ["middle.example.org", "end.example.org"],
    ]);

    const answer = releaseFencedDomain({
      client: { rpc },
      tenantId: "00000000-0000-4000-8000-0000000000a1",
      domain: {
        host: "site.example.org",
        generation: 4,
        expected_project: "donor",
        state: "fenced",
      },
      reason: "Gone",
      ports: {
        dns: createNodeDnsPort({
          resolve4: lookup("A"),
          resolve6: lookup("AAAA"),
          resolveCname: async (name) => {
            const target = aliases.get(name);

            return target ? [target] : await missing();
          },
        }),
        projectReadback: {
          readAttachment: async () => ({ kind: "not_attached" }),
        },
      },
    });

    await expect(answer).resolves.toMatchObject({
      status: 503,
      code: "DNS_LOOKUP_FAILED",
    });
    expect(rpc).not.toHaveBeenCalled();
  },
);
