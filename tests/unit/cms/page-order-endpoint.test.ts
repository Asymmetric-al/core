import { randomUUID } from "node:crypto";
import { z } from "zod";

import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  BasePayload,
  createPayloadRequest,
} from "../../../apps/admin/node_modules/payload/dist/index.js";
import { createPageOrderEndpoint } from "../../../apps/admin/src/cms/page-order-endpoint";

import type { writeSitePageOrders } from "../../../apps/admin/src/cms/ports/service-port";

const SITE_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_SITE_ID = "11111111-1111-4111-8111-111111111112";
const PARENT_ID = "22222222-2222-4222-8222-222222222222";
const CHILD_A = "33333333-3333-4333-8333-333333333333";
const CHILD_B = "44444444-4444-4444-8444-444444444444";
const TENANT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

type LoadedConfig = Awaited<
  (typeof import("../../../apps/admin/payload.config"))["default"]
>;

let config: LoadedConfig;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);

  const { default: configured } =
    await import("../../../apps/admin/payload.config");

  config = await configured;
});

afterAll(() => vi.unstubAllEnvs());

function makeUser(staffRole: string | null = "development") {
  return {
    id: randomUUID(),
    collection: "principal-links" as const,
    tenantId: TENANT_ID,
    assignmentId: randomUUID(),
    staffRole,
    isTenantAdmin: false,
  };
}

async function makeReq(
  body: {
    siteId: string;
    parentPage?: string | null;
    pages: { id: string; position: number | null }[];
  },
  user:
    | (ReturnType<typeof makeUser> & { siteId?: string | null })
    | null = makeUser(),
) {
  const payload = new BasePayload();
  payload.config = config;

  const req = await createPayloadRequest({
    payload,
    user,
    req: new Request(
      "https://admin.local/web-studio/api/web-studio/page-order",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    ),
  });

  return { req };
}

describe("createPageOrderEndpoint", () => {
  it("refuses callers without Web Studio edit access", async () => {
    const endpoint = createPageOrderEndpoint({
      find: vi.fn(async () => []),
      writeOrders: vi.fn<typeof writeSitePageOrders>(async () => ({
        ok: true,
        positions: {},
      })),
    });

    const { req } = await makeReq(
      {
        siteId: SITE_ID,
        parentPage: null,
        pages: [{ id: CHILD_A, position: null }],
      },
      null,
    );

    await expect(endpoint.handler(req)).rejects.toMatchObject({
      name: "Forbidden",
    });
  });

  it("accepts the full 10,000 pages Structure can load and refuses one more", async () => {
    const orderedPageIds = Array.from({ length: 10_000 }, () => randomUUID());

    const find = vi.fn(async () =>
      orderedPageIds.map((id) => ({ id, site: SITE_ID, parentPage: null })),
    );

    const writeOrders = vi.fn<typeof writeSitePageOrders>(async () => ({
      ok: true,
      positions: {},
    }));

    const endpoint = createPageOrderEndpoint({ find, writeOrders });
    const pages = orderedPageIds.map((id) => ({ id, position: null }));
    const full = await makeReq({ siteId: SITE_ID, pages });
    await expect(endpoint.handler(full.req)).resolves.toMatchObject({
      status: 200,
    });

    const over = await makeReq({
      siteId: SITE_ID,
      pages: [...pages, { id: randomUUID(), position: null }],
    });

    await expect(endpoint.handler(over.req)).resolves.toMatchObject({
      status: 400,
    });
    expect(find).toHaveBeenCalledOnce();
  });

  it("leaves the check of the requested parent to the locked write", async () => {
    const find = vi.fn(async () => [
      { id: CHILD_A, site: SITE_ID, parentPage: PARENT_ID },
      { id: CHILD_B, site: SITE_ID, parentPage: null },
    ]);

    const writeOrders = vi.fn<typeof writeSitePageOrders>(async () => ({
      ok: false,
      reason: "level_mismatch",
    }));

    const endpoint = createPageOrderEndpoint({ find, writeOrders });

    const { req } = await makeReq({
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_A, position: null },
        { id: CHILD_B, position: 0 },
      ],
    });

    const response = await endpoint.handler(req);
    expect(response.status).toBe(409);
    expect(writeOrders).toHaveBeenCalledOnce();
  });

  it.each([OTHER_SITE_ID, null])(
    "refuses an order for a website that is not selected (%s) before reading pages",
    async (siteId) => {
      const find = vi.fn(async () => []);
      const writeOrders = vi.fn<typeof writeSitePageOrders>();
      const endpoint = createPageOrderEndpoint({ find, writeOrders });

      const { req } = await makeReq(
        {
          siteId: SITE_ID,
          parentPage: null,
          pages: [{ id: CHILD_A, position: null }],
        },
        { ...makeUser(), siteId },
      );

      const response = await endpoint.handler(req);
      expect(response.status).toBe(409);
      expect(response.headers.get("x-asym-web-studio-refusal")).toBe(
        "site_mismatch",
      );
      expect(find).not.toHaveBeenCalled();
      expect(writeOrders).not.toHaveBeenCalled();
    },
  );

  it("refuses pages belonging to another website even when the parent matches", async () => {
    const find = vi.fn(async () => [
      { id: CHILD_A, site: SITE_ID, parentPage: PARENT_ID },
      { id: CHILD_B, site: OTHER_SITE_ID, parentPage: PARENT_ID },
    ]);

    const writeOrders = vi.fn<typeof writeSitePageOrders>(async () => ({
      ok: true,
      positions: {},
    }));

    const endpoint = createPageOrderEndpoint({ find, writeOrders });

    const { req } = await makeReq({
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_A, position: null },
        { id: CHILD_B, position: 0 },
      ],
    });

    const response = await endpoint.handler(req);
    expect(response.status).toBe(409);
    expect(find).toHaveBeenCalledWith(
      req,
      expect.objectContaining({
        collection: "pages",
        select: { site: true },
        where: {
          and: [
            { site: { equals: SITE_ID } },
            { id: { in: [CHILD_A, CHILD_B] } },
          ],
        },
      }),
    );
    expect(writeOrders).not.toHaveBeenCalled();
  });

  it("writes sibling positions atomically through writeOrders and surfaces mismatch or lock contention", async () => {
    const find = vi.fn(async () => [
      { id: CHILD_A, site: SITE_ID, parentPage: PARENT_ID },
      { id: CHILD_B, site: SITE_ID, parentPage: PARENT_ID },
    ]);

    const writeOrders = vi
      .fn<typeof writeSitePageOrders>()
      .mockResolvedValueOnce({
        ok: true,
        positions: { [CHILD_B]: 0, [CHILD_A]: 1 },
      })
      .mockResolvedValueOnce({ ok: false, reason: "level_mismatch" })
      .mockResolvedValueOnce({ ok: false, reason: "busy" });

    const endpoint = createPageOrderEndpoint({ find, writeOrders });

    const first = await makeReq({
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_B, position: 1 },
        { id: CHILD_A, position: null },
      ],
    });

    const okResponse = await endpoint.handler(first.req);
    expect(okResponse.status).toBe(200);
    await expect(okResponse.json()).resolves.toEqual({
      positions: { [CHILD_B]: 0, [CHILD_A]: 1 },
    });
    expect(writeOrders).toHaveBeenCalledWith(first.req, {
      tenantId: TENANT_ID,
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_B, position: 1 },
        { id: CHILD_A, position: null },
      ],
      locale: "en",
    });

    const second = await makeReq({
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_B, position: 1 },
        { id: CHILD_A, position: null },
      ],
    });

    const mismatchResponse = await endpoint.handler(second.req);
    expect(mismatchResponse.status).toBe(409);

    const third = await makeReq({
      siteId: SITE_ID,
      parentPage: PARENT_ID,
      pages: [
        { id: CHILD_B, position: 1 },
        { id: CHILD_A, position: null },
      ],
    });

    const busyResponse = await endpoint.handler(third.req);
    expect(busyResponse.status).toBe(503);
  });
});

test("the port itself refuses an oversized order, folder selection or receipt key before opening a transaction", async () => {
  const port = await import("../../../apps/admin/src/cms/ports/service-port");
  const { req } = await makeReq({ siteId: SITE_ID, pages: [] });
  const scope = { tenant: TENANT_ID, site: SITE_ID };

  await expect(
    port.writeSitePageOrders(req, {
      tenantId: TENANT_ID,
      siteId: SITE_ID,
      parentPage: null,
      pages: Array.from({ length: 10_001 }, () => ({
        id: randomUUID(),
        position: null,
      })),
    }),
  ).rejects.toBeInstanceOf(z.ZodError);
  await expect(
    port.placePages(req, {
      ...scope,
      folderId: null,
      pageIds: Array.from({ length: 101 }, () => randomUUID()),
    }),
  ).rejects.toBeInstanceOf(z.ZodError);

  const command = {
    ...scope,
    key: `${randomUUID()}0`,
    actor: randomUUID(),
    operation: "create" as const,
    collection: "pages" as const,
    digest: "a".repeat(64),
  };

  await expect(port.lockSaveReceipt(req, command)).rejects.toBeInstanceOf(
    z.ZodError,
  );
  await expect(port.lockFolderReceipt(req, command)).rejects.toBeInstanceOf(
    z.ZodError,
  );
});
