import { afterEach, expect, test, vi } from "vitest";
import { recheckPage } from "../../../../../packages/api/src/workflows/functions/website-recheck";
import {
  createPageRegistrationExpiry,
  registrationExpiry,
} from "../../../../../packages/api/src/domains/registration-expiry";

const bootstrapUrl = "https://data.iana.org/rdap/dns.json";
const observedAt = "2026-01-01T00:00:00Z";
const expiresAt = "2026-03-01T00:00:00.000Z";
const fiveHosts = ["one.org", "two.org", "three.org", "four.org", "five.org"];

const directoryBody = JSON.stringify({
  services: [
    [["org"], ["https://org.fixture/rdap/"]],
    [["com"], ["https://com.fixture/"]],
    [["uk"], ["http://uk.fixture/", "https://uk.fixture"]],
    [["kg"], ["http://kg.fixture/"]],
    [["mg"], ["http://mg.fixture/"]],
  ],
});

function directory() {
  return new Response(directoryBody);
}

function previousDirectory(tld: string) {
  return Response.json({
    services: [[[tld], ["https://previous.fixture/"]]],
  });
}

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

function record(domain: string, expiration = expiresAt) {
  return Response.json({
    objectClassName: "domain",
    ldhName: domain,
    events: [{ eventAction: "expiration", eventDate: expiration }],
  });
}

async function readRdap(url: string, _init: RequestInit) {
  if (new URL(url).port === "25") {
    throw new TypeError("fetch failed");
  }

  return url === bootstrapUrl
    ? directory()
    : record(new URL(url).pathname.split("/").at(-1) ?? "");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function recheck(
  hosts: string[],
  read: (url: string, init: RequestInit) => Promise<Response>,
) {
  vi.stubGlobal("fetch", read);

  const rows = hosts.map((host, index) => ({
    generation: String(index + 1),
    host,
    record_name: null,
    digest: null,
    observed_at: observedAt,
  }));

  const saved: Record<string, string | boolean | null>[] = [];

  const rpc = async (
    name: string,
    args: Record<string, string | boolean | null>,
  ) => {
    if (name === "website_recheck_page") {
      const start = Number(args.p_after);

      return { data: rows.slice(start, start + 20), error: null };
    }

    saved.push(args);

    return { data: true, error: null };
  };

  for (let after = 0; after <= hosts.length; after += 20) {
    const cursor = await recheckPage(
      String(after),
      { rpc },
      async ({ host }, lookup) => {
        const result = await lookup(host, Date.parse(observedAt));

        return {
          p_control: true,
          p_https: true,
          p_refusals: true,
          p_registration: result.status,
          p_expires_at: result.expiresAt,
        };
      },
    );

    expect(cursor).toBe(after + 20 <= hosts.length ? String(after + 20) : null);
  }

  return saved.sort((a, b) => Number(a.p_generation) - Number(b.p_generation));
}

test.each([
  [0, 0],
  [1, 1],
  [20, 1],
  [200, 10],
])(
  "fetches a directory per host and parses identical text once per page for %i hosts",
  async (count, pages) => {
    const parse = vi.spyOn(JSON, "parse");

    const domains = Array.from({ length: count }, (_, index) =>
      index % 2 === 0 ? `ministry${index}.org` : `ministry${index}.co.uk`,
    );

    const read = vi.fn(readRdap);

    const saved = await recheck(
      domains.map((domain) => `www.${domain}`),
      read,
    );

    const urls = read.mock.calls.map(([url]) => url);

    expect(urls.filter((url) => url === bootstrapUrl)).toHaveLength(count);
    expect(
      parse.mock.calls.filter(([body]) => body === directoryBody),
    ).toHaveLength(pages);
    expect(urls.filter((url) => url !== bootstrapUrl).sort()).toEqual(
      domains
        .map((domain) =>
          domain.endsWith(".org")
            ? `https://org.fixture/rdap/domain/${domain}`
            : `https://uk.fixture/domain/${domain}`,
        )
        .sort(),
    );
    expect(saved).toHaveLength(count);
    expect(new Set(saved.map((item) => item.p_generation)).size).toBe(count);
    expect(
      saved.every(
        (item) =>
          item.p_registration === "ok" && item.p_expires_at === expiresAt,
      ),
    ).toBe(true);
  },
);

test("matches decoded directory text exactly and retains only the last valid body", async () => {
  const formatted = `${directoryBody} `;
  const changed = directoryBody.replace("org.fixture", "new.fixture");
  const invalid = '{"services":[["org"]]}';
  const malformed = "{";

  const bodies = [
    directoryBody,
    directoryBody,
    formatted,
    changed,
    changed,
    invalid,
    invalid,
    malformed,
    malformed,
    changed,
    directoryBody,
  ];

  const parse = vi.spyOn(JSON, "parse");
  let next = 0;

  const read = vi.fn(async (url: string, init: RequestInit) => {
    if (url === bootstrapUrl) {
      const body = bodies[next];
      next += 1;

      return new Response(body);
    }

    return await readRdap(url, init);
  });

  const lookup = createPageRegistrationExpiry(read);

  for (const [i, body] of bodies.entries()) {
    const result = await lookup(`site${i}.org`, Date.parse(observedAt));

    expect(result.status).toBe(
      body === invalid || body === malformed ? "unknown" : "ok",
    );
  }

  expect(next).toBe(bodies.length);
  expect(
    parse.mock.calls
      .map(([body]) => body)
      .filter((body) => bodies.includes(body)),
  ).toEqual([
    directoryBody,
    formatted,
    changed,
    invalid,
    invalid,
    malformed,
    malformed,
    directoryBody,
  ]);
  expect(
    read.mock.calls.map(([url]) => url).filter((url) => url !== bootstrapUrl),
  ).toEqual([
    "https://org.fixture/rdap/domain/site0.org",
    "https://org.fixture/rdap/domain/site1.org",
    "https://org.fixture/rdap/domain/site2.org",
    "https://new.fixture/rdap/domain/site3.org",
    "https://new.fixture/rdap/domain/site4.org",
    "https://new.fixture/rdap/domain/site9.org",
    "https://org.fixture/rdap/domain/site10.org",
  ]);
});

test.each(["org", "kg", "net"])(
  "uses each host's own directory when .%s changes in a later mixed batch",
  async (tld) => {
    const hosts = Array.from(
      { length: 20 },
      (_, i) => `site${i}.${i === 4 ? "com" : tld}`,
    );

    let directories = 0;

    const read = vi.fn(async (url: string, init: RequestInit) => {
      if (url === bootstrapUrl) {
        directories += 1;

        return directories <= 4 ? previousDirectory(tld) : directory();
      }

      if (url.startsWith("https://previous.fixture/")) {
        const domain = new URL(url).pathname.split("/").at(-1) ?? "";

        return record(
          domain,
          hosts.slice(0, 4).includes(domain) ? expiresAt : observedAt,
        );
      }

      return await readRdap(url, init);
    });

    const saved = await recheck(hosts, read);

    expect(saved.map((row) => [row.p_registration, row.p_expires_at])).toEqual(
      hosts.map((_, i) =>
        i < 5 || tld === "org" ? ["ok", expiresAt] : ["unknown", null],
      ),
    );
    expect(directories).toBe(20);
    expect(
      read.mock.calls
        .map(([url]) => url)
        .filter((url) => url.startsWith("https://previous.fixture/"))
        .sort(),
    ).toEqual(
      hosts
        .slice(0, 4)
        .map((host) => `https://previous.fixture/domain/${host}`),
    );
  },
);

test("selects every requested TLD from the validated directory", async () => {
  const parse = vi.spyOn(JSON, "parse");

  const tlds =
    "org com net info dev app biz xyz tv site club ca fr shop in tech pro agency church online".split(
      " ",
    );

  const hosts = tlds.map((tld) => `site.${tld}`);
  const services = tlds.map((tld) => [[tld], [`https://${tld}.fixture/`]]);
  const body = JSON.stringify({ services });

  const read = vi.fn(async (url: string, init: RequestInit) =>
    url === bootstrapUrl ? new Response(body) : await readRdap(url, init),
  );

  const saved = await recheck(hosts, read);
  const urls = read.mock.calls.map(([url]) => url);

  expect(urls.filter((url) => url === bootstrapUrl)).toHaveLength(20);
  expect(parse.mock.calls.filter(([text]) => text === body)).toHaveLength(1);
  expect(urls.filter((url) => url !== bootstrapUrl).sort()).toEqual(
    tlds.map((tld) => `https://${tld}.fixture/domain/site.${tld}`).sort(),
  );
  expect(saved.every((row) => row.p_registration === "ok")).toBe(true);
});

test("never contacts HTTP-only services", async () => {
  const read = vi.fn(readRdap);
  const domains = Array.from({ length: 18 }, (_, i) => `site${i}.org`);
  const saved = await recheck(["one.kg", "two.mg", ...domains], read);

  expect(read.mock.calls.map(([url]) => url).sort()).toEqual(
    [
      ...Array.from({ length: 20 }, () => bootstrapUrl),
      ...domains.map((domain) => `https://org.fixture/rdap/domain/${domain}`),
    ].sort(),
  );
  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "unknown",
    ...domains.map(() => "ok"),
  ]);
  expect(saved.slice(0, 2).every((row) => row.p_expires_at === null)).toBe(
    true,
  );
});

test.each(["https://", "https://contact@org.fixture.invalid/"])(
  "keeps the result unknown when the first HTTPS service is unusable (%s)",
  async (first) => {
    const read = vi.fn(async (url: string, init: RequestInit) => {
      if (url !== bootstrapUrl) {
        return await readRdap(url, init);
      }

      const endpoints = [
        "http://org.fixture/",
        first,
        "https://alternate.fixture/",
      ];

      return Response.json({ services: [[["org"], endpoints]] });
    });

    const saved = await recheck(fiveHosts, read);

    const direct = await registrationExpiry(
      "one.org",
      Date.parse(observedAt),
      read,
    );

    expect(saved.map((row) => [row.p_registration, row.p_expires_at])).toEqual(
      fiveHosts.map(() => ["unknown", null]),
    );
    expect(direct).toEqual({ status: "unknown", expiresAt: null });
    expect(read.mock.calls.map(([url]) => url)).toEqual(
      Array.from({ length: 6 }, () => bootstrapUrl),
    );
  },
);

test.each([
  ["malformed JSON", () => new Response("{")],
  ["invalid service", () => Response.json({ services: [["org"]] })],
  ["empty directory", () => Response.json({ services: [] })],
  ["empty service", () => Response.json({ services: [[[], []]] })],
  [
    "unusable URL",
    () => Response.json({ services: [[["org"], ["https://"]]] }),
  ],
  [
    "URL with credentials",
    () =>
      Response.json({
        services: [[["org"], ["https://contact@org.fixture.invalid/"]]],
      }),
  ],
  [
    "invalid HTTPS alongside HTTP",
    () =>
      Response.json({
        services: [[["org"], ["http://org.fixture/", "https://"]]],
      }),
  ],
  [
    "malformed HTTP-only service",
    () => Response.json({ services: [[["org"], ["http://"]]] }),
  ],
  [
    "malformed service alongside a valid service",
    () =>
      Response.json({
        services: [
          [["org"], ["https://"]],
          [["uk"], ["https://uk.fixture/"]],
        ],
      }),
  ],
  [
    "oversized document",
    () =>
      new Response(
        `${" ".repeat(262_144)}{"services":[[["org"],["https://org.fixture/"]]]}`,
      ),
  ],
  ["unavailable service", () => new Response(null, { status: 503 })],
  [
    "dropped connection",
    () => {
      throw new Error("connection reset");
    },
  ],
  [
    "aborted stream",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new DOMException("Aborted", "AbortError"));
          },
        }),
      ),
  ],
] as const)(
  "recovers from a bootstrap failure within the first batch (%s)",
  async (_reason, fail) => {
    const read = vi.fn(readRdap).mockImplementationOnce(async () => fail());

    const saved = await recheck(fiveHosts, read);

    expect(saved.map((row) => row.p_registration)).toEqual([
      "unknown",
      "ok",
      "ok",
      "ok",
      "ok",
    ]);
    expect(saved[0]?.p_expires_at).toBeNull();
    expect(read).toHaveBeenCalledTimes(9);
    expect(
      read.mock.calls.filter(([url]) => url === bootstrapUrl),
    ).toHaveLength(5);
  },
);

test("bounds directory attempts to one per host even during an outage", async () => {
  const read = vi.fn(async () => new Response(null, { status: 503 }));

  const saved = await recheck(fiveHosts, read);

  expect(read).toHaveBeenCalledTimes(5);
  expect(saved).toHaveLength(5);
  expect(saved.every((row) => row.p_registration === "unknown")).toBe(true);
});

test.each([
  ["trailing whitespace", "org ", "https://org.fixture/"],
  ["blocked port", "org", "https://registry.fixture.invalid:25/"],
  ["malformed endpoint", "org", "https://"],
])(
  "uses the new .org directory after a .uk response contains an unrelated service with %s",
  async (_reason, name, endpoint) => {
    const read = vi.fn(readRdap).mockResolvedValueOnce(
      Response.json({
        services: [
          [[name], [endpoint]],
          [["uk"], ["https://uk.fixture/"]],
        ],
      }),
    );

    const domains = Array.from({ length: 19 }, (_, i) => `ministry${i}.org`);

    const saved = await recheck(["one.co.uk", ...domains], read);

    expect(saved).toHaveLength(20);
    expect(saved.every((row) => row.p_expires_at === expiresAt)).toBe(true);
    expect(read.mock.calls.map(([url]) => url).sort()).toEqual(
      [
        ...Array.from({ length: 20 }, () => bootstrapUrl),
        "https://uk.fixture/domain/one.co.uk",
        ...domains.map((domain) => `https://org.fixture/rdap/domain/${domain}`),
      ].sort(),
    );
  },
);

test.each([
  ["HTTP failure", () => new Response(null, { status: 404 })],
  ["name mismatch", () => record("other.org")],
  ["unusable expiration", () => record("first.org", "not a date")],
  [
    "missing expiration",
    () =>
      Response.json({
        objectClassName: "domain",
        ldhName: "first.org",
        events: [],
      }),
  ],
] as const)(
  "a domain response with %s cannot affect the next observation",
  async (_reason, failure) => {
    const read = vi
      .fn(readRdap)
      .mockResolvedValueOnce(directory())
      .mockResolvedValueOnce(failure());

    const lookup = createPageRegistrationExpiry(read);
    const now = Date.parse(observedAt);

    await expect(lookup("first.org", now)).resolves.toEqual({
      status: "unknown",
      expiresAt: null,
    });
    await expect(lookup("second.org", now)).resolves.toEqual({
      status: "ok",
      expiresAt,
    });
    await expect(lookup("third.org", now)).resolves.toEqual({
      status: "ok",
      expiresAt,
    });

    expect(read.mock.calls.map(([url]) => url)).toEqual([
      bootstrapUrl,
      "https://org.fixture/rdap/domain/first.org",
      bootstrapUrl,
      "https://org.fixture/rdap/domain/second.org",
      bootstrapUrl,
      "https://org.fixture/rdap/domain/third.org",
    ]);
  },
);

test("starts four lookups together and fetches both responses for the next host", async () => {
  vi.useFakeTimers();

  const read = vi.fn(async (url: string, init: RequestInit) => {
    await delay(url === bootstrapUrl ? 60 : 5);

    return await readRdap(url, init);
  });

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(59);
  expect(read).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(8);
  await vi.advanceTimersByTimeAsync(5);
  expect(read).toHaveBeenCalledTimes(9);
  await vi.advanceTimersByTimeAsync(65);
  await expect(work).resolves.toHaveLength(5);
  expect(read).toHaveBeenCalledTimes(10);

  const signals = read.mock.calls.map(([, init]) => init.signal);

  expect(new Set(signals).size).toBe(5);
  expect(signals[8]).toBe(signals[9]);

  for (const [index, signal] of signals.slice(0, 4).entries()) {
    expect(signals[index + 4]).toBe(signal);
  }

  for (const [, init] of read.mock.calls) {
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init).toMatchObject({
      redirect: "error",
      headers: { accept: "application/rdap+json, application/json" },
    });
  }
});

function useDeadlineClock() {
  vi.useFakeTimers();

  return vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);

    return controller.signal;
  });
}

test.each([
  [3000, 0, 5000],
  [4450, 25, 4100],
  [4450, 16_000, 4100],
  [8100, 25, 4100],
])(
  "preserves each host's eight seconds when directory reads fail after %i ms and %i ms with %i ms records",
  async (firstDelay, secondDelay, recordDelay) => {
    useDeadlineClock();
    const failures = [firstDelay, secondDelay];
    const critical = "2026-01-05T00:00:00.000Z";
    const warning = "2026-01-20T00:00:00.000Z";

    const read = vi.fn(async (url: string) => {
      if (url === bootstrapUrl) {
        const failureDelay = failures.shift() ?? 0;

        if (failureDelay > 0) {
          await delay(failureDelay);
          throw new Error("directory dropped");
        }

        await delay(250);

        return directory();
      }

      await delay(recordDelay);
      const domain = new URL(url).pathname.split("/").at(-1) ?? "";

      if (domain === "two.org") {
        return record(domain, critical);
      }

      return record(domain, domain === "three.org" ? warning : expiresAt);
    });

    const work = recheck(fiveHosts.slice(0, 4), read);
    await vi.advanceTimersByTimeAsync(8000);
    const saved = await work;

    expect(saved.map((row) => [row.p_registration, row.p_expires_at])).toEqual([
      ["unknown", null],
      secondDelay ? ["unknown", null] : ["critical", critical],
      ["warning", warning],
      ["ok", expiresAt],
    ]);
    expect(saved.map((row) => row.p_generation)).toEqual(["1", "2", "3", "4"]);
    expect(saved.every((row) => row.p_observed_at === observedAt)).toBe(true);
    expect(
      read.mock.calls.filter(([url]) => url === bootstrapUrl),
    ).toHaveLength(4);
  },
);

test("a slow directory and domain share one eight-second deadline per host", async () => {
  useDeadlineClock();

  const read = vi.fn(async (url: string, init: RequestInit) => {
    if (url === bootstrapUrl) {
      await delay(7000);

      return directory();
    }

    await delay(url.endsWith("/one.org") ? 1100 : 999);

    return await readRdap(url, init);
  });

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(16_000);
  const saved = await work;

  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "ok",
    "ok",
    "ok",
    "ok",
  ]);
  expect(saved[0]?.p_expires_at).toBeNull();
  expect(read).toHaveBeenCalledTimes(10);
});

test("a batch of stalled directories cannot prevent later reads", async () => {
  useDeadlineClock();
  const stalled = Promise.withResolvers<Response>();

  const read = vi
    .fn(readRdap)
    .mockReturnValueOnce(stalled.promise)
    .mockReturnValueOnce(stalled.promise)
    .mockReturnValueOnce(stalled.promise)
    .mockReturnValueOnce(stalled.promise);

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(8000);
  const saved = await work;

  expect(read).toHaveBeenCalledTimes(6);
  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "unknown",
    "ok",
  ]);
});

test("looks up a shared domain separately for each generation and skips unsupported hosts", async () => {
  let sharedReads = 0;

  const read = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/same.org")) {
      sharedReads += 1;

      if (sharedReads === 1) {
        return new Response(null, { status: 404 });
      }
    }

    return await readRdap(url, init);
  });

  const saved = await recheck(
    [
      "localhost",
      "example.invalid",
      "warm.org",
      "www.same.org",
      "give.same.org",
    ],
    read,
  );

  expect(sharedReads).toBe(2);
  expect(read.mock.calls.filter(([url]) => url === bootstrapUrl)).toHaveLength(
    4,
  );
  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "unknown",
    "ok",
    "unknown",
    "ok",
  ]);
});

test("direct callers keep independent reads and clocks even for the same domain", async () => {
  const parse = vi.spyOn(JSON, "parse");
  const read = vi.fn(readRdap);

  await expect(registrationExpiry("localhost", 0, read)).resolves.toEqual({
    status: "unknown",
    expiresAt: null,
  });
  expect(read).not.toHaveBeenCalled();

  await expect(
    registrationExpiry("same.org", Date.parse(observedAt), read),
  ).resolves.toEqual({
    status: "ok",
    expiresAt,
  });
  await expect(
    registrationExpiry("same.org", Date.parse(expiresAt), read),
  ).resolves.toEqual({
    status: "critical",
    expiresAt,
  });
  expect(
    parse.mock.calls.filter(([body]) => body === directoryBody),
  ).toHaveLength(2);
  expect(read.mock.calls.map(([url]) => url)).toEqual([
    bootstrapUrl,
    "https://org.fixture/rdap/domain/same.org",
    bootstrapUrl,
    "https://org.fixture/rdap/domain/same.org",
  ]);
});

test("releases a stalled response body and skips a read whose signal has expired", async () => {
  const timeout = useDeadlineClock();
  const cancel = vi.fn<() => void>();
  const body = new ReadableStream<Uint8Array>({ cancel });
  const read = vi.fn(readRdap).mockResolvedValueOnce(new Response(body));
  const lookup = registrationExpiry("one.org", 0, read);
  await vi.advanceTimersByTimeAsync(8000);
  await expect(lookup).resolves.toEqual({ status: "unknown", expiresAt: null });
  expect(cancel).toHaveBeenCalledOnce();
  expect(body.locked).toBe(false);

  timeout.mockReturnValueOnce(AbortSignal.abort());
  await expect(registrationExpiry("two.org", 0, read)).resolves.toEqual({
    status: "unknown",
    expiresAt: null,
  });
  expect(read).toHaveBeenCalledOnce();
});

test("persists both website generations when one registration is unavailable", async () => {
  const rows = ["1", "2"].map((generation) => ({
    generation,
    host: `ministry${generation}.org`,
    record_name: null,
    digest: null,
    observed_at: "2026-01-01T00:00:00Z",
  }));

  const rpc = vi.fn(async (name: string) => ({
    data: name === "website_recheck_page" ? rows : true,
    error: null,
  }));

  const inspect = async (row: {
    host: string;
    generation: string;
    observed_at: string;
  }) => {
    const rdap = await registrationExpiry(
      row.host,
      Date.parse(row.observed_at),
      async (url) => {
        if (url.includes("iana.org/rdap")) {
          return Response.json({
            services: [[["org"], ["https://registry.fixture/"]]],
          });
        }

        if (row.generation === "1") {
          return new Response(null, { status: 404 });
        }

        return Response.json({
          objectClassName: "domain",
          ldhName: row.host,
          events: [
            { eventAction: "expiration", eventDate: "2026-01-05T00:00:00Z" },
          ],
        });
      },
    );

    return {
      p_control: true,
      p_https: true,
      p_refusals: true,
      p_registration: rdap.status,
      p_expires_at: rdap.expiresAt,
    };
  };

  await expect(recheckPage("0", { rpc }, inspect)).resolves.toBeNull();
  expect(rpc).toHaveBeenCalledWith(
    "record_website_recheck",
    expect.objectContaining({ p_generation: "1", p_registration: "unknown" }),
  );
  expect(rpc).toHaveBeenCalledWith(
    "record_website_recheck",
    expect.objectContaining({ p_generation: "2", p_registration: "critical" }),
  );
});
