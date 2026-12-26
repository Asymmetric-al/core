import { afterEach, expect, test, vi } from "vitest";
import { recheckPage } from "../../../../../packages/api/src/workflows/functions/website-recheck";
import { registrationExpiry } from "../../../../../packages/api/src/domains/registration-expiry";

const bootstrapUrl = "https://data.iana.org/rdap/dns.json";
const observedAt = "2026-01-01T00:00:00Z";
const expiresAt = "2026-03-01T00:00:00.000Z";
const fiveHosts = ["one.org", "two.org", "three.org", "four.org", "five.org"];

function directory() {
  return Response.json({
    services: [
      [["org"], ["https://org.fixture/rdap/"]],
      [["uk"], ["http://uk.fixture/", "https://uk.fixture"]],
      [["kg"], ["http://kg.fixture/"]],
      [["mg"], ["http://mg.fixture/"]],
    ],
  });
}

function record(domain: string) {
  return Response.json({
    objectClassName: "domain",
    ldhName: domain,
    events: [{ eventAction: "expiration", eventDate: expiresAt }],
  });
}

async function readRdap(url: string, _init: RequestInit) {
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
  "reads the RDAP directory once per non-empty page for %i hosts",
  async (count, pages) => {
    const domains = Array.from({ length: count }, (_, index) =>
      index % 2 === 0 ? `ministry${index}.org` : `ministry${index}.co.uk`,
    );

    const read = vi.fn(readRdap);

    const saved = await recheck(
      domains.map((domain) => `www.${domain}`),
      read,
    );

    const urls = read.mock.calls.map(([url]) => url);

    expect(urls.filter((url) => url === bootstrapUrl)).toHaveLength(pages);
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

test("shares a directory with HTTP-only services without contacting them", async () => {
  const read = vi.fn(readRdap);
  const domains = Array.from({ length: 18 }, (_, i) => `site${i}.org`);
  const saved = await recheck(["one.kg", "two.mg", ...domains], read);

  expect(read.mock.calls.map(([url]) => url).sort()).toEqual(
    [
      bootstrapUrl,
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
    expect(read).toHaveBeenCalledTimes(6);
    expect(
      read.mock.calls.filter(([url]) => url === bootstrapUrl),
    ).toHaveLength(2);
  },
);

test("bounds directory attempts to one per host even during an outage", async () => {
  const read = vi.fn(async () => new Response(null, { status: 503 }));

  const saved = await recheck(fiveHosts, read);

  expect(read).toHaveBeenCalledTimes(5);
  expect(saved).toHaveLength(5);
  expect(saved.every((row) => row.p_registration === "unknown")).toBe(true);
});

test("uses a valid service for its caller without sharing a damaged directory", async () => {
  const read = vi.fn(readRdap).mockResolvedValueOnce(
    Response.json({
      services: [
        [["org"], ["https://"]],
        [["uk"], ["https://uk.fixture/"]],
      ],
    }),
  );

  const saved = await recheck(
    ["one.co.uk", "two.org", "missing.invalid", "four.org"],
    read,
  );

  expect(saved.map((row) => row.p_registration)).toEqual([
    "ok",
    "ok",
    "unknown",
    "ok",
  ]);
  expect(read.mock.calls.filter(([url]) => url === bootstrapUrl)).toHaveLength(
    2,
  );
});

function delay(ms: number) {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
}

test("shares a delayed bootstrap and admits at most four hosts at a time", async () => {
  vi.useFakeTimers();

  const read = vi.fn(async (url: string, init: RequestInit) => {
    await delay(url === bootstrapUrl ? 60 : 5);

    return await readRdap(url, init);
  });

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(59);
  expect(read).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(read).toHaveBeenCalledTimes(5);
  await vi.advanceTimersByTimeAsync(5);
  expect(read).toHaveBeenCalledTimes(6);
  await vi.advanceTimersByTimeAsync(5);
  await expect(work).resolves.toHaveLength(5);

  const signals = read.mock.calls.map(([, init]) => init.signal);

  expect(new Set(signals).size).toBe(5);
  expect(signals[0]).toBe(signals[1]);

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

test("a stalled bootstrap cannot consume the other hosts' entire eight-second budgets", async () => {
  useDeadlineClock();

  const read = vi.fn(readRdap).mockImplementationOnce(async () => {
    await delay(8100);

    return directory();
  });

  const finished = vi.fn();

  const work = recheck(["one.org", "two.org", "three.org"], read).then(
    finished,
  );

  await vi.advanceTimersByTimeAsync(7999);
  expect(finished).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(finished).toHaveBeenCalledWith([
    expect.objectContaining({ p_registration: "unknown", p_expires_at: null }),
    expect.objectContaining({ p_registration: "ok" }),
    expect.objectContaining({ p_registration: "ok" }),
  ]);
  await vi.advanceTimersByTimeAsync(100);
  await work;
  expect(read.mock.calls.filter(([url]) => url === bootstrapUrl)).toHaveLength(
    2,
  );
});

test("starts fresh after both bootstrap requests in a batch stall", async () => {
  useDeadlineClock();

  const stalled = Promise.withResolvers<Response>();

  const read = vi
    .fn(readRdap)
    .mockReturnValueOnce(stalled.promise)
    .mockReturnValueOnce(stalled.promise);

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(8000);
  expect(read).toHaveBeenCalledTimes(4);

  const saved = await work;

  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "unknown",
    "ok",
  ]);
  expect(saved[4]?.p_generation).toBe("5");
});

test.each([
  [3900, 16_000],
  [4450, 25],
  [8100, 25],
  [4450, 16_000],
])(
  "releases waiters when either directory attempt fails (original %i ms, fallback %i ms)",
  async (firstDelay, secondDelay) => {
    useDeadlineClock();

    const read = vi
      .fn(readRdap)
      .mockImplementationOnce(async () => {
        await delay(firstDelay);
        throw new Error("original dropped");
      })
      .mockImplementationOnce(async () => {
        await delay(secondDelay);
        throw new Error("fallback dropped");
      })
      .mockImplementationOnce(async () => {
        await delay(200);

        return directory();
      });

    const work = recheck(fiveHosts.slice(0, 4), read);
    await vi.advanceTimersByTimeAsync(8000);

    const saved = await work;

    expect(saved.map((row) => row.p_registration)).toEqual([
      "unknown",
      "unknown",
      "ok",
      "ok",
    ]);
    expect(read.mock.calls.map(([url]) => url)).toEqual([
      bootstrapUrl,
      bootstrapUrl,
      bootstrapUrl,
      "https://org.fixture/rdap/domain/three.org",
      "https://org.fixture/rdap/domain/four.org",
    ]);
  },
);

test("keeps a slow valid bootstrap and cancels the unused fallback", async () => {
  useDeadlineClock();

  const read = vi
    .fn(readRdap)
    .mockImplementationOnce(async () => {
      await delay(5000);

      return directory();
    })
    .mockReturnValueOnce(Promise.withResolvers<Response>().promise);

  const work = recheck(fiveHosts, read);
  await vi.advanceTimersByTimeAsync(5000);

  const saved = await work;

  expect(saved.map((row) => row.p_registration)).toEqual([
    "ok",
    "ok",
    "ok",
    "ok",
    "ok",
  ]);
  expect(read.mock.calls[1]?.[1].signal?.aborted).toBe(true);
  expect(read).toHaveBeenCalledTimes(7);
});

test("skips unusable hosts and looks up a shared registrable domain separately for each generation", async () => {
  const read = vi
    .fn(readRdap)
    .mockResolvedValueOnce(directory())
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(record("same.org"))
    .mockResolvedValueOnce(record("wrong.org"))
    .mockResolvedValueOnce(
      Response.json({
        objectClassName: "domain",
        ldhName: "missing.org",
        events: [],
      }),
    );

  const saved = await recheck(
    [
      "localhost",
      "example.invalid",
      "www.same.org",
      "give.same.org",
      "mismatch.org",
      "missing.org",
      "last.org",
    ],
    read,
  );

  expect(read.mock.calls.map(([url]) => url)).toEqual([
    bootstrapUrl,
    "https://org.fixture/rdap/domain/same.org",
    "https://org.fixture/rdap/domain/same.org",
    "https://org.fixture/rdap/domain/mismatch.org",
    "https://org.fixture/rdap/domain/missing.org",
    "https://org.fixture/rdap/domain/last.org",
  ]);
  expect(saved.map((row) => row.p_registration)).toEqual([
    "unknown",
    "unknown",
    "unknown",
    "ok",
    "unknown",
    "unknown",
    "ok",
  ]);
});

test("direct callers keep independent reads and clocks even for the same domain", async () => {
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
