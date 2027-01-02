import { expect, test, vi } from "vitest";

import { adminBaseURL } from "../../e2e/base-urls";
import { expectScopeList } from "../../e2e/helpers/cms-scope-read";

const page = {
  id: "10000000-0000-4000-8000-000000000001",
  site: "20000000-0000-4000-8000-000000000001",
  tenant: "30000000-0000-4000-8000-000000000001",
};

const query = new URLSearchParams({
  depth: "0",
  draft: "true",
  "where[slug][equals]": "welcome",
  "where[site][equals]": page.site,
});

function reply(status: number, body: unknown) {
  return { status: () => status, json: () => Promise.resolve(body) };
}

const success = reply(200, { docs: [page], totalDocs: 1 });
const proxy = reply(503, { code: "SESSION_UNAVAILABLE" });

const studio = reply(503, {
  message: "Web Studio couldn't verify your access just now. Try again.",
});

function read(...answers: ReturnType<typeof reply>[]) {
  const get = vi.fn<() => Promise<ReturnType<typeof reply>>>();

  for (const answer of answers) {
    get.mockResolvedValueOnce(answer);
  }

  return { get, result: expectScopeList({ get }, "pages", query, [page]) };
}

test.each([
  ["proxy", proxy],
  ["Web Studio", studio],
] as const)(
  "repeats the same scoped GET once when %s cannot check access",
  async (_, unavailable) => {
    const { get, result } = read(unavailable, success);

    await expect(result).resolves.toBe(success);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith(
      `${adminBaseURL}/web-studio/api/pages?${query}`,
      { headers: { connection: "close" }, maxRedirects: 0 },
    );
    expect(get.mock.calls[1]).toEqual(get.mock.calls[0]);
  },
);

test("reports both checks and their durations when neither can answer", async () => {
  const { get, result } = read(proxy, studio, success);

  await expect(result).rejects.toThrow(
    /503.*proxy.*SESSION_UNAVAILABLE.*\d+ ms.*503.*Web Studio couldn't verify your access just now.*\d+ ms/,
  );
  expect(get).toHaveBeenCalledTimes(2);
});

test.each([401, 403, 409])(
  "fails a %i without repeating the read",
  async (status) => {
    const { get, result } = read(
      reply(status, { code: "SESSION_UNAVAILABLE" }),
      success,
    );

    await expect(result).rejects.toThrow(String(status));
    expect(get).toHaveBeenCalledOnce();
  },
);

test.each([
  reply(503, { message: "private details" }),
  reply(503, {
    message:
      "Web Studio couldn't verify your access just now. Try again. Other error.",
  }),
  {
    status: () => 503,
    json: () => Promise.reject(new SyntaxError("private details")),
  },
])(
  "fails an unknown 503 without printing the body or repeating the read",
  async (unavailable) => {
    const { get, result } = read(unavailable, success);

    await expect(result).rejects.toThrow(
      /^GET pages failed: 503 unknown in \d+ ms$/,
    );
    expect(get).toHaveBeenCalledOnce();
  },
);

test("rejects another organization's records on the first successful response", async () => {
  const wrong = { ...page, tenant: "30000000-0000-4000-8000-000000000002" };

  const { get, result } = read(
    reply(200, { docs: [wrong], totalDocs: 1 }),
    success,
  );

  await expect(result).rejects.toThrow(/scope/);
  expect(get).toHaveBeenCalledOnce();
});

test("checks the scope again after an outage, even for an empty result", async () => {
  const get = vi
    .fn<() => Promise<ReturnType<typeof reply>>>()
    .mockResolvedValueOnce(proxy)
    .mockResolvedValueOnce(success);

  await expect(expectScopeList({ get }, "pages", query, [])).rejects.toThrow(
    /SESSION_UNAVAILABLE.*200 unexpected scope/,
  );
  expect(get).toHaveBeenCalledTimes(2);
});
