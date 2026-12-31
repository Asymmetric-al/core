import { partyDefinitionSchema } from "@asym/database/types";
import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { afterAll, assert, beforeAll, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  createTenantFixture,
  membershipIdForRole,
  removeTenantFixture,
} from "./fixtures";
import type { TenantFixture } from "./fixtures";
import { adminDatabase, claimsOfUser, describeLive } from "./live-stack";
import { mintToken } from "./tokens";
import { PUT as putDefault } from "../../../apps/admin/app/api/admin/crm/table-preferences/tenant-default/route";
import { GET as list } from "../../../apps/admin/app/api/admin/crm/parties/route";
import { GET as facets } from "../../../apps/admin/app/api/admin/crm/parties/facets/route";
import {
  GET as getPreference,
  PUT as putPreference,
} from "../../../apps/admin/app/api/admin/crm/table-preferences/route";
import {
  GET as getViews,
  POST as createView,
} from "../../../apps/admin/app/api/admin/crm/table-preferences/views/route";
import {
  PUT as updateView,
  DELETE as deleteView,
} from "../../../apps/admin/app/api/admin/crm/table-preferences/views/[viewId]/route";
import type pg from "pg";

const page = z.strictObject({
  limit: z.number().int().min(1).max(100),
  rows: z.array(
    z.strictObject({
      id: z.guid(),
      donorId: z.guid().nullable(),
      workerId: z.guid().nullable(),
      lifecycleStatus: z.enum([
        "active",
        "inactive",
        "archived",
        "deceased",
        "merged",
      ]),
      tags: z.array(z.string()).nullable(),
      email: z.string().nullable(),
      phone: z.string().nullable(),
      location: z.string().nullable(),
      isWorker: z.boolean(),
      hasLogin: z.boolean(),
      householdPartyId: z.guid().nullable(),
      householdName: z.string().nullable(),
      memberCount: z.number().int().nullable(),
      contactCount: z.number().int().nullable(),
      lastTouchAt: z.iso.datetime({ offset: true }),
      createdAt: z.iso.datetime({ offset: true }),
      displayName: z.string(),
      kind: z.string().nullable(),
      orgType: z.string().nullable(),
      nextTaskSummary: z.null(),
    }),
  ),
  nextCursor: z.string().nullable(),
  hasMore: z.boolean(),
});

const name = "Smith, Jr. (Bob) 100%";
const punctuation = String.raw`a.eq.b),or(\_ "%'; --`;

describeLive("AL-611 party routes through PostgREST", (stack) => {
  let db: pg.Client;
  let tenant: TenantFixture;
  let token: string;
  let assignment: string;
  let ids: string[];
  let replaceLookahead = false;
  let cleanupFixture: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    db = await adminDatabase(stack);
    tenant = await createTenantFixture(db, "PartyLists");
    const { tenantId, userId, partyId } = tenant;

    cleanupFixture = async () => {
      await db.query("delete from public.org_profiles where tenant_id=$1", [
        tenantId,
      ]);
      assert.deepEqual(await removeTenantFixture(db, tenant), []);
    };

    assignment = await membershipIdForRole(db, userId, tenantId, "staff");
    token = mintToken(await claimsOfUser(db, userId), stack.jwtSecret);

    const people = await db.query<{ id: string }>(
      `insert into public.parties(tenant_id,display_name,party_kind,party_kind_source,tags)
    select $1,$2,'person','staff',array[$3::text] from generate_series(1,5) returning id`,
      [tenantId, name, punctuation],
    );

    ids = people.rows.map((r) => r.id).toSorted();
    await db.query(
      `insert into public.parties(tenant_id,display_name,party_kind,party_kind_source)
    values ($1,$2,'person','staff'), ($1,'Smith, Jr. (Bob) 100x','person','staff'), ($1,'Anonymous',null,null), ($1,'Church','org','staff'), ($1,'School','org','staff')`,
      [tenantId, punctuation],
    );
    await db.query(
      `insert into public.org_profiles(tenant_id,id,org_type)
    select tenant_id,id,lower(display_name) from public.parties where tenant_id=$1 and party_kind='org'`,
      [tenantId],
    );
    await db.query(
      "update parties set display_name='ZZ Hidden',public_alias='00 Public',security_level='restricted',tags='{private}' where id=$1",
      [partyId],
    );

    const send = fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const req = new Request(input, init);
        const url = new URL(req.url);

        if (url.pathname === "/auth/v1/user") {
          return Response.json({ id: userId });
        }

        assert.isTrue(url.pathname.startsWith("/rest/v1/"), url.pathname);

        const response = await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          req,
        );

        if (replaceLookahead && url.pathname.endsWith("/rpc/crm_party_rows")) {
          const rows = z
            .array(z.looseObject({ tenant_id: z.string() }))
            .parse(await response.json());

          const extra = rows.at(-1);
          assert.isDefined(extra);
          extra.tenant_id = "00000000-0000-4000-8000-000000000000";

          return Response.json(rows);
        }

        return response;
      },
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();

    try {
      await cleanupFixture?.();
    } finally {
      await db.end();
    }
  });

  function request(
    params: Record<string, string> | string,
    route = list,
    role = "staff",
    membership = assignment,
  ) {
    return route(
      new NextRequest(
        `https://admin.asymmetric.al/api/admin/crm/parties${route === facets ? "/facets" : ""}?${new URLSearchParams(params)}`,
        {
          headers: {
            authorization: `Bearer ${token}`,
            "x-asym-tenant": tenant.tenantId,
            "x-asym-assignment": membership,
            "x-asym-role-class": role,
          },
        },
      ),
    );
  }

  async function read(params: Record<string, string>) {
    const response = await request(params);
    const body: unknown = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);

    return page.parse(body);
  }

  test("seeks tied literal names in either direction without skipping or reusing a party", async () => {
    for (const dir of ["asc", "desc"]) {
      const params = { q: name, scope: "people", dir, limit: "2" };
      const first = await read(params);

      const second = await read({
        ...params,
        after: z.string().parse(first.nextCursor),
      });

      const third = await read({
        ...params,
        after: z.string().parse(second.nextCursor),
      });

      expect(
        [...first.rows, ...second.rows, ...third.rows].map((r) => r.id),
      ).toEqual(dir === "asc" ? ids : ids.toReversed());
      expect(third.nextCursor).toBeNull();
      expect(third.hasMore).toBe(false);
    }
  });

  test("applies nested filters and literal array operands without widening the church scope", async () => {
    const filter = JSON.stringify({
      or: [
        {
          and: [
            { field: "tags", op: "any", value: [punctuation] },
            { field: "worker", op: "is", value: false },
          ],
        },
        { field: "kind", op: "in", value: ["household"] },
      ],
    });

    expect((await read({ filter })).rows.map((r) => r.id)).toEqual(ids);
    expect((await read({ scope: "churches", filter })).rows).toEqual([]);
    expect(
      (await read({ scope: "churches" })).rows.map((r) => r.displayName),
    ).toEqual(["Church"]);
    expect(
      (await read({ q: punctuation })).rows.map((r) => r.displayName),
    ).toEqual([punctuation]);
    await expect(
      (await request({ scope: "churches" }, facets)).json(),
    ).resolves.toEqual({
      kinds: ["org"],
      orgTypes: ["church"],
      lifecycleStatuses: ["active"],
      tags: [],
    });
  });

  test("uses only the alias in name order and cursor, and rejects replay into another scope or order", async () => {
    const first = await read({ scope: "people", limit: "1", q: "Public" });
    expect(first.rows).toMatchObject([
      {
        displayName: "00 Public",
        tags: null,
        email: null,
        phone: null,
        location: null,
        id: tenant.partyId,
      },
    ]);
    const ordered = await read({ scope: "people", limit: "1" });
    expect(ordered.rows[0]?.id).toBe(tenant.partyId);
    const after = z.string().parse(ordered.nextCursor);
    expect(JSON.parse(Buffer.from(after, "base64url").toString())).toEqual({
      id: tenant.partyId,
      scope: "people",
      field: "name",
      direction: "asc",
      value: "00 Public",
    });
    expect((await read({ q: "ZZ Hidden" })).rows).toEqual([]);

    const mismatches: Record<string, string>[] = [
      { scope: "all", after },
      { scope: "people", sort: "kind", after },
      { scope: "people", dir: "desc", after },
    ];

    for (const params of mismatches) {
      expect((await request(params)).status).toBe(400);
    }
  });

  test("rejects unknown, repeated and invalid query values on both routes", async () => {
    for (const invalid of [
      "filters=x",
      "direction=asc",
      "other=x",
      "scope=all&scope=people",
      "q=x&q=y",
      "limit=abc",
      "limit=0",
      "limit=-5",
      "limit=1.5",
      "limit=",
    ]) {
      expect((await request(invalid)).status, invalid).toBe(400);
    }

    for (const invalid of [
      "q=x",
      "filter=x",
      "limit=5",
      "scope=all&scope=all",
    ]) {
      expect((await request(invalid, facets)).status, invalid).toBe(400);
    }

    expect((await read({ limit: "110" })).limit).toBe(100);
    expect((await read({})).limit).toBe(50);
  });

  test("keeps null kinds last and seeks inside them", async () => {
    for (const dir of ["asc", "desc"]) {
      const full = await read({ sort: "kind", dir });
      expect(full.rows.slice(-2).map((row) => row.kind)).toEqual([null, null]);
      const limit = String(full.rows.length - 2);
      const before = await read({ sort: "kind", dir, limit });
      expect(before.rows.at(-1)?.kind).not.toBeNull();

      const after = await read({
        sort: "kind",
        dir,
        limit,
        after: z.string().parse(before.nextCursor),
      });

      expect(after.rows).toEqual(full.rows.slice(-2));

      const params = {
        sort: "kind",
        dir,
        limit: "1",
        filter: JSON.stringify({
          and: [{ field: "kind", op: "in", value: [null] }],
        }),
      };

      const first = await read(params);

      const second = await read({
        ...params,
        after: z.string().parse(first.nextCursor),
      });

      expect(second.rows[0]?.kind).toBeNull();
      expect(second.rows[0]?.id).not.toBe(first.rows[0]?.id);
      expect(second.nextCursor).toBeNull();
    }
  });

  test.each(["hasLogin", "isWorker"] as const)(
    "pages every tied %s value exactly once in both directions",
    async (sort) => {
      const { rows } = await read({});
      expect(rows.filter((row) => !row[sort]).length).toBeGreaterThan(8);
      expect(rows.some((row) => row[sort])).toBe(true);

      for (const dir of ["asc", "desc"]) {
        const expected = rows.toSorted((left, right) => {
          const difference =
            Number(left[sort]) - Number(right[sort]) ||
            left.id.localeCompare(right.id);

          return dir === "asc" ? difference : -difference;
        });

        const params = { sort, dir, limit: "2" };
        let result = await read(params);
        const received = [...result.rows];

        for (let offset = 2; offset < rows.length; offset += 2) {
          const after = z.string().parse(result.nextCursor);
          const last = expected[offset - 1];

          expect(
            JSON.parse(Buffer.from(after, "base64url").toString()),
          ).toEqual({
            field: sort,
            direction: dir,
            scope: "all",
            value: last?.[sort],
            id: last?.id,
          });

          result = await read({ ...params, after });
          received.push(...result.rows);
        }

        expect(result.nextCursor).toBeNull();
        expect(received).toEqual(expected);
      }
    },
  );

  test("walks every sort in both directions including the transition to unknown kinds", async () => {
    for (const sort of [
      "kind",
      "createdAt",
      "lastTouchAt",
      "lifecycleStatus",
      "name",
    ]) {
      for (const dir of ["asc", "desc"]) {
        const full = await read({ sort, dir });
        const first = await read({ sort, dir, limit: "4" });

        const second = await read({
          sort,
          dir,
          limit: "4",
          after: z.string().parse(first.nextCursor),
        });

        const third = await read({
          sort,
          dir,
          limit: "4",
          after: z.string().parse(second.nextCursor),
        });

        expect([...first.rows, ...second.rows, ...third.rows]).toEqual(
          full.rows,
        );
        expect(third.nextCursor).toBeNull();
      }
    }
  });

  test("refuses both endpoints on non-staff assignments", async () => {
    for (const role of ["donor", "missionary"] as const) {
      const member = await membershipIdForRole(
        db,
        tenant.userId,
        tenant.tenantId,
        role,
      );

      for (const handler of [list, facets]) {
        const response = await request({}, handler, role, member);

        expect(response.status).toBe(403);
      }
    }
  });

  test("rejects even a foreign lookahead row before returning a page or cursor", async () => {
    replaceLookahead = true;

    try {
      const response = await request({ limit: "1", q: name });
      expect(response.status).toBe(500);
      const body: unknown = await response.json();
      expect(body).not.toHaveProperty("rows");
      expect(body).not.toHaveProperty("nextCursor");
    } finally {
      replaceLookahead = false;
    }
  });

  test("keeps NULL rows in negative tag, kind and organization type groups unless NULL itself is excluded", async () => {
    const all = await read({});

    const none = await read({
      filter: JSON.stringify({
        or: [{ and: [{ field: "tags", op: "none", value: [punctuation] }] }],
      }),
    });

    expect(none.rows.map((row) => row.id)).toEqual(
      all.rows.filter((row) => !ids.includes(row.id)).map((row) => row.id),
    );
    expect(none.rows.some((row) => row.id === tenant.partyId)).toBe(true);

    for (const [field, excluded] of [
      ["kind", "person"],
      ["orgType", "church"],
    ] as const) {
      const filtered = async (value: (string | null)[]) =>
        (
          await read({
            filter: JSON.stringify({ and: [{ field, op: "notIn", value }] }),
          })
        ).rows;

      const rest = all.rows.filter((row) => row[field] !== excluded);
      await expect(filtered([excluded])).resolves.toEqual(rest);
      await expect(filtered([excluded, null])).resolves.toEqual(
        rest.filter((row) => row[field] !== null),
      );
    }
  });

  test.each([
    "0000-01-01T00:00:00Z",
    "2026-02-01T00:00:00+23:59",
    `2020-01-01T00:00:00.${"1".repeat(44)}Z`,
    `2020-01-01T00:00:00.${"1".repeat(200)}Z`,
  ])(
    "answers 400 for incompatible timestamp %s in either operand",
    async (value) => {
      const filter = JSON.stringify({
        and: [{ field: "createdAt", op: "before", value }],
      });

      const after = Buffer.from(
        JSON.stringify({
          field: "lastTouchAt",
          direction: "asc",
          scope: "all",
          id: tenant.partyId,
          value,
        }),
      ).toString("base64url");

      expect.soft((await request({ filter })).status).toBe(400);
      expect((await request({ sort: "lastTouchAt", after })).status).toBe(400);
    },
  );

  test("accepts 100 search characters after trimming and rejects a longer query", async () => {
    const term = "n".repeat(100);
    expect((await request({ q: `  ${term}  ` })).status).toBe(200);
    expect((await request({ q: `  ${term}x  ` })).status).toBe(400);
  });

  test("rejects oversized name cursors before PostgREST", async () => {
    const after = Buffer.from(
      JSON.stringify({
        field: "name",
        direction: "asc",
        scope: "all",
        id: tenant.partyId,
        value: "n".repeat(100_000),
      }),
    ).toString("base64url");

    expect((await request({ after })).status).toBe(400);
  });

  test("pages normalized guest names at the cursor boundary in both directions", async () => {
    const part = "\u0958".repeat(200);

    const guests = await db.query<{ id: string }>(
      `select public.donor_party_for_insert($1,null,$2,'guest@unit.test') id
       from generate_series(1,2)`,
      [tenant.tenantId, `${part} ${part}`],
    );

    const guestIds = guests.rows.map((row) => row.id).toSorted();

    try {
      for (const dir of ["asc", "desc"]) {
        const params = { q: "\u0958", dir, limit: "1" };
        const first = await read(params);

        const last = await read({
          ...params,
          after: z.string().parse(first.nextCursor),
        });

        expect([...first.rows, ...last.rows].map((row) => row.id)).toEqual(
          dir === "asc" ? guestIds : guestIds.toReversed(),
        );
        expect(first.rows[0]?.displayName).toBe("\u0915\u093C".repeat(100));
        expect(last.nextCursor).toBeNull();
      }

      expect((await read({ q: "\u0958 \u0958" })).rows).toEqual([]);
    } finally {
      await db.query(
        "delete from public.parties where tenant_id=$1 and id=any($2::uuid[])",
        [tenant.tenantId, guestIds],
      );
    }
  });

  test.each([
    {
      label: "a full pair of 100-character Unicode names",
      fullName: `${"𐐀".repeat(100)} ${"𐐁".repeat(100)}`,
      q: "𐐀".repeat(100),
      shown: `${"𐐀".repeat(100)} ${"𐐁".repeat(99)}`,
    },
    {
      label: "200 JSON escapes",
      fullName: "\u0001".repeat(200),
      q: "\u0001".repeat(100),
      shown: "\u0001".repeat(200),
    },
  ])("pages $label both ways", async ({ fullName, q, shown }) => {
    await db.query(
      "update public.parties set display_name=$1 where tenant_id=$2 and id=any($3::uuid[])",
      [fullName, tenant.tenantId, ids],
    );

    try {
      for (const dir of ["asc", "desc"]) {
        const params = { scope: "people", q, limit: "3", dir };
        const first = await read(params);

        const last = await read({
          ...params,
          after: z.string().parse(first.nextCursor),
        });

        expect([...first.rows, ...last.rows].map((row) => row.id)).toEqual(
          dir === "asc" ? ids : ids.toReversed(),
        );
        expect(last.hasMore).toBe(false);
        expect(first.rows[0]?.displayName).toBe(shown);
      }
    } finally {
      await db.query(
        "update public.parties set display_name=$1 where tenant_id=$2 and id=any($3::uuid[])",
        [name, tenant.tenantId, ids],
      );
    }
  });

  const tableId = "crm.people";

  const definition = {
    version: 1,
    viewType: "table",
    columns: ["name", "tags"],
    sort: [{ field: "name", dir: "asc" }],
    filters: {
      and: [
        {
          or: [
            { field: "tags", op: "any", value: [punctuation] },
            { field: "kind", op: "in", value: ["household"] },
          ],
        },
        { field: "worker", op: "is", value: false },
      ],
    },
  };

  const saved = z.looseObject({
    id: z.guid(),
    updatedAt: z.string(),
    isSystem: z.boolean(),
    systemKey: z.string().nullable(),
    definition: z.json(),
  });

  const viewList = z.object({
    canManageTenantDefaults: z.boolean(),
    defaultViewId: z.guid(),
    views: z.array(saved),
  });

  function viewRequest(
    method: string,
    body?: JsonObject,
    path = "/views",
    table = tableId,
  ) {
    return new NextRequest(
      `https://admin.asymmetric.al/api/admin/crm/table-preferences${path}?tableId=${table}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          "x-asym-tenant": tenant.tenantId,
          "x-asym-assignment": assignment,
          "x-asym-role-class": "staff",
          "content-type": "application/json",
          origin: "https://admin.asymmetric.al",
        },
        body: body && JSON.stringify({ tableId, ...body }),
      },
    );
  }

  async function loadViews(table = tableId) {
    const res = await getViews(viewRequest("GET", undefined, "/views", table));
    const body: unknown = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);

    return viewList.parse(body);
  }

  function edit(viewId: string, expectedUpdatedAt: string) {
    return updateView(
      viewRequest(
        "PUT",
        { expectedUpdatedAt, name: "Renamed" },
        `/views/${viewId}`,
      ),
      { params: Promise.resolve({ viewId }) },
    );
  }

  function remove(viewId: string) {
    return deleteView(viewRequest("DELETE", undefined, `/views/${viewId}`), {
      params: Promise.resolve({ viewId }),
    });
  }

  async function create(viewName: string) {
    const res = await createView(
      viewRequest("POST", { name: viewName, definition, position: 4 }),
    );

    const body: unknown = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(200);

    return z.object({ view: saved }).parse(body).view;
  }

  async function refused(response: Response, status: number, code: string) {
    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toMatchObject({ code });
  }

  test("loads each list in system order and treats the first view as its default", async () => {
    for (const table of [
      "crm.records",
      "crm.people",
      "crm.churches",
      "crm.organizations",
      "crm.households",
    ]) {
      const { views, defaultViewId } = await loadViews(table);
      expect(views.map((v) => v.systemKey)).toEqual([
        "active",
        "recent",
        table === "crm.records" ? "unknown" : "archived",
      ]);
      expect(defaultViewId).toBe(views[0]?.id);
      expect(views.every((v) => v.isSystem && v.definition !== null)).toBe(
        true,
      );
    }
  });

  test("runs a reloaded two-level definition through the list and reconciles both kinds of default", async () => {
    const initial = await loadViews();
    const first = saved.parse(initial.views[0]);
    const recent = saved.parse(initial.views[1]);
    const own = await create("Nested");

    const stored = saved.parse(
      (await loadViews()).views.find((v) => v.id === own.id),
    );

    expect(stored).toMatchObject({
      definition,
      isSystem: false,
      visibility: "private",
      position: 4,
    });
    const loaded = z.object({ filters: z.json() }).parse(stored.definition);
    expect(
      (
        await read({ scope: "people", filter: JSON.stringify(loaded.filters) })
      ).rows.map((r) => r.id),
    ).toEqual(ids);

    for (const activeViewId of [recent.id, own.id]) {
      const choice = await putPreference(
        viewRequest("PUT", { activeViewId }, ""),
      );

      expect(choice.status).toBe(200);
      expect((await loadViews()).defaultViewId).toBe(activeViewId);
    }

    const prefs = await getPreference(viewRequest("GET", undefined, ""));
    await expect(prefs.json()).resolves.toMatchObject({
      canManageTenantDefaults: false,
      user: { settings: { activeViewId: own.id } },
    });
    expect((await edit(own.id, own.updatedAt)).status).toBe(200);
    await refused(await edit(own.id, own.updatedAt), 409, "view_changed");
    expect((await remove(own.id)).status).toBe(200);
    await refused(await edit(own.id, own.updatedAt), 409, "view_changed");
    expect((await loadViews()).defaultViewId).toBe(first.id);
  });

  test("rejects system writes, sharing and boards with a typed refusal", async () => {
    const first = saved.parse((await loadViews()).views[0]);
    expect(first.isSystem).toBe(true);
    await refused(await edit(first.id, first.updatedAt), 403, "system_view");
    await refused(await remove(first.id), 403, "system_view");

    for (const visibility of ["team", "everyone"]) {
      await refused(
        await createView(
          viewRequest("POST", { name: "Shared", definition, visibility }),
        ),
        403,
        "view_sharing_unavailable",
      );
    }

    await refused(
      await createView(
        viewRequest("POST", {
          name: "Board",
          definition: { ...definition, viewType: "board" },
        }),
      ),
      403,
      "board_unavailable",
    );
  });

  test("rejects unsupported filters on write and reports obsolete stored definitions without broadening them", async () => {
    const obsolete = {
      ...definition,
      filters: { and: [{ field: "unavailable", op: "is", value: true }] },
    };

    expect(
      (
        await createView(
          viewRequest("POST", { name: "Invalid", definition: obsolete }),
        )
      ).status,
    ).toBe(400);
    const own = await create("Old");
    await db.query(
      "update public.crm_table_named_views set settings=$1 where id=$2 and tenant_id=$3",
      [obsolete, own.id, tenant.tenantId],
    );
    const { views } = await loadViews();
    expect(views).toHaveLength(4);
    expect(views.find((v) => v.id === own.id)).toMatchObject({
      definition: null,
      code: "view_unusable",
      error: "This view can't be used any more",
    });
    expect((await remove(own.id)).status).toBe(200);
  });

  test("refuses oversized URL filters on save while keeping an earlier stored view readable and deletable", async () => {
    const tooMany =
      "This view has too many filter values to save. Remove some and try again.";

    const withTag = (tag: string) => ({
      ...definition,
      filters: { and: [{ field: "tags", op: "any", value: [tag] }] },
    });

    const atLimit = withTag("a".repeat(7894));
    const overAscii = withTag("a".repeat(7895));
    const overCjk = withTag("界".repeat(878));

    for (const oversized of [overAscii, overCjk]) {
      const created = await createView(
        viewRequest("POST", { name: "Too large", definition: oversized }),
      );

      expect(created.status).toBe(400);
      await expect(created.json()).resolves.toMatchObject({ error: tooMany });
    }

    const fitResponse = await createView(
      viewRequest("POST", { name: "At URL limit", definition: atLimit }),
    );

    expect(fitResponse.status).toBe(200);

    const fitView = z
      .object({ view: saved })
      .parse(await fitResponse.json()).view;

    const loadedFit = z.object({ filters: z.json() }).parse(fitView.definition);

    expect(
      (
        await read({
          scope: "people",
          filter: JSON.stringify(loadedFit.filters),
        })
      ).rows,
    ).toEqual([]);

    const badUpdate = await updateView(
      viewRequest(
        "PUT",
        { expectedUpdatedAt: fitView.updatedAt, definition: overCjk },
        `/views/${fitView.id}`,
      ),
      { params: Promise.resolve({ viewId: fitView.id }) },
    );

    expect(badUpdate.status).toBe(400);
    await expect(badUpdate.json()).resolves.toMatchObject({ error: tooMany });

    await db.query(
      "update public.crm_table_named_views set settings=$1 where id=$2 and tenant_id=$3",
      [overAscii, fitView.id, tenant.tenantId],
    );

    const { views } = await loadViews();
    expect(views.find((v) => v.id === fitView.id)).toMatchObject({
      id: fitView.id,
      definition: overAscii,
    });
    expect((await remove(fitView.id)).status).toBe(200);
  });

  test("uses the personal choice, organization choice and first built-in view in order", async () => {
    const initial = await loadViews();
    const shared = initial.views[1];
    assert.isDefined(shared);

    const selectDefault = (activeViewId: string | null) =>
      putDefault(viewRequest("PUT", { activeViewId }, "/tenant-default"));

    expect(initial.canManageTenantDefaults).toBe(false);
    expect((await selectDefault(shared.id)).status).toBe(403);

    await db.query(
      "update authz.memberships set is_tenant_admin=true where id=$1",
      [assignment],
    );

    try {
      const mine = await create("My choice");
      await refused(
        await selectDefault(mine.id),
        403,
        "view_sharing_unavailable",
      );

      expect((await selectDefault(shared.id)).status).toBe(200);
      await expect(loadViews()).resolves.toMatchObject({
        defaultViewId: shared.id,
        canManageTenantDefaults: true,
      });
      expect(
        (await putPreference(viewRequest("PUT", { activeViewId: mine.id }, "")))
          .status,
      ).toBe(200);
      expect((await loadViews()).defaultViewId).toBe(mine.id);
      expect((await remove(mine.id)).status).toBe(200);
      expect((await loadViews()).defaultViewId).toBe(shared.id);
      expect((await selectDefault(null)).status).toBe(200);
      expect((await loadViews()).defaultViewId).toBe(initial.defaultViewId);
    } finally {
      await db.query(
        "update authz.memberships set is_tenant_admin=false where id=$1",
        [assignment],
      );
    }
  });

  test("runs every built-in definition through crm_party_rows and returns its exact ordered IDs", async () => {
    await db.query(
      `insert into public.parties(tenant_id,display_name,party_kind,party_kind_source,lifecycle_status)
       select $1,'Example '||kind||' '||label,kind,'staff',status
         from unnest(array['person','org','household']) kind
         cross join (values ('current','active'),('old','archived'),('inactive','inactive'),('duplicate','active')) s(label,status)`,
      [tenant.tenantId],
    );

    await db.query(
      `insert into public.org_profiles(tenant_id,id,org_type)
       select tenant_id,id,'church' from public.parties where tenant_id=$1 and display_name like 'Example org %'`,
      [tenant.tenantId],
    );

    await db.query(
      `update public.parties p set merged_into_party_id=t.id from public.parties t
       where p.tenant_id=$1 and p.tenant_id=t.tenant_id and p.party_kind=t.party_kind
         and p.display_name like 'Example % duplicate' and t.display_name like 'Example % current'`,
      [tenant.tenantId],
    );

    try {
      const alphabetic = await read({});
      const latest = await read({ sort: "lastTouchAt", dir: "desc" });
      expect(alphabetic.hasMore).toBe(false);
      expect(latest.hasMore).toBe(false);
      expect(
        alphabetic.rows.filter((row) => row.lifecycleStatus === "merged"),
      ).toHaveLength(3);

      for (const [scope, kind] of [
        ["all", null],
        ["people", "person"],
        ["churches", "org"],
        ["organizations", "org"],
        ["households", "household"],
      ] as const) {
        const { views } = await loadViews(
          scope === "all" ? "crm.records" : `crm.${scope}`,
        );

        expect(views).toHaveLength(3);

        for (const view of views) {
          const parsed = partyDefinitionSchema.parse(view.definition);
          const [{ field: sort, dir }] = parsed.sort;

          const actual = await read({
            scope,
            sort,
            dir,
            filter: JSON.stringify(parsed.filters),
          });

          const source = view.systemKey === "recent" ? latest : alphabetic;

          const expected = source.rows.filter((row) => {
            if (kind && row.kind !== kind) {
              return false;
            }

            if (scope === "churches" && row.orgType !== "church") {
              return false;
            }

            switch (view.systemKey ?? "") {
              case "active": {
                return row.lifecycleStatus === "active";
              }

              case "recent": {
                return true;
              }

              case "unknown": {
                return row.kind === null;
              }

              case "archived": {
                return (
                  row.lifecycleStatus === "archived" ||
                  row.lifecycleStatus === "merged"
                );
              }

              default: {
                throw new Error("Unexpected built-in view");
              }
            }
          });

          expect(expected.length).toBeGreaterThan(0);
          expect(actual.hasMore).toBe(false);
          expect(
            actual.rows.map((row) => row.id),
            `${scope} ${view.systemKey}`,
          ).toEqual(expected.map((row) => row.id));
        }
      }
    } finally {
      await db.query(
        "update public.parties set merged_into_party_id=null where tenant_id=$1 and merged_into_party_id is not null",
        [tenant.tenantId],
      );
    }
  });
});
