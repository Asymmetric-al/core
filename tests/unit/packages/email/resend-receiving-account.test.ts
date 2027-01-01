import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RESEND_LIMITS } from "../../../../packages/email/constants";
import { readReceivingAccount } from "../../../../packages/email/resend";
import {
  answerAsResend,
  resendDomain,
  resendRefusal,
  resendWebhook,
  SIGNING_SECRET,
} from "../../../fixtures/resend-account";
import type { ResendAccount } from "../../../fixtures/resend-account";

import type { ReceivingAccountQuestion } from "../../../../packages/email/resend";
import type { JsonObject } from "@asym/database/types";

const KEY = "re_local_receiving_fixture";
const PATH = "/api/email/webhooks/resend/connection?id=route_1";
const ADDRESS = `https://admin.example.org${PATH}`;
const UNDER_BASE = `https://admin.example.org/admin${PATH}`;
const EVENTS = ["email.received", "email.sent", "email.bounced"];
const PAUSE_MS = 400;

const FAILURES: [string, () => Response, string][] = [
  [
    "a key that only sends",
    () => resendRefusal(401, "restricted_api_key"),
    "key_sends_only",
  ],
  [
    "a key that is not active",
    () => resendRefusal(403, "restricted_api_key"),
    "key_refused",
  ],
  [
    "a key it does not know",
    () => resendRefusal(403, "invalid_api_key"),
    "key_refused",
  ],
  [
    "too many requests",
    () => resendRefusal(429, "rate_limit_exceeded"),
    "unavailable",
  ],
  ["a failure", () => resendRefusal(500, "application_error"), "unavailable"],
  [
    "a page that is not from Resend",
    () => new Response("<html>Not here</html>", { status: 404 }),
    "unavailable",
  ],
  ["nothing", () => Response.json({}), "unavailable"],
];

const requests = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();
const wait = vi.fn<(ms: number) => Promise<void>>();

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const secondsAgo = (seconds: number) => minutesAgo(seconds / 60);

const ourWebhook = (changes: JsonObject = {}) =>
  resendWebhook({ endpoint: ADDRESS, events: EVENTS, ...changes });

function serve(
  contents: Partial<ResendAccount> = {},
  instead: Record<string, () => Response> = {},
) {
  const account: ResendAccount = {
    emails: [{ id: "email_1" }],
    webhooks: [ourWebhook()],
    domains: [resendDomain()],
    ...contents,
  };

  requests.mockImplementation(async (url) => {
    const other = instead[url.pathname];

    return other ? other() : answerAsResend(account, url);
  });
}

const read = (changes: Partial<ReceivingAccountQuestion> = {}) =>
  readReceivingAccount(
    KEY,
    {
      addresses: [ADDRESS, UNDER_BASE],
      events: EVENTS,
      sent: [{ id: "email_1", sentAt: minutesAgo(5) }],
      knownWebhook: null,
      knownMessage: null,
      isSameSender: false,
      isKeyProved: false,
      ...changes,
    },
    wait,
  );

const paths = () =>
  requests.mock.calls.map(([url]) => `${url.pathname}${url.search}`);

const pathsOf = (kind: string) =>
  paths().filter((path) => path.startsWith(`/${kind}`));

const manyOf = (count: number, row: (index: number) => JsonObject) =>
  Array.from({ length: count }, (_, index) => row(index));

const LISTS = ["/webhooks?limit=100", "/domains?limit=100"];

beforeEach(() => {
  requests.mockReset();
  wait.mockReset();
  wait.mockResolvedValue();
  vi.spyOn(console, "error").mockReturnValue();
  vi.stubGlobal(
    "fetch",
    async (input: string, init: RequestInit) =>
      await requests(new URL(input), init),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reading a whole receiving account", () => {
  it("proves the account, then reads its address and its domains, and changes nothing", async () => {
    serve();

    await expect(read()).resolves.toStrictEqual({
      outcome: "same",
      messageId: "email_1",
      webhookId: null,
      isKnownAccount: false,
      webhookIds: ["webhook_1"],
      verifiedDomains: ["support.example.org"],
      address: {
        outcome: "ready",
        webhookId: "webhook_1",
        createdAt: "2026-12-20T12:00:00.000Z",
        missingEvents: [],
        secret: SIGNING_SECRET,
      },
      domains: {
        isComplete: true,
        domains: [
          {
            name: "support.example.org",
            state: "ready",
            server: "inbound.example.test",
            records: [
              {
                type: "MX",
                name: "support",
                value: "inbound.example.test",
                priority: 10,
                status: "verified",
              },
            ],
          },
        ],
      },
    });
    expect(paths()).toEqual([
      "/emails/email_1",
      ...LISTS,
      "/webhooks/webhook_1",
      "/domains/domain_1",
    ]);

    for (const [url, init] of requests.mock.calls) {
      expect(url.origin).toBe("https://api.resend.com");
      expect(init.method).toBe("GET");
      expect(init.body).toBeUndefined();
      expect(new Headers(init.headers).get("authorization")).toBe(
        `Bearer ${KEY}`,
      );
    }
  });

  it("shows no secret but the one of its own address, and no key in the log", async () => {
    const log = vi.spyOn(console, "error").mockReturnValue();

    serve(
      {
        webhooks: [
          ourWebhook(),
          resendWebhook({ id: "webhook_2", signing_secret: "whsec_theirs" }),
        ],
      },
      { "/domains/domain_1": () => resendRefusal(500, "application_error") },
    );

    const answer = JSON.stringify([await read(), log.mock.calls]);

    expect(answer).toContain(SIGNING_SECRET);
    expect(answer).not.toContain("whsec_theirs");
    expect(answer).not.toContain(KEY);
    expect(JSON.stringify(log.mock.calls)).not.toContain("whsec_");
  });

  it("asks at most two and a half times a second", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const asked: number[] = [];

    serve({
      emails: [{ id: "email_3" }],
      domains: manyOf(3, (index) =>
        resendDomain({ id: `domain_${index}`, name: `d${index}.example.org` }),
      ),
    });

    const answerNow = requests.getMockImplementation();

    requests.mockImplementation(async (url, init) => {
      asked.push(Date.now());
      vi.setSystemTime(Date.now() + 150);

      return (await answerNow?.(url, init)) ?? Response.error();
    });
    wait.mockImplementation(async (ms) => {
      vi.setSystemTime(Date.now() + ms);
    });

    await expect(
      read({
        sent: ["email_1", "email_2", "email_3"].map((id) => ({
          id,
          sentAt: minutesAgo(5),
        })),
      }),
    ).resolves.toMatchObject({ outcome: "same", messageId: "email_3" });

    expect(asked).toHaveLength(9);
    expect(asked.slice(1).map((at, index) => at - (asked[index] ?? 0))).toEqual(
      Array.from({ length: 8 }, () => PAUSE_MS),
    );
  });

  it("does not wait when Resend took longer than that to answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    serve();

    const answerNow = requests.getMockImplementation();

    requests.mockImplementation(async (url, init) => {
      vi.setSystemTime(Date.now() + PAUSE_MS);

      return (await answerNow?.(url, init)) ?? Response.error();
    });

    await expect(read()).resolves.toMatchObject({ outcome: "same" });
    expect(wait).not.toHaveBeenCalled();
  });

  it("has one time limit for all of it, and keeps what it has by then", async () => {
    const limit = new AbortController();

    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(limit.signal);

    serve({
      domains: manyOf(3, (index) =>
        resendDomain({ id: `domain_${index}`, name: `d${index}.example.org` }),
      ),
    });

    const answerNow = requests.getMockImplementation();

    requests.mockImplementation(async (url, init) => {
      init.signal?.throwIfAborted();

      if (url.pathname === "/domains/domain_1") {
        limit.abort();
        init.signal?.throwIfAborted();
      }

      return (await answerNow?.(url, init)) ?? Response.error();
    });

    await expect(read()).resolves.toMatchObject({
      outcome: "same",
      address: { outcome: "ready" },
      domains: { isComplete: false, domains: [{ name: "d0.example.org" }] },
    });
    expect(timeout).toHaveBeenCalledExactlyOnceWith(
      RESEND_LIMITS.requestTimeoutMs,
    );
    expect(
      requests.mock.calls.every(([, { signal }]) => signal === limit.signal),
    ).toBe(true);
    expect(wait).toHaveBeenCalledTimes(5);
  });
});

describe("the proof that the key belongs to the account", () => {
  it("goes on to an older message when the newest is not there", async () => {
    serve({ emails: [{ id: "email_2" }] });

    await expect(
      read({
        sent: [
          { id: "email_1", sentAt: secondsAgo(5) },
          { id: "email_2", sentAt: minutesAgo(5) },
          { id: "email_3", sentAt: minutesAgo(9) },
        ],
      }),
    ).resolves.toMatchObject({ outcome: "same", messageId: "email_2" });
    expect(pathsOf("emails")).toEqual(["/emails/email_1", "/emails/email_2"]);
  });

  it.each([
    ["one message, sent a minute ago", [60], "other_account"],
    ["one message, sent just now", [55], "too_early"],
    ["three messages, one of them older", [3, 9, 90], "other_account"],
    ["three messages, all sent just now", [3, 9, 27], "too_early"],
  ])("does not find %s", async (_name, ages, outcome) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    serve({ emails: [] });

    await expect(
      read({
        sent: ages.map((age, index) => ({
          id: `email_${index}`,
          sentAt: secondsAgo(age),
        })),
      }),
    ).resolves.toStrictEqual({ outcome });
    expect(paths()).toEqual(ages.map((_, index) => `/emails/email_${index}`));
  });

  it("asks nothing when nothing was sent with the saved key", async () => {
    await expect(read({ sent: [] })).resolves.toStrictEqual({
      outcome: "no_recent_message",
    });
    expect(requests).not.toHaveBeenCalled();
  });

  it("leaves out an id that Resend cannot have given", async () => {
    await expect(
      read({ sent: [{ id: "../domains", sentAt: minutesAgo(5) }] }),
    ).resolves.toStrictEqual({ outcome: "no_recent_message" });
    expect(requests).not.toHaveBeenCalled();
  });

  it.each(FAILURES)("settles nothing on %s", async (_name, answer, outcome) => {
    serve({}, { "/emails/email_1": answer });

    await expect(read()).resolves.toStrictEqual({ outcome });
    expect(paths()).toEqual(["/emails/email_1"]);
  });

  it("does not take another message for the one it asked for", async () => {
    serve({}, { "/emails/email_1": () => Response.json({ id: "email_2" }) });

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
  });

  it("settles nothing when the connection breaks", async () => {
    requests.mockRejectedValue(new TypeError("fetch failed"));

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
  });

  it("does not call a fault of our own an answer of Resend", async () => {
    serve();
    wait.mockRejectedValue(new TypeError("The clock is broken."));

    await expect(read()).rejects.toThrow("The clock is broken.");
  });

  it("takes the address found before while the sending key is the same", async () => {
    serve();

    await expect(
      read({ isSameSender: true, knownWebhook: "webhook_1", sent: [] }),
    ).resolves.toMatchObject({
      outcome: "same",
      messageId: null,
      webhookId: "webhook_1",
      isKnownAccount: true,
    });
    expect(pathsOf("webhooks")).toEqual([
      "/webhooks/webhook_1",
      "/webhooks?limit=100",
      "/webhooks/webhook_1",
    ]);
  });

  it.each(FAILURES)(
    "settles nothing on %s about the address found before",
    async (_name, answer, outcome) => {
      serve({}, { "/webhooks/webhook_1": answer });

      await expect(
        read({
          isSameSender: true,
          isKeyProved: true,
          knownWebhook: "webhook_1",
        }),
      ).resolves.toStrictEqual({ outcome });
      expect(paths()).toEqual(["/webhooks/webhook_1"]);
    },
  );

  it("takes both keys when they are the proved ones", async () => {
    serve({ webhooks: [] });

    await expect(
      read({
        isSameSender: true,
        isKeyProved: true,
        knownWebhook: "webhook_1",
        sent: [],
      }),
    ).resolves.toMatchObject({
      outcome: "same",
      messageId: null,
      webhookId: null,
      isKnownAccount: true,
      address: { outcome: "missing" },
    });
    expect(paths()).toEqual([
      "/webhooks/webhook_1",
      ...LISTS,
      "/domains/domain_1",
    ]);
  });

  it("needs a message when the address found before is gone and the key is new", async () => {
    serve({ webhooks: [] });

    await expect(
      read({ isSameSender: true, knownWebhook: "webhook_1" }),
    ).resolves.toMatchObject({ outcome: "same", messageId: "email_1" });
    await expect(
      read({ isSameSender: true, knownWebhook: "webhook_1", sent: [] }),
    ).resolves.toStrictEqual({ outcome: "no_recent_message" });
  });

  it("needs a message when the sending key is new, whatever was found before", async () => {
    serve();

    await expect(
      read({ isKeyProved: true, knownWebhook: "webhook_1", sent: [] }),
    ).resolves.toStrictEqual({ outcome: "no_recent_message" });
    expect(requests).not.toHaveBeenCalled();
  });
});

describe("whether two new keys belong to the account from before", () => {
  it("is so when the address from before is there, without another request", async () => {
    serve({ webhooks: [resendWebhook({ id: "webhook_9" }), ourWebhook()] });

    await expect(
      read({ knownWebhook: "webhook_9", knownMessage: "email_9" }),
    ).resolves.toMatchObject({ outcome: "same", isKnownAccount: true });
    expect(pathsOf("emails")).toEqual(["/emails/email_1"]);
  });

  it("is so when the message from before is there", async () => {
    serve({ emails: [{ id: "email_1" }, { id: "email_9" }] });

    await expect(
      read({ knownWebhook: "webhook_9", knownMessage: "email_9" }),
    ).resolves.toMatchObject({ outcome: "same", isKnownAccount: true });
  });

  it("is not so when neither is there", async () => {
    serve();

    await expect(
      read({ knownWebhook: "webhook_9", knownMessage: "email_9" }),
    ).resolves.toMatchObject({ outcome: "same", isKnownAccount: false });
  });

  it.each(FAILURES)(
    "settles nothing on %s about the message from before",
    async (_name, answer, outcome) => {
      serve({}, { "/emails/email_9": answer });

      await expect(read({ knownMessage: "email_9" })).resolves.toStrictEqual({
        outcome,
      });
    },
  );
});

describe("the lists of the account", () => {
  it.each(["/webhooks", "/domains"])(
    "settle nothing when %s cannot be read",
    async (list) => {
      for (const [, answer, outcome] of FAILURES) {
        serve({}, { [list]: answer });

        await expect(read()).resolves.toStrictEqual({ outcome });
      }
    },
  );

  it.each<[string, JsonObject]>([
    ["no rows", { object: "list", has_more: false, data: null }],
    ["rows of another kind", { object: "list", has_more: false, data: [7] }],
    ["no word on whether it goes on", { object: "list", data: [] }],
    ["an unclear one", { object: "list", has_more: "no", data: [] }],
    [
      "more rows than we asked for",
      {
        object: "list",
        has_more: false,
        data: manyOf(101, (index) => ({
          ...resendWebhook(),
          ...resendDomain({ id: `row_${index}` }),
        })),
      },
    ],
  ])("settle nothing with %s", async (_name, list) => {
    for (const path of ["/webhooks", "/domains"]) {
      serve({}, { [path]: () => Response.json(list) });

      await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
    }
  });

  it("are read to their end", async () => {
    serve({
      webhooks: [
        ...manyOf(150, (index) => resendWebhook({ id: `webhook_x${index}` })),
        ourWebhook(),
      ],
      domains: [
        ...manyOf(210, (index) =>
          resendDomain({
            id: `domain_x${index}`,
            name: `x${index}.example.org`,
            capabilities: { sending: "enabled", receiving: "disabled" },
          }),
        ),
        resendDomain(),
      ],
    });

    const answer = await read();

    expect(answer).toMatchObject({
      outcome: "same",
      address: { outcome: "ready", webhookId: "webhook_1" },
      domains: { isComplete: true, domains: [{ name: "support.example.org" }] },
    });
    expect(answer).toHaveProperty("webhookIds.length", 151);
    expect(answer).toHaveProperty("verifiedDomains.length", 211);
    expect(paths()).toEqual([
      "/emails/email_1",
      "/webhooks?limit=100",
      "/webhooks?limit=100&after=webhook_x99",
      "/domains?limit=100",
      "/domains?limit=100&after=domain_x99",
      "/domains?limit=100&after=domain_x199",
      "/webhooks/webhook_1",
      "/domains/domain_1",
    ]);
  });

  it("settle nothing when they go on after the last page we read", async () => {
    const pages = RESEND_LIMITS.maxWebhookListPages;

    serve({
      webhooks: manyOf(pages * 100 + 1, (index) =>
        resendWebhook({ id: `webhook_x${index}` }),
      ),
    });

    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
    expect(pathsOf("webhooks")).toHaveLength(pages);
    expect(pathsOf("domains")).toEqual([]);
  });

  it("name every domain that Resend has verified, in both of its forms", async () => {
    const states = [
      "verified",
      "partially_verified",
      "partially_failed",
      "temporary_failure",
      "a_new_word",
      "pending",
      "not_started",
      "failed",
    ];

    serve({
      domains: [
        ...states.map((status, index) =>
          resendDomain({
            id: `domain_${index}`,
            name: `${status.replaceAll("_", "-")}.example.org`,
            status,
            capabilities: { sending: "enabled", receiving: "disabled" },
          }),
        ),
        resendDomain({
          id: "domain_9",
          name: "MÜNCHEN.example.org",
          capabilities: { sending: "enabled", receiving: "disabled" },
        }),
      ],
    });

    await expect(read()).resolves.toMatchObject({
      verifiedDomains: [
        "verified.example.org",
        "partially-verified.example.org",
        "partially-failed.example.org",
        "temporary-failure.example.org",
        "a-new-word.example.org",
        "xn--mnchen-3ya.example.org",
        "münchen.example.org",
      ],
      domains: { isComplete: true, domains: [] },
    });
  });
});

describe("the signed address", () => {
  const addressOf = async (
    webhooks: JsonObject[],
    instead: Record<string, () => Response> = {},
  ) => {
    serve({ webhooks }, instead);
    const answer = await read();

    return answer.outcome === "same" ? answer.address : answer;
  };

  const notFound = (outcome: string, webhookId: string | null = null) => ({
    outcome,
    webhookId,
    createdAt: null,
    missingEvents: [],
    secret: null,
  });

  it.each([
    ["at the root", ADDRESS],
    ["under the path of the app", UNDER_BASE],
    ["with a host in capitals", ADDRESS.replace("admin", "ADMIN")],
    [
      "with the port that goes without saying",
      ADDRESS.replace("/api", ":443/api"),
    ],
  ])("is found %s", async (_name, endpoint) => {
    await expect(addressOf([ourWebhook({ endpoint })])).resolves.toMatchObject({
      outcome: "ready",
      webhookId: "webhook_1",
      secret: SIGNING_SECRET,
    });
  });

  it.each([
    ["another id", ADDRESS.replace("route_1", "route_2")],
    ["another host", ADDRESS.replace("admin", "other")],
    ["another path", ADDRESS.replace("connection", "shared")],
    ["no encryption", ADDRESS.replace("https", "http")],
    ["more in it", `${ADDRESS}&tenant=1`],
    ["a name in it", ADDRESS.replace("admin", "user@admin")],
    ["nothing that is an address", "route_1"],
  ])("is not one with %s", async (_name, endpoint) => {
    await expect(addressOf([ourWebhook({ endpoint })])).resolves.toStrictEqual(
      notFound("missing"),
    );
    expect(pathsOf("webhooks")).toEqual(["/webhooks?limit=100"]);
  });

  it("is not looked for while nobody was shown one", async () => {
    serve();

    await expect(read({ addresses: [] })).resolves.toMatchObject({
      outcome: "same",
      address: null,
      webhookIds: ["webhook_1"],
    });
    expect(pathsOf("webhooks")).toEqual(["/webhooks?limit=100"]);
  });

  it("is unclear when it is switched on twice", async () => {
    await expect(
      addressOf([
        ourWebhook(),
        ourWebhook({ id: "webhook_2", endpoint: UNDER_BASE }),
      ]),
    ).resolves.toStrictEqual(notFound("several"));
    expect(pathsOf("webhooks")).toEqual(["/webhooks?limit=100"]);
  });

  it("is the one that is switched on", async () => {
    await expect(
      addressOf([
        ourWebhook({ status: "disabled" }),
        ourWebhook({ id: "webhook_2" }),
      ]),
    ).resolves.toMatchObject({ outcome: "ready", webhookId: "webhook_2" });
  });

  it("is one address when a page names it again", async () => {
    await expect(
      addressOf([ourWebhook(), ourWebhook()]),
    ).resolves.toMatchObject({ outcome: "ready", webhookId: "webhook_1" });
  });

  it("is switched off", async () => {
    await expect(
      addressOf([ourWebhook({ status: "disabled" })]),
    ).resolves.toStrictEqual(notFound("disabled", "webhook_1"));
    expect(pathsOf("webhooks")).toEqual(["/webhooks?limit=100"]);
  });

  it("was switched off a moment ago", async () => {
    await expect(
      addressOf([ourWebhook()], {
        "/webhooks/webhook_1": () =>
          Response.json(ourWebhook({ status: "disabled" })),
      }),
    ).resolves.toStrictEqual(notFound("disabled", "webhook_1"));
  });

  it.each([
    ["one event", ["email.sent", "email.received"], ["email.bounced"]],
    ["all events", [], EVENTS],
    ["any word on events", null, EVENTS],
  ])(
    "lacks %s, and has its secret all the same",
    async (_name, events, missing) => {
      await expect(addressOf([ourWebhook({ events })])).resolves.toStrictEqual({
        outcome: "events_missing",
        webhookId: "webhook_1",
        createdAt: "2026-12-20T12:00:00.000Z",
        missingEvents: missing,
        secret: SIGNING_SECRET,
      });
    },
  );

  it("may report more than we need", async () => {
    await expect(
      addressOf([ourWebhook({ events: [...EVENTS, "contact.created"] })]),
    ).resolves.toMatchObject({ outcome: "ready", missingEvents: [] });
  });

  it.each<[string, () => Response]>([
    ["nothing", () => Response.json({})],
    ["another one", () => Response.json(ourWebhook({ id: "webhook_2" }))],
    [
      "one with another address",
      () => Response.json(ourWebhook({ endpoint: `${ADDRESS}2` })),
    ],
    [
      "one without a secret",
      () => Response.json(ourWebhook({ signing_secret: null })),
    ],
    [
      "one with a secret we cannot use",
      () => Response.json(ourWebhook({ signing_secret: "whsec_" })),
    ],
    [
      "one with an unclear moment",
      () => Response.json(ourWebhook({ created_at: "soon" })),
    ],
    ["that it is gone", () => resendRefusal(404, "not_found")],
    ["that it failed", () => resendRefusal(500, "application_error")],
    ["too many requests", () => resendRefusal(429, "rate_limit_exceeded")],
  ])("is not known when Resend answers %s", async (_name, answer) => {
    await expect(
      addressOf([ourWebhook()], { "/webhooks/webhook_1": answer }),
    ).resolves.toStrictEqual(notFound("unavailable"));
    expect(pathsOf("domains")).toContain("/domains/domain_1");
  });

  it("settles nothing when Resend refuses the key at that moment", async () => {
    await expect(
      addressOf([ourWebhook()], {
        "/webhooks/webhook_1": () => resendRefusal(403, "invalid_api_key"),
      }),
    ).resolves.toStrictEqual({ outcome: "key_refused" });
  });
});

describe("the receiving domains", () => {
  const domainsOf = async (
    domains: JsonObject[],
    instead: Record<string, () => Response> = {},
  ) => {
    serve({ domains }, instead);
    const answer = await read();

    return answer.outcome === "same"
      ? {
          isComplete: answer.domains.isComplete,
          names: answer.domains.domains.map(({ name }) => name),
        }
      : answer;
  };

  const three = manyOf(3, (index) =>
    resendDomain({ id: `domain_${index}`, name: `d${index}.example.org` }),
  );

  const others = ["d0.example.org", "d2.example.org"];

  it("asks about those that receive, and about one that does not say", async () => {
    await expect(
      domainsOf(
        [
          resendDomain({
            id: "domain_1",
            name: "sends.example.org",
            capabilities: { sending: "enabled", receiving: "disabled" },
          }),
          resendDomain({
            id: "domain_2",
            name: "waits.example.org",
            status: "pending",
          }),
          resendDomain({ id: "domain_3", name: "old.example.org" }),
        ],
        {
          "/domains": () =>
            Response.json({
              object: "list",
              has_more: false,
              data: [
                {
                  id: "domain_1",
                  name: "sends.example.org",
                  status: "verified",
                  capabilities: { sending: "enabled", receiving: "disabled" },
                },
                {
                  id: "domain_2",
                  name: "waits.example.org",
                  status: "pending",
                  capabilities: { sending: "enabled", receiving: "enabled" },
                },
                { id: "domain_3", name: "old.example.org", status: "verified" },
              ],
            }),
        },
      ),
    ).resolves.toEqual({
      isComplete: true,
      names: ["waits.example.org", "old.example.org"],
    });
    expect(pathsOf("domains")).toEqual([
      "/domains?limit=100",
      "/domains/domain_2",
      "/domains/domain_3",
    ]);
  });

  it("knows one by a single form of its name, and leaves out what is no domain", async () => {
    await expect(
      domainsOf([
        resendDomain({ id: "domain_1", name: "Support.MÜNCHEN.example.org" }),
        resendDomain({ id: "domain_2", name: "not a domain" }),
      ]),
    ).resolves.toEqual({
      isComplete: true,
      names: ["support.xn--mnchen-3ya.example.org"],
    });
    expect(pathsOf("domains")).toEqual([
      "/domains?limit=100",
      "/domains/domain_1",
    ]);
  });

  it.each<[string, () => Response]>([
    ["went away", () => resendRefusal(404, "not_found")],
    [
      "no longer receives",
      () =>
        Response.json({
          ...three[1],
          capabilities: { sending: "enabled", receiving: "disabled" },
        }),
    ],
  ])("leaves out one that %s", async (_name, answer) => {
    await expect(
      domainsOf(three, { "/domains/domain_1": answer }),
    ).resolves.toEqual({ isComplete: true, names: others });
  });

  it.each<[string, () => Response]>([
    ["fails", () => resendRefusal(500, "application_error")],
    ["is another one", () => Response.json(three[2])],
    ["is nothing", () => Response.json({})],
  ])("does not call the list whole when one %s", async (_name, answer) => {
    await expect(
      domainsOf(three, { "/domains/domain_1": answer }),
    ).resolves.toEqual({ isComplete: false, names: others });
  });

  it("settles nothing when Resend refuses the key at that moment", async () => {
    await expect(
      domainsOf(three, {
        "/domains/domain_1": () => resendRefusal(401, "restricted_api_key"),
      }),
    ).resolves.toStrictEqual({ outcome: "key_sends_only" });
  });

  it.each([0, 1])(
    "reads as many as fit, and says when there are %i more",
    async (more) => {
      const most = RESEND_LIMITS.maxReceivingDomains;

      const answer = await domainsOf(
        manyOf(most + more, (index) =>
          resendDomain({
            id: `domain_${index}`,
            name: `d${index}.example.org`,
          }),
        ),
      );

      expect(answer).toMatchObject({ isComplete: more === 0 });
      expect(answer).toHaveProperty("names.length", most);
      expect(pathsOf("domains")).toHaveLength(most + 1);
    },
  );
});
