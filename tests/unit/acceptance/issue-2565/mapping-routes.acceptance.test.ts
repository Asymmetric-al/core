import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import {
  GET,
  POST,
} from "../../../../apps/admin/app/api/admin/data-tools/remembered-mappings/route";
import { SEARCH_HEADER } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { answerRpc } from "../issue-2552/harness";
import type { Arguments, Backend } from "../issue-2552/harness";
import { stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";

const PATH = "http://localhost/api/admin/data-tools/remembered-mappings";
const ID = randomUUID();
const PROFILE = "00000000-0000-4000-8000-000000000011";
const NAME = "Colleagues in Zürich";

const EDIT = {
  mappingId: ID,
  activity: "renamed",
  operationId: randomUUID(),
  version: 2,
  sequence: 1,
  name: NAME,
};

function setup(
  level: "view" | "manage" = "manage",
  hidden = false,
  other = false,
) {
  const s = stage(memoryWorld(tenantId, PROFILE, { assignmentId, userId }), []);

  const grant = s.permissions.grantLevel(s.world.personOf(tenantId), level, {
    tenantId,
  });

  const calls: { name: string; args: Arguments }[] = [];

  const backend: Backend = async (_caller, name, args) => {
    calls.push({ name, args });

    if (name === "read_remembered_mappings") {
      return await Promise.resolve({
        data: {
          outcome: "found",
          tenant_id: other ? randomUUID() : tenantId,
          time_zone: "Asia/Bangkok",
          any: true,
          total: 33,
          page: 2,
          can_manage: true,
          mappings: [
            {
              id: ID,
              version: 2,
              sequence: 1,
              name: NAME,
              source_system: "north_list",
              installation: "main",
              mode: "live",
              used_by: "Robin Hill",
              used_at: "2026-12-29T20:54:00Z",
              headers: ["Never show"],
              fields: ["never_show"],
            },
          ],
        },
      });
    }

    return await Promise.resolve({
      data: { outcome: args.p_mapping_id === ID ? "recorded" : "not_found" },
    });
  };

  offlineCaller(
    async (_url, request) =>
      await answerRpc(backend, { staffOf: tenantId }, request),
  );

  const ask = async (route: typeof GET, req: NextRequest) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {
          throw new Error("No dispatch for a mapping");
        },
      },
      async () => await route(req),
    );

  const list = async (search = "", suffix = "?page=2&size=10") =>
    await ask(
      GET,
      new NextRequest(PATH + suffix, {
        headers: {
          ...callerHeaders(),
          ...(search && { [SEARCH_HEADER]: encodeURIComponent(search) }),
        },
      }),
    );

  const change = async (body: Arguments = EDIT) =>
    await ask(
      POST,
      new NextRequest(PATH, {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  return { list, change, calls, grant };
}

describe("#2565 Remembered mappings routes", () => {
  it("projects the guarded page in the ministry time zone and keeps the search out of its URL", async () => {
    const { list, calls } = setup();
    const reply = await list("Zürich");
    expect(reply.headers.get("cache-control")).toBe("no-store");
    await expect(reply.json()).resolves.toEqual({
      any: true,
      total: 33,
      page: 2,
      pageSize: 10,
      mappings: [
        {
          source: "North list",
          name: NAME,
          by: "Robin Hill",
          when: "30 Dec 2026, 03:54 Indochina Time",
          edit: { mappingId: ID, sequence: 1, version: 2 },
        },
      ],
    });
    expect(calls).toEqual([
      {
        name: "read_remembered_mappings",
        args: {
          p_tenant_id: tenantId,
          p_search: "Zürich",
          p_page: 2,
          p_page_size: 10,
        },
      },
    ]);
    expect((await list("", "?search=private")).status).toBe(400);
    expect(calls).toHaveLength(1);
  });

  it("uses the current Manage level, validates changes and never trusts a caller's tenant or actor", async () => {
    const { change, calls, grant } = setup();
    expect((await change({ ...EDIT, tenantId: randomUUID() })).status).toBe(
      400,
    );
    expect((await change({ ...EDIT, actorId: randomUUID() })).status).toBe(400);
    expect((await change({ ...EDIT, name: "  " })).status).toBe(400);
    expect((await change({ ...EDIT, name: "a".repeat(121) })).status).toBe(400);
    expect(calls).toEqual([]);
    expect((await change()).status).toBe(200);
    expect(calls[0]).toEqual({
      name: "change_remembered_mapping",
      args: {
        p_tenant_id: tenantId,
        p_mapping_id: ID,
        p_operation_id: EDIT.operationId,
        p_activity: "renamed",
        p_name: NAME,
        p_expected_version: 2,
        p_expected_sequence: 1,
      },
    });
    expect((await change({ ...EDIT, mappingId: randomUUID() })).status).toBe(
      404,
    );
    expect(
      (await change({ ...EDIT, activity: "deleted", name: `  ${NAME}` }))
        .status,
    ).toBe(400);
    grant.revoke();
    expect((await change()).status).toBe(403);
    expect(calls).toHaveLength(2);
  });

  it("returns not found to a View holder who submits an unknown mapping ID", async () => {
    const { change, calls } = setup("view");
    const result = await change({ ...EDIT, mappingId: randomUUID() });
    expect(result.status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("omits actions for View and rejects changes", async () => {
    const { change, list, calls } = setup("view");
    await expect((await list()).json()).resolves.toMatchObject({
      mappings: [{ name: NAME, edit: null }],
    });
    expect((await change()).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("does not reveal names, search or permit changes while values are hidden", async () => {
    const { change, list, calls } = setup("manage", true);
    const answer = await (await list()).text();

    for (const part of [
      NAME,
      ID,
      "North",
      "Robin",
      "Never show",
      "never_show",
    ]) {
      expect(answer).not.toContain(part);
    }

    expect((await list("North")).status).toBe(409);
    expect((await change()).status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("rejects a response for another ministry before projecting names", async () => {
    const response = await setup("manage", false, true).list();
    expect(response.ok).toBe(false);
    await expect(response.text()).resolves.not.toContain(NAME);
  });
});
