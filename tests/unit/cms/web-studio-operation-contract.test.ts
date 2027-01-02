import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { webStudioRoute } from "../../../apps/admin/src/cms/web-studio-api-route";
import {
  WEB_STUDIO_OPERATIONS,
  WEB_STUDIO_PAGES,
} from "../../../apps/admin/src/cms/web-studio-operations";

let config: Awaited<
  (typeof import("../../../apps/admin/payload.config"))["default"]
>;

beforeAll(async () => {
  vi.stubEnv("PAYLOAD_DISABLE_SCHEMA_PUSH", "1");
  vi.stubEnv("RESEND_API_KEY", undefined);
  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "0");

  const { default: configured } =
    await import("../../../apps/admin/payload.config");

  config = await configured;
});

afterAll(() => vi.unstubAllEnvs());

const internal = [
  "principal-links",
  "payload-kv",
  "payload-locked-documents",
  "payload-preferences",
  "site-presentations",
  "page-orders",
  "library-folders",
  "library-placements",
];

const content = ["pages", "navigation", "forms", "media"];
const collections = [...internal, ...content];

function refuse(reason: string, slugs: string[], routes: string[]) {
  return slugs.flatMap((slug) =>
    routes.map((route) => ({
      reason,
      operation: route.replace("/", `/${slug}/`).replace(/\/$/, ""),
    })),
  );
}

const refused = [
  { reason: "The server loads page history", operation: "GET /pages/versions" },
  { reason: "The server loads the menu list", operation: "GET /navigation" },
  ...refuse(
    "The server opens the editor",
    ["navigation", "forms"],
    ["GET /:id"],
  ),
  {
    reason: "Read a single setting by name",
    operation: "GET /payload-preferences",
  },
  {
    reason: "The account action resets settings together",
    operation: "DELETE /payload-preferences/:key",
  },
  ...refuse(
    "Core owns sign-in",
    ["principal-links"],
    [
      "POST /forgot-password",
      "GET /init",
      "POST /login",
      "POST /logout",
      "POST /refresh-token",
      "POST /first-register",
      "POST /reset-password",
      "POST /unlock",
      "POST /verify/:id",
    ],
  ),
  ...refuse("No editor for internal records", internal, ["POST /access/:id?"]),
  ...refuse("Refresh permissions only for an existing record", content, [
    "POST /access",
  ]),
  ...refuse("Provider tools have no Studio view", collections, [
    "GET /count",
    "POST /validate",
    "POST /:id/validate",
    "POST /:id/rename",
    "GET /versions/:id",
  ]),
  ...refuse(
    "Only pages keep history",
    collections.filter((slug) => slug !== "pages"),
    ["GET /versions", "POST /versions/:id"],
  ),
  ...refuse("System records have no editor", internal, [
    "POST /",
    "GET /:id",
    "PATCH /",
  ]),
  ...refuse(
    "Only locks can change editor",
    internal.filter((slug) => slug !== "payload-locked-documents"),
    ["PATCH /:id"],
  ),
  ...refuse(
    "System records cannot be copied",
    internal.filter((slug) => slug !== "principal-links"),
    ["POST /:id/duplicate"],
  ),
  ...refuse(
    "System records cannot be removed individually",
    internal.filter((slug) => slug !== "payload-locked-documents"),
    ["DELETE /:id"],
  ),
  ...refuse(
    "Only locks and preferences have reset actions",
    ["principal-links", "payload-kv", "site-presentations", "page-orders"],
    ["DELETE /"],
  ),
  ...refuse(
    "No directory of users or system settings",
    ["principal-links", "payload-kv"],
    ["GET /"],
  ),
  ...refuse(
    "Folders are read and changed through their own route",
    ["library-folders", "library-placements"],
    ["GET /", "DELETE /"],
  ),
  ...refuse(
    "Uploads and removals go through Core",
    ["media"],
    ["POST /", "POST /:id/duplicate", "DELETE /", "DELETE /:id"],
  ),
  ...refuse("Each draft needs its own save receipt", ["pages"], ["PATCH /"]),
  { reason: "Access is checked on the server", operation: "GET /access" },
  { reason: "No provider social cards", operation: "GET /og" },
];

function installed(file: string) {
  return readFileSync(
    `apps/admin/node_modules/@payloadcms/${file}.js`,
    "utf-8",
  );
}

const offered = WEB_STUDIO_OPERATIONS.map(
  ({ method, path }) => `${method} ${path}`,
);

describe("Every provider operation has an explicit decision", () => {
  it("accounts for every sanitized collection, custom route and Next adapter endpoint", () => {
    const actual = config.collections.flatMap(({ slug, endpoints }) =>
      (Array.isArray(endpoints) ? endpoints : []).map(
        ({ method, path }) =>
          `${method.toUpperCase()} /${slug}${path === "/" ? "" : path}`,
      ),
    );

    for (const slug of content) {
      const index = actual.indexOf(`POST /${slug}/access/:id?`);
      expect(index).toBeGreaterThanOrEqual(0);
      actual.splice(
        index,
        1,
        `POST /${slug}/access`,
        `POST /${slug}/access/:id`,
      );
    }

    for (const { method, path } of config.endpoints) {
      actual.push(`${method.toUpperCase()} ${path}`);
    }

    const adapter = installed("next/dist/routes/rest/index");

    for (const [, method, path] of adapter.matchAll(
      /method: '([a-z]+)',\s+path: '([^']+)'/g,
    )) {
      actual.push(`${method?.toUpperCase()} ${path}`);
    }

    const expected = [...offered, ...refused.map((entry) => entry.operation)];
    expect(actual.sort()).toEqual(expected.sort());
    expect(new Set(expected).size).toBe(expected.length);
    expect(config.collections.map(({ slug }) => slug).sort()).toEqual(
      [...collections, "payload-migrations"].sort(),
    );
    expect(config.globals).toEqual([]);
    expect(config.collections.filter((entry) => Boolean(entry.upload))).toEqual(
      [],
    );
    expect(config.jobs?.tasks ?? []).toEqual([]);
    expect(config.jobs?.workflows ?? []).toEqual([]);
    expect(config.jobs?.enabled).not.toBe(true);
    expect(config.graphQL?.disable).toBe(true);

    for (const entry of WEB_STUDIO_OPERATIONS) {
      expect(entry.collection).toBeTruthy();
      expect(entry.purpose).toBeTruthy();
    }
  });

  it.each([
    ["PUT", "pages/a0000000-0000-4000-8000-000000000001", "PUT /pages/:id"],
    [
      "PATCH",
      "payload-preferences/private_key",
      "PATCH /payload-preferences/:key",
    ],
    ["POST", "pages/private-label", "POST other"],
    ["POST", "somewhere/else", "POST other"],
    ["UNLISTED", "pages", "other /pages"],
  ])(
    "logs only a known method and a route template on refusal of %s %s",
    async (method, path, label) => {
      const handler = vi.fn(async () => new Response("provider"));
      const send = webStudioRoute(handler);
      const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

      try {
        const reply = await send(
          new Request(
            `https://admin.example/web-studio/api/${path}?search=private`,
            {
              method,
              headers: { origin: "https://admin.example" },
            },
          ),
          { params: Promise.resolve({ slug: path.split("/") }) },
        );

        expect(reply.status).toBe(404);
        expect(handler).not.toHaveBeenCalled();
        expect(warn.mock.calls).toEqual([
          [`[web-studio] refused ${label} 404`],
        ]);
      } finally {
        warn.mockRestore();
      }
    },
  );

  it("refuses every omitted provider operation before dispatch with one response", async () => {
    const handler = vi.fn(async () => new Response("provider"));
    const send = webStudioRoute(handler);
    const warn = vi.spyOn(console, "warn").mockReturnValue(undefined);

    try {
      const cases = refused.flatMap((item) =>
        item.operation.endsWith("/:id?")
          ? [item, { ...item, operation: item.operation.slice(0, -5) }]
          : [item],
      );

      expect(cases).toHaveLength(refused.length + internal.length);

      for (const { operation, reason } of cases) {
        const [method, address] = operation.split(" ");

        if (!method || !address) {
          throw new Error(operation);
        }

        const path = address
          .replaceAll(/:id\??/g, "a0000000-0000-4000-8000-000000000001")
          .replaceAll(":key", "screen-setting");

        const response = await send(
          new Request(`https://admin.example/web-studio/api${path}`, {
            method,
            headers: { origin: "https://admin.example" },
          }),
          { params: Promise.resolve({ slug: path.slice(1).split("/") }) },
        );

        expect(response.status, `${operation}: ${reason}`).toBe(404);
        await expect(response.json()).resolves.toEqual({
          message: "Route not found",
        });
      }

      expect(handler).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledTimes(cases.length);
    } finally {
      warn.mockRestore();
    }
  });

  it("keeps provider sign-in, hidden collections, API tabs and media creation out of the page list", () => {
    const views = config.admin.components?.views ?? {};

    expect(Object.keys(views).sort()).toEqual([
      "account",
      "dashboard",
      "webStudioPagesNewFromTemplate",
      "webStudioTemplates",
    ]);
    expect(config.admin.routes).toEqual({
      account: "/account",
      createFirstUser: "/create-first-user",
      forgot: "/forgot",
      inactivity: "/logout-inactivity",
      login: "/login",
      logout: "/logout",
      reset: "/reset",
      unauthorized: "/unauthorized",
    });

    const expected = ["/", "/account", "/login", "/logout"];

    for (const view of Object.values(views)) {
      if ("path" in view && view.path) {
        expected.push(view.path);
      }
    }

    for (const {
      slug,
      admin,
      versions,
      trash,
      hierarchy,
    } of config.collections) {
      const routes = admin.components?.views ?? {};
      const prefix = `/collections/${slug}`;
      const visible = content.includes(slug);

      expect(Object.keys(routes).sort(), slug).toEqual(
        visible
          ? ["edit", "list", ...(slug === "pages" ? ["webStudioCreate"] : [])]
          : [],
      );
      expect(Object.keys(routes.edit ?? {}).sort(), slug).toEqual(
        visible
          ? [
              "api",
              "default",
              ...(slug === "pages" ? ["version"] : []),
              "versions",
            ]
          : [],
      );
      expect(Boolean(trash || hierarchy), slug).toBe(false);

      if (!visible) {
        continue;
      }

      expected.push(prefix, `${prefix}/:id`);

      if (slug !== "media") {
        expected.push(`${prefix}/create`);
      }

      if (versions) {
        expected.push(`${prefix}/:id/versions`, `${prefix}/:id/versions/:id`);
      }
    }

    expect([...WEB_STUDIO_PAGES.keys()].sort()).toEqual(expected.sort());
  });

  it("detects new built-in views and hard-coded routes in the installed admin router", () => {
    const root = "ui/dist/views/Root";
    const views = installed(`${root}/adminViews`);
    const routes = installed(`${root}/getRouteData`);
    const tabs = installed(`${root}/getDocumentViewInfo`);

    expect(
      [...views.matchAll(/^ {2}(\w+): \{/gm)].map((match) => match[1]),
    ).toEqual([
      "account",
      "createFirstUser",
      "dashboard",
      "forgot",
      "login",
      "logout",
      "logoutInactivity",
      "notFound",
      "reset",
      "unauthorized",
      "unauthorizedWithGutter",
      "verify",
    ]);

    expect(
      [...routes.matchAll(/(?<!typeof )segment\w+ === '([^']+)'/g)].map(
        (match) => match[1],
      ),
    ).toEqual(["verify", "trash", "trash", "create"]);
    expect(
      [...tabs.matchAll(/tabSegment === '([^']+)'/g)].map((match) => match[1]),
    ).toEqual(["versions", "versions", "api"]);
  });
});
