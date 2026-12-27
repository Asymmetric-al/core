import { serviceClient } from "./admin/staff-clients";
import { staffRequests, staffRpc } from "./admin/staff-requests";
import type { Caller } from "./admin/organization-funds-fixture";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  GET as staffGET,
  GET_LIST as staffGET_LIST,
  POST as staffPOST,
  PUT as staffPUT,
} from "../../../../packages/api/src/admin/resource-library";
import {
  GET as findGET,
  GET_ENTRY as entryGET,
  GET_ONE as openGET,
} from "../../../../packages/api/src/missionary-portal/resource-library";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const RESOURCE = "00000000-0000-4000-8000-00000000b0b1";
const COMMAND = "00000000-0000-4000-8000-00000000c0c1";
const CORRELATION = "11111111-1111-4111-8111-111111111111";

const DRAFT = {
  title: "Writing a newsletter",
  description: "For your first letter home.",
  link: "https://help.example.org/letters?id=1#start",
  category: "Fundraising",
  language: "English",
  format: "Video",
  size: "",
  audience: ["missionaries"],
};

const { audience: _audience, ...TEXT } = DRAFT;

const OFFERED = { id: RESOURCE, ...TEXT };

const STANDING_ROW = {
  revision: 2,
  state: "published",
  published_at: "2026-12-24T01:00:00Z",
  withdrawn_at: null,
  draft_saved_at: "2026-12-24T00:59:00Z",
  unpublished_changes: false,
};

const STANDING = {
  revision: 2,
  state: "published",
  publishedAt: "2026-12-24T01:00:00Z",
  withdrawnAt: null,
  draftSavedAt: "2026-12-24T00:59:00Z",
  unpublishedChanges: false,
};

const database =
  vi.fn<
    (
      name: string,
      args: JsonObject,
    ) => Promise<{ data: unknown; error: unknown }>
  >();

const session = staffRequests(
  "library-fixture",
  async (url, request) =>
    await staffRpc(url, request, USER, TENANT, async (name, args) =>
      name === "check_staff_session"
        ? { data: null, error: null }
        : await database(name, args),
    ),
);

function caller(kind: "administrator" | "staff" | "missionary" | "donor") {
  const onStaff = kind === "administrator" || kind === "staff";

  const auth: Caller = {
    userId: USER,
    email: "member@example.org",
    tenantId: TENANT,
    role: kind === "missionary" || kind === "donor" ? kind : "staff",
    staffRole: onStaff ? "development" : null,
    isTenantAdmin: kind === "administrator",
    assignmentId: "00000000-0000-4000-8000-00000000a0a1",
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };

  return auth;
}

function ask(path: string, method: "GET" | "PUT" | "POST", body?: JsonObject) {
  return new NextRequest(`https://app.example.test${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-request-id": CORRELATION,
      ...session.headers(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const at = (resourceId: string) => ({
  params: Promise.resolve({ resourceId }),
});

const STAFF = "/api/admin/resource-library";

const list = async (query = "") =>
  await staffGET_LIST(ask(`${STAFF}${query}`, "GET"));

const read = async (id = RESOURCE) =>
  await staffGET(ask(`${STAFF}/${id}`, "GET"), at(id));

const save = async (extra: JsonObject = {}, id = RESOURCE) =>
  await staffPUT(
    ask(`${STAFF}/${id}`, "PUT", {
      draft: DRAFT,
      expectedRevision: 1,
      commandId: COMMAND,
      ...extra,
    }),
    at(id),
  );

const change = async (body: JsonObject, id = RESOURCE) =>
  await staffPOST(ask(`${STAFF}/${id}`, "POST", body), at(id));

const LIBRARY = "/api/missionary/resources";

const find = async (query = "") =>
  await findGET(ask(`${LIBRARY}${query}`, "GET"));

const open = async (id = RESOURCE) =>
  await openGET(ask(`${LIBRARY}/${id}`, "GET"), at(id));

const entry = async () => await entryGET(ask(`${LIBRARY}/entry`, "GET"));

const PUBLISH = {
  action: "publish",
  expectedRevision: 1,
  accessibleConfirmed: true,
  sharingConfirmed: true,
  commandId: COMMAND,
};

const WITHDRAW = { action: "withdraw", commandId: COMMAND };

const row = (outcome: string) => ({
  data: { outcome, current: STANDING_ROW },
  error: null,
});

const problem = (code: string) => ({
  data: null,
  error: { code, message: "refused", hint: null, details: null },
});

const PAGE = {
  offered: true,
  resources: [OFFERED],
  categories: ["Fundraising"],
  total: 26,
  next: { title: "writing a newsletter", id: RESOURCE },
};

const EMPTY_PAGE = {
  offered: false,
  resources: [],
  categories: [],
  total: 0,
  next: null,
};

const anyText: unknown = expect.any(String);

const nextPage = async (answer: Response) =>
  z.object({ next: z.string() }).parse(await answer.json()).next;

describe("AL-2145: the resource library's staff routes", () => {
  beforeEach(() => {
    database.mockReset();
    session.select(caller("administrator"));
  });

  it("gives a curator the list, with a next page the address can carry", async () => {
    database.mockResolvedValue({
      data: {
        resources: [
          { id: RESOURCE, title: DRAFT.title, standing: STANDING_ROW },
        ],
        total: 26,
        next: { title: "writing a newsletter", id: RESOURCE },
      },
      error: null,
    });

    const first = await list("?q=letter");
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    await expect(first.clone().json()).resolves.toEqual({
      resources: [{ id: RESOURCE, title: DRAFT.title, standing: STANDING }],
      total: 26,
      next: anyText,
    });

    const after = await nextPage(first);
    await list(`?q=letter&after=${after}`);
    expect(database.mock.calls).toEqual([
      [
        "read_workspace_resources",
        {
          p_tenant_id: TENANT,
          p_search: "letter",
          p_after_title: null,
          p_after_id: null,
          p_limit: 25,
        },
      ],
      [
        "read_workspace_resources",
        {
          p_tenant_id: TENANT,
          p_search: "letter",
          p_after_title: "writing a newsletter",
          p_after_id: RESOURCE,
          p_limit: 25,
        },
      ],
    ]);
  });

  it("gives a curator one resource's standing and draft, and never caches it", async () => {
    database.mockResolvedValue({
      data: { ...STANDING_ROW, draft: DRAFT },
      error: null,
    });

    const answer = await read();
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    await expect(answer.json()).resolves.toEqual({
      standing: STANDING,
      draft: DRAFT,
    });
    expect(serviceClient).not.toHaveBeenCalled();
  });

  it("sends each change with the caller's own organization and the resource in the address", async () => {
    database.mockResolvedValue(row("applied"));

    for (const answer of [
      await save(),
      await change(PUBLISH),
      await change(WITHDRAW),
    ]) {
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toMatchObject({
        outcome: "applied",
        standing: STANDING,
      });
    }

    expect(database.mock.calls).toEqual([
      [
        "save_workspace_resource_draft",
        {
          p_tenant_id: TENANT,
          p_resource_id: RESOURCE,
          p_draft: DRAFT,
          p_expected_revision: 1,
          p_command_id: COMMAND,
        },
      ],
      [
        "publish_workspace_resource",
        {
          p_tenant_id: TENANT,
          p_resource_id: RESOURCE,
          p_expected_revision: 1,
          p_accessible_confirmed: true,
          p_sharing_confirmed: true,
          p_command_id: COMMAND,
          p_correlation_id: anyText,
        },
      ],
      [
        "withdraw_workspace_resource",
        {
          p_tenant_id: TENANT,
          p_resource_id: RESOURCE,
          p_command_id: COMMAND,
          p_correlation_id: anyText,
        },
      ],
    ]);
  });

  it("answers a save with the address as it was kept", async () => {
    database.mockResolvedValue(row("applied"));

    const answer = await save({
      draft: { ...DRAFT, link: " HTTPS://Help.Example.org:443/a b " },
    });

    await expect(answer.json()).resolves.toMatchObject({
      draft: { link: "https://help.example.org/a%20b" },
    });
    expect(database.mock.calls[0]?.[1]).toMatchObject({
      p_draft: { link: "https://help.example.org/a%20b" },
    });
  });

  it.each([
    "http://help.example.org/",
    "help.example.org",
    "https://someone:secret@help.example.org/",
    "https://localhost/",
    "https://192.168.0.1/",
    "https://[::1]/",
    "https://files.internal/",
    "https://help.example.org:8443/",
    "data:text/html,hello",
  ])(
    "refuses %s with its own code before the database (AC28-C38-05)",
    async (link) => {
      const answer = await save({ draft: { ...DRAFT, link } });
      expect(answer.status).toBe(400);
      await expect(answer.json()).resolves.toMatchObject({
        code: "link_not_allowed",
      });
      expect(database).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["a NUL character", { title: "a\0b" }],
    ["a title over its limit", { title: "x".repeat(121) }],
    ["an unknown field", { thumbnail: "https://example.org/a.png" }],
    ["an audience nobody can read yet", { audience: ["staff"] }],
  ])("refuses %s before it reaches the database", async (_, extra) => {
    const answer = await save({ draft: { ...DRAFT, ...extra } });
    expect(answer.status).toBe(400);
    expect(database).not.toHaveBeenCalled();
  });

  it("refuses a publish without both confirmations (AC28-C39-06)", async () => {
    for (const extra of [
      { accessibleConfirmed: false },
      { sharingConfirmed: false },
    ]) {
      expect((await change({ ...PUBLISH, ...extra })).status).toBe(400);
    }

    expect(database).not.toHaveBeenCalled();
  });

  it("refuses a resource id that is not one, and a body that names another organization", async () => {
    expect((await read("not-an-id")).status).toBe(404);
    expect((await save({}, "not-an-id")).status).toBe(404);
    expect((await change(WITHDRAW, "not-an-id")).status).toBe(404);
    expect((await save({ tenantId: USER })).status).toBe(400);
    expect((await change({ ...WITHDRAW, action: "erase" })).status).toBe(400);
    expect(database).not.toHaveBeenCalled();
  });

  it.each(["stale", "semantic_conflict", "draft_not_ready", "not_published"])(
    "refuses %s with 409, its own code and where the resource stands",
    async (outcome) => {
      database.mockResolvedValue(row(outcome));
      const answer = await change(PUBLISH);
      expect(answer.status).toBe(409);
      await expect(answer.json()).resolves.toEqual({
        code: outcome,
        error: anyText,
        requestId: anyText,
        standing: STANDING,
      });
    },
  );

  it.each(["staff", "missionary", "donor"] as const)(
    "turns away %s without the capability before the database",
    async (kind) => {
      session.select(caller(kind));

      for (const answer of [
        await list(),
        await read(),
        await save(),
        await change(PUBLISH),
        await change(WITHDRAW),
      ]) {
        expect([401, 403, 404]).toContain(answer.status);
      }

      expect(database).not.toHaveBeenCalled();
    },
  );

  it("says a change was not made only when the database proves it", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);
    database.mockResolvedValue(problem("40001"));
    await expect((await save()).json()).resolves.toMatchObject({
      error: "The change wasn’t made. Try again.",
    });
    database.mockResolvedValue(problem("08006"));
    const unsure = await change(WITHDRAW);
    expect(unsure.status).toBe(503);
    await expect(unsure.text()).resolves.toContain("couldn’t be confirmed");
  });
});

describe("AL-2145: the resource library's missionary routes", () => {
  beforeEach(() => {
    database.mockReset();
    session.select(caller("missionary"));
  });

  it("carries search, category and page from the address to one read", async () => {
    database.mockResolvedValue({ data: PAGE, error: null });

    const first = await find("?q=letter&category=Fundraising");
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    await expect(first.clone().json()).resolves.toEqual({
      ...PAGE,
      next: anyText,
    });
    await find(`?after=${await nextPage(first)}`);
    expect(database.mock.calls).toEqual([
      [
        "read_offered_resources",
        {
          p_tenant_id: TENANT,
          p_search: "letter",
          p_category: "Fundraising",
          p_after_title: null,
          p_after_id: null,
          p_limit: 25,
        },
      ],
      [
        "read_offered_resources",
        {
          p_tenant_id: TENANT,
          p_search: null,
          p_category: null,
          p_after_title: "writing a newsletter",
          p_after_id: RESOURCE,
          p_limit: 25,
        },
      ],
    ]);
  });

  it("starts at the first page when the place in the address is unreadable", async () => {
    database.mockResolvedValue({ data: PAGE, error: null });
    expect((await find("?after=nonsense")).status).toBe(200);
    expect(database.mock.calls[0]?.[1]).toMatchObject({
      p_after_title: null,
      p_after_id: null,
    });
  });

  it("opens one resource with its facts and nothing about its handling", async () => {
    database.mockResolvedValue({
      data: { outcome: "offered", resource: OFFERED },
      error: null,
    });
    await expect((await open()).json()).resolves.toEqual({
      state: "offered",
      resource: OFFERED,
    });
  });

  it("answers a withdrawn, an unknown and a malformed id alike (AC28-C40-05)", async () => {
    database.mockResolvedValue({
      data: { outcome: "not_available" },
      error: null,
    });

    for (const answer of [await open(), await open("not-an-id")]) {
      expect(answer.status).toBe(200);
      await expect(answer.json()).resolves.toEqual({ state: "not_available" });
    }
  });

  it("says whether anything is offered, without naming it", async () => {
    database.mockResolvedValue({ data: PAGE, error: null });
    await expect((await entry()).json()).resolves.toEqual({ state: "offered" });
    database.mockResolvedValue({ data: EMPTY_PAGE, error: null });
    await expect((await entry()).json()).resolves.toEqual({
      state: "not_offered",
    });
  });

  it("tells a failed read apart from an empty library", async () => {
    vi.spyOn(console, "error").mockReturnValue(undefined);

    for (const broken of [problem("57014"), { data: {}, error: null }]) {
      database.mockResolvedValue(broken);

      for (const answer of [await find(), await open(), await entry()]) {
        expect(answer.status).toBe(503);
      }
    }
  });

  it.each(["administrator", "donor"] as const)(
    "does not serve the missionary's reads to a %s",
    async (kind) => {
      session.select(caller(kind));

      for (const answer of [await find(), await open(), await entry()]) {
        expect([401, 403, 404]).toContain(answer.status);
      }

      expect(database).not.toHaveBeenCalled();
    },
  );
});
