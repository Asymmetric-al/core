import { randomUUID } from "node:crypto";

import { CAPACITY_PROFILE } from "@asym/lib/cms/capacity-profile";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { runCmsRequest } from "../../../fixtures/cms-request";
import { createPayloadRequest } from "../../../../apps/admin/node_modules/payload/dist/index.js";
import { finishPageSaves } from "../../../../apps/admin/src/cms/after-page-save";
import { checkpointMenu } from "../../../../apps/admin/src/cms/tenancy/menu-history";
import { checkpointPage } from "../../../../apps/admin/src/cms/tenancy/page-history";
import {
  fakePayload,
  LATEST_PAGE,
  TENANT,
} from "./web-studio-dashboard-payload";

const ADDRESS = "https://studio.example.org/web-studio/api/pages";
const PERSON = randomUUID();
const SITE = randomUUID();

const session = Buffer.from(
  JSON.stringify({
    access_token: "a",
    refresh_token: "r",
    token_type: "bearer",
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    user: { id: PERSON },
  }),
).toString("base64url");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname, searchParams } = new URL(new Request(input, init).url);

      const isFirstStaffPage =
        pathname.endsWith("/rpc/tenant_member_directory") &&
        searchParams.get("offset") === "0";

      return Response.json(
        isFirstStaffPage
          ? [{ user_id: PERSON, role: "staff", display_name: "Ana" }]
          : [],
      );
    },
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function save(
  collection: "pages" | "navigation",
  pool: (statement: string, values: unknown[]) => Promise<{ rows: unknown[] }>,
) {
  const { payload } = await fakePayload();
  const warn = vi.spyOn(payload.logger, "warn").mockReturnValue();
  const query = vi.fn(pool);

  Reflect.set(payload, "db", {
    pool: { query },
    sessions: {
      save: {
        db: {
          execute: async () => ({
            rows: [{ site: SITE, deliberate: true, cleanup: true }],
          }),
        },
      },
    },
  });

  const user = {
    id: PERSON,
    collection: "principal-links" as const,
    tenantId: TENANT,
    assignmentId: randomUUID(),
    staffRole: "development",
  };

  const req = await createPayloadRequest({ payload, user });

  req.headers.set("cookie", `__Host-sb-example-auth-token=base64-${session}`);
  req.transactionID = "save";
  Object.assign(req, { url: ADDRESS });

  const config = payload.collections[collection]?.config;

  if (!config) {
    throw new Error(`Missing the collection ${collection}.`);
  }

  const hook = collection === "pages" ? checkpointPage : checkpointMenu;

  const { response, close } = await runCmsRequest(
    new Request(ADDRESS, { method: "PATCH" }),
    () =>
      finishPageSaves(async () => {
        await hook({
          collection: config,
          context: req.context,
          data: {},
          doc: { id: LATEST_PAGE },
          operation: "update",
          previousDoc: { id: LATEST_PAGE },
          req,
        });

        return Response.json({});
      }),
  );

  await close();

  return { query, response, warn };
}

test.each(["pages", "navigation"] as const)(
  "names the person who saved and the version when a save in %s cleans old history",
  async (collection) => {
    const { query, warn } = await save(collection, async () => ({
      rows: [{ id: LATEST_PAGE }],
    }));

    expect(warn).not.toHaveBeenCalled();

    const cleanup = query.mock.calls.at(-1);
    expect(cleanup?.[0]).toContain("history_cleaned");
    expect(cleanup?.[1].slice(-2)).toEqual([PERSON, CAPACITY_PROFILE.version]);
  },
);

test.each([
  ["pages", "Page history cleanup deferred until the next save."],
  ["navigation", "Menu history cleanup deferred until the next save."],
] as const)(
  "keeps a save in %s and logs why its old history stays",
  async (collection, message) => {
    const reason = new Error("The history is busy");

    const { response, warn } = await save(collection, async (statement) => {
      if (statement.includes("delete from")) {
        throw reason;
      }

      return { rows: [{ id: LATEST_PAGE }] };
    });

    expect(response.status).toBe(200);
    expect(warn).toHaveBeenCalledExactlyOnceWith({ err: reason }, message);
  },
);
