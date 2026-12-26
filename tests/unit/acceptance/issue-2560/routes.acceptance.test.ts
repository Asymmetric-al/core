import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import type { Json } from "@asym/database/types";

import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { POST as sendColumns } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { importAnswer } from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { recordedTelemetry, refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import { readImport as storedImport } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { columnsStage, LEAVE_OUT, named, OTHER_COLUMNS } from "./harness";

const PROFILE = "00000000-0000-4000-8000-000000000011";

const HEADINGS = ["Surname", "E-mail Address", "Blod type", "Shoe size"];
const CELLS = ["Reyes", "Okoro", "ana@example.org", "Sings"];

const refusedNames = refusalBody.extend({
  present: z.strictObject({
    columns: z.array(z.number()).optional(),
    fields: z.array(z.string()).optional(),
  }),
});

type Route = (request: NextRequest) => Promise<Response>;

const at = (path: string) =>
  `http://localhost/api/admin/data-tools/imports/${path}`;

describe("#2560 the routes", () => {
  let s: Stage;
  let hidden: boolean;
  let telemetry: ReturnType<typeof recordedTelemetry>;
  let imported: Awaited<ReturnType<typeof named>>;

  beforeEach(async () => {
    s = await columnsStage(
      memoryWorld(tenantId, PROFILE, { assignmentId, userId }),
    );
    hidden = false;
    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
    imported = await named(s);
    telemetry = recordedTelemetry();
  });

  const ask = async (route: Route, request: NextRequest) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => undefined,
        dispatch: s.planBox.dispatcher,
      },
      async () => await route(request),
    );

  const shown = async () => {
    const response = await ask(
      readImport,
      new NextRequest(at(imported.id), { headers: callerHeaders() }),
    );

    const text = await response.text();
    const { prepared, revision } = importAnswer.parse(JSON.parse(text));

    return { text, revision, columns: prepared?.mapping?.columns ?? [] };
  };

  const send = async (columns: readonly Json[]) =>
    await ask(
      sendColumns,
      new NextRequest(at(`${imported.id}/columns`), {
        method: "POST",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          operationId: randomUUID(),
          expectedRevision: imported.revision,
          columns,
        }),
      }),
    );

  it("give each column its label and its examples, and no number about the match", async () => {
    const { columns, text } = await shown();

    expect(
      columns.map(({ proposedAs, examples }) => [proposedAs, examples]),
    ).toEqual([
      ["same_name", ["Ana", "Ben", "Cy"]],
      ["suggested", ["Reyes", "Okoro", "Lindqvist"]],
      ["suggested", ["ana@example.org", "cy@example.org", "di@example.org"]],
      ["suggested", ["A", "O", "B"]],
      [undefined, ["38", "41", "44"]],
      [undefined, ["Sings"]],
      [undefined, []],
    ]);
    expect(text).not.toMatch(/score|confidence|similarity|percent/iu);
  });

  it("send no example, and no heading that isn't a field's own name, while values are hidden", async () => {
    hidden = true;
    const { columns, text } = await shown();

    expect(columns.map(({ header }) => header)).toEqual([
      "First name",
      "",
      "",
      "",
      "",
      "",
      "",
    ]);
    expect(columns.flatMap(({ examples }) => examples)).toEqual([]);

    for (const word of [...HEADINGS, ...CELLS]) {
      expect(text).not.toContain(word);
    }
  });

  it("name the columns by number and the fields by name in a refusal, never a heading", async () => {
    const response = await send(
      OTHER_COLUMNS.with(4, { column: 5, field: "email", chosen: true }),
    );

    const text = await response.text();

    expect(response.status).toBe(409);
    expect(refusedNames.parse(JSON.parse(text))).toMatchObject({
      code: "columns_not_confirmed",
      present: { columns: [3, 5], fields: ["Email"] },
    });

    for (const word of [...HEADINGS, ...CELLS]) {
      expect(text).not.toContain(word);
    }
  });

  it("keep headings and cells out of logs, traces and errors", async () => {
    await shown();
    await send(OTHER_COLUMNS.with(1, { column: 2, ...LEAVE_OUT }));
    await send(OTHER_COLUMNS);

    const emitted = JSON.stringify(telemetry.emitted);

    expect(telemetry.emitted.length).toBeGreaterThan(0);

    for (const word of [...HEADINGS, "Reyes", "ana@example.org", "Sings"]) {
      expect(emitted).not.toContain(word);
    }
  });

  it("refuse a person without the permission to prepare imports, and write nothing", async () => {
    const before = await storedImport(s, imported.id);
    s.take("imports.prepare");

    const response = await send(OTHER_COLUMNS);

    expect(response.status).toBe(403);
    await expect(storedImport(s, imported.id)).resolves.toEqual(before);
  });
});
