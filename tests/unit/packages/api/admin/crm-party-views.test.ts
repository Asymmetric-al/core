import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, assert, describe, expect, it } from "vitest";
import {
  GET,
  PUT,
} from "../../../../../apps/admin/app/api/admin/crm/table-preferences/route";
import { PUT as saveDefault } from "../../../../../apps/admin/app/api/admin/crm/table-preferences/tenant-default/route";
import {
  GET as list,
  POST,
} from "../../../../../apps/admin/app/api/admin/crm/table-preferences/views/route";
import {
  PUT as update,
  DELETE,
} from "../../../../../apps/admin/app/api/admin/crm/table-preferences/views/[viewId]/route";
import { administrator } from "./organization-funds-fixture";
import { staffRequests } from "./staff-requests";

const tableId = "crm.people";

const definition = {
  version: 1,
  viewType: "table",
  columns: ["name"],
  sort: [{ field: "name", dir: "asc" }],
  filters: { and: [] },
};

const first = {
  id: randomUUID(),
  name: "Active people",
  is_system: true,
  system_key: "active",
  position: 1,
  settings: definition,
  schema_version: 1,
  updated_at: "2026-01-01T00:00:00Z",
  visibility: "private",
  view_type: "table",
};

const recent = {
  ...first,
  id: randomUUID(),
  name: "Recently changed",
  system_key: "recent",
  position: 2,
};

const own = {
  ...first,
  id: randomUUID(),
  name: "Personal",
  is_system: false,
  system_key: null,
  position: null,
};

const context = { params: Promise.resolve({ viewId: own.id }) };

const preference = (settings: unknown) => ({
  settings,
  schema_version: 1,
  pinned_action_id: null,
});

let invalid: (Omit<typeof own, "settings"> & { settings: unknown }) | undefined;
let failure: { code: string; message: string } | undefined;
let personal: string | null = null;
let organization: string | null = null;
const calls: unknown[] = [];

afterEach(() => {
  invalid = undefined;
  failure = undefined;
  personal = null;
  organization = null;
  calls.length = 0;
});

const staff = staffRequests("views-staff", async (url, rpc) => {
  const path = url.pathname;

  if (path.startsWith("/rest/v1/rpc/")) {
    const body: unknown = await rpc.json();
    calls.push({ path, body });

    if (failure) {
      return Response.json(failure, { status: 400 });
    }

    if (path.endsWith("delete_crm_table_named_view")) {
      return Response.json({ deleted: true });
    }

    if (path.includes("save_crm_")) {
      return Response.json(preference({}));
    }

    return Response.json(own);
  }

  assert.equal(
    url.searchParams.get("tenant_id"),
    `eq.${administrator.tenantId}`,
  );
  assert.equal(url.searchParams.get("table_id"), `eq.${tableId}`);

  if (path.endsWith("crm_table_named_views")) {
    return Response.json([first, recent, invalid ?? own]);
  }

  if (path.endsWith("crm_table_user_preferences")) {
    return Response.json([preference({ activeViewId: personal })]);
  }

  assert.equal(path, "/rest/v1/crm_table_tenant_defaults");

  return Response.json([
    preference({
      activeViewId: organization,
      delegatedManagerProfileIds: [administrator.profileId],
    }),
  ]);
});

function request(method: string, body?: unknown, admin = true) {
  staff.select({ ...administrator, isTenantAdmin: admin });

  return new NextRequest(
    `https://admin.example.test/api/admin/crm/table-preferences?tableId=${tableId}`,
    {
      method,
      headers: {
        ...staff.headers(),
        "content-type": "application/json",
        origin: "https://admin.example.test",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
  );
}

async function expectRejected(response: Response, error: string) {
  expect(response.status).toBe(400);
  await expect(response.json()).resolves.toMatchObject({ error });
}

describe("party view routes", () => {
  it("validates default and explicit gift history requests against their original fields", async () => {
    await expectRejected(
      await PUT(request("PUT", { filtersSort: { sortField: "other" } })),
      'Invalid option: expected one of "giftDate"|"amountCents"',
    );
    await expectRejected(
      await POST(request("POST", { tableId: "crm.giftHistory" })),
      "Invalid input: expected string, received undefined",
    );
    await expectRejected(
      await update(
        request("PUT", { tableId: "crm.giftHistory", isDefault: "yes" }),
        context,
      ),
      "Invalid input: expected boolean, received string",
    );
    expect(calls).toHaveLength(0);
  });

  it("identifies invalid list fields and refuses an unscoped definition", async () => {
    await expectRejected(
      await PUT(request("PUT", { tableId, activeViewId: "bad" })),
      "Invalid activeViewId.",
    );
    await expectRejected(
      await POST(
        request("POST", {
          tableId,
          name: "View",
          definition: { ...definition, columns: [] },
        }),
      ),
      "Invalid definition.columns.",
    );
    await expectRejected(
      await update(request("PUT", { tableId, name: "View" }), context),
      "Invalid expectedUpdatedAt.",
    );

    for (const route of [PUT, POST, saveDefault]) {
      await expectRejected(
        await route(request("POST", { definition, name: "View" })),
        "A view definition requires a party tableId.",
      );
    }

    await expectRejected(
      await update(request("PUT", { definition }), context),
      "A view definition requires a party tableId.",
    );
    expect(calls).toHaveLength(0);
  });

  it("requires a visible name on create and rename", async () => {
    const name = " \u200B\u200C\u200D\u2060\uFEFF ";
    await expectRejected(
      await POST(request("POST", { tableId, definition, name })),
      "Invalid name.",
    );
    await expectRejected(
      await update(
        request("PUT", { tableId, name, expectedUpdatedAt: own.updated_at }),
        context,
      ),
      "Invalid name.",
    );
    expect(calls).toHaveLength(0);
  });

  it("refuses a filter longer than 8,000 URL-encoded characters on create and update", async () => {
    const tooMany =
      "This view has too many filter values to save. Remove some and try again.";

    const withTag = (tag: string) => ({
      ...definition,
      filters: { and: [{ field: "tags", op: "any", value: [tag] }] },
    });

    for (const tag of ["a".repeat(7895), "界".repeat(878), "(".repeat(2632)]) {
      const oversized = withTag(tag);
      await expectRejected(
        await POST(
          request("POST", { tableId, name: "Too big", definition: oversized }),
        ),
        tooMany,
      );
      await expectRejected(
        await update(
          request("PUT", {
            tableId,
            definition: oversized,
            expectedUpdatedAt: own.updated_at,
          }),
          context,
        ),
        tooMany,
      );
    }

    expect(calls).toHaveLength(0);

    for (const tag of [
      "a".repeat(7894),
      "界".repeat(877),
      " ".repeat(7894),
      "(".repeat(2631),
    ]) {
      const fits = withTag(tag);
      expect(
        (
          await POST(
            request("POST", { tableId, name: "Fits", definition: fits }),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await update(
            request("PUT", {
              tableId,
              definition: fits,
              expectedUpdatedAt: own.updated_at,
            }),
            context,
          )
        ).status,
      ).toBe(200);
    }
  });

  it("keeps a previously stored oversized filter readable and deletable", async () => {
    const oversized = {
      ...definition,
      filters: {
        and: [{ field: "tags", op: "any", value: ["a".repeat(10_000)] }],
      },
    };

    invalid = { ...own, settings: oversized };
    const result = await list(request("GET"));
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      views: [
        { id: first.id },
        { id: recent.id },
        { id: own.id, definition: oversized },
      ],
    });
    expect((await DELETE(request("DELETE"), context)).status).toBe(200);
  });

  it.each([
    ["schema version", { schema_version: 2 }],
    ["definition version", { settings: { ...definition, version: 2 } }],
    ["saved type", { view_type: "board" }],
    ["definition type", { settings: { ...definition, viewType: "board" } }],
    ["visibility", { visibility: "team" }],
    ["missing field", { settings: { ...definition, sort: undefined } }],
    ["removed field", { settings: { ...definition, columns: ["retired"] } }],
  ])("marks a stored view with an invalid %s unusable", async (_, patch) => {
    invalid = { ...own, ...patch };
    personal = own.id;
    const result = await list(request("GET"));
    expect(result.status).toBe(200);
    await expect(result.json()).resolves.toMatchObject({
      defaultViewId: own.id,
      views: [
        { id: first.id },
        { id: recent.id },
        {
          id: own.id,
          definition: null,
          code: "view_unusable",
          error: "This view can't be used any more",
        },
      ],
    });
  });

  it.each([
    ["personal", own.id, recent.id, own.id],
    ["organization", null, recent.id, recent.id],
    ["missing personal", randomUUID(), recent.id, recent.id],
    ["missing organization", null, randomUUID(), first.id],
    ["private organization", null, own.id, first.id],
    ["first built-in", null, null, first.id],
  ] as const)(
    "selects the appropriate view for %s",
    async (_, mine, shared, expected) => {
      personal = mine;
      organization = shared;
      const result = await list(request("GET"));
      expect(result.status).toBe(200);
      await expect(result.json()).resolves.toMatchObject({
        defaultViewId: expected,
        userDefaultViewId: mine === own.id ? mine : null,
        tenantDefaultViewId: shared === recent.id ? shared : null,
        canManageTenantDefaults: true,
      });
    },
  );

  it("keeps delegated gift managers out of list defaults", async () => {
    for (const route of [GET, list]) {
      const response = await route(request("GET", undefined, false));
      await expect(response.json()).resolves.toMatchObject({
        canManageTenantDefaults: false,
      });
    }

    expect(
      (
        await saveDefault(
          request("PUT", { tableId, activeViewId: recent.id }, false),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await saveDefault(
          request("PUT", {
            tableId,
            activeViewId: recent.id,
            delegatedManagerProfileIds: [],
          }),
        )
      ).status,
    ).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("sends only the chosen view or a reset to the appropriate command", async () => {
    for (const [route, command] of [
      [PUT, "save_crm_user_table_preference"],
      [saveDefault, "save_crm_tenant_table_default"],
    ] as const) {
      for (const activeViewId of [recent.id, null]) {
        const response = await route(request("PUT", { tableId, activeViewId }));
        expect(response.status).toBe(200);
        expect(calls.pop()).toEqual({
          path: `/rest/v1/rpc/${command}`,
          body: {
            p_tenant_id: administrator.tenantId,
            p_table_id: tableId,
            p_schema_version: 1,
            p_settings_patch: { activeViewId },
            p_pinned_action_id: null,
            p_pinned_action_id_is_set: false,
          },
        });
      }
    }
  });

  it("creates, updates and deletes a private view with the saved timestamp", async () => {
    await expect(
      (
        await POST(request("POST", { tableId, name: own.name, definition }))
      ).json(),
    ).resolves.toMatchObject({ view: { id: own.id, definition } });
    await expect(
      (
        await update(
          request("PUT", {
            tableId,
            name: "Rename",
            expectedUpdatedAt: own.updated_at,
          }),
          context,
        )
      ).json(),
    ).resolves.toMatchObject({ ok: true, view: { id: own.id } });
    await expect(
      (await DELETE(request("DELETE"), context)).json(),
    ).resolves.toMatchObject({ ok: true });
    expect(calls).toMatchObject([
      {
        path: "/rest/v1/rpc/create_crm_table_named_view",
        body: { p_settings: { definition } },
      },
      {
        path: "/rest/v1/rpc/update_crm_table_named_view",
        body: {
          p_view_id: own.id,
          p_name: "Rename",
          p_settings: { expectedUpdatedAt: own.updated_at },
        },
      },
      {
        path: "/rest/v1/rpc/delete_crm_table_named_view",
        body: { p_view_id: own.id, p_next_default_view_id: null },
      },
    ]);
  });

  it.each([
    ["PT409", "view_limit", 409, "view_limit"],
    ["PT409", "view_changed", 409, "view_changed"],
    ["23505", "duplicate", 409, "view_name_taken"],
    ["22023", "invalid_view", 400, "invalid_view"],
    ["42501", "system_view", 403, "system_view"],
    ["42501", "board_unavailable", 403, "board_unavailable"],
    ["42501", "view_sharing_unavailable", 403, "view_sharing_unavailable"],
    ["42501", "forbidden", 403, null],
  ] as const)(
    "maps %s %s to a specific response",
    async (code, message, status, typed) => {
      failure = { code, message };

      const response = await POST(
        request("POST", { tableId, name: "Name", definition }),
      );

      expect(response.status).toBe(status);
      await expect(response.json()).resolves.toMatchObject(
        typed
          ? { code: typed }
          : {
              error:
                "You do not have permission to change CRM table preferences.",
            },
      );
    },
  );

  it("distinguishes a personal view from an unknown default", async () => {
    failure = { code: "42501", message: "view_sharing_unavailable" };

    const response = await saveDefault(
      request("PUT", { tableId, activeViewId: own.id }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      code: "view_sharing_unavailable",
    });
    failure = { code: "P0002", message: "Active named view not found." };
    expect(
      (
        await saveDefault(
          request("PUT", { tableId, activeViewId: randomUUID() }),
        )
      ).status,
    ).toBe(404);
  });
});
