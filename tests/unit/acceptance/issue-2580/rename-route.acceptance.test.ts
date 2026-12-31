import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as discardImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/discard/route";
import { POST as checkRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { POST as renameImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/name/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { GET as readList } from "../../../../apps/admin/app/api/admin/data-tools/imports/route";
import {
  importAnswer,
  savedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import type { ImportHandlerPorts } from "../../../../packages/api/src/admin/imports-migration/import-handlers";
import { listAnswer } from "../../../../packages/api/src/admin/imports-migration/import-list-answer";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import {
  IMPORT_NAME,
  recordedTelemetry,
  refusalBody,
} from "../issue-2545/harness";
import { confinementProblems } from "../issue-2545/source-rules";
import { answerRpc } from "../issue-2552/harness";
import {
  MATCHES,
  saved,
  stage,
  start,
  target,
  toColumns,
  turnOn,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { memoryWorld } from "../issue-2557/memory-world";
import { DOMAIN, repositorySources } from "../shared/phase-30-sources";
import { asked } from "./rename-scenarios";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const LATER_NAME = "Familie Müller autumn letter";

const NAME_ROUTE =
  "apps/admin/app/api/admin/data-tools/imports/[importId]/name/route.ts";

const at = (path: string) => `http://localhost/api/admin/data-tools/${path}`;

const get = (path: string) =>
  new NextRequest(at(path), { headers: callerHeaders() });

const post = (path: string, body: unknown) =>
  new NextRequest(at(path), {
    method: "POST",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const naming = (id: string, name: string, version = 0) => {
  const { importId: _, ...body } = asked(id, name, version);

  return post(`imports/${id}/name`, body);
};

describe("#2580 the route that renames an import", () => {
  let s: Stage;
  let hidden: boolean;
  let later: (() => Promise<boolean>)[];
  let held: ImportHandlerPorts;

  let give: (
    level: "manage" | "view",
    tenant?: string,
  ) => { revoke: () => void };

  const dispatch = vi.fn<NonNullable<ImportHandlerPorts["dispatch"]>>();

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    request: NextRequest,
  ) => await runWithImportPorts(held, async () => await route(request));

  const refusedWith = async (request: NextRequest) => {
    const response = await ask(renameImport, request);
    const { requestId: _, ...body } = refusalBody.parse(await response.json());

    return { status: response.status, body };
  };

  const view = async (id: string) => {
    const response = await ask(readImport, get(`imports/${id}`));

    return importAnswer.parse(await response.json());
  };

  const listed = async () => {
    const response = await ask(readList, get("imports"));

    return listAnswer.parse(await response.json());
  };

  beforeEach(async () => {
    s = stage(memoryWorld(tenantId, PROFILE, { assignmentId, userId }), []);
    hidden = false;
    later = [];
    dispatch
      .mockReset()
      .mockResolvedValue({ dispatched: true, eventIds: [], error: null });
    await turnOn(s.world);
    await turnOn(s.world, s.world.B);
    give = (level, tenant = tenantId) =>
      s.permissions.grantLevel(s.world.personOf(tenant), level, {
        tenantId: tenant,
      });
    held = {
      ...s.ports,
      hidesValues: async () => await Promise.resolve(hidden),
      later: (task) => {
        later.push(task);
      },
      dispatch,
    };
    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
  });

  it("uses one warning on the draft and list and never starts a job on discard", async () => {
    give("manage");
    const clock = held.access;

    if (!clock) {
      throw new Error("The route needs the test clock");
    }

    const created = new Date("2027-04-24T09:00:00Z");
    vi.useFakeTimers({ toFake: ["Date"], now: created });

    try {
      const { id, revision } = await start(s);

      const setClock = (now: string) => {
        held = { ...held, access: { ...clock, now: () => new Date(now) } };
      };

      setClock("2027-05-01T08:59:59.999Z");
      expect((await view(id)).discard).toBeNull();
      expect((await listed()).imports[0]?.discard).toBeNull();
      setClock("2027-05-01T09:00:00Z");

      const warning = {
        state: "due",
        relative: "in 7 days",
        when: "8 May 2027, 16:00 Indochina Time",
        rows: null,
      };

      await expect(view(id)).resolves.toMatchObject({
        discard: warning,
        mayDiscard: true,
      });
      await expect(listed()).resolves.toMatchObject({
        imports: [{ id, discard: warning }],
      });

      const operationId = randomUUID();

      const discard = async () =>
        await ask(
          discardImport,
          post(`imports/${id}/discard`, {
            operationId,
            expectedRevision: revision,
          }),
        );

      hidden = true;
      expect((await view(id)).mayDiscard).toBe(false);
      expect((await discard()).status).toBe(403);
      hidden = false;
      expect((await discard()).status).toBe(200);
      expect((await discard()).status).toBe(200);
      const closed = await view(id);

      expect(closed).toMatchObject({
        mayDiscard: false,
        discard: { state: "manual" },
        rename: null,
      });
      await expect(listed()).resolves.toMatchObject({
        imports: [{ id, discard: closed.discard }],
      });
      expect(later).toEqual([]);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a discard after the person loses Prepare", async () => {
    const grant = give("manage");
    const { id, revision } = await start(s);
    grant.revoke();
    give("view");
    await expect(view(id)).resolves.toMatchObject({ mayDiscard: false });

    const response = await ask(
      discardImport,
      post(`imports/${id}/discard`, {
        operationId: randomUUID(),
        expectedRevision: revision,
      }),
    );

    expect(response.status).toBe(403);
    await expect(view(id)).resolves.toMatchObject({
      status: { code: "draft" },
    });
  });

  it("saves the name, and shows who gave it on the import and in the list", async () => {
    give("manage");
    const { id } = await start(s);
    const response = await ask(renameImport, naming(id, `  ${IMPORT_NAME} `));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(savedAnswer.parse(await response.json())).toMatchObject({
      importId: id,
    });

    const answer = await view(id);
    expect(answer).toMatchObject({
      name: IMPORT_NAME,
      startedBy: "Grace Field",
      renamed: { by: "Grace Field" },
      rename: { version: 1 },
    });
    await expect(listed()).resolves.toMatchObject({
      imports: [{ id, name: IMPORT_NAME, renamed: answer.renamed }],
    });
  });

  it("says that a name is needed and keeps the one it had", async () => {
    give("manage");
    const { id, name } = await start(s);

    await expect(refusedWith(naming(id, " \u200B "))).resolves.toEqual({
      status: 400,
      body: {
        error: "A name is needed.",
        code: "name_needed",
        nextStep: "Write a name for this import.",
      },
    });
    await expect(view(id)).resolves.toMatchObject({ name, renamed: null });
  });

  it("answers another ministry's import, an unknown one and a broken address alike", async () => {
    give("manage");
    give("manage", s.world.B);
    const foreign = await start({ ...s, caller: () => s.caller(s.world.B) });
    const before = await s.world.recorded();

    for (const id of [randomUUID(), foreign.id, "not-an-import"]) {
      await expect(refusedWith(naming(id, IMPORT_NAME))).resolves.toEqual({
        status: 404,
        body: {
          error: "We couldn't find this import.",
          code: "import_not_found",
          nextStep: "Go back to the Imports list.",
        },
      });
    }

    await expect(s.world.recorded()).resolves.toEqual(before);
  });

  it("offers View no new name, and refuses one that is sent", async () => {
    const grant = give("manage");
    const { id, name } = await start(s);
    grant.revoke();
    give("view");

    await expect(view(id)).resolves.toMatchObject({ name, rename: null });
    await expect(refusedWith(naming(id, IMPORT_NAME))).resolves.toMatchObject({
      status: 403,
      body: { code: "access_refused" },
    });
    await expect(view(id)).resolves.toMatchObject({ name });
  });

  it("shows no name and nobody, and changes nothing, while values are hidden", async () => {
    give("manage");
    const { id } = await start(s);
    await ask(renameImport, naming(id, IMPORT_NAME));
    const before = await s.world.recorded();
    hidden = true;

    const answer = await view(id);
    const list = await listed();
    expect(answer).toMatchObject({ hidden: true, rename: null });

    for (const said of [JSON.stringify(answer), JSON.stringify(list)]) {
      expect(said).not.toContain(IMPORT_NAME);
      expect(said).not.toContain("Grace Field");
    }

    await expect(refusedWith(naming(id, LATER_NAME, 1))).resolves.toMatchObject(
      { status: 403 },
    );
    await expect(s.world.recorded()).resolves.toEqual(before);
  });

  it("puts neither name in a refusal, a log, a trace, an error report or a job", async () => {
    const written = recordedTelemetry();
    const grant = give("manage");

    const { id, revision } = saved(
      await s.commands.confirmColumns(s.caller(), {
        ...target(await toColumns(s)),
        columns: MATCHES,
      }),
    );

    const said: string[] = [];

    const send = async (request: NextRequest) => {
      const response = await ask(renameImport, request);
      said.push(await response.text());

      return response.status;
    };

    const tooLong = `${LATER_NAME} `.repeat(20);

    await expect(send(naming(id, IMPORT_NAME))).resolves.toBe(200);
    await expect(send(naming(id, LATER_NAME))).resolves.toBe(409);
    await expect(send(naming(id, tooLong, 1))).resolves.toBe(400);
    await expect(send(naming(randomUUID(), LATER_NAME))).resolves.toBe(404);
    grant.revoke();
    await expect(send(naming(id, LATER_NAME, 1))).resolves.toBe(403);
    give("manage");

    const checking = await ask(
      checkRows,
      post(`imports/${id}/plan`, {
        operationId: randomUUID(),
        expectedRevision: revision,
      }),
    );

    expect(checking.status).toBe(200);
    await Promise.all(later.splice(0).map(async (task) => await task()));
    expect(dispatch).toHaveBeenCalledOnce();

    offlineCaller(async (_url, request) =>
      request.url.endsWith("/rename_data_import")
        ? Response.json(
            {
              code: "XX000",
              message: `${IMPORT_NAME} became ${LATER_NAME}`,
              details: null,
              hint: null,
            },
            { status: 500 },
          )
        : await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
    await expect(send(naming(id, LATER_NAME, 1))).resolves.toBe(503);

    expect(written.lines()).not.toEqual([]);

    const everything = [
      ...said,
      written.written(),
      JSON.stringify(dispatch.mock.calls),
      JSON.stringify(await s.world.activity(id)),
    ].join("\n");

    for (const part of [IMPORT_NAME, LATER_NAME, "Smith", "Müller"]) {
      expect(everything).not.toContain(part);
    }
  });

  it("is under the static check that keeps names away from every log and job", () => {
    const sources = repositorySources();
    const wordsOfName = `${DOMAIN}import-name.ts`;

    expect([...sources.keys()]).toEqual(
      expect.arrayContaining([NAME_ROUTE, wordsOfName]),
    );
    expect(confinementProblems(sources)).toEqual([]);

    for (const line of [
      "console.info(name);",
      "client.send({ name });",
      "throw new Error(name);",
    ]) {
      expect(
        confinementProblems(
          new Map([
            ...sources,
            [wordsOfName, `${sources.get(wordsOfName)}\n${line}`],
          ]),
        ),
      ).not.toEqual([]);
    }
  });
});
