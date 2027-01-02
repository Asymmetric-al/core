import { randomUUID } from "node:crypto";
import { registerHooks } from "node:module";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { isValidElement } from "react";
import {
  afterAll,
  assert,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import {
  isJsonBodyArray,
  isJsonBodyRecord,
  isString,
} from "../../../apps/admin/lib/value-guards";
import {
  BasePayload,
  createPayloadRequest,
  getAccessResults,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { webStudioServerFunctions } from "../../../apps/admin/src/cms/web-studio-server-functions";
import { preferenceEndpoint } from "./preference-endpoint";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../apps/admin/lib/value-guards";
import type { Where } from "../../../apps/admin/node_modules/payload/dist/index.js";
import type { FC, PropsWithChildren, ReactElement, ReactNode } from "react";

registerHooks({
  load: (url, context, nextLoad) =>
    /\.(?:css|png|svg)$/.test(url)
      ? { format: "module", shortCircuit: true, source: "export default {}" }
      : nextLoad(url, context),
});

const { createServerFunctionHandler } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/handleServerFunctions.js");

const { VersionsView } =
  await import("../../../apps/admin/node_modules/@payloadcms/ui/dist/views/Versions/index.js");

type Row = JsonBodyObject & { id: string };

type Asked = {
  collection: string;
  field?: string;
  limit?: number;
  page?: number;
  where?: Where;
};

type Written = { collection: string; data: JsonBodyObject; id?: string };

const MOST = 100;
const USUAL = 10;
const OWN = 130;
const TENANT = randomUUID();
const OTHER_TENANT = randomUUID();

const staff = {
  id: randomUUID(),
  collection: "principal-links" as const,
  tenantId: TENANT,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();
const tables = new Map<string, Row[]>();
let reads: { collection: string; rows: number }[] = [];
let afterPreferenceRead = () => {};
let signedIn: typeof staff | null = staff;

function stored(row: Row, path: string): JsonBodyValue {
  let value: JsonBodyValue = row;

  for (const name of path.split(".")) {
    value = isJsonBodyRecord(value) ? value[name] : undefined;
  }

  return value;
}

function holds(
  operator: string,
  value: JsonBodyValue,
  asked: JsonBodyValue,
): boolean {
  switch (operator) {
    case "equals": {
      return value === asked;
    }

    case "exists": {
      return (value !== undefined) === asked;
    }

    case "in": {
      return isJsonBodyArray(asked) && asked.includes(value);
    }

    case "like": {
      return isString(value) && isString(asked) && value.includes(asked);
    }

    case "not_in": {
      return isJsonBodyArray(asked) && !asked.includes(value);
    }

    case "not_like": {
      return (
        isString(asked) && !holds("like", value, asked.replaceAll("%", ""))
      );
    }

    default: {
      throw new Error(`No in-memory operator ${operator}`);
    }
  }
}

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([path, condition]) => {
    if (Array.isArray(condition)) {
      return path.toLowerCase() === "or"
        ? condition.some((part) => matches(row, part))
        : condition.every((part) => matches(row, part));
    }

    return (
      isJsonBodyRecord(condition) &&
      Object.entries(condition).every(([operator, asked]) =>
        holds(operator, stored(row, path), asked),
      )
    );
  });
}

function pageOf<Value>(found: Value[], { limit = 0, page = 1 }: Asked) {
  const most = limit > 0 ? limit : found.length;
  const totalPages = Math.max(1, Math.ceil(found.length / most));

  return {
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
    limit,
    page,
    pagingCounter: (page - 1) * most + 1,
    rows: found.slice((page - 1) * most, page * most),
    totalDocs: found.length,
    totalPages,
  };
}

function foundBy(asked: Asked) {
  const { collection, where } = asked;

  return (tables.get(collection) ?? []).filter(
    (row) => matches(row, where) || matches({ ...row, version: row }, where),
  );
}

async function find(asked: Asked) {
  const { rows: docs, ...paging } = pageOf(foundBy(asked), asked);

  const answer = { ...paging, docs: structuredClone(docs) };

  if (asked.collection === "payload-preferences") {
    afterPreferenceRead();
  } else if (!asked.collection.startsWith("payload-")) {
    reads.push({ collection: asked.collection, rows: asked.limit ?? 0 });
  }

  return answer;
}

async function findDistinct(asked: Asked) {
  const { collection, field = "id" } = asked;
  const values = new Set(foundBy(asked).map((row) => stored(row, field)));
  const { rows, ...paging } = pageOf([...values], asked);
  reads.push({ collection, rows: asked.limit ?? 0 });

  return { ...paging, values: rows.map((value) => ({ [field]: value })) };
}

const versionsOf = async ({ collection, ...asked }: Asked) =>
  await find({ ...asked, collection: `${collection} versions` });

async function create({ collection, data }: Written) {
  const row = { ...data, id: randomUUID() };
  tables.set(collection, [...(tables.get(collection) ?? []), row]);

  return structuredClone(row);
}

async function updateOne({ collection, data, id }: Written) {
  const rows = tables.get(collection) ?? [];
  const row = rows.find((each) => each.id === id);
  assert.isDefined(row);
  const next = { ...row, ...data, id: row.id };
  tables.set(
    collection,
    rows.map((each) => (each === row ? next : each)),
  );

  return structuredClone(next);
}

const PREFERENCE = randomUUID();

const save = (value: JsonBodyValue) => {
  tables.set("payload-preferences", [
    {
      id: PREFERENCE,
      key: "collection-media",
      user: { relationTo: staff.collection, value: staff.id },
      value,
    },
  ]);
};

const savedValue = () => tables.get("payload-preferences")?.[0]?.value;

const picture = (n: number, tenant: string): Row => ({
  id: randomUUID(),
  alt: `Picture ${n}`,
  createdAt: new Date(n * 60_000).toISOString(),
  folder: n % 2 ? "News" : "Events",
  tenant,
  updatedAt: new Date(n * 60_000).toISOString(),
});

const ownPictures = () =>
  (tables.get("media") ?? []).filter(({ tenant }) => tenant === TENANT);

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

  Object.assign(payload.db, {
    beginTransaction: async () => null,
    count: async (asked: Asked) => ({ totalDocs: foundBy(asked).length }),
    countVersions: async ({ collection, ...asked }: Asked) => ({
      totalDocs: foundBy({ ...asked, collection: `${collection} versions` })
        .length,
    }),
    create,
    find,
    findDistinct,
    findOne: async (asked: Asked) => structuredClone(foundBy(asked)[0]) ?? null,
    findVersions: versionsOf,
    queryDrafts: find,
    updateOne,
  });

  Object.assign(payload, {
    importMap: new Proxy({}, { get: () => () => null }),
  });
});

beforeEach(() => {
  tables.clear();

  tables.set(
    "media",
    Array.from({ length: OWN }, (_, index) => [
      picture(index + 1, TENANT),
      picture(index + 1, OTHER_TENANT),
    ]).flat(),
  );

  reads = [];
  signedIn = staff;
  afterPreferenceRead = () => {};
});

afterAll(() => vi.unstubAllEnvs());

const run = async (name: string, args: JsonBodyObject) =>
  await createServerFunctionHandler({
    initAdminContext: async ({ overrides }) => {
      const req = await createPayloadRequest({
        ...overrides,
        payload,
        req: { headers: new Headers() },
        user: signedIn,
      });

      return {
        cookies: new Map<string, string>(),
        locale: undefined,
        permissions: await getAccessResults({ req }),
        req,
        user: req.user,
      };
    },
  })({
    args,
    config: payload.config,
    importMap: {},
    name,
    serverFunctions: webStudioServerFunctions,
  });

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

const drawerProps = z.object({
  data: z.object({
    docs: z.array(z.object({ id: z.string().optional() })),
    totalDocs: z.number(),
  }),
});

async function openDrawer(query?: JsonBodyObject) {
  const answer = await run("render-list", {
    collectionSlug: "media",
    drawerSlug: "choose-a-picture",
    enableRowSelections: false,
    query,
  });

  const { List } = z.object({ List: z.custom<ReactNode>() }).parse(answer);

  const [shown] = elementsIn(List).flatMap(({ props }) => {
    const parsed = drawerProps.safeParse(props);

    return parsed.success ? [parsed.data.data] : [];
  });

  assert.isDefined(shown);

  return shown;
}

async function rowsAsked(query?: JsonBodyObject) {
  await openDrawer(query);

  return reads.map(({ rows }) => rows);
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

const NO_BUDGET = "The row budget for Web Studio lists is not a whole number.";

describe("a list drawer in Web Studio", () => {
  it.each<[JsonBodyValue, number]>([
    [undefined, USUAL],
    [25, 25],
    ["25", 25],
    [MOST, MOST],
    [MOST + 1, MOST],
    [5000, MOST],
    ["5000", MOST],
    ["1e3", MOST],
    [[5000], MOST],
    [0, MOST],
    [-1, MOST],
    [2.5, MOST],
    [Number.POSITIVE_INFINITY, MOST],
    [Number.NaN, USUAL],
    ["all", USUAL],
    ["", USUAL],
    [null, USUAL],
  ])("asked for %o rows reads %i", async (limit, rows) => {
    await expect(rowsAsked({ limit })).resolves.toEqual([rows]);
  });

  it.each<[JsonBodyValue, number]>([
    [{ limit: 50 }, 50],
    [{ limit: 5000 }, MOST],
    [{ limit: "5000" }, MOST],
    [{ limit: 0 }, MOST],
    [{ limit: -1 }, MOST],
    [{ limit: 2.5 }, MOST],
    [{ limit: "all" }, MOST],
    [{ sort: "alt" }, USUAL],
    [null, USUAL],
  ])("with %j saved and nothing asked reads %i", async (value, rows) => {
    save(value);

    await expect(rowsAsked({})).resolves.toEqual([rows]);
  });

  it("holds the saved number when a word is asked for", async () => {
    save({ limit: 5000 });

    await expect(rowsAsked({ limit: "all" })).resolves.toEqual([MOST]);
  });

  it("takes the asked number before the saved one", async () => {
    save({ limit: 5000 });

    await expect(rowsAsked({ limit: 25 })).resolves.toEqual([25]);
  });

  it("saves the bounded number and leaves the rest of what was saved", async () => {
    save({ limit: 5000, sort: "alt" });
    await openDrawer({});

    expect(savedValue()).toMatchObject({ limit: MOST, sort: "alt" });
  });

  it.each<[string, JsonBodyValue, number]>([
    ["nothing", undefined, USUAL],
    ["a smaller number", { limit: 50 }, 50],
  ])(
    "reads what it checked with %s saved when 5000 is saved after every look at it",
    async (_label, value, rows) => {
      if (value !== undefined) {
        save(value);
      }

      afterPreferenceRead = () => save({ limit: 5000 });

      await expect(rowsAsked({})).resolves.toEqual([rows]);
    },
  );

  it("holds the saved number when the request has no query at all", async () => {
    await expect(rowsAsked()).resolves.toEqual([USUAL]);
    save({ limit: 5000 });
    reads = [];

    await expect(rowsAsked()).resolves.toEqual([MOST]);
  });

  it("holds the number a collection starts with", async () => {
    const media = payload.config.collections.find(
      ({ slug }) => slug === "media",
    );

    assert.isDefined(media?.admin.pagination);
    const { pagination } = media.admin;
    const original = pagination.defaultLimit;
    Object.assign(pagination, { defaultLimit: 5000 });

    try {
      await expect(rowsAsked({})).resolves.toEqual([MOST]);
    } finally {
      Object.assign(pagination, { defaultLimit: original });
    }
  });

  it("shows up to a hundred of the organization's own pictures and the rest on the next page", async () => {
    save({ limit: 5000 });
    const first = await openDrawer({});
    const second = await openDrawer({ page: 2 });

    expect([first.docs.length, second.docs.length]).toEqual([MOST, OWN - MOST]);
    expect([first.totalDocs, second.totalDocs]).toEqual([OWN, OWN]);
    expect(
      new Set([...first.docs, ...second.docs].map(({ id }) => id)),
    ).toEqual(new Set(ownPictures().map(({ id }) => id)));
  });

  it("shows nothing of another organization that the request names", async () => {
    await expect(
      openDrawer({
        limit: 5000,
        where: { tenant: { equals: OTHER_TENANT } },
      }),
    ).resolves.toEqual({ docs: [], totalDocs: 0 });
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "is refused before it reads a row when the row budget is %s",
    async (limit) => {
      await withRowBudget(limit, async () => {
        await expect(openDrawer({ limit: 25 })).rejects.toThrow(NO_BUDGET);
        await expect(openDrawer({})).rejects.toThrow(NO_BUDGET);
        save({ limit: 5000 });
        await expect(openDrawer({})).rejects.toThrow(NO_BUDGET);
      });

      expect(reads).toEqual([]);
    },
  );

  it("is refused before it reads a row when nobody is signed in", async () => {
    signedIn = null;

    await expect(openDrawer({ limit: 25 })).rejects.toThrow(
      "Unauthorized, you must be logged in to make this request.",
    );
    expect(reads).toEqual([]);
  });
});

describe("a list drawer grouped by a field", () => {
  const groups: [JsonBodyValue, number][] = [
    [undefined, USUAL],
    [{ News: { limit: 25 } }, 25],
    [{ News: { limit: "50" } }, 50],
    [{ News: { page: 2 } }, USUAL],
    [{ News: { limit: 5000 } }, USUAL],
    [{ News: { limit: "5000" } }, USUAL],
    [{ News: { limit: [5000] } }, USUAL],
    [{ News: { limit: -1 } }, USUAL],
    [{ News: { limit: 5000 }, Events: { limit: 25 } }, USUAL],
    [[{ limit: 5000 }], USUAL],
  ];

  it.each(groups)(
    "with %j asked of its groups reads News as %i rows",
    async (queryByGroup, rows) => {
      await expect(
        rowsAsked({ groupBy: "folder", queryByGroup }),
      ).resolves.toEqual([USUAL, rows, USUAL]);
    },
  );

  it.each(groups.filter(([asked]) => asked !== undefined))(
    "with %j asked as text reads News as %i rows",
    async (asked, rows) => {
      await expect(
        rowsAsked({ groupBy: "folder", queryByGroup: JSON.stringify(asked) }),
      ).resolves.toEqual([USUAL, rows, USUAL]);
    },
  );

  it("ignores groups it cannot read", async () => {
    await expect(
      rowsAsked({ groupBy: "folder", queryByGroup: '{"News"' }),
    ).resolves.toEqual([USUAL, USUAL, USUAL]);
  });

  it("holds the number of groups too", async () => {
    save({ groupBy: "folder", limit: 5000 });

    await expect(rowsAsked({})).resolves.toEqual([MOST, USUAL, USUAL]);
  });
});

describe("Payload's own list of versions in a drawer, which Studio's page history replaces", () => {
  let restoreStudioHistory = () => {};

  function versionsView(): object {
    const pages = payload.config.collections.find(
      ({ slug }) => slug === "pages",
    );

    const edit = pages?.admin.components?.views?.edit;
    assert.isDefined(edit);

    if (!("versions" in edit) || !edit.versions) {
      throw new Error("Pages have no view for their versions");
    }

    return edit.versions;
  }

  beforeAll(() => {
    const view = versionsView();
    const studioHistory = { ...view };
    Object.assign(view, { Component: undefined });

    restoreStudioHistory = () => {
      Object.assign(view, studioHistory);
    };
  });

  afterAll(() => restoreStudioHistory());

  const page: Row = {
    id: randomUUID(),
    _status: "draft",
    createdAt: new Date(0).toISOString(),
    site: randomUUID(),
    tenant: TENANT,
    title: "Harvest",
    updatedAt: new Date(0).toISOString(),
  };

  async function openVersions(searchParams?: JsonBodyObject) {
    tables.set("pages", [page]);
    tables.set(
      "pages versions",
      Array.from({ length: OWN }, () => ({
        id: randomUUID(),
        parent: page.id,
        version: page,
      })),
    );

    const answer = await run("render-document", {
      collectionSlug: "pages",
      docID: page.id,
      drawerSlug: "compare-versions",
      paramsOverride: {
        segments: ["collections", "pages", page.id, "versions"],
      },
      redirectAfterDelete: false,
      redirectAfterDuplicate: false,
      searchParams,
    });

    const { Document } = z
      .object({ Document: z.custom<ReactNode>() })
      .parse(answer);

    const views = elementsIn(Document).filter((element) =>
      isViewOf(element, VersionsView),
    );

    expect(views).toHaveLength(1);
    reads = [];
    await Promise.all(
      views.map(async ({ props }) => await VersionsView(props)),
    );

    return reads[0]?.rows;
  }

  it.each<[JsonBodyValue, number]>([
    [undefined, USUAL],
    ["25", 25],
    [`${MOST}`, MOST],
    ["5000", MOST],
    [5000, MOST],
    ["0", MOST],
    ["-1", MOST],
    ["2.5", MOST],
    ["all", USUAL],
  ])("asked for %o rows reads %i", async (limit, rows) => {
    await expect(openVersions({ limit })).resolves.toBe(rows);
  });

  it("read the usual number when the drawer sends no address", async () => {
    await expect(openVersions()).resolves.toBe(USUAL);
  });

  it("are refused when the row budget is broken and a number is asked for", async () => {
    await withRowBudget(0, async () => {
      await expect(openVersions({ limit: "25" })).rejects.toThrow(NO_BUDGET);
    });
    expect(reads).toEqual([]);
  });
});

describe("the pinned documents on the dashboard", () => {
  const shown = z.object({
    items: z.array(z.object({ id: z.string() })),
    totalDocs: z.number(),
  });

  function pin(pictures: Row[]) {
    tables.set("payload-preferences", [
      {
        id: PREFERENCE,
        key: `ws-activity.${TENANT}.none.pinned-documents`,
        user: { relationTo: staff.collection, value: staff.id },
        value: {
          items: pictures.map(({ id }) => ({ id, collectionSlug: "media" })),
        },
      },
    ]);
  }

  const pinned = async (page: number, limit = USUAL) =>
    shown.parse(
      await run("get-activity-widget-docs", { limit, page, type: "pinned" }),
    );

  const idsOf = (rows: { id: string }[]) => rows.map(({ id }) => id);

  it("are the newest ones, as many as any list may show", async () => {
    pin(ownPictures());

    const answers = [await pinned(1), await pinned(10), await pinned(11)];
    const newest = idsOf(ownPictures()).slice(0, MOST);

    expect(answers.map(({ totalDocs }) => totalDocs)).toEqual([
      MOST,
      MOST,
      MOST,
    ]);
    expect(answers.map(({ items }) => idsOf(items))).toEqual([
      newest.slice(0, USUAL),
      newest.slice(-USUAL),
      newest.slice(-USUAL),
    ]);
    expect(Math.max(...reads.map(({ rows }) => rows))).toBe(MOST);
  });

  it("are all there when no more than that are pinned", async () => {
    pin(ownPictures().slice(0, 7));

    await expect(pinned(1)).resolves.toMatchObject({ totalDocs: 7 });

    pin([]);

    await expect(pinned(1)).resolves.toEqual(
      expect.objectContaining({ items: [], totalDocs: 0 }),
    );
  });

  it("stay saved beyond that number, so changing one pin loses none", async () => {
    pin(ownPictures());
    const before = savedValue();
    await pinned(1);

    const req = await createPayloadRequest({ payload, user: staff });
    req.routeParams = { key: "pinned-documents" };
    const answer = await preferenceEndpoint(payload, "get")(req);

    await expect(answer.json()).resolves.toMatchObject({ value: before });
    expect(savedValue()).toEqual(before);
  });

  it("are refused before one is looked up when the row budget is broken", async () => {
    pin(ownPictures());

    await withRowBudget(0, async () => {
      await expect(pinned(1)).rejects.toThrow(NO_BUDGET);
    });
    expect(reads).toEqual([]);
  });
});
