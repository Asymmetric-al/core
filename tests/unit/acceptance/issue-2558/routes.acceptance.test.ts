import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import {
  importAnswer,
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
  PUT as nextPart,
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

const askNext = (id: string, body: unknown) =>
  new NextRequest(at(`imports/${id}/file`), {
    method: "PUT",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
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

  const stored = async (id: string, uploadId: string, content: Uint8Array) => {
    const sent = await answered(
      nextPart,
      askNext(id, { uploadId }),
      uploadAnswer,
    );

    await expect(s.put(sent.nextPart?.address ?? "", content)).resolves.toBe(
      200,
    );

    return sent;
  };

  const read = async (content = PLAIN) => {
    const { id, uploadId } = await begun(content.length);

    await stored(id, uploadId, content);
    await answered(nextPart, askNext(id, { uploadId }), uploadAnswer);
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

  it("gives the place of a part, counts it, and answers a repeated start alike", async () => {
    const id = await started();
    const operationId = randomUUID();
    const begin = upload(id, PLAIN.length, operationId);
    const first = await answered(startUpload, begin, uploadAnswer);

    expect(first).toMatchObject({
      revision: 1,
      receivedBytes: 0,
      finished: false,
    });

    const { nextPart: place, ...rest } = await stored(
      id,
      first.uploadId,
      PLAIN,
    );

    expect(first.nextPart).toBeNull();
    expect({ ...rest, nextPart: null }).toEqual(first);
    expect(place?.byteLength).toBe(PLAIN.length);
    expect(new URL(place?.address ?? "").pathname).toMatch(
      new RegExp(
        `^/storage/v1/object/upload/sign/staff-import-files/${tenantId}/${first.uploadId}/[^/]+$`,
      ),
    );

    await expect(
      answered(
        startUpload,
        upload(id, PLAIN.length, operationId),
        uploadAnswer,
      ),
    ).resolves.toEqual(first);
    await expect(fileOf(id)).resolves.toBeNull();

    await expect(
      answered(
        nextPart,
        askNext(id, { uploadId: first.uploadId }),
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
      [nextPart, askNext(id, { uploadId })],
      [cancelUpload, cancel(id, uploadId)],
      [
        readAgain,
        post(`imports/${id}/file/read`, {
          readRevision: 1,
          operationId: randomUUID(),
          expectedRevision: 1,
          uploadId,
        }),
      ],
      [confirmLetters, post(`imports/${id}/file/letters`, { uploadId })],
      [
        readStart,
        get(`imports/${id}/file?fileId=${uploadId}&expectedRevision=1`),
      ],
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
      refused(nextPart, askNext(id, { uploadId: otherUpload })),
    ).resolves.toEqual(NOT_FOUND);
    await expect(fileOf(other)).resolves.toBeNull();
    expect(s.calls).toEqual([]);
  });

  it("takes no byte of a file, and no word about where a part begins", async () => {
    const { id, uploadId } = await begun();

    for (const type of ["application/octet-stream", "text/csv"]) {
      const response = await ask(
        nextPart,
        new NextRequest(at(`imports/${id}/file?uploadId=${uploadId}&from=0`), {
          method: "PUT",
          headers: { ...callerHeaders(), "content-type": type },
          body: Uint8Array.from(PLAIN),
        }),
      );

      expect(response.status).toBe(415);
    }

    for (const body of [
      {},
      { uploadId: 7 },
      { uploadId, from: 0 },
      { uploadId, receivedBytes: PLAIN.length },
      [uploadId],
    ]) {
      await expect(refused(nextPart, askNext(id, body))).resolves.toMatchObject(
        {
          status: 400,
          body: { code: "request_refused" },
        },
      );
    }

    expect(s.calls).toEqual([]);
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
      refused(nextPart, askNext(id, { uploadId })),
    ).resolves.toMatchObject({
      status: 409,
      body: { code: "changed_elsewhere" },
    });
  });

  it("shows what the file holds, and hides its name and its cells while values are hidden", async () => {
    s.permissions.grantLevel(PROFILE, "manage", { tenantId });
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

  it("requires the file and revision shown before returning preview rows", async () => {
    const { id, uploadId } = await read(PLAIN);
    const path = `imports/${id}/file`;

    for (const query of ["", `?fileId=${uploadId}`, "?expectedRevision=2"]) {
      await expect(
        refused(readStart, get(path + query)),
      ).resolves.toMatchObject({
        status: 400,
        body: { code: "request_refused" },
      });
    }

    for (const query of [
      `fileId=${randomUUID()}&expectedRevision=2`,
      `fileId=${uploadId}&expectedRevision=1`,
    ]) {
      await expect(
        refused(readStart, get(`${path}?${query}`)),
      ).resolves.toMatchObject({
        status: 409,
        body: { code: "changed_elsewhere" },
      });
    }
  });

  it("stores the answer about the letters, and reads with another separator on request", async () => {
    const { id, uploadId } = await read(OLD_LETTERS);

    const { revision } = await answered(
      confirmLetters,
      post(`imports/${id}/file/letters`, { uploadId }),
      savedAnswer,
    );

    await expect(fileOf(id)).resolves.toMatchObject({ letters: null });

    await expect(
      refused(
        readAgain,
        post(`imports/${id}/file/read`, {
          operationId: randomUUID(),
          expectedRevision: revision,
          uploadId,
        }),
      ),
    ).resolves.toMatchObject({ body: { code: "request_refused" } });
    await answered(
      readAgain,
      post(`imports/${id}/file/read`, {
        readRevision: 1,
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
      [nextPart, askNext(id, { uploadId })],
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
