import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { expect, test } from "vitest";
import { z } from "zod";

import { POST as download } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/download/route";
import { POST as edit } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/edits/route";
import { GET as read } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { answerRpc } from "../issue-2552/harness";
import { stage, toReview, turnOn } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { HEADER } from "../issue-2561/people";

test("#2567 the route counts before replacing, conceals values, returns a colleague's time and supports deliberate exclusions", async () => {
  const world = memoryWorld(tenantId, "00000000-0000-4000-8000-000000000011", {
    assignmentId,
    userId,
  });

  const s = stage(world);

  await turnOn(world);

  const { id, revision } = await toReview(
    s,
    [HEADER, "Ana,Reyes,a@b@org,", "Ben,Reyes,c@b@org,"].join("\n"),
    1,
  );

  const base = `http://localhost/api/admin/data-tools/imports/${id}`;
  let hidden = false;

  offlineCaller(
    async (_url, request) =>
      await answerRpc(world.backend, { staffOf: tenantId }, request),
  );

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    request: NextRequest,
  ) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {},
      },
      async () => await route(request),
    );

  const json = z.record(z.string(), z.unknown());

  const rows = async (group: string) =>
    json.parse(
      await (
        await ask(
          read,
          new NextRequest(`${base}/rows?group=${group}&planRevision=1`, {
            headers: callerHeaders(),
          }),
        )
      ).json(),
    );

  const send = async (body: JsonObject, expectedRevision = revision) =>
    json.parse(
      await (
        await ask(
          edit,
          new NextRequest(`${base}/edits`, {
            method: "POST",
            headers: { ...callerHeaders(), "content-type": "application/json" },
            body: JSON.stringify({
              operationId: randomUUID(),
              planRevision: 1,
              expectedRevision,
              ...body,
            }),
          }),
        )
      ).json(),
    );

  const operationId = randomUUID();
  const anyText: unknown = expect.any(String);

  const replace = {
    operationId,
    action: "replace",
    column: 3,
    find: "@b@",
    replacement: "@",
    whole: false,
    matchCase: true,
    preview: true,
  };

  await expect(rows("needs_fixing")).resolves.toMatchObject({
    rows: [
      { repairs: [{ value: "a@b@org" }] },
      { repairs: [{ value: "c@b@org" }] },
    ],
  });

  hidden = true;

  const hiddenDownload = await ask(
    download,
    new NextRequest(`${base}/download`, {
      method: "POST",
      headers: { ...callerHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ planRevision: 1 }),
    }),
  );

  await expect(hiddenDownload.json()).resolves.toMatchObject({
    code: "access_refused",
  });
  expect(JSON.stringify(await rows("needs_fixing"))).not.toContain("a@b@org");
  await expect(send(replace)).resolves.toMatchObject({
    code: "access_refused",
  });
  hidden = false;

  await expect(send(replace)).resolves.toMatchObject({ revision, changed: 2 });
  await expect(send({ ...replace, preview: false })).resolves.toMatchObject({
    revision: revision + 1,
    changed: 2,
  });
  await expect(send({ ...replace, preview: false })).resolves.toMatchObject({
    operationRevision: revision + 1,
    changed: 2,
  });
  await expect(
    send({ ...replace, preview: false, whole: true }),
  ).resolves.toMatchObject({ code: "changed_elsewhere" });
  await expect(send({ action: "exclude", row: 2 })).resolves.toMatchObject({
    code: "changed_elsewhere",
    present: { changedAt: anyText },
  });
  await expect(
    send({ action: "undo", undoOperationId: operationId }, revision + 1),
  ).resolves.toMatchObject({
    revision: revision + 2,
    changed: 2,
  });
  await expect(
    send(
      { action: "excludeGroup", column: 3, problem: "merged_cell" },
      revision + 2,
    ),
  ).resolves.toMatchObject({ revision: revision + 3, changed: 2 });
  await expect(rows("left_out")).resolves.toMatchObject({
    rows: [
      { row: 2, excluded: true },
      { row: 3, excluded: true },
    ],
  });
  await expect(
    send({ action: "restore", row: 2 }, revision + 3),
  ).resolves.toMatchObject({ changed: 1 });
  await expect(rows("needs_fixing")).resolves.toMatchObject({
    rows: [{ row: 2, repairs: [{ value: "a@b@org" }] }],
  });

  s.take("imports.prepare");
  await expect(rows("new")).resolves.toMatchObject({
    cellsWithheld: true,
    rows: [],
  });
  await expect(rows("needs_fixing")).resolves.toMatchObject({
    cellsWithheld: true,
    rows: [{ row: 2, cells: null }],
  });
});
