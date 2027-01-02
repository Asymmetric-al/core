import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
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
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { upsertPreferences } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/upsertPreferences.js";

import { preferenceEndpoint } from "./preference-endpoint";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../apps/admin/lib/value-guards";

const MOST = 100;
const LIST = "collection-pages";

const staff = {
  id: randomUUID(),
  collection: "principal-links" as const,
  tenantId: randomUUID(),
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

const payload = new BasePayload();
let stored: JsonBodyObject | undefined;

const write = async ({ data }: { data: JsonBodyObject }) => {
  stored = { id: "preference", ...stored, ...data };

  return structuredClone(stored);
};

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  const { default: config } =
    await import("../../../apps/admin/payload.config");

  await payload.init({
    config: { ...(await config), telemetry: false },
    disableDBConnect: true,
    disableOnInit: true,
  });

  Object.assign(payload.db, {
    create: write,
    find: async () => ({
      docs: stored ? [structuredClone(stored)] : [],
      hasNextPage: false,
      hasPrevPage: false,
      limit: 1,
      page: 1,
      pagingCounter: 1,
      totalDocs: stored ? 1 : 0,
      totalPages: 1,
    }),
    findOne: async () => structuredClone(stored) ?? null,
    updateOne: write,
    upsert: write,
  });
});

beforeEach(() => {
  stored = undefined;
});

afterAll(() => vi.unstubAllEnvs());

async function post(key: string, body: string) {
  const req = await createPayloadRequest({ payload, user: staff });
  req.routeParams = { key };

  req.json = async () => {
    const sent: unknown = JSON.parse(body);

    return sent;
  };

  await preferenceEndpoint(payload, "post")(req);
}

type Save = (key: string, value: JsonBodyObject) => Promise<void>;

const ways: [string, Save][] = [
  [
    "the browser",
    async (key, value) => await post(key, JSON.stringify({ value })),
  ],
  [
    "the browser, with nothing around the value",
    async (key, value) => await post(key, JSON.stringify(value)),
  ],
  [
    "a list that Payload opens",
    async (key, value) => {
      const req = await createPayloadRequest({ payload, user: staff });
      await upsertPreferences({ key, req, value });
    },
  ],
];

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

describe.each(ways)("the size of a list saved by %s", (_way, save) => {
  it.each<[JsonBodyValue, number]>([
    [50, 50],
    ["25", 25],
    [MOST, MOST],
    [MOST + 1, MOST],
    [5000, MOST],
    ["5000", MOST],
    [0, MOST],
    [-1, MOST],
    [2.5, MOST],
    ["all", MOST],
    [[5000], MOST],
    [null, MOST],
  ])("keeps %j as %i rows beside the rest", async (limit, rows) => {
    await save(LIST, { limit, sort: "title" });

    expect(stored).toMatchObject({
      key: LIST,
      value: { limit: rows, sort: "title" },
    });
  });

  it("stays unset when none is saved", async () => {
    await save(LIST, { sort: "title" });

    expect(stored?.value).toEqual({ sort: "title" });
  });

  it.each(["nav", "pages-edit-7", "collection-nowhere"])(
    "leaves the setting %s as it is",
    async (key) => {
      await save(key, { limit: 5000 });

      expect(stored).toMatchObject({ key, value: { limit: 5000 } });
    },
  );

  it.each([0, 0.5, Number.NaN])(
    "is refused when the row budget is %s, and a setting without one is saved",
    async (limit) => {
      await withRowBudget(limit, async () => {
        await expect(save(LIST, { limit: 25 })).rejects.toThrow(
          "The row budget for Web Studio lists is not a whole number.",
        );
        expect(stored).toBeUndefined();
        await save(LIST, { sort: "title" });
      });

      expect(stored?.value).toEqual({ sort: "title" });
    },
  );
});

describe("a number saved before the limit existed", () => {
  it("is held as soon as anything else about the list is saved", async () => {
    stored = {
      id: "preference",
      key: LIST,
      user: { relationTo: staff.collection, value: staff.id },
      value: { limit: 5000 },
    };
    const req = await createPayloadRequest({ payload, user: staff });

    await expect(
      upsertPreferences({ key: LIST, req, value: { sort: "title" } }),
    ).resolves.toEqual({ limit: MOST, sort: "title" });
    expect(stored.value).toEqual({ limit: MOST, sort: "title" });
  });
});

describe("a request that cannot be read", () => {
  it("is refused and leaves the saved list as it is", async () => {
    await post(LIST, '{"value":{"limit":25,"sort":"title"}}');

    await expect(post(LIST, '{"value":')).rejects.toThrow(SyntaxError);
    expect(stored?.value).toEqual({ limit: 25, sort: "title" });
  });
});
