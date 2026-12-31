import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";

import {
  importAnswer,
  outcomesAnswer,
  rowsAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { createPeopleImportJob } from "../../../../packages/api/src/admin/imports-migration/people-import-job";
import {
  assignmentId,
  callerHeaders,
  offlineCaller,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { GET as readRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { POST as decide } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/decisions/route";
import { POST as sendColumns } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { GET as readOutcomes } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/outcomes/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import { refusalBody } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { answerRpc, REGISTRY } from "../issue-2552/harness";
import {
  stage,
  toColumns,
  toReview,
  turnOn,
  pressConfirm,
} from "../issue-2557/harness";
import type { Stage } from "../issue-2557/harness";
import { scan } from "../issue-2557/job-scenarios";
import { memoryWorld } from "../issue-2557/memory-world";
import {
  boundSources,
  COLUMNS,
  directory,
  FIELDS,
  fileOf,
  SOURCE_FIELD,
} from "./people";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const base = "http://localhost/api/admin/data-tools/imports";
const SECRET = "D-4711-private";

const FILE = fileOf(
  `Ana,Reyes,ana@example.org,${SECRET}`,
  "Ben,Okoro,ben@example.org,",
);

describe("#2569 the routes of matching", () => {
  let s: Stage;

  const bindings = boundSources();

  beforeEach(async () => {
    const world = memoryWorld(tenantId, PROFILE, { assignmentId, userId });
    s = stage(world, undefined, bindings);
    s.offer(FIELDS);
    await turnOn(world);

    offlineCaller(
      async (_url, request) =>
        await answerRpc(world.backend, { staffOf: tenantId }, request),
    );
  });

  const ask = async (
    route: (request: NextRequest) => Promise<Response>,
    path: string,
    body?: unknown,
    hidden = false,
  ) =>
    await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: () => {},
      },
      async () =>
        await route(
          new NextRequest(`${base}/${path}`, {
            ...(body !== undefined && {
              method: "POST",
              body: JSON.stringify(body),
            }),
            headers: {
              ...callerHeaders(),
              "content-type": "application/json",
            },
          }),
        ),
    );

  const shown = async (id: string) => {
    const response = await ask(readImport, id);

    return importAnswer.parse(await response.json());
  };

  it("asks which system the IDs come from, and refuses the columns until it is named", async () => {
    const record = await toColumns(s, FILE, 1);

    const send = async (source?: unknown) =>
      await ask(sendColumns, `${record.id}/columns`, {
        operationId: randomUUID(),
        expectedRevision: record.revision,
        columns: COLUMNS,
        ...(source !== undefined && { source }),
      });

    const before = await shown(record.id);
    expect(before.prepared?.sources).toEqual({
      fields: [SOURCE_FIELD],
      known: [],
      chosen: null,
    });

    const refused = await send();
    expect(refused.status).toBe(409);
    expect(refusalBody.parse(await refused.json()).code).toBe(
      "source_not_named",
    );

    for (const broken of ["SiteStacker", { name: 1 }, { id: "x" }]) {
      const response = await send(broken);
      expect(response.status, JSON.stringify(broken)).toBe(400);
    }

    const accepted = await send({ name: "SiteStacker" });
    expect(accepted.status).toBe(200);

    const after = await shown(record.id);
    expect(after.prepared?.sources?.known).toEqual([
      { id: after.prepared?.sources?.chosen, label: "Sitestacker" },
    ]);
  });

  it("hides both candidates and sends only the chosen person back with the decision", async () => {
    const known = directory(s);
    const first = known.add("Benedict", "ben@example.org");
    const second = known.add("Bennet", "ben@example.org");

    const { id } = await toReview(s, FILE, 1, COLUMNS, {
      name: "SiteStacker",
    });

    const path = `${id}/rows?planRevision=1&group=needs_decision`;
    const hidden = await ask(readRows, path, undefined, true);
    const text = await hidden.text();
    expect(text).not.toContain(first);
    expect(text).not.toContain(second);
    const [row] = rowsAnswer.parse(JSON.parse(text)).rows;
    expect(row?.matches).toBeUndefined();
    expect(row?.choices?.map(({ choice }) => choice)).not.toContain(
      "use_match",
    );

    const visible = await ask(readRows, path);
    const [shownRow] = rowsAnswer.parse(await visible.json()).rows;
    expect(shownRow?.matches?.map(({ id: person }) => person)).toEqual([
      first,
      second,
    ]);

    const saved = await ask(decide, `${id}/decisions`, {
      operationId: randomUUID(),
      planRevision: 1,
      row: 3,
      seenDecision: null,
      choice: "use_match",
      recordId: second,
    });

    expect(saved.status).toBe(200);
  });

  it("links a duplicate to a viewer who may see both records, and gives no source ID", async () => {
    const known = directory(s);
    known.add("Benedict", "ben@example.org");

    const { id } = await toReview(s, FILE, 1, COLUMNS, {
      name: "SiteStacker",
    });

    await s.commands.decideRow(s.caller(), {
      operationId: randomUUID(),
      importId: id,
      planRevision: 1,
      row: 3,
      seenDecision: null,
      choice: "add_as_new",
    });

    await pressConfirm(s, id, { planRevision: 1 });

    const job = createPeopleImportJob({
      owners: s.owners,
      sources: bindings.sources,
      access: s.ports.access,
      registry: REGISTRY,
    });

    await scan(s.world, s.planBox);
    await drain(s.world.work, job, s.planBox);

    const read = async () => {
      const response = await ask(readOutcomes, `${id}/outcomes?outcome=added`);
      const text = await response.text();
      expect(text).not.toContain(SECRET);

      return outcomesAnswer.parse(JSON.parse(text)).rows;
    };

    const rows = await read();
    expect(rows.map(({ row }) => row)).toEqual([2, 3]);
    expect(rows[0]?.duplicate).toBeUndefined();
    expect(rows[1]?.duplicate).toEqual({
      happened: "This may be a person who was already in Asym.",
      nextStep: "Look at both records",
      path: expect.stringMatching(/^\/duplicates\/[0-9a-f-]{36}$/) as unknown,
    });

    const open = await shown(id);
    expect(open.filing).toBe(false);

    s.answers.link = () => ({ sight: "hidden" });
    const closed = await read();
    expect(closed.map(({ duplicate }) => duplicate)).toEqual([
      undefined,
      undefined,
    ]);
    await expect(shown(id)).resolves.toEqual(open);
  });
});
