import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import {
  FILE_HEADERS,
  fileStartAnswer,
  importAnswer,
  kindsAnswer,
  outcomesAnswer,
  problemsAnswer,
  REQUEST_FILE_BYTES,
  savedAnswer,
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
  GET as readColumnsStart,
  POST as sendFile,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import { POST as sendHeaderRow } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/header-row/route";
import { POST as sendColumns } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { POST as checkRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { GET as readProblems } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/problems/route";
import { POST as confirmImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/confirm/route";
import { GET as readOutcomes } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { POST as startImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { GET as readKinds } from "../../../../apps/admin/app/api/admin/data-tools/import-kinds/route";
import { recordedTelemetry, refusalBody } from "../issue-2545/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { answerRpc } from "../issue-2552/harness";
import { drain } from "../issue-2547/harness";
import { bodyOf, FILE, MATCHES, stage, start, turnOn } from "./harness";
import type { Stage } from "./harness";
import { memoryWorld } from "./memory-world";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const FILE_NAME = "Familie Müller, Spring.csv";
const VALUES = ["Reyes", "ana@example.org", "Okoro", "Lindqvist"];

let held: ImportHandlerPorts | undefined;

type Route = (request: NextRequest) => Promise<Response>;

async function ask(route: Route, request: NextRequest): Promise<Response> {
  const ports = held;

  if (ports === undefined) {
    throw new Error("No ports");
  }

  return await runWithImportPorts(ports, async () => await route(request));
}

const at = (path: string) => `http://localhost/api/admin/data-tools/${path}`;

const get = (path: string) =>
  new NextRequest(at(path), { headers: callerHeaders() });

const post = (path: string, body: unknown) =>
  new NextRequest(at(path), {
    method: "POST",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const streamOf = (parts: AsyncIterable<Uint8Array>) => {
  const source = parts[Symbol.asyncIterator]();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await source.next();

      if (next.done === true) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
  });
};

const upload = (
  id: string,
  {
    revision = 1,
    name = FILE_NAME,
    size = Buffer.byteLength(FILE),
    type = "application/octet-stream",
    body = bodyOf(FILE),
    operationId = randomUUID(),
  }: {
    revision?: number;
    name?: string;
    size?: number;
    type?: string;
    body?: AsyncIterable<Uint8Array>;
    operationId?: string;
  } = {},
) =>
  new NextRequest(
    at(
      `imports/${id}/file?operationId=${operationId}&expectedRevision=${revision}`,
    ),
    {
      method: "POST",
      headers: {
        ...callerHeaders(),
        "content-type": type,
        [FILE_HEADERS.name]: encodeURIComponent(name),
        [FILE_HEADERS.size]: `${size}`,
      },
      body: streamOf(body),
      duplex: "half",
    },
  );

async function answered<Schema extends z.ZodType>(
  route: Route,
  request: NextRequest,
  schema: Schema,
): Promise<z.output<Schema>> {
  const response = await ask(route, request);
  const body: unknown = await response.json();
  expect(body).not.toHaveProperty("error");
  expect(response.headers.get("cache-control")).toBe("no-store");

  return schema.parse(body);
}

async function refusedWith(route: Route, request: NextRequest) {
  const response = await ask(route, request);
  const { requestId: _, ...body } = refusalBody.parse(await response.json());

  return { status: response.status, body };
}

const edit = (revision: number) => ({
  operationId: randomUUID(),
  expectedRevision: revision,
});

describe("#2557 import routes", () => {
  const world = () => memoryWorld(tenantId, PROFILE, { assignmentId, userId });
  let s: Stage;
  let later: (() => Promise<boolean>)[];
  let hidden: boolean;
  const dispatch = vi.fn<NonNullable<ImportHandlerPorts["dispatch"]>>();

  const live = (): ImportHandlerPorts => ({
    ...s.ports,
    hidesValues: async () => await Promise.resolve(hidden),
    later: (task) => {
      later.push(task);
    },
    dispatch,
  });

  beforeEach(async () => {
    s = stage(world());
    later = [];
    hidden = false;
    dispatch
      .mockReset()
      .mockResolvedValue({ dispatched: true, eventIds: [], error: null });
    await turnOn(s.world);
    await turnOn(s.world, s.world.B);

    held = live();

    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
  });

  const checkEnds = async () => {
    dispatch.mockImplementation(async (job) => await s.planBox.dispatcher(job));
    await Promise.all(later.splice(0).map(async (task) => await task()));
    await drain(s.world.work, s.planJob, s.planBox);
    dispatch
      .mockReset()
      .mockResolvedValue({ dispatched: true, eventIds: [], error: null });
  };

  const view = async (id: string) =>
    await answered(readImport, get(`imports/${id}`), importAnswer);

  const started = async () =>
    await answered(
      startImport,
      post("imports", { operationId: randomUUID(), kind: "people_import" }),
      savedAnswer,
    );

  const mapped = async () => {
    const { importId: id } = await started();
    const sent = await answered(sendFile, upload(id), savedAnswer);

    const { revision } = await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, {
        ...edit(sent.revision),
        headerRow: 2,
        separator: ",",
      }),
      savedAnswer,
    );

    return { id, revision };
  };

  const checked = async () => {
    const { id, revision } = await mapped();

    const columns = await answered(
      sendColumns,
      post(`imports/${id}/columns`, { ...edit(revision), columns: MATCHES }),
      savedAnswer,
    );

    await answered(
      checkRows,
      post(`imports/${id}/plan`, edit(columns.revision)),
      savedAnswer,
    );
    await checkEnds();

    return id;
  };

  const confirmation = (id: string, operationId: string = randomUUID()) =>
    post(`imports/${id}/confirm`, { operationId, planRevision: 1 });

  it("#2567 keeps file presence for Prepare but shows the stored name only with a current Manage or Admin level", async () => {
    const { id } = await mapped();
    const now = new Date();
    const access = dataToolsModule({ ownerGroups: {}, now });
    held = { ...live(), access: access.ports };
    access.grant(PROFILE, "imports.prepare", { tenantId });
    access.grantLevel(PROFILE, "admin", { tenantId: s.world.B });
    access.grantLevel(PROFILE, "manage", { tenantId, endsAt: now });

    const withoutName = async () => {
      const answer = await view(id);
      expect(answer.prepared?.file).toEqual({ name: null });
      expect(answer.prepared?.mapping).toMatchObject({
        fileId: expect.any(String),
        version: expect.any(Number),
      });
      expect(JSON.stringify(answer)).not.toContain(FILE_NAME);
    };

    await withoutName();
    access.grant(PROFILE, "imports.view", { tenantId });
    await withoutName();
    access.grant(PROFILE, "imports.run", { tenantId });
    await withoutName();

    for (const level of ["manage", "admin"] as const) {
      const grant = access.grantLevel(PROFILE, level, { tenantId });
      await expect(view(id)).resolves.toMatchObject({
        prepared: { file: { name: FILE_NAME } },
      });
      hidden = true;
      await withoutName();
      hidden = false;
      grant.revoke();
      await withoutName();
    }
  });

  it("walks from the chosen kind to the outcome of each row", async () => {
    await expect(
      answered(readKinds, get("import-kinds"), kindsAnswer),
    ).resolves.toEqual({
      kinds: [{ kind: "people_import", label: "People import" }],
    });

    const { id, revision } = await mapped();

    await expect(
      answered(
        readColumnsStart,
        get(`imports/${id}/file?separator=%2C`),
        fileStartAnswer,
      ),
    ).resolves.toMatchObject({
      separator: ",",
      rows: [
        { row: 1, cells: ["Export of 1 May"], count: 1 },
        { row: 2, count: 5 },
        { row: 3 },
        { row: 4 },
        { row: 6 },
      ],
    });

    await expect(view(id)).resolves.toMatchObject({
      hidden: false,
      status: { code: "checking_file" },
      confirmed: false,
      plan: null,
      confirm: null,
      prepared: {
        file: { name: null },
        mapping: { headerRow: 2, confirmed: false },
        fields: [
          { key: "first_name", label: "First name", required: true },
          { key: "last_name", label: "Last name", required: true },
          { key: "email", label: "Email", required: false },
        ],
      },
    });

    const columns = await answered(
      sendColumns,
      post(`imports/${id}/columns`, { ...edit(revision), columns: MATCHES }),
      savedAnswer,
    );

    await answered(
      checkRows,
      post(`imports/${id}/plan`, edit(columns.revision)),
      savedAnswer,
    );
    await expect(view(id)).resolves.toMatchObject({
      status: { code: "checking_file", label: "Checking file" },
      check: { state: "running" },
      plan: null,
    });
    await checkEnds();

    await expect(view(id)).resolves.toMatchObject({
      status: { code: "ready_to_review", label: "Ready to review" },
      plan: { revision: 1, rows: 3, new: 3, needsFixing: 0 },
      confirm: "Add 3 people",
    });
    await expect(
      answered(readProblems, get(`imports/${id}/problems`), problemsAnswer),
    ).resolves.toEqual({ rows: [], nextAfterRow: null });

    await answered(confirmImport, confirmation(id), savedAnswer);

    await expect(view(id)).resolves.toMatchObject({
      status: { code: "importing" },
      confirmed: true,
      confirm: null,
      notice: "You can leave this page.",
      prepared: { fields: [] },
    });
    await expect(
      answered(
        readOutcomes,
        get(`imports/${id}/outcomes?outcome=added`),
        outcomesAnswer,
      ),
    ).resolves.toEqual({ rows: [], nextAfterRow: null, notOpen: null });
  });

  it("starts the job after the answer, once, and answers a repeated Confirm alike", async () => {
    const id = await checked();
    const operationId = randomUUID();

    const first = await answered(
      confirmImport,
      confirmation(id, operationId),
      savedAnswer,
    );

    expect(dispatch).not.toHaveBeenCalled();
    await Promise.all(later.map(async (task) => await task()));
    expect(dispatch).toHaveBeenCalledOnce();

    const again = await answered(
      confirmImport,
      confirmation(id, operationId),
      savedAnswer,
    );

    expect(again).toEqual(first);
    await Promise.all(later.map(async (task) => await task()));
    const sent = new Set(dispatch.mock.calls.map(([job]) => job.dedupeId));
    expect(sent.size).toBe(1);
  });

  it("answers an unknown import, another ministry's and a broken address with the same 404", async () => {
    const foreign = await start({ ...s, caller: () => s.caller(s.world.B) });
    const before = await s.world.recorded();

    const routes = (id: string): [string, Route, NextRequest][] => [
      ["import", readImport, get(`imports/${id}`)],
      ["file", readColumnsStart, get(`imports/${id}/file`)],
      ["upload", sendFile, upload(id)],
      [
        "header row",
        sendHeaderRow,
        post(`imports/${id}/header-row`, {
          ...edit(1),
          headerRow: 1,
          separator: ",",
        }),
      ],
      [
        "columns",
        sendColumns,
        post(`imports/${id}/columns`, { ...edit(1), columns: [] }),
      ],
      ["plan", checkRows, post(`imports/${id}/plan`, edit(1))],
      ["problems", readProblems, get(`imports/${id}/problems`)],
      ["confirm", confirmImport, confirmation(id)],
      ["outcomes", readOutcomes, get(`imports/${id}/outcomes?outcome=added`)],
    ];

    for (const id of [randomUUID(), foreign.id, "not-an-import"]) {
      for (const [name, route, request] of routes(id)) {
        await expect(refusedWith(route, request), name).resolves.toEqual({
          status: 404,
          body: {
            error: "We couldn't find this import.",
            code: "import_not_found",
            nextStep: "Go back to the Imports list.",
          },
        });
      }
    }

    expect(s.calls).toEqual([]);
    await expect(s.world.recorded()).resolves.toEqual(before);
  });

  it("gives no cell value and no name while values are hidden", async () => {
    const { id, revision } = await mapped();
    const { name } = await view(id);
    hidden = true;

    const shown = [
      await (await ask(readImport, get(`imports/${id}`))).text(),
      await (await ask(readColumnsStart, get(`imports/${id}/file`))).text(),
      await (
        await ask(
          sendColumns,
          post(`imports/${id}/columns`, {
            ...edit(revision),
            columns: MATCHES,
          }),
        )
      ).text(),
    ].join("\n");

    for (const value of [...VALUES, FILE_NAME, name ?? "", "Export of 1 May"]) {
      expect(shown).not.toContain(value);
    }

    expect(shown).not.toContain("Shoe size");
    expect(shown).toContain("First name");
    await expect(view(id)).resolves.toMatchObject({
      hidden: true,
      name: null,
      prepared: { file: { name: null }, mapping: { headerRow: 2 } },
    });
    await expect(
      answered(readColumnsStart, get(`imports/${id}/file`), fileStartAnswer),
    ).resolves.toMatchObject({
      rows: [{ row: 1, cells: null, count: 1 }, {}, {}, {}, {}],
    });
  });

  it("gives no cell of a data row that was taken as the header row while values are hidden", async () => {
    const { importId: id } = await started();
    const file = "Ana,Reyes,ana@example.org\nBo,Okoro,\n";

    const sent = await answered(
      sendFile,
      upload(id, { body: bodyOf(file), size: file.length }),
      savedAnswer,
    );

    await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, {
        ...edit(sent.revision),
        headerRow: 1,
        separator: ",",
      }),
      savedAnswer,
    );

    hidden = true;
    const shown = await (await ask(readImport, get(`imports/${id}`))).text();

    expect(shown).not.toMatch(/Ana|Reyes|example|Okoro/);
    await expect(view(id)).resolves.toMatchObject({
      prepared: {
        mapping: {
          columns: [
            { column: 1, header: "" },
            { column: 2, header: "" },
            { column: 3, header: "" },
          ],
        },
      },
    });
  });

  it("hands each part of a file on before the next one has arrived", async () => {
    const { importId: id } = await started();
    const seen: string[] = [];
    const { custody } = s.owners;

    held = {
      ...live(),
      owners: {
        ...s.owners,
        custody: {
          ...custody,
          store: async (file) => {
            const body = async function* body() {
              for await (const part of file.body) {
                seen.push("stored");
                yield part;
              }
            };

            return await custody.store({ ...file, body: body() });
          },
        },
      },
    };

    const parts = async function* parts() {
      for (const part of [FILE.slice(0, 50), FILE.slice(50)]) {
        await new Promise((resolve) => {
          setTimeout(resolve, 5);
        });
        seen.push("sent");
        yield new TextEncoder().encode(part);
      }
    };

    await answered(sendFile, upload(id, { body: parts() }), savedAnswer);
    expect(seen).toEqual(["sent", "stored", "sent", "stored"]);
  });

  it.each([
    ["too large", { size: REQUEST_FILE_BYTES + 1 }, 413, "file_too_large"],
    ["a workbook", { name: "people.xlsx" }, 415, "file_type_not_readable"],
    ["another type", { name: "people.pdf" }, 415, "file_type_not_readable"],
    ["without its size", { size: Number.NaN }, 400, "request_refused"],
    ["cut short", { size: 5000 }, 422, "file_incomplete"],
    ["changed meanwhile", { revision: 7 }, 409, "changed_elsewhere"],
  ])("refuses a file that is %s", async (_, changes, status, code) => {
    const { importId: id } = await started();

    await expect(
      refusedWith(sendFile, upload(id, changes)),
    ).resolves.toMatchObject({ status, body: { code } });
    await expect(view(id)).resolves.toMatchObject({
      revision: 1,
      prepared: { file: null },
    });
  });

  it("takes the bytes of a file at the upload only", async () => {
    const { importId: id } = await started();
    const bytes = upload(id);

    const response = await ask(
      sendHeaderRow,
      new NextRequest(at(`imports/${id}/header-row`), {
        method: "POST",
        headers: bytes.headers,
        body: "{}",
      }),
    );

    expect(response.status).toBe(415);
  });

  it("answers what a person may not do with a safe code, and says nothing else", async () => {
    const id = await checked();
    s.take("imports.run");
    await expect(refusedWith(confirmImport, confirmation(id))).resolves.toEqual(
      {
        status: 403,
        body: {
          error: "You don't have permission to do this.",
          code: "access_refused",
          nextStep: "Ask the person who manages access for your ministry.",
        },
      },
    );
    s.take("imports.prepare");
    await expect(view(id)).resolves.toMatchObject({ prepared: null });
    await expect(
      answered(readKinds, get("import-kinds"), kindsAnswer),
    ).resolves.toEqual({ kinds: [] });
    await expect(
      refusedWith(readProblems, get(`imports/${id}/problems`)),
    ).resolves.toMatchObject({ status: 403 });
  });

  it("refuses details it does not know", async () => {
    const id = await checked();

    for (const [route, request] of [
      [startImport, post("imports", { kind: "people_import" })],
      [startImport, post("imports", ["people_import"])],
      [
        confirmImport,
        post(`imports/${id}/confirm`, {
          operationId: randomUUID(),
          planRevision: 1,
          tenantId,
        }),
      ],
      [readOutcomes, get(`imports/${id}/outcomes?outcome=other`)],
      [readOutcomes, get(`imports/${id}/outcomes?outcome=added&afterRow=x`)],
      [readColumnsStart, get(`imports/${id}/file?separator=%7C`)],
    ] as const) {
      await expect(refusedWith(route, request)).resolves.toMatchObject({
        status: 400,
        body: { code: "request_refused" },
      });
    }
  });

  it("writes no word of a file to an answer, a log, a trace or an error report", async () => {
    const written = recordedTelemetry();
    const id = await checked();

    const broken = async () =>
      await Promise.reject(
        new Error(`${FILE_NAME}: ${VALUES.join(" ")} could not be read`),
      );

    held = {
      ...live(),
      owners: {
        ...s.owners,
        peopleFields: broken,
        custody: { ...s.owners.custody, store: broken, verdict: broken },
      },
    };

    const { revision } = await started();

    const answers = await Promise.all(
      [
        ask(sendFile, upload(id, { revision: 5 })),
        ask(readColumnsStart, get(`imports/${id}/file`)),
        ask(checkRows, post(`imports/${id}/plan`, edit(revision))),
        ask(confirmImport, confirmation(id)),
      ].map(async (response) => {
        const { status } = await response;

        return { status, text: await (await response).text() };
      }),
    );

    expect(answers.map(({ status }) => status)).toEqual([500, 500, 500, 500]);
    const said = `${JSON.stringify(answers)}${written.written()}`;

    for (const value of [...VALUES, FILE_NAME, "Müller"]) {
      expect(said).not.toContain(value);
    }

    expect(written.lines()).not.toEqual([]);
  });
});
