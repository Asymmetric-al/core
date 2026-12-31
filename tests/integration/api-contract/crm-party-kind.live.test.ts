import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { afterAll, assert, beforeAll, expect, test, vi } from "vitest";
import { POST } from "../../../apps/admin/app/api/admin/crm/parties/kind/route";
import { membershipIdForRole, SEED_USER_A, TENANT_A } from "./fixtures";
import { adminDatabase, claimsOfUser, describeLive } from "./live-stack";
import { mintToken } from "./tokens";
import type pg from "pg";

const otherTenant = "00000000-0000-0000-0000-000000000002";
const path = "https://admin.asymmetric.al/api/admin/crm/parties/kind";

describeLive("AL-570 recording a kind through the staff route", (stack) => {
  let db: pg.Client;
  let assignment: string;
  let token: string;
  const inserted: string[] = [];

  const session = async () =>
    mintToken(await claimsOfUser(db, SEED_USER_A), stack.jwtSecret);

  async function party(tenant = TENANT_A, status = "active") {
    const id = randomUUID();
    await db.query(
      "insert into public.parties (tenant_id,id,display_name,lifecycle_status) values ($1,$2,'List record',$3)",
      [tenant, id, status],
    );
    inserted.push(id);

    return id;
  }

  beforeAll(async () => {
    db = await adminDatabase(stack);
    assignment = await membershipIdForRole(db, SEED_USER_A, TENANT_A, "staff");
    token = await session();
    const send = fetch;
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.pathname === "/auth/v1/user") {
          return Response.json({ id: SEED_USER_A });
        }

        assert.isTrue(url.pathname.startsWith("/rest/v1/"));

        return await send(
          url.href.replace(`${url.origin}/rest/v1`, stack.postgrestUrl),
          request,
        );
      },
    );
  });

  afterAll(async () => {
    vi.unstubAllGlobals();

    try {
      await db.query(
        "delete from public.org_profiles where id=any($1::uuid[])",
        [inserted],
      );
      await db.query("delete from public.parties where id=any($1::uuid[])", [
        inserted,
      ]);
    } finally {
      await db.end();
    }
  });

  function post(body: unknown, headers: Record<string, string> = {}) {
    return POST(
      new NextRequest(path, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "x-asym-tenant": TENANT_A,
          "x-asym-assignment": assignment,
          "x-asym-role-class": "staff",
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      }),
    );
  }

  async function kinds(ids: string[]) {
    return (
      await db.query<{ id: string; party_kind: string | null }>(
        "select id,party_kind from public.parties where id=any($1::uuid[]) order by array_position($1::uuid[],id)",
        [ids],
      )
    ).rows;
  }

  async function events(ids: string[]) {
    return (
      await db.query<{
        resource_id: string;
        source_surface: string;
        actor_profile_id: string;
      }>(
        "select resource_id,source_surface,actor_profile_id from public.crm_audit_events where resource_id=any($1::uuid[]) and operation='party.kind_set'",
        [ids],
      )
    ).rows;
  }

  test("changes only own open parties and makes a foreign ID indistinguishable from a missing one", async () => {
    const first = await party();
    const foreign = await party(otherTenant);
    const missing = randomUUID();
    const closed = await party(TENANT_A, "archived");
    const last = await party();
    const partyIds = [first, foreign, missing, closed, last];
    const input = { partyIds, kind: "org", orgType: "church" };
    const response = await post(input);
    expect(response.status).toBe(200);

    const refused = (partyId: string, code: string) => ({
      partyId,
      outcome: "refused",
      code,
    });

    const answer = (outcome: string) => ({
      outcome: "done",
      records: [
        { partyId: first, outcome },
        refused(foreign, "not_found"),
        refused(missing, "not_found"),
        refused(closed, "record_closed"),
        { partyId: last, outcome },
      ],
    });

    await expect(response.json()).resolves.toEqual(answer("changed"));
    await expect((await post(input)).json()).resolves.toEqual(
      answer("unchanged"),
    );
    await expect(kinds(partyIds)).resolves.toEqual([
      { id: first, party_kind: "org" },
      { id: foreign, party_kind: null },
      { id: closed, party_kind: null },
      { id: last, party_kind: "org" },
    ]);
    expect(
      (
        await db.query(
          "select org_type from public.org_profiles where id=any($1::uuid[])",
          [partyIds],
        )
      ).rows,
    ).toEqual([{ org_type: "church" }, { org_type: "church" }]);
    const audit = await events(partyIds);
    expect(audit).toHaveLength(2);
    expect(audit).toEqual(
      expect.arrayContaining(
        [first, last].map((resource_id) => ({
          resource_id,
          source_surface: "crm_list",
          actor_profile_id: SEED_USER_A,
        })),
      ),
    );
  });

  test("admits only CRM staff and same-origin JSON", async () => {
    const id = await party();
    const input = { partyIds: [id], kind: "person" };

    for (const role of ["donor", "missionary"] as const) {
      const membership = await membershipIdForRole(
        db,
        SEED_USER_A,
        TENANT_A,
        role,
      );

      expect(
        (
          await post(input, {
            "x-asym-role-class": role,
            "x-asym-assignment": membership,
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await post(
            { partyIds: [], kind: "person" },
            {
              "x-asym-role-class": role,
              "x-asym-assignment": membership,
            },
          )
        ).status,
      ).toBe(403);
    }

    expect(
      (await post(input, { origin: "https://elsewhere.example" })).status,
    ).toBe(403);
    expect((await post(input, { "content-type": "text/plain" })).status).toBe(
      415,
    );
    await expect(kinds([id])).resolves.toEqual([{ id, party_kind: null }]);
  });

  test("accepts one hundred distinct IDs and rejects invalid batches before writing", async () => {
    const id = await party();
    const partyIds = [id, ...Array.from({ length: 99 }, () => randomUUID())];

    for (const body of [
      { partyIds: [], kind: "person" },
      { partyIds: [...partyIds, randomUUID()], kind: "person" },
      { partyIds: [id, id.toUpperCase()], kind: "org" },
      { partyIds: [id, "invalid"], kind: "person" },
      { partyIds: [id], kind: "household" },
      { partyIds: [id], kind: "person", orgType: "school" },
      { partyIds: [id], kind: "org", orgType: "club" },
      { partyIds: [id], kind: "person", tenantId: otherTenant },
    ]) {
      expect((await post(body)).status).toBe(400);
    }

    await expect(kinds([id])).resolves.toEqual([{ id, party_kind: null }]);
    const response = await post({ partyIds, kind: "org" });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      outcome: "done",
      records: partyIds.map((partyId) =>
        partyId === id
          ? { partyId, outcome: "changed" }
          : { partyId, outcome: "refused", code: "not_found" },
      ),
    });
  });

  test("two sessions choosing different kinds receive one change and one refusal", async () => {
    const id = await party();
    const otherToken = await session();

    const [one, two] = await Promise.all([
      post({ partyIds: [id], kind: "person" }),
      post(
        { partyIds: [id], kind: "org", orgType: "agency" },
        { authorization: `Bearer ${otherToken}` },
      ),
    ]);

    const answers: unknown[] = [await one.json(), await two.json()];

    expect(answers).toEqual(
      expect.arrayContaining([
        { outcome: "done", records: [{ partyId: id, outcome: "changed" }] },
        {
          outcome: "done",
          records: [{ partyId: id, outcome: "refused", code: "kind_is_set" }],
        },
      ]),
    );
    await expect(events([id])).resolves.toHaveLength(1);
  });

  test("rolls back every kind and audit when the second audit write fails", async () => {
    const first = await party();
    const second = await party();
    const partyIds = [first, second];
    await db.query(
      `alter table public.crm_audit_events add constraint al570_second_audit check (resource_id <> '${second}') not valid`,
    );

    try {
      const response = await post({ partyIds, kind: "person" });
      expect(response.status).toBe(500);
      await expect(response.text()).resolves.not.toContain(
        "al570_second_audit",
      );
      await expect(kinds(partyIds)).resolves.toEqual(
        partyIds.map((id) => ({ id, party_kind: null })),
      );
      await expect(events(partyIds)).resolves.toEqual([]);
    } finally {
      await db.query(
        "alter table public.crm_audit_events drop constraint al570_second_audit",
      );
    }

    expect((await post({ partyIds, kind: "person" })).status).toBe(200);
    await expect(events(partyIds)).resolves.toHaveLength(2);
  });
});
