import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";

import {
  confirmedAnswer,
  editRefusalAnswer,
  refusalAnswer,
  fileStartAnswer,
  heldRowsAnswer,
  importAnswer,
  kindsAnswer,
  outcomesAnswer,
  problemsAnswer,
  savedAnswer,
  uploadAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import type { ChunkJob } from "../../../../packages/api/src/workflows/chunk-job";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import {
  GET as readColumnsStart,
  POST as startFile,
  PUT as nextPart,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import {
  PATCH as saveFileChoice,
  POST as sendHeaderRow,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/header-row/route";
import {
  PATCH as saveColumns,
  POST as sendColumns,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { POST as checkRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { GET as readProblems } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/problems/route";
import { POST as confirmImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/confirm/route";
import {
  GET as readHeldRows,
  POST as reviewHeldRow,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/held-rows/route";
import { GET as readOutcomes } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { POST as startImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import { GET as readKinds } from "../../../../apps/admin/app/api/admin/data-tools/import-kinds/route";
import { recordedTelemetry, refusalBody } from "../issue-2545/harness";
import { dataToolsModule } from "../issue-2548/data-tools-module";
import { answerRpc, REGISTRY } from "../issue-2552/harness";
import { drain } from "../issue-2547/harness";
import { PERSON } from "../issue-2560/harness";
import { knownPeople, NOW_VALUE, recordIdOf } from "../issue-2561/people";
import type { KindName } from "../issue-2561/people";
import { endReviewIn, finishedWithHeld } from "../issue-2579/expiry-scenarios";
import { giveLevel, leaveOutRow } from "../issue-2579/held-review";
import { FILE, MATCHES, stage, start, toReview, turnOn } from "./harness";
import type { Stage } from "./harness";
import { memoryWorld } from "./memory-world";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const FILE_NAME = "Familie Müller, Spring.csv";
const CHECKED_REVISION = 6;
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

const post = (path: string, body: unknown, method = "POST") =>
  new NextRequest(at(path), {
    method,
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const upload = (
  id: string,
  {
    revision = 1,
    name = FILE_NAME,
    size = Buffer.byteLength(FILE),
    operationId = randomUUID(),
  }: {
    revision?: number;
    name?: string;
    size?: number;
    operationId?: string;
  } = {},
) =>
  post(`imports/${id}/file`, {
    operationId,
    expectedRevision: revision,
    fileName: name,
    sizeBytes: size,
  });

const askNext = (id: string, uploadId: string) =>
  new NextRequest(at(`imports/${id}/file`), {
    method: "PUT",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify({ uploadId }),
  });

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

const heldRows = (id: string, query = "planRevision=1") =>
  get(`imports/${id}/held-rows?${query}`);

const review = (id: string, row: number, changes: JsonObject = {}) =>
  post(`imports/${id}/held-rows`, {
    operationId: randomUUID(),
    planRevision: 1,
    row,
    choice: "leave_out",
    ...changes,
  });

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

  const jobEnds = async <Reason extends string>(job: ChunkJob<Reason>) => {
    dispatch.mockImplementation(
      async (event) => await s.planBox.dispatcher(event),
    );
    await Promise.all(later.splice(0).map(async (task) => await task()));
    await drain(s.world.work, job, s.planBox);
    dispatch
      .mockReset()
      .mockResolvedValue({ dispatched: true, eventIds: [], error: null });
  };

  const view = async (id: string) =>
    await answered(readImport, get(`imports/${id}`), importAnswer);

  const preview = async (id: string) => {
    const { revision, prepared } = await view(id);

    if (!prepared?.file) {
      throw new Error("Missing file");
    }

    return get(
      `imports/${id}/file?fileId=${prepared.file.id}&expectedRevision=${revision}&separator=%2C`,
    );
  };

  const started = async () =>
    await answered(
      startImport,
      post("imports", { operationId: randomUUID(), kind: "people_import" }),
      savedAnswer,
    );

  const sent = async (id: string, content = FILE) => {
    const { uploadId } = await answered(
      startFile,
      upload(id, { size: Buffer.byteLength(content) }),
      uploadAnswer,
    );

    const { nextPart: place } = await answered(
      nextPart,
      askNext(id, uploadId),
      uploadAnswer,
    );

    await expect(
      s.put(place?.address ?? "", Buffer.from(content)),
    ).resolves.toBe(200);

    const finished = await answered(
      nextPart,
      askNext(id, uploadId),
      uploadAnswer,
    );

    await jobEnds(s.fileJob);

    return finished;
  };

  const mapped = async () => {
    const { importId: id } = await started();
    const file = await sent(id);

    const { revision } = await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, {
        ...edit(file.revision),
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
    await jobEnds(s.planJob);

    return id;
  };

  const confirmation = (id: string, operationId: string = randomUUID()) =>
    post(`imports/${id}/confirm`, {
      operationId,
      planRevision: 1,
      expectedRevision: CHECKED_REVISION,
    });

  it("applies a lost restriction to the preview, other separators and another header row", async () => {
    s.offer(PERSON);

    const { id } = await toReview(
      s,
      [
        "First name,Last name,Email,Preference",
        "Ana,Reyes,a@file,yes - legal",
        "Bea,Fern,b@file,no",
        "Cal,Reyes,c@file,yes",
      ].join("\n"),
      1,
      [...MATCHES.slice(0, 3), { column: 4, field: "no_mail", chosen: true }],
    );

    const first = async (separator: string) => {
      const request = await preview(id);

      request.nextUrl.searchParams.set("separator", separator);

      return await answered(readColumnsStart, request, fileStartAnswer);
    };

    expect(JSON.stringify(await first(","))).toContain("yes - legal");
    s.answers.mayEdit = (key) => key !== "no_mail";

    const current = await first(",");

    expect.soft(JSON.stringify(current)).not.toMatch(/Preference|yes - legal/u);
    expect
      .soft(current.rows[1])
      .toEqual({ row: 2, count: 4, cells: ["Ana", "Reyes", "a@file", ""] });
    expect
      .soft(JSON.stringify(await view(id)))
      .not.toMatch(/Preference|yes - legal/u);

    const alternate = await first(";");

    expect.soft(alternate.withheld).toBe(true);
    expect.soft(alternate.rows[1]).toEqual({ row: 2, count: 1, cells: null });
    hidden = true;
    expect
      .soft((await first(",")).rows[1])
      .toEqual({ row: 2, count: 4, cells: null });
    hidden = false;
    const before = await view(id);

    await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, {
        ...edit(before.revision),
        headerRow: 2,
        separator: ",",
      }),
      savedAnswer,
    );

    const changed = await view(id);

    expect
      .soft(changed.prepared?.mapping?.columns.map(({ header }) => header))
      .toEqual(["Ana", "Reyes", "a@file", "Column 4"]);
    expect.soft(JSON.stringify(changed)).not.toMatch(/Preference|yes - legal/u);
    expect
      .soft((await first(",")).rows[1])
      .toEqual({ row: 2, count: 4, cells: ["Ana", "Reyes", "a@file", ""] });
  });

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
      expect(answer.prepared?.file).toEqual({
        id: answer.prepared?.mapping?.fileId,
        name: null,
        advice: null,
        letters: null,
        otherSeparator: false,
        readAgain: false,
        readRevision: 1,
        separator: ",",
        sheet: null,
        sheets: [],
        state: "read",
        summary: {
          allRows: 5,
          columns: 4,
          formulas: null,
          rows: 3,
          sheet: "This type of file has one sheet.",
          text: "Unicode (UTF-8)",
        },
      });
      const anyText: unknown = expect.any(String);
      const anyNumber: unknown = expect.any(Number);

      expect(answer.prepared?.mapping).toMatchObject({
        fileId: anyText,
        version: anyNumber,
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
      answered(readColumnsStart, await preview(id), fileStartAnswer),
    ).resolves.toMatchObject({
      separator: ",",
      rows: [
        { row: 1, cells: ["Export of 1 May"], count: 1 },
        { row: 2, count: 4 },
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
    await jobEnds(s.planJob);

    await expect(view(id)).resolves.toMatchObject({
      status: { code: "ready_to_review", label: "Ready to review" },
      plan: { revision: 1, rows: 3, new: 3, needsFixing: 0 },
      confirm: "Add 3 people",
    });
    await expect(
      answered(readProblems, get(`imports/${id}/problems`), problemsAnswer),
    ).resolves.toEqual({ rows: [], nextAfterRow: null });

    await expect(
      answered(confirmImport, confirmation(id), confirmedAnswer),
    ).resolves.toMatchObject({ started: true });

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
      confirmedAnswer,
    );

    expect(dispatch).not.toHaveBeenCalled();
    await Promise.all(later.map(async (task) => await task()));
    expect(dispatch).toHaveBeenCalledOnce();

    const again = await answered(
      confirmImport,
      confirmation(id, operationId),
      confirmedAnswer,
    );

    expect(again).toEqual(first);
    await Promise.all(later.map(async (task) => await task()));
    const jobs = new Set(dispatch.mock.calls.map(([job]) => job.dedupeId));
    expect(jobs.size).toBe(1);
  });

  it("answers an unknown import, another ministry's and a broken address with the same 404", async () => {
    const foreign = await start({ ...s, caller: () => s.caller(s.world.B) });
    const before = await s.world.recorded();
    giveLevel(s);

    const routes = (id: string): [string, Route, NextRequest][] => [
      ["import", readImport, get(`imports/${id}`)],
      [
        "file",
        readColumnsStart,
        get(`imports/${id}/file?fileId=${randomUUID()}&expectedRevision=1`),
      ],
      ["upload", startFile, upload(id)],
      ["part", nextPart, askNext(id, randomUUID())],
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
      [
        "saved columns",
        saveColumns,
        post(
          `imports/${id}/columns`,
          { ...edit(1), columns: MATCHES },
          "PATCH",
        ),
      ],
      [
        "picked header row",
        saveFileChoice,
        post(`imports/${id}/header-row`, { ...edit(1), headerRow: 1 }, "PATCH"),
      ],
      ["plan", checkRows, post(`imports/${id}/plan`, edit(1))],
      ["problems", readProblems, get(`imports/${id}/problems`)],
      ["confirm", confirmImport, confirmation(id)],
      ["outcomes", readOutcomes, get(`imports/${id}/outcomes?outcome=added`)],
      ["held rows", readHeldRows, heldRows(id)],
      ["review", reviewHeldRow, review(id, 3)],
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

  it("doesn't name who started another import, or who lost the right, while values are hidden", async () => {
    const first = await checked();
    const second = await checked();

    for (const id of [first, second]) {
      await answered(confirmImport, confirmation(id), confirmedAnswer);
    }

    const noticeOf = async (id: string) => {
      hidden = false;
      const { notice: open } = await view(id);
      hidden = true;
      const answer = await view(id);
      expect(JSON.stringify(answer)).not.toContain("Grace Field");

      return { open, unnamed: answer.notice };
    };

    const waiting = await noticeOf(second);

    expect(waiting.open).toMatch(
      /^Waiting to start, after Grace Field's People import \(started /u,
    );
    expect(waiting.unnamed).toBe(
      waiting.open?.replace("Grace Field", "another person"),
    );

    s.take("imports.run");
    await jobEnds(
      createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: REGISTRY,
      }),
    );

    const stopped = await noticeOf(first);

    expect(stopped.open).toMatch(
      /^This import stopped because Grace Field no longer had permission/u,
    );
    expect(stopped.unnamed).toBe(
      stopped.open?.replace("Grace Field", "the person running it"),
    );
  });

  it("#2566 says in Confirm and in a new check that the reading was changed, and how to go on", async () => {
    const id = await checked();

    const picked = await answered(
      saveFileChoice,
      post(
        `imports/${id}/header-row`,
        { ...edit(CHECKED_REVISION), headerRow: 3 },
        "PATCH",
      ),
      savedAnswer,
    );

    await expect(view(id)).resolves.toMatchObject({
      confirm: null,
      readingChanged: true,
    });

    const requests: [Route, NextRequest][] = [
      [
        confirmImport,
        post(`imports/${id}/confirm`, {
          ...edit(picked.revision),
          planRevision: 1,
        }),
      ],
      [checkRows, post(`imports/${id}/plan`, edit(picked.revision))],
    ];

    const happened =
      "The row of names or the separator was changed after this check.";

    const nextStep = "Finish the File step, or go back to what was checked.";

    for (const [route, request] of requests) {
      const response = await ask(route, request);

      expect(response.status).toBe(409);
      expect(refusalAnswer.parse(await response.json())).toMatchObject({
        error: happened,
        code: "check_out_of_date",
        nextStep,
      });
    }
  });

  it("#2566 saves choices on their way, and tells a later one who was first, when and what to do", async () => {
    const { importId: id } = await started();
    const file = await sent(id);
    const header = { headerRow: 2, separator: "," };

    const picked = await answered(
      saveFileChoice,
      post(
        `imports/${id}/header-row`,
        { ...edit(file.revision), headerRow: 2 },
        "PATCH",
      ),
      savedAnswer,
    );

    await expect(view(id)).resolves.toMatchObject({
      revision: picked.revision,
      prepared: { picked: { headerRow: 2, separator: null }, mapping: null },
      rebuilt: null,
    });

    const { revision } = await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, { ...edit(picked.revision), ...header }),
      savedAnswer,
    );

    const tom = await s.seat("Tom Okoro");
    await s.seat("Maria Lopez");

    const first = await answered(
      saveColumns,
      post(
        `imports/${id}/columns`,
        { ...edit(revision), columns: MATCHES.slice(0, 1) },
        "PATCH",
      ),
      savedAnswer,
    );

    expect(first.revision).toBe(revision + 1);
    tom();

    const late = () =>
      [
        [
          saveColumns,
          post(
            `imports/${id}/columns`,
            { ...edit(revision), columns: MATCHES.slice(1, 2) },
            "PATCH",
          ),
        ],
        [
          sendColumns,
          post(`imports/${id}/columns`, {
            ...edit(revision),
            columns: MATCHES,
          }),
        ],
        [
          saveFileChoice,
          post(
            `imports/${id}/header-row`,
            { ...edit(revision), headerRow: 3 },
            "PATCH",
          ),
        ],
        [
          sendHeaderRow,
          post(`imports/${id}/header-row`, {
            ...edit(revision),
            ...header,
            headerRow: 3,
          }),
        ],
        [checkRows, post(`imports/${id}/plan`, edit(revision))],
        [startFile, upload(id, { revision })],
      ] as const;

    const written = recordedTelemetry();
    const before = await s.world.recorded();

    for (const [name, words] of [
      [
        "Maria Lopez",
        /^Maria Lopez changed this at \d{2}:\d{2}\. Reload to see their changes\.$/u,
      ],
      [
        undefined,
        /^A colleague changed this at \d{2}:\d{2}\. Name not available\. Reload to see their changes\.$/u,
      ],
    ] as const) {
      hidden = name === undefined;

      for (const [route, request] of late()) {
        const response = await ask(route, request);
        const body = editRefusalAnswer.parse(await response.json());
        expect(response.status).toBe(409);
        expect(body.code).toBe("changed_elsewhere");
        expect(`${body.error} ${body.nextStep}`).toMatch(words);
      }
    }

    await expect(s.world.recorded()).resolves.toEqual(before);
    expect(written.written()).not.toContain("Maria");
    hidden = false;

    await expect(view(id)).resolves.toMatchObject({
      revision: first.revision,
      history: [
        {
          who: "Maria Lopez",
          did: "Chose what the columns hold",
          revision: first.revision,
        },
        { did: "Confirmed the header row" },
        { did: "Picked how to read the file" },
        { did: "Chose a file" },
        { did: "Created this import" },
      ],
    });

    const second = await answered(
      saveColumns,
      post(
        `imports/${id}/columns`,
        { ...edit(first.revision), columns: MATCHES.slice(1, 2) },
        "PATCH",
      ),
      savedAnswer,
    );

    expect(second.revision).toBe(first.revision + 1);
  });

  it("gives no cell value and no name while values are hidden", async () => {
    const { id, revision } = await mapped();
    const { name } = await view(id);
    hidden = true;

    const shown = [
      await (await ask(readImport, get(`imports/${id}`))).text(),
      await (await ask(readColumnsStart, await preview(id))).text(),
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
      startedBy: "Name not available",
      prepared: { file: { name: null }, mapping: { headerRow: 2 } },
    });
    await expect(
      answered(readColumnsStart, await preview(id), fileStartAnswer),
    ).resolves.toMatchObject({
      rows: [{ row: 1, cells: null, count: 1 }, {}, {}, {}, {}],
    });
  });

  it("keeps the waiting notice but omits the starter's name while values are hidden", async () => {
    const first = await checked();
    const second = await checked();

    for (const id of [first, second]) {
      await answered(confirmImport, confirmation(id), confirmedAnswer);
    }

    const { notice } = await view(second);
    expect(notice).toMatch(
      /^Waiting to start, after Grace Field's People import \(started /u,
    );

    hidden = true;
    const response = await ask(readImport, get(`imports/${second}`));
    const body: unknown = await response.json();
    expect(JSON.stringify(body)).not.toContain("Grace Field");
    expect(importAnswer.parse(body)).toMatchObject({
      hidden: true,
      notice: notice?.replace("Grace Field", "another person"),
    });

    hidden = false;
    expect((await view(second)).notice).toBe(notice);
  });

  it("says that a permission ended but not whose while values are hidden", async () => {
    const id = await checked();
    await answered(confirmImport, confirmation(id), confirmedAnswer);
    s.take("imports.run");
    await jobEnds(
      createPeopleImportJob({
        owners: s.owners,
        access: s.ports.access,
        registry: s.ports.registry,
        telemetry: recordedTelemetry().ports,
      }),
    );

    const { notice } = await view(id);
    expect(notice).toMatch(
      /^This import stopped because Grace Field no longer had permission \(/u,
    );

    hidden = true;
    const response = await ask(readImport, get(`imports/${id}`));
    const body: unknown = await response.json();
    expect(JSON.stringify(body)).not.toContain("Grace Field");
    expect(importAnswer.parse(body)).toMatchObject({
      hidden: true,
      notice: notice?.replace("Grace Field", "the person running it"),
    });

    hidden = false;
    expect((await view(id)).notice).toBe(notice);
  });

  it("gives no cell of a data row that was taken as the header row while values are hidden", async () => {
    const { importId: id } = await started();
    const file = "Ana,Reyes,ana@example.org\nBo,Okoro,\n";

    const { revision } = await sent(id, file);

    await answered(
      sendHeaderRow,
      post(`imports/${id}/header-row`, {
        ...edit(revision),
        headerRow: 1,
        separator: ",",
      }),
      savedAnswer,
    );

    hidden = true;
    const shown = await (await ask(readImport, get(`imports/${id}`))).text();

    expect(shown).not.toMatch(/Ana|Reyes|@example|Okoro/);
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

  it.each([
    ["too large", { size: 3_000_000_000 }, 413, "file_too_large"],
    [
      "a workbook over its limit",
      { name: "people.xlsx", size: 50_000_001 },
      413,
      "excel_file_too_large",
    ],
    [
      "an older workbook",
      { name: "people.xls" },
      415,
      "excel_format_not_readable",
    ],
    ["another type", { name: "people.pdf" }, 415, "file_type_not_readable"],
    ["without its size", { size: Number.NaN }, 400, "request_refused"],
    ["changed meanwhile", { revision: 7 }, 409, "changed_elsewhere"],
  ])("refuses a file that is %s", async (_, changes, status, code) => {
    const { importId: id } = await started();

    await expect(
      refusedWith(startFile, upload(id, changes)),
    ).resolves.toMatchObject({ status, body: { code } });
    await expect(view(id)).resolves.toMatchObject({
      revision: 1,
      prepared: { file: null },
    });
  });

  it("takes the bytes of a file nowhere", async () => {
    const { importId: id } = await started();

    for (const [route, step, method] of [
      [startFile, "file", "POST"],
      [nextPart, "file", "PUT"],
      [sendHeaderRow, "header-row", "POST"],
    ] as const) {
      const response = await ask(
        route,
        new NextRequest(at(`imports/${id}/${step}`), {
          method,
          headers: {
            ...callerHeaders(),
            "content-type": "application/octet-stream",
          },
          body: FILE,
        }),
      );

      expect(response.status, step).toBe(415);
    }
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
          expectedRevision: 1,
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
    const firstRows = await preview(id);

    const broken = async () =>
      await Promise.reject(
        new Error(`${FILE_NAME}: ${VALUES.join(" ")} could not be read`),
      );

    held = {
      ...live(),
      owners: {
        ...s.owners,
        peopleFields: broken,
        custody: { ...s.owners.custody, place: broken, verdict: broken },
      },
    };

    const fresh = await started();

    const { uploadId } = await answered(
      startFile,
      upload(fresh.importId, { revision: fresh.revision }),
      uploadAnswer,
    );

    const answers = await Promise.all(
      [
        ask(nextPart, askNext(fresh.importId, uploadId)),
        ask(readColumnsStart, firstRows),
        ask(checkRows, post(`imports/${id}/plan`, edit(fresh.revision))),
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

  describe("#2579 held rows", () => {
    const withHeld = async (kinds?: readonly KindName[]) => {
      const finished = await finishedWithHeld(s.world, kinds);
      const people = knownPeople(finished);
      s = finished;
      held = live();

      return { id: finished.id, people, manage: giveLevel(s) };
    };

    it("are listed for a person who may review them, and left out one at a time", async () => {
      const { id } = await withHeld();
      const { revision } = await view(id);

      const listed = await answered(readHeldRows, heldRows(id), heldRowsAnswer);

      expect(listed).toMatchObject({
        rows: [
          {
            row: 3,
            cells: [
              { column: 1, label: "First name", value: "Held3x" },
              { column: 2, label: "Last name", value: "Reyes" },
              { column: 3, label: "Email" },
            ],
            person: { now: [{}, {}, { label: "Email", value: NOW_VALUE }] },
          },
          { row: 5 },
        ],
        nextAfterRow: null,
      });
      await expect(
        answered(
          readHeldRows,
          heldRows(id, "planRevision=1&afterRow=3"),
          heldRowsAnswer,
        ),
      ).resolves.toMatchObject({ rows: [{ row: 5 }] });

      await expect(
        answered(
          reviewHeldRow,
          review(id, 3, { tenantId: s.world.B, reviewedAt: "2020-01-01" }),
          savedAnswer.strict(),
        ),
      ).resolves.toEqual({ importId: id, revision });
      await expect(
        answered(readHeldRows, heldRows(id), heldRowsAnswer),
      ).resolves.toMatchObject({ rows: [{ row: 5 }] });
      await expect(view(id)).resolves.toMatchObject({
        reviewsHeld: true,
        leftOutInReview: 1,
      });
    });

    it("leave no trace in the answer to a person who sees none of the matches", async () => {
      const without = await withHeld(["Fresh", "Gone"]);

      const textOf = async (id: string) =>
        await (await ask(readHeldRows, heldRows(id))).text();

      const nothing = await textOf(without.id);
      expect(nothing).toBe('{"rows":[],"nextAfterRow":null}');

      const { id, people } = await withHeld();
      people.hide("Held3x");
      people.hide("Held5x", { sight: "alias", alias: "Protected 7" });

      for (const isHidden of [false, true]) {
        hidden = isHidden;
        await expect(textOf(id)).resolves.toBe(nothing);
      }

      hidden = false;
      const seen = await view(id);
      people.show("Held3x");
      people.show("Held5x");
      await expect(view(id)).resolves.toEqual(seen);
    });

    it("are refused with a safe code and the next step", async () => {
      const { id, people, manage } = await withHeld([
        "Fresh",
        "Held",
        "Held",
        "Held",
      ]);

      people.hide("Held4x");

      const refused = async (request: NextRequest) =>
        await refusedWith(reviewHeldRow, request);

      for (const row of [2, 4, 99]) {
        await expect(refused(review(id, row)), `row ${row}`).resolves.toEqual({
          status: 404,
          body: {
            error: "We couldn't find this row.",
            code: "held_row_not_found",
            nextStep: "Reload this page to see the rows you can review.",
          },
        });
      }

      const operationId = randomUUID();
      await answered(
        reviewHeldRow,
        review(id, 3, { operationId }),
        savedAnswer,
      );

      for (const [route, request] of [
        [readHeldRows, heldRows(id, "")],
        [reviewHeldRow, review(id, 5, { operationId })],
        [reviewHeldRow, review(id, 5, { operationId: "x" })],
        [reviewHeldRow, review(id, 5, { choice: "bring_in" })],
      ] as const) {
        await expect(refusedWith(route, request)).resolves.toMatchObject({
          status: 400,
          body: { code: "request_refused" },
        });
      }

      hidden = true;
      await expect(
        answered(readHeldRows, heldRows(id), heldRowsAnswer.strict()),
      ).resolves.toEqual({ rows: [], nextAfterRow: null, valuesHidden: true });
      await expect(refused(review(id, 5))).resolves.toEqual({
        status: 409,
        body: {
          error: "You can't review rows while values are hidden.",
          code: "review_hidden",
          nextStep: "Switch Hide values off to review these rows.",
        },
      });
      hidden = false;

      await s.seat("Ada Moss");
      giveLevel(s);
      await expect(leaveOutRow(s, id, 5)).resolves.toMatchObject({
        outcome: "recorded",
      });
      await expect(refused(review(id, 5))).resolves.toEqual({
        status: 409,
        body: {
          error: "Somebody has already reviewed this row.",
          code: "held_row_already_reviewed",
          nextStep: "This page now shows the rows you can still review.",
        },
      });

      people.show("Held4x");
      await endReviewIn(s.world, id, -1000);
      await expect(refused(review(id, 4))).resolves.toEqual({
        status: 409,
        body: {
          error: "The time to review this row is over.",
          code: "not_reviewed_in_time",
          nextStep: "Rows that are still held will be left out.",
        },
      });

      manage.revoke();

      for (const [route, request] of [
        [readHeldRows, heldRows(id)],
        [reviewHeldRow, review(id, 4)],
      ] as const) {
        await expect(refusedWith(route, request)).resolves.toMatchObject({
          status: 403,
          body: { code: "access_refused" },
        });
      }
    });

    it("put no record, name or value into a log when the people can't be read", async () => {
      const { id } = await withHeld();
      const written = recordedTelemetry();
      const record = recordIdOf("Held3x");

      held = {
        ...live(),
        owners: {
          ...s.owners,
          sightOf: async () =>
            await Promise.reject(new Error(`${record} Held3x ${NOW_VALUE}`)),
        },
      };

      const answers = [
        await refusedWith(readHeldRows, heldRows(id)),
        await refusedWith(reviewHeldRow, review(id, 3)),
      ];

      expect(answers).toMatchObject(
        answers.map(() => ({
          status: 503,
          body: { code: "temporarily_unavailable" },
        })),
      );
      expect(written.lines()).not.toEqual([]);

      const said = `${JSON.stringify(answers)}${written.written()}`;

      for (const value of [record, "Held3x", NOW_VALUE, "held3x@"]) {
        expect(said).not.toContain(value);
      }
    });
  });
});
