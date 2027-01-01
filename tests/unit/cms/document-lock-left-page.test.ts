import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";

import { handleFormStateLocking } from "../../../apps/admin/node_modules/@payloadcms/ui/dist/utilities/handleFormStateLocking.js";
import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import {
  LOCKED_DOCUMENTS_SLUG,
  withOrganizationLocks,
} from "../../../apps/admin/src/cms/document-locks";
import {
  isJsonBodyRecord,
  isNumber,
  isString,
} from "../../../apps/admin/lib/value-guards";

import type {
  JsonBodyObject,
  JsonBodyValue,
} from "../../../apps/admin/lib/value-guards";
import type { Where } from "../../../apps/admin/node_modules/payload/dist/index.js";

const DOCUMENT = "doc-1";
const PAGE_ONE = "00000000-0000-4000-8000-000000000001";
const PAGE_TWO = "00000000-0000-4000-8000-000000000002";

type Row = JsonBodyObject & { id: string };

const payload = new BasePayload();
const tables = new Map<string, Row[]>();
let made = 0;

const rowsOf = (collection: string) => tables.get(collection) ?? [];

function plain(data: unknown): JsonBodyObject {
  const copy: unknown = structuredClone(data);

  if (!isJsonBodyRecord(copy)) {
    throw new TypeError("Expected a plain object");
  }

  return copy;
}

function valueAt(row: Row, path: string): JsonBodyValue {
  let value: JsonBodyValue = row;

  for (const key of path.split(".")) {
    value = isJsonBodyRecord(value) ? value[key] : undefined;
  }

  return value;
}

const inOrder = (first: JsonBodyValue, second: JsonBodyValue) =>
  isString(first) && isString(second) && first < second;

const compared = {
  equals: (stored: JsonBodyValue, asked: JsonBodyValue) => stored === asked,
  exists: (stored: JsonBodyValue, asked: JsonBodyValue) =>
    (stored !== undefined) === asked,
  greater_than: (stored: JsonBodyValue, asked: JsonBodyValue) =>
    inOrder(asked, stored),
  in: (stored: JsonBodyValue, asked: JsonBodyValue) =>
    Array.isArray(asked) && asked.includes(stored),
  less_than: inOrder,
};

const isCompared = (operator: string): operator is keyof typeof compared =>
  Object.hasOwn(compared, operator);

function holds(operator: string, stored: JsonBodyValue, asked: JsonBodyValue) {
  if (!isCompared(operator)) {
    throw new Error(`No in-memory operator ${operator}`);
  }

  return compared[operator](stored, asked);
}

function matches(row: Row, where: unknown = {}): boolean {
  return Object.entries(plain(where)).every(([path, condition]) => {
    if (Array.isArray(condition)) {
      return condition.every((part) => matches(row, part));
    }

    return (
      isJsonBodyRecord(condition) &&
      Object.entries(condition).every(([operator, asked]) =>
        holds(operator, valueAt(row, path), asked),
      )
    );
  });
}

function page<T>(docs: T[]) {
  return {
    docs,
    hasNextPage: false,
    hasPrevPage: false,
    limit: 0,
    pagingCounter: 1,
    totalDocs: docs.length,
    totalPages: 1,
  };
}

const matching = (collection: string, where?: Where) =>
  rowsOf(collection).filter((row) => matches(row, where));

function add(collection: string, data: unknown): Row {
  made += 1;

  const row = {
    updatedAt: new Date().toISOString(),
    ...plain(data),
    id: `row-${made}`,
  };

  tables.set(collection, [...rowsOf(collection), row]);

  return row;
}

const remove = (collection: string, where?: Where) =>
  tables.set(
    collection,
    rowsOf(collection).filter((row) => !matches(row, where)),
  );

type Asked = { collection: string; where?: Where };

type Written = { collection: string; data: JsonBodyObject };

let created: string[] = [];
let afterCreate = async () => {};
let afterNoteRead = async () => {};
let afterNoteWrite = async () => {};

const removeAsked = async ({ collection, where }: Asked) => {
  remove(collection, where);

  return null;
};

const inMemory = {
  beginTransaction: async () => "departure",
  commitTransaction: async () => {},
  rollbackTransaction: async () => {},
  sessions: { departure: { db: { execute: async () => ({ rows: [] }) } } },
  pool: {
    query: async (
      sql: string,
      [key, note]: [string, { order: number; open: boolean }],
    ) => {
      if (sql.startsWith("DELETE") || key.startsWith("studio-lease:")) {
        return { rows: [] };
      }

      const where = { key: { equals: key } };
      const current = matching("payload-kv", where)[0];
      const order = current && valueAt(current, "data.order");

      if (isNumber(order) && order >= note.order) {
        return { rows: [current] };
      }

      remove("payload-kv", where);
      const row = add("payload-kv", { key, data: note });

      if (!note.open) {
        await afterNoteWrite();
      }

      return { rows: [row] };
    },
  },
  create: async ({ collection, data }: Written) => {
    const row = add(collection, data);
    created.push(collection);
    await afterCreate();

    return row;
  },
  deleteMany: removeAsked,
  deleteOne: removeAsked,
  find: async ({ collection, where }: Asked) =>
    page(matching(collection, where)),
  findOne: async ({ collection, where }: Asked) => {
    const row = matching(collection, where)[0] ?? null;

    if (collection === "payload-kv" && row) {
      await afterNoteRead();
    }

    return row;
  },
  updateOne: async ({ collection, where }: Asked) =>
    matching(collection, where)[0] ?? null,
};

beforeAll(async () => {
  const { default: config } =
    await import("../../../apps/admin/payload.config");

  await payload.init({
    config: { ...(await config), telemetry: false },
    disableDBConnect: true,
    disableOnInit: true,
  });
  Object.assign(payload.db, inMemory);
  Object.assign(payload, {
    find: async (asked: Asked) =>
      asked.collection === LOCKED_DOCUMENTS_SLUG
        ? await inMemory.find(asked)
        : page([{ id: DOCUMENT }]),
  });
});

beforeEach(() => {
  tables.clear();
  created = [];
  afterCreate = async () => {};

  afterNoteRead = async () => {};

  afterNoteWrite = async () => {};
});

afterAll(async () => {
  await payload.destroy();
});

const person = (id: string) => ({
  id,
  collection: "principal-links" as const,
  tenantId: "selected",
});

const request = async (who: string, headers: Record<string, string>) =>
  await createPayloadRequest({
    payload,
    req: { headers: new Headers(headers) },
    user: person(who),
  });

const leave = async (
  who: string,
  pageId: string,
  nth: number,
  held?: Where,
) => {
  await payload.delete({
    collection: LOCKED_DOCUMENTS_SLUG,
    overrideAccess: false,
    req: await request(who, {
      "x-asym-web-studio-editor-left": `${pageId}:${nth}`,
    }),
    where: {
      "document.relationTo": { equals: "navigation" },
      "document.value": { equals: DOCUMENT },
      ...(held ?? { "user.value": { equals: who } }),
    },
  });
};

const check = async (
  who: string,
  pageId: string,
  nth: number,
  meanwhile: () => Promise<void> = async () => {},
) => {
  const readState = withOrganizationLocks(
    async (args: {
      req: Awaited<ReturnType<typeof request>>;
      collectionSlug: string;
      id: string;
      returnLockStatus: boolean;
      updateLastEdited: boolean;
    }) => {
      await meanwhile();

      return args.returnLockStatus
        ? await handleFormStateLocking(args)
        : undefined;
    },
  );

  return await readState({
    req: await request(who, {
      "x-asym-web-studio-editor-call": `${pageId}:${nth}`,
    }),
    collectionSlug: "navigation",
    id: DOCUMENT,
    returnLockStatus: true,
    updateLastEdited: false,
  });
};

const holders = () =>
  rowsOf(LOCKED_DOCUMENTS_SLUG).map((row) => valueAt(row, "user.value"));

const takeOver = (who: string) =>
  tables.set(
    LOCKED_DOCUMENTS_SLUG,
    rowsOf(LOCKED_DOCUMENTS_SLUG).map((row) => ({
      ...row,
      user: { relationTo: "principal-links", value: who },
    })),
  );

describe("a check still under way when its page is left (AL-2671 FR-183)", () => {
  it("leaves no lock behind on a document that was taken over", async () => {
    await check("first", PAGE_ONE, 1);
    takeOver("second");
    expect(holders()).toEqual(["second"]);

    await check("second", PAGE_TWO, 1, () => leave("second", PAGE_TWO, 2));

    expect(holders()).toEqual([]);
  });

  it.each([1, 0])(
    "leaves no lock behind when it would have been the page's first (call %i)",
    async (order) => {
      await check("first", PAGE_ONE, order, () => leave("first", PAGE_ONE, 2));
      expect(holders()).toEqual([]);
    },
  );

  it.each([1, 0])(
    "writes no lock at all when it starts after the release (call %i)",
    async (order) => {
      await leave("first", PAGE_ONE, 2);
      await check("first", PAGE_ONE, order);
      expect(created).toEqual([]);
      expect(holders()).toEqual([]);
    },
  );

  it.each([
    ["and", { and: [{ "user.value": { equals: "first" } }] }],
    ["or", { or: [{ "user.value": { equals: "first" } }] }],
  ])("notes a release that also has an %s group", async (_group, held) => {
    await check("first", PAGE_ONE, 3);
    await leave("first", PAGE_ONE, 2, held);
    expect(holders()).toEqual(["first"]);

    await leave("first", PAGE_ONE, 4, held);
    expect(holders()).toEqual([]);

    await check("first", PAGE_ONE, 3);
    expect(created).toEqual([LOCKED_DOCUMENTS_SLUG]);
    expect(holders()).toEqual([]);
  });

  it("ignores an earlier release delivered after the next close", async () => {
    await check("first", PAGE_ONE, 3, async () => {
      await leave("first", PAGE_ONE, 4);
      await leave("first", PAGE_ONE, 2);
    });
    expect(holders()).toEqual([]);
  });

  it("keeps the current lock when the earlier release starts after reopening", async () => {
    await check("first", PAGE_ONE, 3);
    await leave("first", PAGE_ONE, 2);
    expect(holders()).toEqual(["first"]);
  });

  it("keeps the new lock if the page reopens while the release is in progress", async () => {
    await check("first", PAGE_ONE, 1);
    afterNoteWrite = async () => {
      await check("first", PAGE_ONE, 3);
    };

    await leave("first", PAGE_ONE, 2);
    expect(holders()).toEqual(["first"]);
  });

  it("keeps the new lock if the document reopens before the old check finishes", async () => {
    await check("first", PAGE_ONE, 1, async () => {
      await leave("first", PAGE_ONE, 2);
      await check("first", PAGE_ONE, 3);
    });
    expect(holders()).toEqual(["first"]);
  });

  it("keeps a reopened lock even if the old check already saw the departure", async () => {
    await check("first", PAGE_ONE, 1, async () => {
      await leave("first", PAGE_ONE, 2);
      afterNoteRead = async () => {
        afterNoteRead = async () => {};

        await check("first", PAGE_ONE, 3);
      };
    });
    expect(holders()).toEqual(["first"]);
  });

  it("keeps the lock another person got meanwhile", async () => {
    await check("first", PAGE_ONE, 1, async () => {
      await leave("first", PAGE_ONE, 2);
      await check("second", PAGE_TWO, 1);
    });
    expect(holders()).toEqual(["second"]);
  });

  it("keeps the lock another person took over before the check ended", async () => {
    afterCreate = async () => {
      await leave("first", PAGE_ONE, 2);
      add(LOCKED_DOCUMENTS_SLUG, {
        document: { relationTo: "navigation", value: DOCUMENT },
        user: { relationTo: "principal-links", value: "second" },
      });
    };

    await check("first", PAGE_ONE, 1);
    expect(holders()).toEqual(["second"]);
  });
});

describe("leaving a page stops no other check (AL-2671 FR-183)", () => {
  it.each([
    ["the same page, once it opened the document again", "first", PAGE_ONE, 3],
    ["the same person's other tab", "first", PAGE_TWO, 1],
    ["another person, even one who names the same page", "second", PAGE_ONE, 1],
  ])("locks for %s", async (_case, who, pageId, nth) => {
    await leave("first", PAGE_ONE, 2);
    await check(who, pageId, nth);
    expect(holders()).toEqual([who]);
  });

  it("locks for a page that numbers no calls, as before", async () => {
    await leave("first", PAGE_ONE, 2);
    await check("first", "", 1);
    expect(holders()).toEqual(["first"]);
  });
});

test("leaving a document never lists the shared key store", async () => {
  const list = vi.spyOn(payload.kv, "keys");

  try {
    await leave("first", PAGE_ONE, 2);
    expect(list).not.toHaveBeenCalled();
  } finally {
    list.mockRestore();
  }
});
