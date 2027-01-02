import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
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

import {
  isJsonBodyRecord,
  isString,
} from "../../../apps/admin/lib/value-guards";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { protectPlacedForm } from "../../../apps/admin/src/cms/tenancy/form-rules";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../apps/admin/lib/value-guards";
import type {
  PayloadRequest,
  Where,
} from "../../../apps/admin/node_modules/payload/dist/index.js";

const MOST = 100;
const TENANT = randomUUID();
const SITE = randomUUID();
const FORM = randomUUID();

const staff = {
  id: randomUUID(),
  collection: "principal-links" as const,
  tenantId: TENANT,
  assignmentId: randomUUID(),
  staffRole: "development",
  isTenantAdmin: false,
};

type Row = JsonBodyObject & { id: string; createdAt: string };

type Asked = Parameters<BasePayload["find"]>[0];

const payload = new BasePayload();
let forms: Row[] = [];
let pages: Row[] = [];
let reads: { asked: Asked; ids: string[]; limit: number }[] = [];
let betweenReads = () => {};

const idOfPage = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const formSection = { blockType: "form", form: FORM };

const page = (n: number, more: JsonBodyObject = {}): Row => ({
  id: idOfPage(n),
  createdAt: new Date(n * 60_000).toISOString(),
  tenant: TENANT,
  site: SITE,
  title: `Page ${n}`,
  layout: [{ blockType: "hero" }, { blockType: "form", form: randomUUID() }],
  ...more,
});

const website = (total: number, placedOn: number[] = []) =>
  Array.from({ length: total }, (_, index) =>
    page(
      index + 1,
      placedOn.includes(index + 1) ? { layout: [formSection] } : {},
    ),
  );

const isAfter = (left: JsonBodyValue, right: JsonBodyValue) =>
  isString(left) && isString(right) && left > right;

function holds(operator: string, stored: JsonBodyValue, asked: JsonBodyValue) {
  switch (operator) {
    case "equals": {
      return stored === asked;
    }

    case "greater_than": {
      return isAfter(stored, asked);
    }

    default: {
      throw new Error(`No in-memory operator ${operator}`);
    }
  }
}

function matches(row: Row, where: Where = {}): boolean {
  return Object.entries(where).every(([path, condition]) =>
    Array.isArray(condition)
      ? condition.every((part) => matches(row, part))
      : isJsonBodyRecord(condition) &&
        Object.entries(condition).every(([operator, asked]) =>
          holds(operator, row[path], asked),
        ),
  );
}

function inOrder(rows: Row[], sort: string) {
  const key = sort.replace(/^-/, "");
  const direction = sort.startsWith("-") ? -1 : 1;

  return [...rows].sort(
    (left, right) => direction * (isAfter(left[key], right[key]) ? 1 : -1),
  );
}

const find = async (asked: Asked) => {
  const [sort = "-createdAt"] = [asked.sort].flat();
  const rows = asked.collection === "pages" ? pages : forms;

  const found = inOrder(
    rows.filter((row) => matches(row, asked.where)),
    sort,
  );

  const limit = asked.limit ?? (asked.pagination === false ? 0 : 10);
  const most = limit > 0 ? limit : found.length;
  const start = ((asked.page ?? 1) - 1) * most;

  const docs = found.slice(start, start + most).map((row) => ({
    ...Object.fromEntries(
      Object.entries(row).filter(
        ([key]) => !asked.select || key in asked.select,
      ),
    ),
    id: row.id,
  }));

  if (asked.collection === "pages") {
    reads.push({ asked, ids: docs.map(({ id }) => id), limit });
    betweenReads();
  }

  return { docs };
};

const isBounded = ({ limit }: { limit: number }) => limit >= 1 && limit <= MOST;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  payload.config = await (
    await import("../../../apps/admin/payload.config")
  ).default;

  const execute = async () => ({ rows: [{ locked: true }] });

  Object.assign(payload, {
    db: { sessions: { deletion: { db: { execute } } } },
    find,
  });
});

beforeEach(() => {
  const createdAt = new Date(0).toISOString();
  forms = [{ id: FORM, createdAt, tenant: TENANT, site: SITE }];
  pages = [];
  reads = [];
  betweenReads = () => {};
});

afterAll(() => vi.unstubAllEnvs());

const formsCollection = () => {
  const found = payload.config.collections.find(({ slug }) => slug === "forms");
  assert.isDefined(found);

  return found;
};

const requestTo = async (store: BasePayload): Promise<PayloadRequest> =>
  await createPayloadRequest({
    payload: store,
    user: staff,
    req: new Request(
      `https://admin.test/web-studio/api/forms/${FORM}/placements`,
    ),
  });

async function placements() {
  const { endpoints } = formsCollection();
  assert(Array.isArray(endpoints));

  const endpoint = endpoints.find(({ path }) => path === "/:id/placements");

  assert.isDefined(endpoint);
  const req = await requestTo(payload);
  Object.assign(req, { routeParams: { id: FORM } });
  const response = await endpoint.handler(req);
  const body: unknown = await response.json();

  return { body, status: response.status };
}

async function deletion() {
  const req = await requestTo(payload);
  Object.assign(req, { transactionID: "deletion" });

  await protectPlacedForm({
    collection: formsCollection(),
    context: {},
    id: FORM,
    req,
  });
}

const refusal = (title: string) => ({
  message: `This form is on the page “${title}”. Remove it there first.`,
  status: 409,
});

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

describe("the pages a form is on", () => {
  it("are all listed, newest first, from reads of up to a hundred pages", async () => {
    const placedOn = [250, 201, 200, 125, 101, 100, 1];
    pages = website(250, placedOn);

    await expect(placements()).resolves.toEqual({
      status: 200,
      body: {
        docs: placedOn.map((n) => ({ id: idOfPage(n), title: `Page ${n}` })),
      },
    });
    expect(reads.map(({ limit }) => limit)).toEqual([MOST, MOST, MOST]);
  });

  it.each([0, 1, 99, 100, 101, 200, 250])(
    "are looked for on each of %i pages once",
    async (total) => {
      pages = website(total);

      await expect(placements()).resolves.toMatchObject({ body: { docs: [] } });
      expect(reads.flatMap(({ ids }) => ids).sort()).toEqual(
        pages.map(({ id }) => id),
      );
      expect(reads.every(isBounded)).toBe(true);
    },
  );

  it("leave out another website and another organization", async () => {
    pages = [
      page(1, { layout: [formSection], site: randomUUID() }),
      page(2, { layout: [formSection], tenant: randomUUID() }),
      page(3, { layout: [formSection] }),
    ];

    await expect(placements()).resolves.toMatchObject({
      body: { docs: [{ id: idOfPage(3), title: "Page 3" }] },
    });
  });

  it("are read from the database in id order, each read after the last page of the one before", async () => {
    pages = website(MOST + 1);
    await placements();
    const second = reads[1]?.asked;
    assert.isDefined(second);

    const sent: { text: string; values: unknown[] }[] = [];

    const query = async ({ text }: { text: string }, values: unknown[]) => {
      sent.push({ text, values });

      return { rows: [] };
    };

    const store = new BasePayload();

    await store.init({
      config: { ...payload.config, telemetry: false },
      disableDBConnect: true,
      disableOnInit: true,
    });
    Object.assign(store.db, { pool: { query } });
    await store.db.connect?.();
    sent.length = 0;
    await store.find({ ...second, req: await requestTo(store) });

    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toMatch(
      /"parent_id" > \$\d+.* order by "_pages_v"\."parent_id" asc, .* limit \$\d+$/,
    );
    expect(sent[0]?.values).toContain(idOfPage(MOST));
    expect(sent[0]?.values.at(-1)).toBe(MOST);
  });
});

describe("deleting a form", () => {
  it("is refused when its only page comes after the first hundred", async () => {
    pages = website(201, [101]);

    await expect(deletion()).rejects.toMatchObject(refusal("Page 101"));
    expect(reads.every(isBounded)).toBe(true);
  });

  it("is refused when another page goes away between two reads", async () => {
    pages = website(201, [101]);

    betweenReads = () => {
      const [gone] = reads[0]?.ids ?? [];
      pages = pages.filter(({ id }) => id !== gone);
    };

    await expect(deletion()).rejects.toMatchObject(refusal("Page 101"));
  });

  it("goes ahead once every page was looked at and none has the form", async () => {
    pages = website(201);

    await expect(deletion()).resolves.toBeUndefined();
    expect(new Set(reads.flatMap(({ ids }) => ids)).size).toBe(201);
    expect(reads.every(isBounded)).toBe(true);
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "is refused before a page is read when the row budget is %s",
    async (limit) => {
      pages = website(1, [1]);

      await withRowBudget(limit, async () => {
        await expect(deletion()).rejects.toMatchObject({
          message: "We couldn’t check where this form is used. Try again.",
          status: 503,
        });
      });
      expect(reads).toEqual([]);
    },
  );
});
