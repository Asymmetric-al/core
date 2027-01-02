import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";
import { isDeepStrictEqual } from "node:util";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { isValidElement } from "react";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import {
  BasePayload,
  createPayloadRequest,
  getAccessResults,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { boundedSearchParams } from "../../../apps/admin/src/cms/web-studio-native-list";
import { preferenceEndpoint } from "./preference-endpoint";

import type { JsonBodyValue } from "../../../apps/admin/lib/value-guards";
import type { FC, PropsWithChildren, ReactElement, ReactNode } from "react";

registerHooks({
  load: (url, context, nextLoad) =>
    /\.(?:css|png|svg)$/.test(url)
      ? { format: "module", shortCircuit: true, source: "export default {}" }
      : nextLoad(url, context),
});

const { renderRoot } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Root/index.js");

const { defaultAdminViews } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Root/adminViews.js");

const { ListView } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/views/List/index.js");

const { TrashView } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/views/CollectionTrash/index.js");

type Search = Parameters<typeof boundedSearchParams>[0]["search"];

type Asked = Parameters<BasePayload["find"]>[0];

const MOST = 100;
const USUAL = 10;
const LIST = ["collections", "pages"];
const TRASH = [...LIST, "trash"];

const staff = {
  id: randomUUID(),
  collection: "principal-links" as const,
  tenantId: randomUUID(),
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const ownPreference = {
  and: [
    { key: { equals: "collection-pages" } },
    { "user.relationTo": { equals: "principal-links" } },
    { "user.value": { equals: staff.id } },
  ],
};

const payload = new BasePayload();
let saved: JsonBodyValue;
let reads: Asked[] = [];

const rowsOf = ({ limit, pagination }: Asked) =>
  limit ?? (pagination === false ? 0 : USUAL);

const results = <Row>(rows: Row, asked: Asked) => ({
  ...rows,
  hasNextPage: false,
  hasPrevPage: false,
  limit: rowsOf(asked),
  page: 1,
  pagingCounter: 1,
  totalDocs: 0,
  totalPages: 1,
});

const find = async (asked: Asked) => {
  if (asked.collection === "payload-preferences") {
    return {
      docs:
        saved !== undefined && isDeepStrictEqual(asked.where, ownPreference)
          ? [{ id: "preference", value: saved }]
          : [],
    };
  }

  reads.push(asked);

  return results({ docs: [] }, asked);
};

const findDistinct = async (asked: Asked) => {
  reads.push(asked);

  return results({ values: [{ title: "News" }, { title: "0" }] }, asked);
};

const save = async ({ data }: { data: { value: JsonBodyValue } }) => {
  saved = data.value;

  return { value: saved };
};

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  const config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  await payload.init({
    config: { ...config, telemetry: false },
    disableDBConnect: true,
    disableOnInit: true,
  });
  Object.assign(payload.db, { find: async () => ({ docs: [] }), upsert: save });

  Object.assign(payload, {
    create: save,
    find,
    findDistinct,
    importMap: new Proxy({}, { get: () => () => null }),
    update: save,
  });
});

beforeEach(() => {
  saved = undefined;
  reads = [];
});

afterAll(() => vi.unstubAllEnvs());

const bounded = (
  path: string[],
  search: Search,
  load: () => Promise<BasePayload> = async () => payload,
) => boundedSearchParams({ path, payload: load, search, userId: staff.id });

function unexpected(): never {
  throw new Error("Payload did not open the list");
}

function elementsIn(node: ReactNode): ReactElement[] {
  if (Array.isArray(node)) {
    return node.flatMap((child: ReactNode) => elementsIn(child));
  }

  return isValidElement<PropsWithChildren>(node)
    ? [node, ...elementsIn(node.props.children)]
    : [];
}

const isViewOf = <Props>(
  element: ReactElement,
  view: FC<Props>,
): element is ReactElement<Props> => element.type === view;

async function open(
  path: string[],
  search: Search = {},
  beforePayloadReads: () => Promise<void> | void = () => {},
) {
  const passed = await bounded(path, search);
  await beforePayloadReads();

  const root = await renderRoot({
    adminViews: defaultAdminViews,
    config: Promise.resolve(payload.config),
    importMap: {},
    initAdminContext: async ({ overrides }) => {
      const req = await createPayloadRequest({
        ...overrides,
        payload,
        req: { ...overrides?.req, headers: new Headers() },
        user: staff,
      });

      return {
        cookies: new Map<string, string>(),
        permissions: await getAccessResults({ req }),
        req,
        user: req.user,
      };
    },
    notFound: unexpected,
    params: Promise.resolve({ segments: path }),
    redirect: unexpected,
    searchParams: Promise.resolve(passed),
  });

  const opened: ReactNode[] = [];

  for (const element of elementsIn(root)) {
    if (isViewOf(element, ListView)) {
      opened.push(await ListView(element.props));
    } else if (isViewOf(element, TrashView)) {
      opened.push(await TrashView(element.props));
    }
  }

  const props: unknown = expect.anything();
  expect(opened).toEqual([expect.objectContaining({ props })]);

  return reads.map(rowsOf);
}

async function saveInAnotherTab(value: JsonBodyValue) {
  const req = await createPayloadRequest({ payload, user: staff });
  req.routeParams = { key: "collection-pages" };
  req.json = async () => ({ value });
  await preferenceEndpoint(payload, "post")(req);
}

async function withRowBudget(limit: number, check: () => Promise<void>) {
  const budget = CAPACITY_PROFILE.budgets["studio.listRows"];
  const original = budget.limit;
  Object.assign(budget, { limit });

  try {
    await check();
  } finally {
    Object.assign(budget, { limit: original });
  }
}

describe("a list Payload opens in Web Studio", () => {
  it.each<[Search, number]>([
    [{}, USUAL],
    [{ limit: "25" }, 25],
    [{ limit: `${MOST}` }, MOST],
    [{ limit: `${MOST + 1}` }, MOST],
    [{ limit: "5000" }, MOST],
    [{ limit: "1e3" }, MOST],
    [{ limit: "Infinity" }, MOST],
    [{ limit: "0" }, MOST],
    [{ limit: "-1" }, MOST],
    [{ limit: "2.5" }, MOST],
    [{ limit: ["5000"] }, MOST],
    [{ limit: ["25", "5000"] }, USUAL],
    [{ limit: "all" }, USUAL],
    [{ limit: "" }, USUAL],
    [{ "limit[]": "5000" }, USUAL],
    [{ "limit[0]": "5000" }, USUAL],
    [{ "[limit]": "5000" }, USUAL],
    [{ limit: "25", "[limit]": "5000" }, 25],
  ])("reads %j as %i rows", async (search, rows) => {
    await expect(open(LIST, search)).resolves.toEqual([rows]);
  });

  it.each<[JsonBodyValue, number]>([
    [{ limit: 50 }, 50],
    [{ limit: MOST + 1 }, MOST],
    [{ limit: 5000 }, MOST],
    [{ limit: "5000" }, MOST],
    [{ limit: -1 }, MOST],
    [{ limit: 2.5 }, MOST],
    [{ limit: "all" }, MOST],
    [{ limit: [5000] }, MOST],
    [{ limit: {} }, MOST],
    [{ limit: 0 }, MOST],
    [{ limit: null }, MOST],
    [{ sort: "title" }, USUAL],
    ["5000", USUAL],
    [null, USUAL],
  ])("reads the saved %j as %i rows", async (preference, rows) => {
    saved = preference;

    await expect(open(LIST)).resolves.toEqual([rows]);
  });

  it("saves the bounded number of rows and leaves the rest of what was saved", async () => {
    saved = { limit: 5000, sort: "title" };
    await open(LIST);

    expect(saved).toEqual({ limit: MOST, sort: "title" });
  });

  it("takes the number in the address before the saved one", async () => {
    saved = { limit: 5000 };

    await expect(open(LIST, { limit: "25" })).resolves.toEqual([25]);
  });

  it("holds the saved number when the one in the address is not a number", async () => {
    saved = { limit: 5000 };

    await expect(open(LIST, { limit: "all" })).resolves.toEqual([MOST]);
  });

  it.each<[string, (n: number) => string]>([
    ["named", (n) => `x${n}`],
    ["numbered", String],
  ])(
    "holds the saved number behind a thousand %s parameters",
    async (_kind, name) => {
      saved = { limit: 5000 };

      const search = Object.fromEntries(
        Array.from({ length: 1000 }, (_, n) => [name(n), ""]),
      );

      await expect(open(LIST, search)).resolves.toEqual([MOST]);
    },
  );

  it("keeps to the saved number it checked when another one is saved meanwhile", async () => {
    saved = { limit: 50 };

    await expect(
      open(LIST, {}, () => {
        saved = { limit: 5000 };
      }),
    ).resolves.toEqual([50]);
  });

  it("holds a number that is saved between its check and Payload's read", async () => {
    await expect(
      open(LIST, {}, async () => {
        await saveInAnotherTab({ limit: 5000 });
      }),
    ).resolves.toEqual([MOST]);
  });

  it("opens with the usual ten rows when the row budget is broken and no number was ever asked for", async () => {
    await withRowBudget(Number.NaN, async () => {
      await expect(open(LIST)).resolves.toEqual([USUAL]);
    });
  });

  it("holds the saved number in the trash too", async () => {
    saved = { limit: 5000 };

    await expect(open(TRASH)).resolves.toEqual([MOST]);
    expect(reads[0]).toMatchObject({ collection: "pages", trash: true });
  });
});

describe("a list grouped by a field", () => {
  it.each<[Search, number]>([
    [{ queryByGroup: '{"News":{"limit":25}}' }, 25],
    [{ queryByGroup: '{"News":{"limit":"50"}}' }, 50],
    [{ queryByGroup: '{"News":{"page":3}}' }, USUAL],
    [{ queryByGroup: '{"News":{"limit":5000}}' }, USUAL],
    [{ queryByGroup: '{"News":{"limit":"0"}}' }, USUAL],
    [{ queryByGroup: '{"News":{"limit":-1}}' }, USUAL],
    [{ queryByGroup: '{"News":{"limit":"all"}}' }, USUAL],
    [{ queryByGroup: '{"News":[]}' }, USUAL],
    [{ queryByGroup: '{"News"' }, USUAL],
    [{ queryByGroup: "null" }, USUAL],
    [{ "queryByGroup[News][limit]": "5000" }, USUAL],
    [{ "[queryByGroup][News][limit]": "5000" }, USUAL],
  ])("reads the group News in %j as %i rows", async (search, rows) => {
    await expect(open(LIST, { ...search, groupBy: "title" })).resolves.toEqual([
      USUAL,
      rows,
      USUAL,
    ]);
  });

  it("does not take a list of limits for groups named by number", async () => {
    await expect(
      open(LIST, { groupBy: "title", queryByGroup: '[{"limit":5000}]' }),
    ).resolves.toEqual([USUAL, USUAL, USUAL]);
  });

  it("keeps the page each group is on", async () => {
    await open(LIST, {
      groupBy: "title",
      queryByGroup: '{"News":{"limit":25,"page":2}}',
    });

    expect(reads[1]).toMatchObject({ limit: 25, page: 2 });
  });

  it("holds the saved number for the groups themselves", async () => {
    saved = { limit: 5000 };

    await expect(open(LIST, { groupBy: "title" })).resolves.toEqual([
      MOST,
      USUAL,
      USUAL,
    ]);
  });
});

describe("the address passed to Payload", () => {
  const noPayload = async () => await Promise.reject(new Error("Not needed"));

  it("keeps everything that asks for no rows", async () => {
    const search = {
      columns: '["title"]',
      page: "2",
      sort: "-updatedAt",
      "where[or][0][and][0][title][like]": "limit",
    };

    await expect(bounded(LIST, search)).resolves.toEqual(search);
  });

  it.each<[string[]]>([
    [["collections", "pages", "7"]],
    [["collections", "pages", "create"]],
    [["collections", "pages", "trash", "7"]],
    [["collections"]],
    [["flows", "templates"]],
    [[]],
  ])("needs nothing saved for /%j", async (path) => {
    await expect(bounded(path, { draft: "true" }, noPayload)).resolves.toEqual({
      draft: "true",
    });
  });

  it.each<[string, string]>([
    ["25", "25"],
    ["5000", `${MOST}`],
    ["0", `${MOST}`],
    ["-1", `${MOST}`],
  ])("asks for the versions of a page with %s as %s", async (limit, rows) => {
    for (const path of [
      ["collections", "pages", "7", "versions"],
      ["collections", "pages", "trash", "7", "versions"],
    ]) {
      await expect(bounded(path, { limit }, noPayload)).resolves.toEqual({
        limit: rows,
      });
    }
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "is refused when the row budget is %s and a number of rows is asked for",
    async (limit) => {
      await withRowBudget(limit, async () => {
        await expect(bounded(LIST, { limit: "25" })).rejects.toThrow(
          "The row budget for Web Studio lists is not a whole number.",
        );
        saved = { limit: 5000 };
        await expect(open(LIST)).rejects.toThrow(
          "The row budget for Web Studio lists is not a whole number.",
        );
      });
    },
  );
});
