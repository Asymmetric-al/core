import {
  assert,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { RESEND_LIMITS } from "../../../../packages/email/constants";
import { readReceivingDomain } from "../../../../packages/email/resend";

import type { JsonObject } from "@asym/database/types";

const KEY = "re_local_receiving_fixture";
const NAME = "support.example.org";
const MAIL_SERVER = "inbound.example.test";

const requests = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();

const mx = (changes: JsonObject = {}) => ({
  record: "Receiving",
  name: "support",
  value: MAIL_SERVER,
  type: "MX",
  ttl: "Auto",
  status: "verified",
  priority: 10,
  ...changes,
});

const spf = (changes: JsonObject = {}) => ({
  record: "SPF",
  name: "send.support",
  value: "feedback.example.test",
  type: "MX",
  ttl: "Auto",
  status: "failed",
  priority: 10,
  ...changes,
});

const domain = (changes: JsonObject = {}) => ({
  object: "domain",
  id: "domain_1",
  name: NAME,
  status: "partially_verified",
  created_at: "2026-12-20T12:00:00.000Z",
  region: "us-east-1",
  capabilities: { sending: "enabled", receiving: "enabled" },
  records: [spf(), mx()],
  ...changes,
});

const page = (rows: JsonObject[], hasMore = false) =>
  Response.json({ object: "list", has_more: hasMore, data: rows });

const refusal = (statusCode: number, name: string) =>
  Response.json(
    { statusCode, name, message: "The provider said no." },
    { status: statusCode },
  );

function serve(account: JsonObject[], details: JsonObject = domain()) {
  requests.mockImplementation(async (url) => {
    if (url.pathname !== "/domains") {
      return Response.json(details);
    }

    const after = url.searchParams.get("after");
    const start = after ? account.findIndex(({ id }) => id === after) + 1 : 0;

    return page(
      account.slice(start, start + 100),
      start + 100 < account.length,
    );
  });
}

const read = (name = NAME) => readReceivingDomain(KEY, name);

const paths = () =>
  requests.mock.calls.map(([url]) => `${url.pathname}${url.search}`);

const others = (count: number, from = 0) =>
  Array.from({ length: count }, (_, index) => ({
    id: `other_${from + index}`,
    name: `other-${from + index}.example.org`,
  }));

beforeEach(() => {
  requests.mockReset();
  vi.spyOn(console, "error").mockReturnValue();
  vi.stubGlobal(
    "fetch",
    async (input: string, init: RequestInit) =>
      await requests(new URL(input), init),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reading one receiving domain", () => {
  it("lists, then reads that one domain, and changes nothing", async () => {
    serve([{ id: "domain_1", name: NAME }]);

    await expect(read()).resolves.toStrictEqual({
      outcome: "read",
      domain: {
        name: NAME,
        state: "ready",
        server: MAIL_SERVER,
        records: [
          {
            type: "MX",
            name: "support",
            value: MAIL_SERVER,
            priority: 10,
            status: "verified",
          },
        ],
      },
    });
    expect(paths()).toEqual(["/domains?limit=100", "/domains/domain_1"]);

    for (const [url, init] of requests.mock.calls) {
      expect(url.origin).toBe("https://api.resend.com");
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect(new Headers(init.headers).get("authorization")).toBe(
        `Bearer ${KEY}`,
      );
    }
  });

  it("reads the label that Resend documents for the same record", async () => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ records: [mx({ record: "Receiving MX" })] }),
    );

    await expect(read()).resolves.toMatchObject({
      outcome: "read",
      domain: { state: "ready", server: MAIL_SERVER },
    });
  });

  it("stops at the page that names the domain", async () => {
    serve([
      ...others(120),
      { id: "domain_1", name: NAME },
      ...others(200, 120),
    ]);

    await expect(read()).resolves.toMatchObject({ outcome: "read" });
    expect(paths()).toEqual([
      "/domains?limit=100",
      "/domains?limit=100&after=other_99",
      "/domains/domain_1",
    ]);
  });

  it("finds an international name in either of its forms", async () => {
    serve(
      [{ id: "domain_1", name: "MÜNCHEN.example.org" }],
      domain({ name: "MÜNCHEN.example.org" }),
    );

    await expect(read("xn--mnchen-3ya.example.org")).resolves.toMatchObject({
      outcome: "read",
      domain: { name: "xn--mnchen-3ya.example.org" },
    });
  });

  it("does not take a domain above, below or beside it", async () => {
    serve([
      { id: "above", name: "example.org" },
      { id: "below", name: `mail.${NAME}` },
      { id: "beside", name: `my-${NAME}` },
    ]);

    await expect(read()).resolves.toStrictEqual({ outcome: "missing" });
    expect(paths()).toEqual(["/domains?limit=100"]);
  });

  it("says that receiving is off for the domain", async () => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ capabilities: { sending: "enabled", receiving: "disabled" } }),
    );

    await expect(read()).resolves.toStrictEqual({ outcome: "not_receiving" });
  });
});

describe("the state of a receiving domain", () => {
  it.each([
    ["verified", "ready"],
    ["pending", "pending"],
    ["not_started", "pending"],
    ["a_new_word", "pending"],
    ["failed", "failed"],
    ["temporary_failure", "failed"],
  ])("a record that Resend calls %s makes it %s", async (status, state) => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ status: "verified", records: [mx({ status })] }),
    );

    await expect(read()).resolves.toMatchObject({
      outcome: "read",
      domain: { state, records: [{ status }] },
    });
  });

  it("is ready only when every receiving record is", async () => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ records: [mx(), mx({ priority: 20, status: "pending" })] }),
    );

    await expect(read()).resolves.toMatchObject({
      domain: { state: "pending" },
    });
  });

  it("names the mail server without its closing dot or capitals", async () => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ records: [mx({ value: "Inbound.Example.test." })] }),
    );

    await expect(read()).resolves.toMatchObject({
      domain: {
        server: MAIL_SERVER,
        records: [{ value: "Inbound.Example.test." }],
      },
    });
  });

  it("names no server when the records point to two", async () => {
    serve(
      [{ id: "domain_1", name: NAME }],
      domain({ records: [mx(), mx({ value: "other.example.test" })] }),
    );

    await expect(read()).resolves.toMatchObject({ domain: { server: null } });
  });
});

describe("an answer that settles nothing", () => {
  it.each([
    ["nothing", {}],
    ["another domain", domain({ name: "other.example.org" })],
    ["another id", domain({ id: "domain_2" })],
    ["no capabilities", domain({ capabilities: null })],
    [
      "a capability it does not know",
      domain({ capabilities: { receiving: "beta" } }),
    ],
    ["no receiving record", domain({ records: [spf()] })],
    [
      "a receiving record without a value",
      domain({ records: [mx({ value: "" })] }),
    ],
    [
      "a receiving record of another type",
      domain({ records: [mx({ type: "TXT" })] }),
    ],
    [
      "a receiving record without a status",
      domain({ records: [mx({ status: null })] }),
    ],
  ])("is %s", async (_name, details) => {
    serve([{ id: "domain_1", name: NAME }], details);

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
  });

  it.each<[string, JsonObject]>([
    ["nothing", {}],
    ["no rows", { object: "list", has_more: false, data: null }],
    ["rows of another kind", { object: "list", has_more: false, data: [7] }],
    ["no word on whether it goes on", { object: "list", data: [] }],
    ["an unclear one", { object: "list", has_more: "no", data: [] }],
  ])("is a list with %s", async (_name, list) => {
    requests.mockImplementation(async () => Response.json(list));

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
    expect(requests).toHaveBeenCalledOnce();
  });

  it.each([401, 403, 404])(
    "is a page with the status %i that Resend did not write",
    async (status) => {
      const foreign = () =>
        new Response("<html>Not here</html>", {
          status,
          headers: { "content-type": "text/html" },
        });

      requests.mockImplementation(async () => foreign());
      await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });

      requests.mockResolvedValueOnce(page([{ id: "domain_1", name: NAME }]));
      await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
      expect(requests).toHaveBeenCalledTimes(3);
    },
  );

  it("is a list that goes on after the last page we read", async () => {
    serve(others((RESEND_LIMITS.maxDomainListPages + 1) * 100));

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
    expect(requests).toHaveBeenCalledTimes(RESEND_LIMITS.maxDomainListPages);
  });

  it.each([
    ["a key that only sends", 401, "restricted_api_key", "key_sends_only"],
    ["a key that is not active", 403, "restricted_api_key", "key_refused"],
    ["a key it does not know", 403, "invalid_api_key", "key_refused"],
    ["a key without the right", 403, "invalid_access", "key_refused"],
    ["no key", 401, "missing_api_key", "key_refused"],
    ["too many requests", 429, "rate_limit_exceeded", "unavailable"],
    ["a failure", 500, "application_error", "unavailable"],
    ["a gone domain", 404, "not_found", "unavailable"],
  ])("tells %s apart", async (_name, status, name, outcome) => {
    requests.mockImplementation(async () => refusal(status, name));

    await expect(read()).resolves.toStrictEqual({ outcome });
    expect(requests).toHaveBeenCalledOnce();
  });

  it("is a domain that went away between the two requests", async () => {
    requests.mockResolvedValueOnce(page([{ id: "domain_1", name: NAME }]));
    requests.mockResolvedValueOnce(refusal(404, "not_found"));

    await expect(read()).resolves.toStrictEqual({ outcome: "missing" });
  });

  it("is a connection that breaks", async () => {
    requests.mockRejectedValue(new TypeError("fetch failed"));

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
  });

  it("has one time limit for both requests together", async () => {
    const limit = new AbortController();

    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);

    serve([{ id: "domain_1", name: NAME }]);

    await read();

    expect(timeout).toHaveBeenCalledExactlyOnceWith(
      RESEND_LIMITS.requestTimeoutMs,
    );
    expect(requests.mock.calls.map(([, init]) => init.signal)).toEqual([
      limit.signal,
      limit.signal,
    ]);
  });

  it("never shows the key, not even in the server log", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue();
    requests.mockImplementation(async () => refusal(500, "application_error"));

    const answer = await read();

    assert.isDefined(answer);
    expect(JSON.stringify([answer, log.mock.calls])).not.toContain(KEY);
  });
});
