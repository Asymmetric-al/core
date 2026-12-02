import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  DOMAIN_PROBE_DIGEST_HEADER,
  DOMAIN_PROBE_HEADER,
} from "../../../../../packages/auth/domain-probe";
import {
  MAX_PROBE_BODY_BYTES,
  createDefaultProbeTransportPort,
  createManualAttachmentReadbackPort,
  createNodeDnsPort,
  isPublicIpAddress,
  type ProbeHttpsRequestFn,
  type ProbeLookupFn,
} from "../../../../../packages/api/src/domains/ports";

import type { ClientRequest, IncomingMessage } from "node:http";
import type { RequestOptions } from "node:https";
import type { TLSSocket } from "node:tls";

function makeFakeHttpsRequest(
  behavior: (
    options: RequestOptions,
    onResponse: (res: IncomingMessage) => void,
    req: ClientRequest,
  ) => void,
): {
  fn: ProbeHttpsRequestFn;
  calls: RequestOptions[];
  destroyedRequests: number[];
} {
  const calls: RequestOptions[] = [];
  const destroyedRequests: number[] = [];
  const fn: ProbeHttpsRequestFn = ((
    options: RequestOptions,
    callback?: (res: IncomingMessage) => void,
  ) => {
    const idx = calls.length;
    calls.push(options);
    const req = new EventEmitter() as ClientRequest;
    let destroyed = false;
    req.destroy = ((error?: Error) => {
      if (!destroyed) {
        destroyed = true;
        destroyedRequests.push(idx);
      }
      if (error) {
        req.emit("error", error);
      }
      return req;
    }) as ClientRequest["destroy"];
    req.end = (() => {
      queueMicrotask(() => {
        if (callback) {
          behavior(options, callback, req);
        }
      });
      return req;
    }) as ClientRequest["end"];
    return req;
  }) as ProbeHttpsRequestFn;
  return { fn, calls, destroyedRequests };
}

function makeFakeResponse(input: {
  statusCode: number;
  headers?: Record<string, string>;
  chunks?: Buffer[];
  tlsAuthorized?: boolean;
  certCn?: string;
}): {
  res: IncomingMessage;
  wasDestroyed: () => boolean;
} {
  const res = new EventEmitter() as IncomingMessage;
  let destroyed = false;
  res.statusCode = input.statusCode;
  res.headers = input.headers ?? {};
  const fakeSocket = {
    authorized: input.tlsAuthorized ?? true,
    getPeerCertificate: () =>
      input.certCn
        ? {
            subject: { CN: input.certCn },
            subjectaltname: `DNS:${input.certCn}`,
          }
        : {},
  } as unknown as TLSSocket;
  Object.defineProperty(res, "socket", {
    value: fakeSocket,
    configurable: true,
  });
  res.destroy = (() => {
    destroyed = true;
    return res;
  }) as IncomingMessage["destroy"];
  res.resume = (() => res) as IncomingMessage["resume"];

  queueMicrotask(() => {
    for (const chunk of input.chunks ?? []) {
      if (destroyed) return;
      res.emit("data", chunk);
    }
    if (!destroyed) {
      res.emit("end");
    }
  });

  return { res, wasDestroyed: () => destroyed };
}

describe("R5 domain probe transport: single public resolution, pinned address, bounded body", () => {
  it("classifies every refused IPv4, IPv6, and IPv4-mapped range as non-public while admitting public addresses", () => {
    const refused = [
      "127.0.0.1",
      "127.255.255.254",
      "10.0.0.5",
      "10.255.255.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "0.0.0.0",
      "0.1.2.3",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "febf::1",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.5",
      "::ffff:172.16.0.1",
      "::ffff:192.168.1.1",
      "::ffff:169.254.169.254",
      "::ffff:100.64.0.1",
      "::ffff:0.0.0.0",
      "::ffff:224.0.0.1",
      "not-an-ip",
      "",
    ];
    for (const ip of refused) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }

    const admitted = [
      "76.76.21.21",
      "93.184.216.34",
      "1.1.1.1",
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "2606:4700::6810:85e5",
      "2001:4860:4860::8888",
    ];
    for (const ip of admitted) {
      expect(isPublicIpAddress(ip), ip).toBe(true);
    }
  });

  it("A7: allows only global unicast addresses outside every IANA IPv4 and IPv6 special-purpose range", () => {
    const specialPurposeRanges: ReadonlyArray<readonly [string, string]> = [
      ["IPv4 this network 0.0.0.0/8", "0.10.20.30"],
      ["IPv4 private 10.0.0.0/8", "10.1.2.3"],
      ["IPv4 CGNAT 100.64.0.0/10", "100.64.1.1"],
      ["IPv4 loopback 127.0.0.0/8", "127.0.0.1"],
      ["IPv4 link-local 169.254.0.0/16", "169.254.169.254"],
      ["IPv4 private 172.16.0.0/12", "172.20.0.1"],
      ["IPv4 IETF protocol 192.0.0.0/24", "192.0.0.8"],
      ["IPv4 TEST-NET-1 192.0.2.0/24", "192.0.2.1"],
      ["IPv4 AS112-v4 192.31.196.0/24", "192.31.196.1"],
      ["IPv4 AMT 192.52.193.0/24", "192.52.193.1"],
      ["IPv4 deprecated 6to4 relay 192.88.99.0/24", "192.88.99.1"],
      ["IPv4 private 192.168.0.0/16", "192.168.1.1"],
      ["IPv4 Direct Delegation AS112 192.175.48.0/24", "192.175.48.1"],
      ["IPv4 benchmarking 198.18.0.0/15", "198.18.0.1"],
      ["IPv4 TEST-NET-2 198.51.100.0/24", "198.51.100.1"],
      ["IPv4 TEST-NET-3 203.0.113.0/24", "203.0.113.1"],
      ["IPv4 multicast 224.0.0.0/4", "224.0.0.1"],
      ["IPv4 reserved 240.0.0.0/4", "240.0.0.1"],
      ["IPv4 limited broadcast 255.255.255.255/32", "255.255.255.255"],
      ["IPv6 unspecified ::/128", "::"],
      ["IPv6 loopback ::1/128", "::1"],
      ["IPv6 IPv4-mapped ::ffff:0:0/96 (private)", "::ffff:10.0.0.1"],
      ["IPv6 IPv4-mapped ::ffff:0:0/96 (public)", "::ffff:76.76.21.21"],
      ["IPv6 IPv4-compatible ::/96", "::76.76.21.21"],
      ["IPv6 IPv4-translated 64:ff9b::/96", "64:ff9b::76.76.21.21"],
      ["IPv6 local-use NAT64 64:ff9b:1::/48", "64:ff9b:1::1"],
      ["IPv6 discard-only 100::/64", "100::1"],
      ["IPv6 Teredo 2001::/32", "2001:0:4136:e378:8000:63bf:3fff:fdd2"],
      ["IPv6 PCP anycast 2001:1::1/128", "2001:1::1"],
      ["IPv6 TURN anycast 2001:1::2/128", "2001:1::2"],
      ["IPv6 Dummy prefix 2001:1::3/128", "2001:1::3"],
      ["IPv6 benchmarking 2001:2::/48", "2001:2::1"],
      ["IPv6 AMT 2001:3::/32", "2001:3::1"],
      ["IPv6 AS112-v6 2001:4:112::/48", "2001:4:112::1"],
      ["IPv6 ORCHID 2001:10::/28", "2001:10::1"],
      ["IPv6 ORCHIDv2 2001:20::/28", "2001:20::1"],
      ["IPv6 Drone Remote ID 2001:30::/28", "2001:30::1"],
      ["IPv6 documentation RFC 3849 2001:db8::/32", "2001:db8::1"],
      ["IPv6 6to4 2002::/16 (private embedded)", "2002:0a00:0001::1"],
      ["IPv6 6to4 2002::/16 (public embedded)", "2002:4c4c:1515::1"],
      ["IPv6 Direct Delegation AS112 2620:4f:8000::/48", "2620:4f:8000::1"],
      ["IPv6 documentation RFC 9637 3fff::/20", "3fff::1"],
      ["IPv6 documentation RFC 9637 upper 3fff:0fff::1", "3fff:fff::1"],
      ["IPv6 SRv6 SID 5f00::/16", "5f00::1"],
      ["IPv6 unallocated non-global 4000::/3", "4000::1"],
      ["IPv6 unallocated non-global 8000::/3", "8000::1"],
      ["IPv6 ULA fc00::/7", "fd00::1"],
      ["IPv6 link-local fe80::/10", "fe80::1"],
      ["IPv6 deprecated site-local fec0::/10", "fec0::1"],
      ["IPv6 multicast ff00::/8", "ff02::1"],
    ];

    for (const [label, ip] of specialPurposeRanges) {
      expect(isPublicIpAddress(ip), `${label} (${ip})`).toBe(false);
    }

    const allowedGlobalUnicast = [
      "1.1.1.1",
      "76.76.21.21",
      "93.184.216.34",
      "192.31.195.254",
      "192.31.197.1",
      "2001:4860:4860::8888",
      "2606:4700::6810:85e5",
      "2a00:1450:4001::1",
      "3ffe:ffff::1",
    ];
    for (const ip of allowedGlobalUnicast) {
      expect(isPublicIpAddress(ip), `global unicast ${ip}`).toBe(true);
    }
  });

  it("refuses every non-public resolved address without opening a connection", async () => {
    const refusedCases: Array<{ address: string; family: 4 | 6 }> = [
      { address: "127.0.0.1", family: 4 },
      { address: "10.0.0.5", family: 4 },
      { address: "172.16.4.2", family: 4 },
      { address: "192.168.0.10", family: 4 },
      { address: "169.254.169.254", family: 4 },
      { address: "100.64.0.9", family: 4 },
      { address: "0.0.0.0", family: 4 },
      { address: "224.0.0.1", family: 4 },
      { address: "::1", family: 6 },
      { address: "::", family: 6 },
      { address: "fc00::1", family: 6 },
      { address: "fd00::5", family: 6 },
      { address: "fe80::1", family: 6 },
      { address: "ff02::1", family: 6 },
      { address: "::ffff:127.0.0.1", family: 6 },
      { address: "::ffff:10.0.0.5", family: 6 },
      { address: "::ffff:169.254.169.254", family: 6 },
      { address: "::ffff:100.64.0.1", family: 6 },
    ];

    for (const entry of refusedCases) {
      const lookup = vi.fn<ProbeLookupFn>(async () => [entry]);
      const fake = makeFakeHttpsRequest(() => {
        throw new Error("should never open a socket for non-public address");
      });
      const port = createDefaultProbeTransportPort({
        lookup,
        request: fake.fn,
      });

      const probe = await port.fetchSignedProbe({
        url: "https://hope-missions.org/_asym/domain-probe",
        host: "hope-missions.org",
        probeHeader: "signed-probe-token",
      });
      expect(probe.ok, entry.address).toBe(false);
      if (!probe.ok) {
        expect(probe.reason.length).toBeGreaterThan(0);
      }
      expect(fake.calls).toHaveLength(0);

      const login = await port.checkStaffSignInPage({
        url: "https://hope-missions.org/admin/login",
        host: "hope-missions.org",
      });
      expect(login.ok, entry.address).toBe(false);
      expect(fake.calls).toHaveLength(0);
    }
  });

  it("refuses when a single lookup returns both a public and a non-public address, and resolves only once on valid public lookup", async () => {
    const mixedLookup = vi.fn<ProbeLookupFn>(async () => [
      { address: "76.76.21.21", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ]);
    const fakeMixed = makeFakeHttpsRequest(() => {
      throw new Error("should not connect when any answer is non-public");
    });
    const mixedPort = createDefaultProbeTransportPort({
      lookup: mixedLookup,
      request: fakeMixed.fn,
    });
    const mixedAnswer = await mixedPort.fetchSignedProbe({
      url: "https://hope-missions.org/_asym/domain-probe",
      host: "hope-missions.org",
      probeHeader: "signed-probe",
    });
    expect(mixedAnswer.ok).toBe(false);
    expect(mixedLookup).toHaveBeenCalledTimes(1);
    expect(fakeMixed.calls).toHaveLength(0);

    let lookupCount = 0;
    const rebindingLookup = vi.fn<ProbeLookupFn>(async () => {
      lookupCount += 1;
      if (lookupCount === 1) {
        return [{ address: "76.76.21.21", family: 4 }];
      }
      return [{ address: "127.0.0.1", family: 4 }];
    });

    const expectedDigest = "a".repeat(64);
    let pinnedAll: unknown = null;
    let pinnedSingle: unknown = null;

    const fakePinned = makeFakeHttpsRequest((options, onResponse) => {
      expect(options.servername).toBe("hope-missions.org");
      expect(options.rejectUnauthorized).toBe(true);
      expect(options.agent).toBe(false);
      expect(
        (options.headers as Record<string, string>)[DOMAIN_PROBE_HEADER],
      ).toBe("signed-probe");
      expect(typeof options.lookup).toBe("function");

      options.lookup!(
        "hope-missions.org",
        { all: true } as never,
        ((err: NodeJS.ErrnoException | null, addresses: unknown) => {
          expect(err).toBeNull();
          pinnedAll = addresses;
        }) as never,
      );
      options.lookup!(
        "hope-missions.org",
        {} as never,
        ((
          err: NodeJS.ErrnoException | null,
          address: string,
          family: number,
        ) => {
          expect(err).toBeNull();
          pinnedSingle = { address, family };
        }) as never,
      );

      const { res } = makeFakeResponse({
        statusCode: 200,
        headers: { [DOMAIN_PROBE_DIGEST_HEADER]: expectedDigest },
        chunks: [Buffer.from(JSON.stringify({ digest: expectedDigest }))],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      onResponse(res);
    });

    const pinnedPort = createDefaultProbeTransportPort({
      lookup: rebindingLookup,
      request: fakePinned.fn,
    });
    const okAnswer = await pinnedPort.fetchSignedProbe({
      url: "https://hope-missions.org/_asym/domain-probe",
      host: "hope-missions.org",
      probeHeader: "signed-probe",
    });

    expect(rebindingLookup).toHaveBeenCalledTimes(1);
    expect(pinnedAll).toEqual([{ address: "76.76.21.21", family: 4 }]);
    expect(pinnedSingle).toEqual({ address: "76.76.21.21", family: 4 });
    expect(okAnswer).toEqual({
      ok: true,
      status: 200,
      digest: expectedDigest,
      tlsValid: true,
      tlsHostMatched: true,
    });
  });

  it("drops an oversized streaming response body and never follows redirects", async () => {
    const lookup = vi.fn<ProbeLookupFn>(async () => [
      { address: "76.76.21.21", family: 4 },
    ]);

    let responseDestroyed = false;
    const fakeBig = makeFakeHttpsRequest((_options, onResponse) => {
      const { res, wasDestroyed } = makeFakeResponse({
        statusCode: 200,
        headers: { [DOMAIN_PROBE_DIGEST_HEADER]: "b".repeat(64) },
        chunks: [
          Buffer.alloc(MAX_PROBE_BODY_BYTES, 0x61),
          Buffer.from("overflow"),
        ],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      const origDestroy = res.destroy.bind(res);
      res.destroy = (() => {
        responseDestroyed = true;
        return origDestroy();
      }) as IncomingMessage["destroy"];
      onResponse(res);
      queueMicrotask(() => {
        if (wasDestroyed()) responseDestroyed = true;
      });
    });

    const bigPort = createDefaultProbeTransportPort({
      lookup,
      request: fakeBig.fn,
    });
    const bigAnswer = await bigPort.fetchSignedProbe({
      url: "https://hope-missions.org/_asym/domain-probe",
      host: "hope-missions.org",
      probeHeader: "signed-probe",
    });
    expect(bigAnswer.ok).toBe(false);
    expect(responseDestroyed).toBe(true);
    expect(fakeBig.destroyedRequests).toEqual([0]);

    const fakeRedirect = makeFakeHttpsRequest((_options, onResponse) => {
      const { res } = makeFakeResponse({
        statusCode: 302,
        headers: { location: "https://127.0.0.1/secret" },
        chunks: [],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      onResponse(res);
    });
    const redirectPort = createDefaultProbeTransportPort({
      lookup,
      request: fakeRedirect.fn,
    });
    const redirectAnswer = await redirectPort.fetchSignedProbe({
      url: "https://hope-missions.org/_asym/domain-probe",
      host: "hope-missions.org",
      probeHeader: "signed-probe",
    });
    expect(fakeRedirect.calls).toHaveLength(1);
    expect(redirectAnswer).toMatchObject({
      ok: true,
      status: 302,
      digest: null,
    });
  });

  it("R6(b): default manual attachment readback port never fabricates a hosting provider projectId", async () => {
    const readback = createManualAttachmentReadbackPort();
    const answer = await readback.readAttachment("hope-missions.org", "donor");
    expect(answer).toEqual({ kind: "manual_operator_record" });
    expect("projectId" in answer).toBe(false);
  });

  it("A10: checkStaffSignInPage refuses a bare 200 without Core's admin login HTML marker and accepts Core's staff login page", async () => {
    const lookup = vi.fn<ProbeLookupFn>(async () => [
      { address: "76.76.21.21", family: 4 },
    ]);

    const fakeBare200 = makeFakeHttpsRequest((_options, onResponse) => {
      const { res } = makeFakeResponse({
        statusCode: 200,
        headers: { "content-type": "text/plain" },
        chunks: [Buffer.from("ok")],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      onResponse(res);
    });
    const barePort = createDefaultProbeTransportPort({
      lookup,
      request: fakeBare200.fn,
    });
    const bareResult = await barePort.checkStaffSignInPage({
      url: "https://hope-missions.org/admin/login",
      host: "hope-missions.org",
    });
    expect(bareResult.ok).toBe(false);

    const fakeThirdPartyHtml = makeFakeHttpsRequest((_options, onResponse) => {
      const { res } = makeFakeResponse({
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        chunks: [
          Buffer.from(
            "<html><head><title>Other Site</title></head><body>Hello</body></html>",
          ),
        ],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      onResponse(res);
    });
    const thirdPartyPort = createDefaultProbeTransportPort({
      lookup,
      request: fakeThirdPartyHtml.fn,
    });
    const thirdPartyResult = await thirdPartyPort.checkStaffSignInPage({
      url: "https://hope-missions.org/admin/login",
      host: "hope-missions.org",
    });
    expect(thirdPartyResult.ok).toBe(false);

    const fakeCoreLogin = makeFakeHttpsRequest((_options, onResponse) => {
      const { res } = makeFakeResponse({
        statusCode: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        chunks: [
          Buffer.from(
            '<!doctype html><html><head><meta name="description" content="Sign in to the admin portal."/><meta name="asym-surface" content="admin-login"/></head><body>Sign in</body></html>',
          ),
        ],
        tlsAuthorized: true,
        certCn: "hope-missions.org",
      });
      onResponse(res);
    });
    const corePort = createDefaultProbeTransportPort({
      lookup,
      request: fakeCoreLogin.fn,
    });
    const coreResult = await corePort.checkStaffSignInPage({
      url: "https://hope-missions.org/admin/login",
      host: "hope-missions.org",
    });
    expect(coreResult).toEqual({ ok: true, status: 200 });
  });

  it("B5: createNodeDnsPort returns empty only on ENODATA/ENOTFOUND and rejects on resolver errors like ETIMEOUT or ESERVFAIL", async () => {
    const enodata = () =>
      Promise.reject(Object.assign(new Error("ENODATA"), { code: "ENODATA" }));
    const enotfound = () =>
      Promise.reject(
        Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }),
      );
    const etimeout = () =>
      Promise.reject(
        Object.assign(new Error("ETIMEOUT"), { code: "ETIMEOUT" }),
      );

    const missingPort = createNodeDnsPort({
      resolveTxt: enotfound,
      resolve4: enodata,
      resolve6: enotfound,
      resolveCname: enodata,
    });
    expect(
      await missingPort.resolveTxt("_asym-verify.hope-missions.org"),
    ).toEqual([]);
    expect(await missingPort.resolveAddress("hope-missions.org")).toEqual({
      a: [],
      aaaa: [],
      cname: [],
    });

    const failingPort = createNodeDnsPort({
      resolveTxt: etimeout,
      resolve4: etimeout,
      resolve6: enodata,
      resolveCname: enodata,
    });
    await expect(
      failingPort.resolveTxt("_asym-verify.hope-missions.org"),
    ).rejects.toMatchObject({ code: "ETIMEOUT" });
    await expect(
      failingPort.resolveAddress("hope-missions.org"),
    ).rejects.toMatchObject({ code: "ETIMEOUT" });
  });
});
