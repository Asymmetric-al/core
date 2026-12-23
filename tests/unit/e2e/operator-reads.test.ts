import { describe, expect, it, vi } from "vitest";

import {
  operatorDocumentProblems,
  readFailedRequest,
  readFinishedResponse,
} from "../../e2e/helpers/operator-reads";
import type { Read } from "../../e2e/helpers/operator-reads";

const ROUTE_DATA = "http://localhost:3130/operator?_rsc=t6mUerBowmZM7s7p";

type FailedRequestOptions = {
  method: string;
  url: string;
  resourceType: string;
  navigation: boolean;
  headers: Record<string, string>;
  failure: string;
};

function failedRequest(
  overrides: Partial<FailedRequestOptions> = {},
): Parameters<typeof readFailedRequest>[1] {
  const options: FailedRequestOptions = {
    method: "GET",
    url: ROUTE_DATA,
    resourceType: "fetch",
    navigation: false,
    headers: { rsc: "1", accept: "*/*", "next-url": "/login" },
    failure: "net::ERR_ABORTED",
    ...overrides,
  };

  return {
    response: async () => ({ status: () => 200 }),
    method: () => options.method,
    url: () => options.url,
    resourceType: () => options.resourceType,
    isNavigationRequest: () => options.navigation,
    headers: () => options.headers,
    allHeaders: async () => ({
      ...options.headers,
      cookie: "sb-auth-token=abc",
      host: "localhost:3130",
    }),
    failure: () => ({ errorText: options.failure }),
  };
}

function replayAnswering(status: number, body = "0:route data") {
  const get = vi.fn(async () => ({
    status: () => status,
    headers: () => ({ "content-type": "text/x-component" }),
    body: async () => Buffer.from(body),
  }));

  return { api: { get }, get };
}

describe("AL-2675 WP2c part 2a, F9: an /operator request the browser dropped", () => {
  it("reads again a route-data fetch the router aborted, with its address and headers, and takes its 200 answer", async () => {
    const { api, get } = replayAnswering(200);

    const read = await readFailedRequest(
      api,
      failedRequest(),
      "GET /operator",
      true,
    );

    expect(read).toMatchObject({ named: true, readAgain: true, reason: "" });
    expect(read.text).toContain("0:route data");
    expect(get).toHaveBeenCalledWith(ROUTE_DATA, {
      headers: { rsc: "1", accept: "*/*", "next-url": "/login" },
      maxRedirects: 0,
    });
  });

  it.each([
    [
      "an aborted document navigation",
      { resourceType: "document", navigation: true, headers: {} },
    ],
    ["a reset connection", { failure: "net::ERR_CONNECTION_RESET" }],
    ["a fetch that is not route data", { headers: { accept: "*/*" } }],
    [
      "an aborted prefetch",
      { headers: { rsc: "1", "next-router-prefetch": "1" } },
    ],
  ] as const)(
    "never reads again %s: it stays unreadable and fails with its path",
    async (_label, overrides) => {
      const { api, get } = replayAnswering(200);

      const read = await readFailedRequest(
        api,
        failedRequest(overrides),
        "GET /operator",
        true,
      );

      expect(read.text).toBeNull();
      expect(read.where).toBe("GET /operator");
      expect(get).not.toHaveBeenCalled();
    },
  );

  it("distinguishes an aborted operator document with no response headers from a reply that still needs inspection", async () => {
    const request = failedRequest({
      navigation: true,
      resourceType: "document",
      headers: {},
    });

    const { api, get } = replayAnswering(200);
    const empty = { ...request, response: async () => null };
    await expect(
      readFailedRequest(api, empty, "GET /operator", true),
    ).resolves.toMatchObject({
      named: true,
      text: null,
      noBrowserResponse: true,
    });

    const withHeaders = failedRequest({
      navigation: true,
      resourceType: "document",
      headers: {},
    });

    await expect(
      readFailedRequest(api, withHeaders, "GET /operator", true),
    ).resolves.not.toHaveProperty("noBrowserResponse");
    expect(get).not.toHaveBeenCalled();
  });

  it.each([307, 404, 500])(
    "counts a re-read answering %i as unreadable, failing with its path",
    async (status) => {
      const { api, get } = replayAnswering(status, "");

      const read = await readFailedRequest(
        api,
        failedRequest(),
        "GET /operator",
        true,
      );

      expect(read.text).toBeNull();
      expect(read.where).toBe("GET /operator");
      expect(read.reason).toContain(String(status));
      expect(get).toHaveBeenCalledExactlyOnceWith(ROUTE_DATA, {
        headers: { rsc: "1", accept: "*/*", "next-url": "/login" },
        maxRedirects: 0,
      });
    },
  );

  it("reads nothing again for a request outside the area", async () => {
    const { api, get } = replayAnswering(200);

    const read = await readFailedRequest(
      api,
      failedRequest({ url: "http://localhost:3130/login?_rsc=x" }),
      "GET /login",
      false,
    );

    expect(read).toMatchObject({ named: false, text: null });
    expect(get).not.toHaveBeenCalled();
  });
});

describe("AL-3537: an admin answer the browser finished", () => {
  const answer = (
    status: number,
    headers: Record<string, string>,
    body: () => Promise<Buffer>,
  ) => ({
    status: () => status,
    url: () => "http://localhost:3130/operator",
    allHeaders: async () => headers,
    body,
  });

  const noBody = (reason: string) => async (): Promise<Buffer> => {
    throw new Error(`response.body: ${reason}`);
  };

  const redirectBody = noBody(
    "Response body is unavailable for redirect responses",
  );

  it.each([
    ["Location", { location: "/login?key=JBSWY3DPEHPK3PXP" }],
    [
      "Set-Cookie",
      { location: "/login", "set-cookie": "key=JBSWY3DPEHPK3PXP; Path=/" },
    ],
  ])(
    "reads a redirect's %s, so a key in it is found, and skips only the body it cannot have",
    async (_name, headers) => {
      const read = await readFinishedResponse(
        answer(307, headers, redirectBody),
        "GET /operator",
        true,
      );

      expect(read).toMatchObject({
        named: true,
        documentStatus: 307,
        reason: "",
      });
      expect(read.text).toContain("key=JBSWY3DPEHPK3PXP");
    },
  );

  it.each([
    ["/login", "sign-in"],
    ["/login?next=%2Foperator", "sign-in"],
    ["http://localhost:3130/login?next=%2Foperator", "sign-in"],
    ["/", "elsewhere"],
    ["/login/help", "elsewhere"],
    ["/login?next=https%3A%2F%2Felsewhere.example", "elsewhere"],
    ["https://elsewhere.example/login", "elsewhere"],
    ["//elsewhere.example/login", "elsewhere"],
  ])("tells that a redirect to %s goes to %s", async (location, redirected) => {
    await expect(
      readFinishedResponse(
        answer(307, { location }, redirectBody),
        "GET /operator",
        true,
      ),
    ).resolves.toMatchObject({ redirected });
  });

  it.each([200, 404])(
    "reads the headers and body of a %i, and leaves it unread when its body cannot be read",
    async (status) => {
      const headers = { "cache-control": "no-store", location: "/login" };

      const read = await readFinishedResponse(
        answer(status, headers, async () => Buffer.from("the page")),
        "GET /operator",
        true,
      );

      expect(read).toMatchObject({ documentStatus: status, reason: "" });
      expect(read).not.toHaveProperty("redirected");
      expect(read.text).toContain("no-store");
      expect(read.text).toContain("the page");

      await expect(
        readFinishedResponse(
          answer(status, headers, noBody("No resource with given identifier")),
          "GET /operator",
          true,
        ),
      ).resolves.toEqual({
        where: "GET /operator",
        named: true,
        text: null,
        reason: "response.body: No resource with given identifier",
      });
    },
  );

  it("leaves a 3xx that redirects nowhere unread, as its missing body is not explained", async () => {
    await expect(
      readFinishedResponse(
        answer(304, { "cache-control": "no-store" }, redirectBody),
        "GET /operator",
        true,
      ),
    ).resolves.toMatchObject({ named: true, text: null });
  });
});

describe("operator document coverage", () => {
  const delivered = (navigation: NonNullable<Read["navigation"]>): Read => ({
    where: "GET /operator",
    named: true,
    text: "document",
    reason: "",
    navigation,
    documentStatus: navigation === "delisting" ? 404 : 200,
  });

  const replies: [Read, Read, Read] = [
    delivered("enrolment"),
    delivered("challenge"),
    delivered("delisting"),
  ];

  const canceled: Read = {
    where: "GET /operator",
    named: true,
    text: null,
    reason: "net::ERR_ABORTED",
    noBrowserResponse: true,
    navigation: "challenge",
  };

  it("permits one canceled document only alongside all three delivered documents", () => {
    expect(operatorDocumentProblems([...replies, canceled])).toEqual([]);
    expect(
      operatorDocumentProblems([...replies, canceled, canceled]),
    ).toHaveLength(1);
  });

  it("permits one redirect to sign-in, only for the document reloaded by signing out, and never beside a canceled one or a second redirect", () => {
    const redirected: Read = {
      where: "GET /operator",
      named: true,
      text: "location: /login",
      reason: "",
      documentStatus: 307,
      redirected: "sign-in",
      navigation: "sign-out",
    };

    expect(operatorDocumentProblems([...replies, redirected])).toEqual([]);
    expect(
      operatorDocumentProblems([...replies, redirected, canceled]),
    ).toHaveLength(1);
    expect(
      operatorDocumentProblems([...replies, redirected, redirected]),
    ).toHaveLength(1);
    expect(
      operatorDocumentProblems([
        ...replies,
        { ...redirected, redirected: "elsewhere" },
      ]),
    ).toEqual(["GET /operator (redirected 307 away from sign-in)"]);

    for (const navigation of [
      "enrolment",
      "challenge",
      "delisting",
      undefined,
    ] as const) {
      expect(
        operatorDocumentProblems([...replies, { ...redirected, navigation }]),
      ).toEqual(["GET /operator (redirected 307 outside sign-out)"]);
    }

    expect(
      operatorDocumentProblems([
        ...replies,
        { ...redirected, where: "GET /", named: false, navigation: undefined },
      ]),
    ).toEqual([]);
  });

  it("requires a delivered document for each navigation even if another navigation delivered twice", () => {
    const routeData = {
      ...replies[1],
      navigation: undefined,
      readAgain: true,
    };

    expect(
      operatorDocumentProblems([
        replies[0],
        replies[0],
        routeData,
        replies[2],
        canceled,
      ]),
    ).toEqual(["challenge: no delivered operator document"]);
    expect(
      operatorDocumentProblems([
        replies[0],
        replies[1],
        { ...replies[2], documentStatus: 200 },
      ]),
    ).toEqual(["delisting: no delivered operator document"]);
  });
});
