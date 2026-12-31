import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";

import {
  callerHeaders,
  offlineCaller,
  assignmentId,
  tenantId,
  userId,
} from "../../../../packages/api/tests/unit/offline-supabase";
import { GET as readImport } from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/route";
import {
  GET,
  PATCH,
} from "../../../../apps/admin/app/api/admin/data-tools/imports/[importId]/values/route";
import {
  SEARCH_HEADER,
  importAnswer,
  savedAnswer,
  valuesAnswer,
} from "../../../../packages/api/src/admin/imports-migration/import-answers";
import { runWithImportPorts } from "../../../../packages/api/src/admin/imports-migration/import-bindings";
import { refusalBody } from "../issue-2545/harness";
import { answerRpc } from "../issue-2552/harness";
import { checkRows } from "../issue-2557/harness";
import {
  cellWorld,
  checkedWith,
  FIELDS,
  matchedWith,
  stagedImport,
} from "../issue-2559/harness";

const PROFILE = "00000000-0000-4000-8000-000000000011";

async function prepared(content: string) {
  const s = await stagedImport(
    cellWorld(tenantId, PROFILE, { assignmentId, userId }),
  );

  s.offer([
    ...FIELDS,
    {
      key: "frequency",
      label: "Frequency",
      kind: "option",
      cardinality: "single",
      required: false,
      options: {
        allowsOpenValues: true,
        choices: [{ id: "freq_m", label: "Monthly" }],
      },
    },
  ]);
  offlineCaller(
    async (_url, request) =>
      await answerRpc(s.world.backend, { staffOf: tenantId }, request),
  );

  const record = await checkedWith(
    s,
    `Name,Frequency\n${content}`,
    matchedWith({}, ["name", "frequency"]),
  );

  const path = `http://localhost/api/admin/data-tools/imports/${record.id}/values`;

  const ask = async (
    route: typeof GET,
    request: NextRequest,
    hidden: boolean,
  ) =>
    await runWithImportPorts(
      {
        ...s.ports,
        later: () => {
          throw new Error("Saving a choice must not start a job");
        },
        hidesValues: async () => await Promise.resolve(hidden),
      },
      async () => await route(request),
    );

  const read = async (query = "column=2", search = "", hidden = false) =>
    await ask(
      GET,
      new NextRequest(`${path}?${query}`, {
        headers: {
          ...callerHeaders(),
          ...(search && { [SEARCH_HEADER]: encodeURIComponent(search) }),
        },
      }),
      hidden,
    );

  const save = async (
    row: number,
    optionId: string | null,
    revision = record.revision,
    hidden = false,
  ) =>
    await ask(
      PATCH,
      new NextRequest(path, {
        method: "PATCH",
        headers: { ...callerHeaders(), "content-type": "application/json" },
        body: JSON.stringify({
          row,
          optionId,
          column: 2,
          operationId: randomUUID(),
          expectedRevision: revision,
        }),
      }),
      hidden,
    );

  const reopen = async () =>
    importAnswer.parse(
      await (
        await ask(
          readImport,
          new NextRequest(path.slice(0, -"/values".length), {
            headers: callerHeaders(),
          }),
          false,
        )
      ).json(),
    );

  return { s, record, read, save, reopen };
}

describe("#2565 the Values routes", () => {
  it("shows one choice per group, saves a match and a blank, and applies them on the next check", async () => {
    const { s, record, read, save, reopen } = await prepared(
      "Ana,ΝΕΟΣ ΜΗΝΑΣ\nBen,ΝΕΟΣΜΗΝΑΣ\nCy,Other",
    );

    const response = await read();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(valuesAnswer.parse(await response.json())).toEqual({
      label: "Frequency",
      revision: record.revision,
      options: [{ id: "freq_m", label: "Monthly" }],
      nextAfterRow: null,
      values: [
        {
          row: 2,
          source: "ΝΕΟΣ ΜΗΝΑΣ",
          spellings: ["ΝΕΟΣΜΗΝΑΣ"],
          otherSpellings: 1,
          rows: 2,
          decided: false,
          optionId: null,
        },
        {
          row: 4,
          source: "Other",
          spellings: [],
          otherSpellings: 0,
          rows: 1,
          decided: false,
          optionId: null,
        },
      ],
    });

    const saved = savedAnswer.parse(await (await save(2, "freq_m")).json());

    expect((await reopen()).prepared).toMatchObject({ hasValueChoices: true });

    const omitted = savedAnswer.parse(
      await (await save(4, null, saved.revision)).json(),
    );

    expect(
      valuesAnswer.parse(await (await read()).json()).values,
    ).toMatchObject([
      { row: 2, decided: true, optionId: "freq_m" },
      { row: 4, decided: true, optionId: null },
    ]);

    const checked = await checkRows(s, {
      operationId: randomUUID(),
      importId: record.id,
      expectedRevision: omitted.revision,
    });

    expect(checked.plan).toMatchObject({ new: 3, needsFixing: 0 });
    expect(s.matched.map(({ values }) => values)).toEqual([
      [
        { field: "name", value: "Ana" },
        { field: "frequency", value: "freq_m" },
      ],
      [
        { field: "name", value: "Ben" },
        { field: "frequency", value: "freq_m" },
      ],
      [{ field: "name", value: "Cy" }],
    ]);
  });

  it("keeps search out of URLs and refuses a hidden read, a hidden save and a fabricated ID", async () => {
    const { read, save, record } = await prepared("Ana,Weekly\nBen,Other");

    for (const response of [
      await read("column=2&search=Weekly"),
      await read("column=2&extra=1"),
      await save(2, "made-up"),
    ]) {
      expect(refusalBody.parse(await response.json()).code).toBe(
        "request_refused",
      );
    }

    for (const response of [
      await read("column=2", "", true),
      await save(2, "freq_m", record.revision, true),
    ]) {
      expect(refusalBody.parse(await response.json()).code).toBe(
        "access_refused",
      );
    }

    expect(
      valuesAnswer.parse(await (await read("column=2", "week")).json()).values,
    ).toMatchObject([
      { row: 2, source: "Weekly", rows: 1, decided: false, optionId: null },
    ]);
  });

  it("pages by the first row in each group with counts across the whole file", async () => {
    const content = Array.from(
      { length: 51 },
      (_, index) => `Person,Code${index}`,
    ).join("\n");

    const { read } = await prepared(`${content}\nLast,CODE-0`);
    const first = valuesAnswer.parse(await (await read()).json());
    expect(first.values).toHaveLength(50);
    expect(first.values[0]).toMatchObject({ row: 2, rows: 2 });
    expect(first.nextAfterRow).toBe(51);

    const last = valuesAnswer.parse(
      await (await read("column=2&afterRow=51")).json(),
    );

    expect(last.values).toMatchObject([
      { row: 52, source: "Code50", rows: 1, decided: false, optionId: null },
    ]);
    expect(last.nextAfterRow).toBeNull();
  });

  it("pages spellings past one hundred through spellingAfter and rejects invalid offsets", async () => {
    const content = [
      "Ana,1.5",
      ...Array.from(
        { length: 100 },
        (_value, index) => `Ben,15${"!".repeat(index + 1)}`,
      ),
      "Cy,15",
    ].join("\n");

    const { read } = await prepared(content);
    const first = valuesAnswer.parse(await (await read()).json());
    expect(first.values[0]?.otherSpellings).toBe(101);
    expect(first.values[0]?.spellings).toHaveLength(100);

    const next = valuesAnswer.parse(
      await (await read("column=2&afterRow=1&spellingAfter=100")).json(),
    );

    expect(next.values).toHaveLength(1);
    expect(next.values[0]?.spellings).toEqual(["15"]);
    expect(next.nextAfterRow).toBeNull();

    for (const bad of [
      "column=2&spellingAfter=",
      "column=2&spellingAfter=-1",
    ]) {
      expect(refusalBody.parse(await (await read(bad)).json()).code).toBe(
        "request_refused",
      );
    }
  });
});
