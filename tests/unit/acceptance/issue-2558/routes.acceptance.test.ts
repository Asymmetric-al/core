import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import {
  importAnswer,
  PART_BYTES,
  savedAnswer,
  uploadAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import {
  DELETE as cancelUpload,
  GET as readStart,
  POST as startUpload,
  PUT as sendPart,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import { POST as confirmLetters } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/letters/route";
import { POST as readAgain } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/read/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { POST as startImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { refusalBody } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { answerRpc } from "../issue-2552/harness";
import { stage, start, turnOn } from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const NAME = "Familie Müller, Spring.csv";
const PLAIN = Buffer.from("First name,Last name\nAna,Reyes\n");

const OLD_LETTERS = Buffer.from(
  "First name,Last name\nJos\u00E9,M\u00FCller\n",
  "latin1",
);

const NOT_FOUND = {
  status: 404,
  body: {
    error: "We couldn't find this import.",
    code: "import_not_found",
    nextStep: "Go back to the Imports list.",
  },
};

type Route = (request: NextRequest) => Promise<Response>;

const at = (path: string) => `http://localhost/api/admin/data-tools/${path}`;

const get = (path: string) =>
  new NextRequest(at(path), { headers: callerHeaders() });

const post = (path: string, body: unknown) =>
  new NextRequest(at(path), {
    method: "POST",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const upload = (id: string, sizeBytes: number, operationId = randomUUID()) =>
  post(`imports/${id}/file`, {
    operationId,
    expectedRevision: 1,
    fileName: NAME,
    sizeBytes,
  });

const part = (
  id: string,
  uploadId: string,
  body: Uint8Array<ArrayBuffer>,
  from: number | string = 0,
  type = "application/octet-stream",
) =>
  new NextRequest(at(`imports/${id}/file?uploadId=${uploadId}&from=${from}`), {
    method: "PUT",
    headers: { ...callerHeaders(), "content-type": type },
    body,
  });

const cancel = (id: string, uploadId: string) =>
  new NextRequest(at(`imports/${id}/file?uploadId=${uploadId}`), {
    method: "DELETE",
    headers: callerHeaders(),
  });

describe("#2558 the routes of a file", () => {
  let s: Stage;
  let hidden: boolean;
  let later: (() => Promise<boolean>)[];
  const dispatch = vi.fn<NonNullable<ImportHandlerPorts["dispatch"]>>();

  beforeEach(async () => {
    s = stage(memoryWorld(tenantId, PROFILE, { assignmentId, userId }));
    hidden = false;
    later = [];
    dispatch
      .mockReset()
      .mockImplementation(async (sent) => await s.planBox.dispatcher(sent));
    await turnOn(s.world);
    await turnOn(s.world, s.world.B);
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
        dispatch,
      },
      async () => await route(request),
    );

  const answered = async <Schema extends z.ZodType>(
    route: Route,
    request: NextRequest,
    schema: Schema,
  ): Promise<z.output<Schema>> => {
    const response = await ask(route, request);
    const body: unknown = await response.json();
    expect(body).not.toHaveProperty("error");
    expect(response.headers.get("cache-control")).toBe("no-store");

    return schema.parse(body);
  };

  const refused = async (route: Route, request: NextRequest) => {
    const response = await ask(route, request);
    const { requestId: _, ...body } = refusalBody.parse(await response.json());

    return { status: response.status, body };
  };

  const started = async () => {
    const { importId } = await answered(
      startImport,
      post("imports", { operationId: randomUUID(), kind: "people_import" }),
      savedAnswer,
    );

    return importId;
  };

  const begun = async (sizeBytes = PLAIN.length) => {
    const id = await started();

    const { uploadId } = await answered(
      startUpload,
      upload(id, sizeBytes),
      uploadAnswer,
    );

    return { id, uploadId };
  };

  const read = async (content = PLAIN) => {
    const { id, uploadId } = await begun(content.length);

    await answered(
      sendPart,
      part(id, uploadId, Uint8Array.from(content)),
      uploadAnswer,
    );
    await Promise.all(later.splice(0).map(async (task) => await task()));
    await drain(s.world.work, s.fileJob, s.planBox);

    return { id, uploadId };
  };

  const fileOf = async (id: string) => {
    const { prepared } = await answered(
      readImport,
      get(`imports/${id}`),
      importAnswer,
    );

    return prepared?.file;
  };

  it("takes a file part by part, and goes on where a repeated start says", async () => {
    const id = await started();
    const operationId = randomUUID();
    const begin = upload(id, PLAIN.length, operationId);
    const first = await answered(startUpload, begin, uploadAnswer);

    expect(first).toMatchObject({
      revision: 1,
      receivedBytes: 0,
      finished: false,
    });
    await answered(
      sendPart,
      part(id, first.uploadId, Uint8Array.from(PLAIN.subarray(0, 10))),
      uploadAnswer,
    );

    const again = await answered(
      startUpload,
      upload(id, PLAIN.length, operationId),
      uploadAnswer,
    );

    expect(again).toEqual({ ...first, receivedBytes: 10 });
    await expect(fileOf(id)).resolves.toBeNull();

    await expect(
      answered(
        sendPart,
        part(id, first.uploadId, Uint8Array.from(PLAIN.subarray(10)), 10),
        uploadAnswer,
      ),
    ).resolves.toEqual({
      ...first,
      revision: 2,
      receivedBytes: PLAIN.length,
      finished: true,
    });
    expect(dispatch).not.toHaveBeenCalled();
    expect(later).toHaveLength(1);
    await expect(fileOf(id)).resolves.toMatchObject({
      id: first.uploadId,
      state: "waiting",
      summary: null,
    });
  });

  it("answers every address of an import that isn't the ministry's with the same 404", async () => {
    const foreign = await start({ ...s, caller: () => s.caller(s.world.B) });
    const uploadId = randomUUID();

    const routes = (id: string): [Route, NextRequest][] => [
      [startUpload, upload(id, 10)],
      [sendPart, part(id, uploadId, Uint8Array.from(PLAIN))],
      [cancelUpload, cancel(id, uploadId)],
      [
        readAgain,
        post(`imports/${id}/file/read`, {
          operationId: randomUUID(),
          expectedRevision: 1,
          uploadId,
        }),
      ],
      [confirmLetters, post(`imports/${id}/file/letters`, { uploadId })],
      [readStart, get(`imports/${id}/file`)],
    ];

    for (const id of [randomUUID(), foreign.id, "not-an-import"]) {
      for (const [route, request] of routes(id)) {
        await expect(refused(route, request)).resolves.toEqual(NOT_FOUND);
      }
    }

    const { id: other, uploadId: otherUpload } = await begun();
    const id = await started();

    for (const [route, request] of routes(id).slice(1, 5)) {
      await expect(refused(route, request)).resolves.toEqual(NOT_FOUND);
    }

    await expect(
      refused(sendPart, part(id, otherUpload, Uint8Array.from(PLAIN))),
    ).resolves.toEqual(NOT_FOUND);
    await expect(fileOf(other)).resolves.toBeNull();
    expect(s.calls).toEqual([]);
  });

  it("takes parts of a file as bytes only, and from a place it can read", async () => {
    const { id, uploadId } = await begun();
    const bytes = Uint8Array.from(PLAIN);

    const type = await ask(sendPart, part(id, uploadId, bytes, 0, "text/csv"));

    expect(type.status).toBe(415);

    for (const from of ["-1", "1.5", "first"]) {
      await expect(
        refused(sendPart, part(id, uploadId, bytes, from)),
      ).resolves.toMatchObject({
        status: 400,
        body: { code: "request_refused" },
      });
    }

    expect(s.calls).toEqual([]);
  });

  it("stores no part that is larger than a part may be", async () => {
    const size = PART_BYTES * 2;
    const { id, uploadId } = await begun(size);

    await expect(
      refused(sendPart, part(id, uploadId, new Uint8Array(PART_BYTES + 1))),
    ).resolves.toMatchObject({ body: { code: "file_incomplete" } });
    await expect(fileOf(id)).resolves.toBeNull();
  });

  it("gives up an upload, and answers a repeated Cancel alike", async () => {
    const { id, uploadId } = await begun();

    const first = await answered(
      cancelUpload,
      cancel(id, uploadId),
      savedAnswer,
    );

    await expect(
      answered(cancelUpload, cancel(id, uploadId), savedAnswer),
    ).resolves.toEqual(first);
    await expect(
      refused(sendPart, part(id, uploadId, Uint8Array.from(PLAIN))),
    ).resolves.toMatchObject({
      status: 409,
      body: { code: "changed_elsewhere" },
    });
  });

  it("shows what the file holds, and hides its name and its cells while values are hidden", async () => {
    const { id, uploadId } = await read(OLD_LETTERS);
    const shown = await fileOf(id);

    expect(shown).toMatchObject({
      id: uploadId,
      name: NAME,
      state: "read",
      summary: { rows: 2, columns: 2, text: "Western European (Windows-1252)" },
      letters: { samples: ["Jos\u00E9", "M\u00FCller"] },
    });

    hidden = true;
    const body = await (await ask(readImport, get(`imports/${id}`))).text();

    expect(body).not.toMatch(/José|Müller|Ana|Reyes/);
    await expect(fileOf(id)).resolves.toMatchObject({
      name: null,
      summary: { rows: 2, columns: 2 },
      letters: { samples: null },
    });
  });

  it("stores the answer about the letters, and reads with another separator on request", async () => {
    const { id, uploadId } = await read(OLD_LETTERS);

    const { revision } = await answered(
      confirmLetters,
      post(`imports/${id}/file/letters`, { uploadId }),
      savedAnswer,
    );

    await expect(fileOf(id)).resolves.toMatchObject({ letters: null });

    await answered(
      readAgain,
      post(`imports/${id}/file/read`, {
        operationId: randomUUID(),
        expectedRevision: revision,
        uploadId,
        separator: ";",
      }),
      savedAnswer,
    );
    expect(later).toHaveLength(1);
    await expect(fileOf(id)).resolves.toMatchObject({ separator: ";" });
  });

  it("answers what a person may not do with a safe code", async () => {
    const { id, uploadId } = await begun();
    s.take("imports.prepare");

    const requests: [Route, NextRequest][] = [
      [startUpload, upload(id, 10)],
      [sendPart, part(id, uploadId, Uint8Array.from(PLAIN))],
      [cancelUpload, cancel(id, uploadId)],
      [confirmLetters, post(`imports/${id}/file/letters`, { uploadId })],
    ];

    for (const [route, request] of requests) {
      await expect(refused(route, request)).resolves.toMatchObject({
        status: 403,
        body: { code: "access_refused" },
      });
    }

    expect(s.calls).toEqual([]);
  });
});
