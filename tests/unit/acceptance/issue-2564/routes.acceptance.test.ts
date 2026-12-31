import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import {
  fileStartAnswer,
  importAnswer,
  savedAnswer,
  uploadAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import {
  GET as readStart,
  POST as startUpload,
  PUT as advanceUpload,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import { POST as confirmLetters } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/letters/route";
import { POST as readAgain } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/read/route";
import { POST as confirmHeader } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/header-row/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { POST as startImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { refusalBody } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { answerRpc } from "../issue-2552/harness";
import { workbook } from "../issue-2087/harness";
import { LEAVE_OUT, PERSON } from "../issue-2560/harness";
import {
  readImport as currentImport,
  saved,
  stage,
  target,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import {
  LISTED,
  NAMES,
  THREE_SHEETS,
  rowsOf,
  uploadWorkbook,
  readSheet,
  nameSheetRow,
  THREE_COLUMNS,
} from "./harness";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const BYTES = Uint8Array.from(workbook(THREE_SHEETS));

type Route = (request: NextRequest) => Promise<Response>;

const address = (path: string) =>
  `http://localhost/api/admin/data-tools/imports${path}`;

const get = (path: string) =>
  new NextRequest(address(path), { headers: callerHeaders() });

const post = (path: string, body: unknown) =>
  new NextRequest(address(path), {
    method: "POST",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("#2564 the routes of an Excel file", () => {
  let s: Stage;
  let hidden: boolean;
  let later: (() => Promise<boolean>)[];

  beforeEach(async () => {
    s = stage(memoryWorld(tenantId, PROFILE, { assignmentId, userId }));
    hidden = false;
    later = [];
    await turnOn(s.world);
    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
  });

  const ask = async (route: Route, request: NextRequest) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: (task) => {
          later.push(task);
        },
        dispatch: async (sent) => await s.planBox.dispatcher(sent),
      },
      async () => await route(request),
    );

  const bodyOf = async (route: Route, request: NextRequest) => {
    const response = await ask(route, request);
    const body: unknown = await response.json();
    expect(body).not.toHaveProperty("error");

    return body;
  };

  const worked = async () => {
    await Promise.all(later.splice(0).map(async (task) => await task()));
    await drain(s.world.work, s.fileJob, s.planBox);
  };

  const sent = async () => {
    const { importId } = savedAnswer.parse(
      await bodyOf(
        startImport,
        post("", { operationId: randomUUID(), kind: "people_import" }),
      ),
    );

    const { uploadId } = uploadAnswer.parse(
      await bodyOf(
        startUpload,
        post(`/${importId}/file`, {
          operationId: randomUUID(),
          expectedRevision: 1,
          fileName: "People.XLSX",
          sizeBytes: BYTES.length,
        }),
      ),
    );

    const requestPart = async () =>
      uploadAnswer.parse(
        await bodyOf(
          advanceUpload,
          new NextRequest(address(`/${importId}/file`), {
            method: "PUT",
            headers: { ...callerHeaders(), "content-type": "application/json" },
            body: JSON.stringify({ uploadId }),
          }),
        ),
      );

    const { nextPart } = await requestPart();
    expect(nextPart?.byteLength).toBe(BYTES.length);
    await expect(s.put(nextPart?.address ?? "", BYTES)).resolves.toBe(200);
    await expect(requestPart()).resolves.toMatchObject({
      finished: true,
      receivedBytes: BYTES.length,
    });
    await worked();

    return { importId, uploadId };
  };

  const view = async (importId: string) =>
    importAnswer.parse(await bodyOf(readImport, get(`/${importId}`)));

  it("hides a locked restriction on every sheet that names it, and leaves the other sheets open", async () => {
    s.offer(PERSON);

    const uploaded = await uploadWorkbook(s, {
      sheets: [
        {
          name: "May",
          rows: rowsOf([
            ["First name", "Last name", null, "Preference"],
            ["Ana", "Reyes", null, "yes - legal"],
          ]),
        },
        {
          name: "June",
          rows: rowsOf([
            ["Email", " preference", "First name"],
            ["ana@example.org", "yes - legal", "Ana"],
          ]),
        },
        {
          name: "July",
          rows: rowsOf([NAMES, ["Ben", "Okoro", "ben@example.org"]]),
        },
      ],
    });

    saved(await readSheet(s, uploaded, 1));

    const matched = saved(
      await nameSheetRow(s, await currentImport(s, uploaded.id), 1, 1),
    );

    const ready = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(matched),
        columns: [
          ...THREE_COLUMNS.slice(0, 2),
          { column: 4, field: "no_mail", chosen: true },
        ],
      }),
    );

    s.answers.mayEdit = (key) => key !== "no_mail";

    const previewSheet = async (sheet: number) => {
      const shown = await view(ready.id);

      return fileStartAnswer.parse(
        await bodyOf(
          readStart,
          get(
            `/${ready.id}/file?fileId=${ready.file?.id}&expectedRevision=${shown.revision}&sheet=${sheet}`,
          ),
        ),
      );
    };

    const headings = async () =>
      (await view(ready.id)).prepared?.mapping?.columns.map(
        ({ header }) => header,
      );

    expect
      .soft((await previewSheet(1)).rows[1])
      .toEqual({ row: 2, count: 3, cells: ["Ana", "Reyes", ""] });

    saved(await readSheet(s, ready, 2));
    expect.soft((await previewSheet(2)).rows).toEqual([
      { row: 1, count: 3, cells: ["Email", "", "First name"] },
      { row: 2, count: 3, cells: ["ana@example.org", "", "Ana"] },
    ]);

    saved(await nameSheetRow(s, await currentImport(s, ready.id), 2, 1));
    expect.soft(await headings()).toEqual(["Email", "Column 2", "First name"]);

    for (const command of ["confirmColumns", "saveColumns"] as const) {
      await expect
        .soft(
          s.commands[command](s.caller(), {
            ...target(await currentImport(s, ready.id)),
            columns: [
              { column: 1, field: "email", chosen: true },
              { column: 2, ...LEAVE_OUT },
              { column: 3, field: "first_name", chosen: true },
            ],
          }),
        )
        .resolves.toMatchObject({
          outcome: "refused",
          code: "restriction_required",
          present: { columns: [2] },
        });
    }

    saved(await readSheet(s, await currentImport(s, ready.id), 3));
    expect.soft((await previewSheet(3)).rows[1]).toEqual({
      row: 2,
      count: 3,
      cells: ["Ben", "Okoro", "ben@example.org"],
    });
    saved(await nameSheetRow(s, await currentImport(s, ready.id), 3, 1));
    expect.soft(await headings()).toEqual(NAMES);
    await expect
      .soft(
        s.commands.confirmColumns(s.caller(), {
          ...target(await currentImport(s, ready.id)),
          columns: THREE_COLUMNS,
        }),
      )
      .resolves.toMatchObject({ outcome: "recorded" });

    s.answers.mayEdit = () => true;
    saved(await readSheet(s, await currentImport(s, ready.id), 2));
    expect.soft(JSON.stringify(await previewSheet(2))).toContain("yes - legal");
  });

  it("asks for the sheet, reads it, and gives its first rows without opening the file", async () => {
    const { importId, uploadId } = await sent();
    const asks = await view(importId);

    expect(asks.prepared?.file).toMatchObject({
      state: "sheet_needed",
      sheets: LISTED,
      sheet: null,
      summary: null,
    });

    await bodyOf(
      readAgain,
      post(`/${importId}/file/read`, {
        operationId: randomUUID(),
        expectedRevision: asks.revision,
        readRevision: asks.prepared?.file?.readRevision,
        uploadId,
        sheet: 3,
      }),
    );
    await worked();

    const read = await view(importId);
    const calls = [...s.calls];

    const first = fileStartAnswer.parse(
      await bodyOf(
        readStart,
        get(
          `/${importId}/file?fileId=${uploadId}&expectedRevision=${(await view(importId)).revision}&sheet=3`,
        ),
      ),
    );

    expect(first.separator).toBeNull();
    expect(first.rows).toEqual(
      expect.arrayContaining([
        { row: 1, cells: ["Members of the mission"], count: 1 },
        { row: 3, cells: NAMES, count: 3 },
      ]),
    );
    expect(s.calls.slice(calls.length)).not.toContain("read");

    await bodyOf(
      confirmHeader,
      post(`/${importId}/header-row`, {
        operationId: randomUUID(),
        expectedRevision: read.revision,
        headerRow: 3,
        sheet: 3,
      }),
    );
    expect(s.calls.slice(calls.length)).not.toContain("read");
    await expect(view(importId)).resolves.toMatchObject({
      prepared: { mapping: { headerRow: 3, separator: null, sheet: 3 } },
    });
  });

  it("refuses a preview from the previous sheet or a replaced upload", async () => {
    const { importId, uploadId } = await sent();

    for (const sheet of [2, 3]) {
      const { revision, prepared } = await view(importId);

      await bodyOf(
        readAgain,
        post(`/${importId}/file/read`, {
          operationId: randomUUID(),
          expectedRevision: revision,
          readRevision: prepared?.file?.readRevision,
          uploadId,
          sheet,
        }),
      );
      await worked();
    }

    const missing = await ask(readStart, get(`/${importId}/file`));
    expect(missing.status).toBe(400);

    for (const query of [
      `?fileId=${uploadId}&expectedRevision=${(await view(importId)).revision}&sheet=2`,
      `?fileId=${randomUUID()}&expectedRevision=${(await view(importId)).revision}&sheet=3`,
      `?fileId=${uploadId}&expectedRevision=${(await view(importId)).revision}`,
    ]) {
      const response = await ask(readStart, get(`/${importId}/file${query}`));

      expect(response.status).toBe(409);
      expect(refusalBody.parse(await response.json())).toMatchObject({
        code: "changed_elsewhere",
      });
    }
  });

  it("hides the names of the sheets and the cells while values are hidden", async () => {
    const { importId, uploadId } = await sent();
    const { revision, prepared } = await view(importId);
    hidden = true;

    await expect(view(importId)).resolves.toMatchObject({
      prepared: {
        file: { sheets: LISTED.map((sheet) => ({ ...sheet, name: null })) },
      },
    });

    await bodyOf(
      readAgain,
      post(`/${importId}/file/read`, {
        operationId: randomUUID(),
        expectedRevision: revision,
        readRevision: prepared?.file?.readRevision,
        uploadId,
        sheet: 3,
      }),
    );
    await worked();

    const shown = JSON.stringify([
      await view(importId),
      await bodyOf(
        readStart,
        get(
          `/${importId}/file?fileId=${uploadId}&expectedRevision=${(await view(importId)).revision}&sheet=3`,
        ),
      ),
    ]);

    expect(shown).not.toContain("Members");
    expect(shown).not.toContain("Read me");
    expect(shown).not.toContain("First name");
  });

  it.each([
    ["an old Excel file", "People.xls", 415, "excel_format_not_readable"],
    ["a file with macros", "people.xlsm", 415, "excel_format_not_readable"],
    ["another type", "people.pdf", 415, "file_type_not_readable"],
  ])("refuses %s by its name", async (_, fileName, status, code) => {
    const { importId } = savedAnswer.parse(
      await bodyOf(
        startImport,
        post("", { operationId: randomUUID(), kind: "people_import" }),
      ),
    );

    const response = await ask(
      startUpload,
      post(`/${importId}/file`, {
        operationId: randomUUID(),
        expectedRevision: 1,
        fileName,
        sizeBytes: 10,
      }),
    );

    expect(response.status).toBe(status);
    expect(refusalBody.parse(await response.json())).toMatchObject({ code });
  });

  it("refuses letters and separators on an Excel file both before and after a sheet is chosen", async () => {
    const { importId, uploadId } = await sent();
    const before = await view(importId);

    for (const [route, request] of [
      [confirmLetters, post(`/${importId}/file/letters`, { uploadId })],
      [
        readStart,
        get(
          `/${importId}/file?fileId=${uploadId}&expectedRevision=${before.revision}&separator=,`,
        ),
      ],
      [
        readAgain,
        post(`/${importId}/file/read`, {
          operationId: randomUUID(),
          expectedRevision: before.revision,
          readRevision: before.prepared?.file?.readRevision,
          uploadId,
          separator: ",",
        }),
      ],
    ] as const) {
      const response = await ask(route, request);

      expect(response.status).toBe(409);
      expect(refusalBody.parse(await response.json())).toMatchObject({
        code: "changed_elsewhere",
      });
    }

    await bodyOf(
      readAgain,
      post(`/${importId}/file/read`, {
        operationId: randomUUID(),
        expectedRevision: before.revision,
        readRevision: before.prepared?.file?.readRevision,
        uploadId,
        sheet: 3,
      }),
    );
    await worked();

    const after = await view(importId);

    for (const [route, request] of [
      [confirmLetters, post(`/${importId}/file/letters`, { uploadId })],
      [
        readStart,
        get(
          `/${importId}/file?fileId=${uploadId}&expectedRevision=${after.revision}&sheet=3&separator=,`,
        ),
      ],
      [
        readStart,
        get(
          `/${importId}/file?fileId=${uploadId}&expectedRevision=${after.revision}&separator=,`,
        ),
      ],
      [
        readAgain,
        post(`/${importId}/file/read`, {
          operationId: randomUUID(),
          expectedRevision: after.revision,
          readRevision: after.prepared?.file?.readRevision,
          uploadId,
          separator: ",",
        }),
      ],
    ] as const) {
      const response = await ask(route, request);

      expect(response.status).toBe(409);
      expect(refusalBody.parse(await response.json())).toMatchObject({
        code: "changed_elsewhere",
      });
    }
  });
});
