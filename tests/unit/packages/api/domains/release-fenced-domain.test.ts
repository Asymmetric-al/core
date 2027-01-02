import { expect, test, vi } from "vitest";

import { releaseFencedDomain } from "../../../../../packages/api/src/domains/lifecycle-service";
import { createManualAttachmentReadbackPort } from "../../../../../packages/api/src/domains/ports";

import type { DnsAddressLookup } from "../../../../../packages/api/src/domains/ports";

const NONE: DnsAddressLookup = { a: [], aaaa: [], cname: [] };
const HOSTING: DnsAddressLookup = { ...NONE, a: ["198.51.100.7"] };

function release(
  found: DnsAddressLookup,
  options: {
    host?: string;
    platform?: DnsAddressLookup;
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
          resolveAddress: async (name) =>
            name === host ? found : (options.platform ?? HOSTING),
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
