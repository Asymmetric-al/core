import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import type { z } from "zod";

import type { Json } from "@asym/database/types";

import {
  callerHeaders,
  offlineCaller,
  assignmentId,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { POST as sendColumns } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/columns/route";
import { GET as readFileStart } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/file/route";
import { POST as checkRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/plan/route";
import { GET as readProblems } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/problems/route";
import { GET as readRows } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/rows/route";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import {
  fileStartAnswer,
  importAnswer,
  rowsAnswer,
  savedAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { createImportPlanJob } from "../../../../packages/api/src/admin/imports-migration/import-plan-job";
import { recordedTelemetry, refusalBody } from "../issue-2545/harness";
import { drain } from "../issue-2547/harness";
import { answerRpc, REGISTRY } from "../issue-2552/harness";
import type { Stage } from "../issue-2557/harness";
import {
  CARD,
  cellWorld,
  checkedWith,
  columnsOf,
  FIELD_BY_COLUMN,
  matchedWith,
  sourceFor,
  READY,
  stagedImport,
  withoutIds,
} from "./harness";
import type { Rules } from "./harness";
import { NEVER_ISSUED_SSN } from "./values";

const PROFILE = "00000000-0000-4000-8000-000000000011";
const REASON = "Order numbers of the bookshop";
const OTHER_SSN = "901-23-4567";

const FILE = [
  "Contact ID,Name,Birthday,Phone,ZIP,Gets mail,Reference,SSN,Shoe size",
  `00123,Ana Reyes,25/12/1999,555 010 0199,02134,Yes,${CARD},${OTHER_SSN},38`,
  `456,Ben Okoro,1998,555 010 0142,00501,No,${NEVER_ISSUED_SSN},${OTHER_SSN},41,${CARD}`,
  "00789,Cora Lindqvist,03/04/2019,555 010 0111,30301,No,A-3,,39",
].join("\n");

const FIELDS_OF_FILE = [...FIELD_BY_COLUMN, null, null];
const SECRETS = [CARD, NEVER_ISSUED_SSN, OTHER_SSN];

type Route = (request: NextRequest) => Promise<Response>;

const at = (path: string) =>
  `http://localhost/api/admin/data-tools/imports/${path}`;

const get = (path: string) =>
  new NextRequest(at(path), { headers: callerHeaders() });

const post = (path: string, body: Json) =>
  new NextRequest(at(path), {
    method: "POST",
    headers: { ...callerHeaders(), "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const withRules = (rules: Readonly<Record<number, Rules>>) =>
  matchedWith(rules, FIELDS_OF_FILE);

describe("#2559 the routes", () => {
  let s: Stage;
  let hidden: boolean;
  let answers: string[];
  let waiting: (() => Promise<boolean>)[];
  let telemetry: ReturnType<typeof recordedTelemetry>;
  let imported: Awaited<ReturnType<typeof columnsOf>>;

  beforeEach(async () => {
    s = await stagedImport(
      cellWorld(tenantId, PROFILE, { assignmentId, userId }),
    );
    hidden = false;
    answers = [];
    waiting = [];
    offlineCaller(
      async (_url, request) =>
        await answerRpc(s.world.backend, { staffOf: tenantId }, request),
    );
    imported = await columnsOf(s, FILE);
    telemetry = recordedTelemetry();
  });

  const ask = async (route: Route, request: NextRequest) => {
    const response = await runWithImportPorts(
      {
        ...s.ports,
        hidesValues: async () => await Promise.resolve(hidden),
        later: (task: () => Promise<boolean>) => {
          waiting.push(task);
        },
        dispatch: s.planBox.dispatcher,
      },
      async () => await route(request),
    );

    answers.push(await response.clone().text());

    return response;
  };

  const read = async <Schema extends z.ZodType>(
    route: Route,
    request: NextRequest,
    schema: Schema,
  ): Promise<z.output<Schema>> =>
    schema.parse(await (await ask(route, request)).json());

  const send = async (columns: Json[]) =>
    await ask(
      sendColumns,
      post(`${imported.id}/columns`, {
        operationId: randomUUID(),
        expectedRevision: imported.revision,
        columns,
        ...sourceFor(columns),
      }),
    );

  const shown = async () =>
    await read(readImport, get(imported.id), importAnswer);

  it("carry no value of a refused or doubtful column in an answer, log, trace, error, payload or step", async () => {
    const { prepared, revision: shownRevision } = await shown();

    expect(prepared?.mapping?.columns[6]?.doubt?.happened).toBe(
      "Rows 2 and 3 hold values that look like card or Social Security numbers.",
    );
    await ask(
      readFileStart,
      get(
        `${imported.id}/file?separator=%2C&expectedRevision=${shownRevision}&fileId=${prepared?.file?.id}`,
      ),
    );

    const refused = await send(
      withRules({ ...READY, 7: { override: { reason: `Is ${CARD}` } } }),
    );

    expect(refusalBody.parse(await refused.json())).toMatchObject({
      code: "reason_not_usable",
    });
    await send(withRules(READY));
    await send(withRules({ ...READY, 3: { blankTokens: [CARD] } }));

    const { revision } = savedAnswer.parse(
      await (
        await send(matchedWith(READY, FIELDS_OF_FILE.with(6, null)))
      ).json(),
    );

    await ask(
      checkRows,
      post(`${imported.id}/plan`, {
        operationId: randomUUID(),
        expectedRevision: revision,
      }),
    );
    await Promise.all(waiting.map(async (task) => await task()));
    await drain(
      s.world.work,
      createImportPlanJob({
        owners: s.owners,
        match: s.match,
        access: s.ports.access,
        registry: REGISTRY,
        telemetry: telemetry.ports,
      }),
      s.planBox,
    );

    const { plan } = await shown();
    expect(plan).toMatchObject({ rows: 3, new: 2, needsFixing: 1 });
    await ask(readProblems, get(`${imported.id}/problems`));

    const kept = JSON.stringify([
      answers,
      telemetry.emitted,
      s.planBox.events,
      s.matched,
      s.validated,
      await s.world.work.requests(),
      await s.world.work.leases(),
    ]);

    expect(kept).toContain("Lindqvist");

    for (const secret of SECRETS) {
      expect(kept).not.toContain(secret);
      expect(kept).not.toContain(secret.replaceAll(/[ -]/g, ""));
    }
  });

  it("keep the reason of an override out of logs and traces", async () => {
    await send(withRules({ ...READY, 7: { override: { reason: REASON } } }));

    const { prepared } = await shown();

    expect(prepared?.mapping?.columns[6]?.rules?.override).toMatchObject({
      reason: REASON,
      yours: true,
    });
    expect(JSON.stringify(telemetry.emitted)).not.toContain(REASON);
  });

  it("show no example, no reason and no name of a left-out column while values are hidden", async () => {
    imported = await columnsOf(s, FILE.replace(`,41,${CARD}`, ",41"));

    const open = await shown();

    expect(
      open.prepared?.mapping?.columns[2]?.dates?.choices.map(
        ({ cell }) => cell,
      ),
    ).toEqual(["03/04/2019", "03/04/2019"]);
    await send(withRules({ ...READY, 7: { override: { reason: REASON } } }));
    hidden = true;
    answers = [];

    const { prepared, revision: shownRevision } = await shown();
    const columns = prepared?.mapping?.columns ?? [];

    expect(columns[2]?.dates?.choices).toEqual([
      {
        format: "day_first",
        label: "Day first",
        cell: null,
        reads: null,
        unread: 0,
      },
      {
        format: "month_first",
        label: "Month first",
        cell: null,
        reads: null,
        unread: 1,
      },
    ]);
    expect(columns[6]?.rules?.override).toMatchObject({ reason: null });
    await read(
      readFileStart,
      get(
        `${imported.id}/file?separator=%2C&expectedRevision=${shownRevision}&fileId=${prepared?.file?.id}`,
      ),
      fileStartAnswer,
    );

    const sent = withoutIds(answers.join("\n"));

    for (const value of ["2019", REASON, "Shoe size", "Reyes", ...SECRETS]) {
      expect(sent).not.toContain(value);
    }
  });

  it("name the column to take out by its number while values are hidden", async () => {
    const { id } = await checkedWith(
      s,
      "Name,SSN\nAna",
      matchedWith({}, ["name", null]),
    );

    const nextStepOf = async () => {
      const { rows } = await read(
        readRows,
        get(`${id}/rows?planRevision=1&group=needs_fixing`),
        rowsAnswer,
      );

      return rows[0]?.problems[0]?.nextStep;
    };

    await expect(nextStepOf()).resolves.toMatch(/^Take SSN out/u);
    hidden = true;
    await expect(nextStepOf()).resolves.toMatch(/^Take Column 2 out/u);
  });
});
