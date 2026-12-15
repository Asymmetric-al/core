import { ClientRequest, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { PassThrough } from "node:stream";

import { assert, describe, expect, it } from "vitest";

import {
  createDefaultProbeTransportPort,
  createNodeProbeLookup,
} from "../../../../../packages/api/src/domains/ports";
import type {
  ProbeHttpsRequestFn,
  ProbeLookupFn,
} from "../../../../../packages/api/src/domains/ports";

import type { RequestOptions } from "node:https";
import type { TLSSocket } from "node:tls";

const HOST = "hope-missions.org";

const PUBLIC: ProbeLookupFn = async () => [
  { address: "76.76.21.21", family: 4 },
];

function fakeRequest(answer: {
  statusCode: number;
  headers?: IncomingMessage["headers"];
  tlsAuthorized?: boolean;
  certCn?: string;
}) {
  const calls: RequestOptions[] = [];
  const written: string[] = [];

  const fn: ProbeHttpsRequestFn = (options, callback) => {
    calls.push(options);

    const req = new ClientRequest({
      createConnection: () => new PassThrough(),
    });

    req.destroy = () => req;
    req.write = (chunk) => {
      written.push(String(chunk));

      return true;
    };

    req.end = () => {
      queueMicrotask(() => {
        const res = new IncomingMessage(new Socket());
        res.statusCode = answer.statusCode;
        res.headers = answer.headers ?? {};
        Object.defineProperty(res, "socket", {
          value: {
            authorized: answer.tlsAuthorized ?? true,
            getPeerCertificate: () => ({
              subject: { CN: answer.certCn ?? HOST },
              subjectaltname: `DNS:${answer.certCn ?? HOST}`,
            }),
          } as unknown as TLSSocket,
        });
        res.destroy = () => res;
        res.resume = () => res;
        callback?.(res);
        queueMicrotask(() => {
          res.emit("end");
        });
      });

      return req;
    };

    return req;
  };

  return { fn, calls, written };
}

describe("the refusal request on a website origin (AL-2671 N5 part 2 PR 1b, test 8)", () => {
  it("sends the method to the pinned public address with the TLS name checked, no credentials and no redirect followed, and reads status, Cache-Control, Set-Cookie and Location", async () => {
    const request = fakeRequest({
      statusCode: 404,
      headers: { "cache-control": "no-store" },
    });

    const port = createDefaultProbeTransportPort({
      lookup: PUBLIC,
      request: request.fn,
    });

    const answer = await port.probeRefusal({
      url: `https://${HOST}/api/auth/sign-in`,
      host: HOST,
      method: "POST",
    });

    expect(answer).toEqual({
      kind: "answered",
      status: 404,
      cacheControl: "no-store",
      setCookieCount: 0,
      location: null,
    });
    const options = request.calls[0];
    assert.isDefined(options);
    expect(options.method).toBe("POST");
    expect(options.path).toBe("/api/auth/sign-in");
    expect(options.servername).toBe(HOST);
    expect(options.rejectUnauthorized).toBe(true);

    const headers = Object.keys(options.headers ?? {}).map((name) =>
      name.toLowerCase(),
    );

    expect(headers).not.toContain("cookie");
    expect(headers).not.toContain("authorization");
    expect(request.calls).toHaveLength(1);
  });

  it("starts no request once the check's deadline has passed while the address was being resolved, for the refusal and for the signed probe", async () => {
    const request = fakeRequest({ statusCode: 404 });
    const deadline = new AbortController();

    const slowLookup: ProbeLookupFn = async () => {
      deadline.abort();

      return [{ address: "76.76.21.21", family: 4 }];
    };

    const port = createDefaultProbeTransportPort({
      lookup: slowLookup,
      request: request.fn,
    });

    const refusal = await port.probeRefusal({
      url: `https://${HOST}/login`,
      host: HOST,
      method: "GET",
      signal: deadline.signal,
    });

    const signed = await port.fetchSignedProbe({
      url: `https://${HOST}/_asym/domain-probe`,
      host: HOST,
      probeHeader: "v1.probe",
      signal: deadline.signal,
    });

    expect(request.calls).toEqual([]);
    expect(refusal.kind).toBe("failed");
    expect(signed.ok).toBe(false);
  });

  it("counts every Set-Cookie and keeps a redirect's Location without following it", async () => {
    const request = fakeRequest({
      statusCode: 307,
      headers: {
        location: "/login?next=%2F",
        "set-cookie": ["a=1; Path=/", "b=2; Path=/"],
      },
    });

    const port = createDefaultProbeTransportPort({
      lookup: PUBLIC,
      request: request.fn,
    });

    const answer = await port.probeRefusal({
      url: `https://${HOST}/login`,
      host: HOST,
      method: "GET",
    });

    expect(answer).toEqual({
      kind: "answered",
      status: 307,
      cacheControl: null,
      setCookieCount: 2,
      location: "/login?next=%2F",
    });
    expect(request.calls).toHaveLength(1);
  });

  it("a lookup that throws is an outage, not an answer, and sends nothing", async () => {
    const request = fakeRequest({ statusCode: 404 });

    const port = createDefaultProbeTransportPort({
      lookup: async () => {
        throw Object.assign(new Error("SERVFAIL"), { code: "ESERVFAIL" });
      },
      request: request.fn,
    });

    await expect(
      port.probeRefusal({
        url: `https://${HOST}/login`,
        host: HOST,
        method: "GET",
      }),
    ).resolves.toEqual({ kind: "lookup_outage" });
    expect(request.calls).toHaveLength(0);
  });

  it("a name that resolves to a non-public address fails without sending anything", async () => {
    const request = fakeRequest({ statusCode: 404 });

    const port = createDefaultProbeTransportPort({
      lookup: async () => [{ address: "10.0.0.5", family: 4 }],
      request: request.fn,
    });

    const answer = await port.probeRefusal({
      url: `https://${HOST}/login`,
      host: HOST,
      method: "GET",
    });

    expect(answer.kind).toBe("failed");
    expect(request.calls).toHaveLength(0);
  });

  it("a certificate that does not name the host fails", async () => {
    const request = fakeRequest({ statusCode: 404, certCn: "other.example" });

    const port = createDefaultProbeTransportPort({
      lookup: PUBLIC,
      request: request.fn,
    });

    const answer = await port.probeRefusal({
      url: `https://${HOST}/login`,
      host: HOST,
      method: "GET",
    });

    expect(answer.kind).toBe("failed");
  });

  it("the signed probe reports a lookup that throws as an outage", async () => {
    const request = fakeRequest({ statusCode: 200 });

    const port = createDefaultProbeTransportPort({
      lookup: async () => {
        throw Object.assign(new Error("SERVFAIL"), { code: "ESERVFAIL" });
      },
      request: request.fn,
    });

    const answer = await port.fetchSignedProbe({
      url: `https://${HOST}/_asym/domain-probe`,
      host: HOST,
      probeHeader: "v1.x",
    });

    expect(answer).toMatchObject({ ok: false, outage: true });
  });

  it.each(["ENOTFOUND", "ENODATA"])(
    "a name the node lookup answers with %s has no address, so the refusal request fails as recorded evidence and sends nothing",
    async (code) => {
      const request = fakeRequest({ statusCode: 404 });

      const port = createDefaultProbeTransportPort({
        lookup: createNodeProbeLookup(async () => {
          throw Object.assign(new Error(code), { code });
        }),
        request: request.fn,
      });

      const answer = await port.probeRefusal({
        url: `https://${HOST}/login`,
        host: HOST,
        method: "GET",
      });

      expect(answer).toEqual({
        kind: "failed",
        reason: "Domain name did not resolve to any IP address.",
      });
      expect(request.calls).toHaveLength(0);
    },
  );

  it.each(["ENOTFOUND", "ENODATA"])(
    "the signed probe reports a name the node lookup answers with %s as a failure, not an outage",
    async (code) => {
      const request = fakeRequest({ statusCode: 200 });

      const port = createDefaultProbeTransportPort({
        lookup: createNodeProbeLookup(async () => {
          throw Object.assign(new Error(code), { code });
        }),
        request: request.fn,
      });

      const answer = await port.fetchSignedProbe({
        url: `https://${HOST}/_asym/domain-probe`,
        host: HOST,
        probeHeader: "v1.x",
      });

      expect(answer).toEqual({
        ok: false,
        reason: "Domain name did not resolve to any IP address.",
      });
      expect(request.calls).toHaveLength(0);
    },
  );

  it("an empty address list from the lookup fails the refusal request as recorded evidence and sends nothing", async () => {
    const request = fakeRequest({ statusCode: 404 });

    const port = createDefaultProbeTransportPort({
      lookup: createNodeProbeLookup(async () => []),
      request: request.fn,
    });

    const answer = await port.probeRefusal({
      url: `https://${HOST}/login`,
      host: HOST,
      method: "GET",
    });

    expect(answer).toEqual({
      kind: "failed",
      reason: "Domain name did not resolve to any IP address.",
    });
    expect(request.calls).toHaveLength(0);
  });

  it("a node lookup that answers EAI_AGAIN is an outage on both the refusal request and the signed probe, and sends nothing", async () => {
    const request = fakeRequest({ statusCode: 404 });

    const port = createDefaultProbeTransportPort({
      lookup: createNodeProbeLookup(async () => {
        throw Object.assign(new Error("EAI_AGAIN"), { code: "EAI_AGAIN" });
      }),
      request: request.fn,
    });

    await expect(
      port.probeRefusal({
        url: `https://${HOST}/login`,
        host: HOST,
        method: "GET",
      }),
    ).resolves.toEqual({ kind: "lookup_outage" });
    await expect(
      port.fetchSignedProbe({
        url: `https://${HOST}/_asym/domain-probe`,
        host: HOST,
        probeHeader: "v1.x",
      }),
    ).resolves.toMatchObject({ ok: false, outage: true });
    expect(request.calls).toHaveLength(0);
  });

  it("a lookup that does not answer within the probe timeout is an outage, and sends nothing", async () => {
    const request = fakeRequest({ statusCode: 404 });

    const port = createDefaultProbeTransportPort({
      lookup: () => new Promise(() => {}),
      request: request.fn,
      timeoutMs: 20,
    });

    await expect(
      port.probeRefusal({
        url: `https://${HOST}/login`,
        host: HOST,
        method: "GET",
      }),
    ).resolves.toEqual({ kind: "lookup_outage" });
    expect(request.calls).toHaveLength(0);
  });

  it("has no staff sign-in page check", () => {
    const port = createDefaultProbeTransportPort({ lookup: PUBLIC });
    expect("checkStaffSignInPage" in port).toBe(false);
  });
});
