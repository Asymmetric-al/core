import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { GET } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { listAnswer } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { answerRpc } from "../issue-2552/harness";
import { stage } from "../issue-2557/harness";
import type { World } from "../issue-2557/harness";
import { listMemoryWorld } from "../issue-2562/list-world";

const NEIGHBOUR = "00000000-0000-4000-8000-000000000011";

const REVERSAL = {
  job: "older_import",
  in_front: "import_reversal",
  kind: null,
  started_at: "2026-12-03T22:00:00.000Z",
  started_by: "Dana Reyes",
};

const answerSchema = z.object({
  data: z.looseObject({ imports: z.array(z.record(z.string(), z.json())) }),
});

const waitingInList = async (waitsFor: JsonObject | null, hidden = false) => {
  const list = listMemoryWorld(tenantId, NEIGHBOUR, { assignmentId, userId });
  await list.seed({ name: "Ours", status: "waiting_to_start", rows: 2 });

  const backend: World["backend"] = async (caller, name, args) => {
    const answer = await list.world.backend(caller, name, args);

    if (name !== "read_data_imports") {
      return answer;
    }

    const { data } = answerSchema.parse(answer);

    return {
      data: {
        ...data,
        imports: data.imports.map((each) => ({ ...each, waits_for: waitsFor })),
      },
    };
  };

  offlineCaller(
    async (_url, request) =>
      await answerRpc(backend, { staffOf: tenantId }, request),
  );

  const response = await runWithImportPorts(
    {
      ...stage({ ...list.world, backend }).ports,
      hidesValues: async () => await Promise.resolve(hidden),
      later: () => {
        throw new Error("A read starts no job");
      },
    },
    async () =>
      await GET(
        new NextRequest("http://localhost/api/admin/data-tools/imports", {
          headers: callerHeaders(),
        }),
      ),
  );

  const body = await response.text();

  return {
    body,
    waiting: listAnswer.parse(JSON.parse(body)).imports[0]?.waiting,
  };
};

describe("#2598 what the list says about a waiting import", () => {
  it("names the job in front and its start in the time zone of the ministry", async () => {
    await expect(waitingInList(REVERSAL)).resolves.toMatchObject({
      waiting:
        "Waiting to start, after Dana Reyes's import reversal (started 4 December 2026, 5:00 AM Indochina Time).",
    });
  });

  it("names nobody while values are hidden", async () => {
    const reversal = await waitingInList(REVERSAL, true);

    const other = await waitingInList(
      { ...REVERSAL, in_front: "import", kind: "people_import" },
      true,
    );

    expect(reversal.waiting).toBe(
      "Waiting to start, after an import reversal.",
    );
    expect(other.waiting).toBe(
      "Waiting to start, after another person's People import (started 4 December 2026, 5:00 AM Indochina Time).",
    );
    expect(reversal.body + other.body).not.toContain("Dana");
  });

  it("says nothing when nothing is in front", async () => {
    await expect(waitingInList(null)).resolves.toMatchObject({ waiting: null });
  });
});
