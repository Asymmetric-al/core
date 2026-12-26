import { randomUUID } from "node:crypto";

import type { Json, JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  GET as listHolds,
  POST as placeHold,
} from "../../../../apps/admin/app/api/admin/data-tools/legal-holds/route";
import { POST as releaseHold } from "../../../../apps/admin/app/api/admin/data-tools/legal-holds/[holdId]/release/route";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { refusalBody } from "../issue-2545/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const HOLD = randomUUID();
const REQUEST = randomUUID();

const row = {
  id: HOLD,
  scope: "ministry",
  import_id: null,
  reason: "audit",
  review_on: "2027-09-01",
  placed_as: "member",
  placed_by: userId,
  placed_at: "2027-04-01T09:00:00+00:00",
  released: null,
  classes: { run_staging: 2 },
  already_deleted: 1,
  partly_deleted: 0,
  files: 2,
  files_pending: 2,
};

const shown = {
  id: HOLD,
  scope: "ministry",
  importId: null,
  reason: "audit",
  reviewOn: "2027-09-01",
  placedAs: "member",
  placedBy: userId,
  placedAt: "2027-04-01T09:00:00+00:00",
  released: null,
  classes: { run_staging: 2 },
  alreadyDeleted: 1,
  partlyDeleted: 0,
  files: 2,
  filesPending: 2,
};

const PLACING = {
  operationId: HOLD,
  scope: "ministry",
  reason: "audit",
  reviewOn: "2027-09-01",
};

describe("#2555 the Legal hold routes", () => {
  const dispatch = vi.fn<NonNullable<ImportHandlerPorts["dispatch"]>>();
  let later: (() => Promise<boolean>)[];
  let calls: { name: string; args: Json }[];
  let answer: Json;
  let ports: ImportHandlerPorts;
  let phase12: ReturnType<typeof dataToolsModule>;

  beforeEach(() => {
    later = [];
    calls = [];
    dispatch
      .mockReset()
      .mockResolvedValue({ dispatched: true, eventIds: [], error: null });
    phase12 = dataToolsModule({ ownerGroups: {}, now: new Date() });
    phase12.grant(PROFILE, "imports.switch", { tenantId });
    ports = {
      ...stage(memoryWorld(tenantId, PROFILE, { assignmentId, userId })).ports,
      access: phase12.ports,
      hidesValues: async () => await Promise.resolve(false),
      later: (task) => {
        later.push(task);
      },
      dispatch,
    };
    offlineCaller(async (_url, request) => {
      calls.push({
        name: new URL(request.url).pathname.split("/").at(-1) ?? "",
        args: z.json().parse(await request.json()),
      });

      return Response.json(answer);
    });
  });

  const changed = (requestId: string | null = REQUEST): JsonObject => ({
    outcome: "recorded",
    tenant_id: tenantId,
    request_id: requestId,
    hold: row,
  });

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    path = "",
    body?: Json,
  ) =>
    await runWithImportPorts(
      ports,
      async () =>
        await route(
          new NextRequest(
            `http://localhost/api/admin/data-tools/legal-holds${path}`,
            body === undefined
              ? { headers: callerHeaders() }
              : {
                  method: "POST",
                  headers: {
                    ...callerHeaders(),
                    "content-type": "application/json",
                  },
                  body: JSON.stringify(body),
                },
          ),
        ),
    );

  const refusedWith = async (response: Response) => {
    const { code } = refusalBody.parse(await response.json());

    return { status: response.status, code };
  };

  const sent = async () => {
    await Promise.all(later.map(async (task) => await task()));

    return dispatch.mock.calls.map(([{ envelope }]) => envelope);
  };

  const envelope = (planRevision: number) => ({
    tenantId,
    workflowName: "workflows/chunk.requested",
    schemaVersion: 1,
    subject: { type: "import_legal_hold", id: HOLD },
    dispatchRequestId: REQUEST,
    context: { planRevision, chunk: 1 },
  });

  it("places a hold as the person who asks, and sends its job with identifiers only", async () => {
    answer = changed();
    const response = await ask(placeHold, "", PLACING);

    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ hold: shown });
    expect(calls).toEqual([
      {
        name: "place_import_legal_hold",
        args: {
          p_tenant_id: tenantId,
          p_operation_id: HOLD,
          p_scope: "ministry",
          p_import_id: null,
          p_reason: "audit",
          p_review_on: "2027-09-01",
        },
      },
    ]);
    await expect(sent()).resolves.toEqual([envelope(1)]);
  });

  it("releases the hold in the address, whatever the body says", async () => {
    answer = changed();
    const operationId = randomUUID();

    const response = await ask(releaseHold, `/${HOLD}/release`, {
      operationId,
      holdId: randomUUID(),
      reason: "replaced",
    });

    await expect(response.json()).resolves.toEqual({ hold: shown });
    expect(calls).toEqual([
      {
        name: "release_import_legal_hold",
        args: {
          p_tenant_id: tenantId,
          p_operation_id: operationId,
          p_hold_id: HOLD,
          p_reason: "replaced",
        },
      },
    ]);
    await expect(sent()).resolves.toEqual([envelope(2)]);
  });

  it("lists the holds and sends nothing", async () => {
    answer = { outcome: "found", tenant_id: tenantId, holds: [row] };
    const response = await ask(listHolds);

    await expect(response.json()).resolves.toEqual({ holds: [shown] });
    await expect(sent()).resolves.toEqual([]);
  });

  it("names the member who placed and released a hold, and no person of Asym", async () => {
    const at = "2027-05-01T09:00:00+00:00";

    const released = (as: string, by: string | null) => ({
      ...row,
      placed_as: as,
      placed_by: by,
      released: {
        reason: "matter_ended",
        released_as: as,
        released_by: by,
        released_at: at,
      },
    });

    const shownReleased = (as: string, by: string | null) => ({
      ...shown,
      placedAs: as,
      placedBy: by,
      released: {
        reason: "matter_ended",
        releasedAs: as,
        releasedBy: by,
        releasedAt: at,
      },
    });

    answer = {
      outcome: "found",
      tenant_id: tenantId,
      holds: [released("member", userId), released("asym_legal", null)],
    };

    const response = await ask(listHolds);

    await expect(response.json()).resolves.toEqual({
      holds: [
        shownReleased("member", userId),
        shownReleased("asym_legal", null),
      ],
    });
  });

  it("sends no job when the database asked for none", async () => {
    answer = changed(null);
    await ask(placeHold, "", PLACING);

    await expect(sent()).resolves.toEqual([]);
  });

  it.each([
    ["review_date_passed", "review_date_passed"],
    ["import_not_found", "import_not_found"],
    ["import_deleted", "import_already_deleted"],
    ["hold_not_found", "hold_not_found"],
    ["placed_by_others", "hold_placed_by_others"],
    ["changed_elsewhere", "changed_elsewhere"],
  ])("answers %s with a code of its own", async (outcome, code) => {
    answer = { outcome };
    const response = await ask(placeHold, "", PLACING);

    await expect(refusedWith(response)).resolves.toMatchObject({ code });
    await expect(sent()).resolves.toEqual([]);
  });

  it("refuses an answer that names another ministry", async () => {
    answer = { ...changed(), tenant_id: randomUUID() };

    await expect(
      refusedWith(await ask(placeHold, "", PLACING)),
    ).resolves.toEqual({ status: 500, code: "unexpected_failure" });
    await expect(sent()).resolves.toEqual([]);
  });

  it("opens no record of a member for a person of Asym", async () => {
    phase12 = dataToolsModule({ ownerGroups: {}, now: new Date() });
    phase12.markAsym(PROFILE);
    phase12.grant(PROFILE, "asym_legal_hold", { tenantId });
    ports = { ...ports, access: phase12.ports };

    for (const response of [
      await ask(listHolds),
      await ask(placeHold, "", PLACING),
      await ask(releaseHold, `/${HOLD}/release`, {
        operationId: randomUUID(),
        reason: "replaced",
      }),
    ]) {
      await expect(refusedWith(response)).resolves.toMatchObject({
        code: "temporarily_unavailable",
      });
    }

    expect(calls).toEqual([]);
    await expect(sent()).resolves.toEqual([]);
  });

  it("asks the database nothing for a person without the right, a wrong address or a wrong request", async () => {
    await expect(
      refusedWith(
        await ask(releaseHold, "/not-an-id/release", {
          operationId: randomUUID(),
          reason: "replaced",
        }),
      ),
    ).resolves.toMatchObject({ code: "hold_not_found" });
    await expect(
      refusedWith(await ask(placeHold, "", { ...PLACING, note: "Reyes" })),
    ).resolves.toMatchObject({ code: "request_refused" });
    await expect(
      refusedWith(await ask(placeHold, "", [PLACING])),
    ).resolves.toMatchObject({ code: "request_refused" });

    ports = {
      ...ports,
      access: dataToolsModule({ ownerGroups: {}, now: new Date() }).ports,
    };
    await expect(refusedWith(await ask(listHolds))).resolves.toEqual({
      status: 403,
      code: "access_refused",
    });
    expect(calls).toEqual([]);
  });
});
