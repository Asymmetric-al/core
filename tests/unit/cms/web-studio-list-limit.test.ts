import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  fetchSitePageOrders,
  fetchSitePages,
} from "../../../apps/admin/src/cms-ui/web-studio/pages/shared/use-site-pages";
import { boundedLists } from "../../../apps/admin/src/cms/web-studio-api-route";

const ORIGIN = "https://admin.example.org";
const API = `${ORIGIN}/web-studio/api/`;
const MOST = budgetLimit("studio.listRows");

const REFUSAL = {
  errors: [{ message: `Ask for up to ${MOST} items at a time.` }],
};

const OVERRIDE = {
  "Content-Type": "application/x-www-form-urlencoded",
  "X-Payload-HTTP-Method-Override": "GET",
};

async function ask(request: Request) {
  const list = vi.fn(async (sent: Request) =>
    Response.json({ body: await sent.text() }),
  );

  const response = await boundedLists(list)(request, {});

  return {
    asked: list.mock.calls.length,
    response,
    sent: list.mock.calls[0]?.[0],
  };
}

const get = (path: string) => ask(new Request(`${API}${path}`));

const post = (path: string, body: string, headers: Record<string, string>) =>
  ask(new Request(`${API}${path}`, { method: "POST", body, headers }));

describe("a Web Studio list", () => {
  it.each([
    "pages",
    "pages?limit=1",
    `pages?limit=${MOST}`,
    `pages?limit=${MOST}&pagination=false`,
    `pages/versions?limit=${MOST}`,
    "pages?pagination=true",
    "pages/7?limit=0",
    "pages/count?limit=0",
    "forms/7/placements",
    "web-studio/media/answers?limit=0",
  ])("answers %s", async (path) => {
    const { asked, response } = await get(path);

    expect(response.status).toBe(200);
    expect(asked).toBe(1);
  });

  it.each([
    `pages?limit=${MOST + 1}`,
    `pages/?limit=${MOST + 1}`,
    `pages/versions?limit=${MOST + 1}`,
    "pages?limit=0",
    "pages?limit=-1",
    "pages?limit=",
    "pages?limit=Infinity",
    "pages?limit=1e3",
    "pages?limit=1&limit=5000",
    "pages?limit[]=5000",
    "pages?limit%5B0%5D=5000",
    "pages?[limit]=5000",
    "pages?%5Blimit%5D=5000",
    "pages?pagination=false",
    "pages?pagination[]=false",
    "pages?[pagination]=false",
    "forms?depth=0&pagination=false&draft=true",
    `pages?limit=${MOST + 1}&where[title][in]=7,8`,
    `pages?limit=${MOST + 1}&where[id][not_in]=7,8`,
    `pages?limit=${MOST + 1}&where[id][in]=`,
    `pages?limit=${MOST + 1}&select[id][in]=7`,
    `pages?limit=${MOST + 1}&where[author][id][in]=7`,
    `pages?limit=${MOST + 1}&where[and][key][id][in]=7`,
    `pages?limit=${MOST + 1}&where[id][in][label]=7`,
    `pages?limit=${MOST + 1}&where[id][in][0][extra]=7`,
    "pages?limit[]=5000&where[id][in]=7,8",
  ])("refuses %s before anything is read", async (path) => {
    const { asked, response } = await get(path);

    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual(REFUSAL);
    expect(asked).toBe(0);
  });

  it.each([
    "limit=0&where[or][1][and][0][id][in]=7,8",
    "limit=0&where[and][0][or][2][id][in][]=7",
    "pagination=false&where[or][0][id][in]=7&where[or][1][title][exists]=true",
  ])("refuses an unbounded alternative before reading %s", async (query) => {
    for (const { asked, response } of [
      await get(`pages?${query}`),
      await post("pages", query, OVERRIDE),
    ]) {
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual(REFUSAL);
      expect(asked).toBe(0);
    }
  });

  it("answers Payload's own lookup of names, which asks for 250 rows by ID, and changes only that number", async () => {
    const ids = Array.from({ length: 250 }, () => randomUUID());

    const query = {
      depth: "0",
      draft: "true",
      limit: "250",
      "where[id][in]": ids.join(","),
      "select[title]": "true",
    };

    const request = new Request(`${API}pages?${new URLSearchParams(query)}`, {
      headers: { "Accept-Language": "en", Cookie: "session=1" },
    });

    const list = vi.fn(async (sent: Request) => {
      const asked = new URL(sent.url).searchParams;
      const found = asked.get("where[id][in]")?.split(",") ?? [];

      return Response.json(found.slice(0, Number(asked.get("limit"))));
    });

    const response = await boundedLists(list)(request, {});
    const sent = list.mock.calls[0]?.[0];

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(ids.slice(0, MOST));
    expect([...new URL(sent?.url ?? API).searchParams]).toEqual(
      Object.entries({ ...query, limit: String(MOST) }),
    );
    expect([...(sent?.headers ?? [])]).toEqual([...request.headers]);
  });

  it.each([
    `limit=${MOST + 1}&where[id][in]=7,8`,
    "limit=0&where[id][in][0]=7&where[id][in][1]=8",
    "pagination=false&where[and][0][id][in][0]=7",
    "limit=0&where[and][1][and][0][id][in][]=7,8",
  ])(
    "answers a read by ID that asks for too many rows with as many as one list may show, also when sent as a POST: %s",
    async (query) => {
      const reads = [
        await get(`pages?${query}`),
        await post("pages", query, OVERRIDE),
      ];

      for (const { response, sent } of reads) {
        expect(response.status).toBe(200);
        expect(sent?.method).toBe("GET");
        expect(new URL(sent?.url ?? API).searchParams.get("limit")).toBe(
          String(MOST),
        );
      }
    },
  );

  it.each([
    ["pages", "limit=0&depth=0", OVERRIDE],
    [
      "pages",
      "pagination=false",
      {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-HTTP-Method-Override": "GET",
      },
    ],
    ["pages?depth=0", "limit=0", OVERRIDE],
    ["pages?depth=0", "pagination=false", OVERRIDE],
    ["pages?limit=1", `limit=${MOST + 1}`, OVERRIDE],
  ])(
    "holds for a read sent as a POST, with its address and its body together: %s and %s",
    async (path, body, headers) => {
      const { asked, response } = await post(path, body, headers);

      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual(REFUSAL);
      expect(asked).toBe(0);
    },
  );

  it.each([
    {
      type: "application/x-www-form-urlencoded",
      body: `limit=${MOST}&where[title][like]=a+b%26c`,
      limit: String(MOST),
    },
    {
      type: "application/json",
      body: String.raw`{"locale":"en\u0026limit=0"}`,
      limit: null,
    },
  ])(
    "passes on the read it has checked and never the POST itself: $type",
    async ({ type, body, limit }) => {
      const { response, sent } = await post("pages?draft=true", body, {
        ...OVERRIDE,
        "Content-Type": type,
        Cookie: "session=1",
      });

      const asked = new URL(sent?.url ?? API).searchParams;

      expect(response.status).toBe(200);
      expect(sent?.method).toBe("GET");
      await expect(response.json()).resolves.toEqual({ body: "" });
      expect(sent?.headers.get("cookie")).toBe("session=1");
      expect(asked.get("draft")).toBe("true");
      expect(asked.get("limit")).toBe(limit);
      expect([...asked].slice(1)).toEqual([...new URLSearchParams(body)]);
    },
  );

  it("leaves a save alone", async () => {
    const { response } = await post("pages?limit=0", "{}", {
      "Content-Type": "application/json",
    });

    expect(response.status).toBe(200);
  });
});

describe("the lists Studio reads for itself", () => {
  const site = {
    apiRoute: "/web-studio/api",
    siteId: "11111111-1111-4111-8111-111111111111",
  };

  afterEach(() => vi.unstubAllGlobals());

  function serve(rows: readonly { id: string }[]) {
    const asked: string[] = [];

    const list = boundedLists(async (request: Request) => {
      const { searchParams } = new URL(request.url);
      const page = Number(searchParams.get("page"));
      const limit = Number(searchParams.get("limit"));
      const sorts = searchParams.get("sort")?.split(",") ?? [];
      const isFixed = sorts.includes("id") || page % 2 === 1;
      const ordered = isFixed ? rows : [...rows].reverse();
      const hasNextPage = page * limit < rows.length;
      asked.push(`${page} of ${limit}`);

      return Response.json({
        docs: ordered.slice((page - 1) * limit, page * limit),
        hasNextPage,
        nextPage: hasNextPage ? page + 1 : null,
      });
    });

    vi.stubGlobal("fetch", (address: string, init?: RequestInit) =>
      list(new Request(new URL(address, ORIGIN), init), {}),
    );

    return asked;
  }

  const inBatches = [`1 of ${MOST}`, `2 of ${MOST}`, `3 of ${MOST}`];

  it("finds every page of a website once, also when all were made at the same moment", async () => {
    const pages = Array.from({ length: MOST * 2 + 1 }, (_, index) => ({
      id: randomUUID(),
      title: `Page ${index}`,
    }));

    const asked = serve(pages);
    const found = await fetchSitePages(site);

    expect(found.map(({ id }) => id)).toEqual(pages.map(({ id }) => id));
    expect(asked).toEqual(inBatches);
  });

  it("finds the place of every page once", async () => {
    const orders = Array.from({ length: MOST * 2 + 1 }, (_, position) => ({
      id: randomUUID(),
      page: randomUUID(),
      position,
    }));

    const asked = serve(orders);

    await expect(fetchSitePageOrders(site)).resolves.toEqual(
      new Map(orders.map(({ page, position }) => [page, position])),
    );
    expect(asked).toEqual(inBatches);
  });

  it("still reads a website with 10,000 pages", async () => {
    serve(
      Array.from({ length: 10_000 }, (_, position) => ({
        id: randomUUID(),
        page: randomUUID(),
        position,
      })),
    );

    const [pages, places] = await Promise.all([
      fetchSitePages(site),
      fetchSitePageOrders(site),
    ]);

    expect(pages).toHaveLength(10_000);
    expect(places.size).toBe(10_000);
  });
});

describe("the Web Studio route", () => {
  beforeAll(() => {
    vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
    vi.stubEnv("RESEND_API_KEY", undefined);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", undefined);
  });

  afterAll(() => vi.unstubAllEnvs());

  it("holds the bound for GET and for a read sent as a POST", async () => {
    const route =
      await import("../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");

    const args = { params: Promise.resolve({ slug: ["pages"] }) };

    const answers = await Promise.all([
      route.GET(new Request(`${API}pages?limit=0`), args),
      route.POST(
        new Request(`${API}pages`, {
          method: "POST",
          body: "limit=0",
          headers: { ...OVERRIDE, origin: ORIGIN },
        }),
        args,
      ),
    ]);

    for (const answer of answers) {
      expect(answer.status).toBe(400);
      await expect(answer.json()).resolves.toEqual(REFUSAL);
    }
  }, 60_000);
});
