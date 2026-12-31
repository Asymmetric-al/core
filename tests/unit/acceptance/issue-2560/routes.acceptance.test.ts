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
import { CARD, cellWorld, STAMPED, STAMPED_DAY } from "../issue-2559/harness";
import {
  columnsStage,
  LEAVE_OUT,
  named,
  OTHER_COLUMNS,
  PERSON,
} from "./harness";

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
      cellWorld(tenantId, PROFILE, { assignmentId, userId }),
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

    const { prepared, revision, overrides } = importAnswer.parse(
      JSON.parse(text),
    );

    return {
      text,
      revision,
      overrides,
      columns: prepared?.mapping?.columns ?? [],
    };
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
    ]);
    expect(text).not.toMatch(/score|confidence|similarity|percent/iu);
  });

  it.each(["no_mail", "flag_55219"])(
    "protect the exact restriction %s even when the field is withheld",
    async (key) => {
      s.offer(
        PERSON.map((field) =>
          field.kind === "restriction" ? { ...field, key } : field,
        ),
      );
      s.answers.mayEdit = (field) => field !== key;
      imported = await named(
        s,
        `first_name,last_name,${key},Notes\nAna,Reyes,03/04/2019,Choir`,
      );
      const { columns, text } = await shown();

      expect(columns[2]).toMatchObject({
        restriction: null,
        proposed: null,
        field: null,
        examples: [],
      });
      expect(text).not.toContain(key);
      expect(text).not.toMatch(/No mail|03\/04\/2019/iu);

      const response = await send([
        ...OTHER_COLUMNS.slice(0, 2),
        { column: 3, field: null, reason: "cannot_edit" },
        { column: 4, ...LEAVE_OUT },
      ]);

      expect(response.status).toBe(409);
      expect(refusedNames.parse(await response.json())).toMatchObject({
        code: "restriction_required",
        present: { columns: [3] },
      });
      expect((await shown()).revision).toBe(imported.revision);
    },
  );

  it.each([true, false])(
    "keep a withheld destination private on a stale pick (required %s)",
    async (required) => {
      s.offer(
        PERSON.map((field) =>
          field.kind === "restriction" ? { ...field, required } : field,
        ),
      );
      imported = await named(s, "first_name,last_name,Notes\nAna,Reyes,Choir");
      s.answers.mayEdit = (field) => field !== "no_mail";
      const { text, columns } = await shown();

      expect(columns[2]?.restriction).toBeUndefined();

      const response = await send([
        ...OTHER_COLUMNS.slice(0, 2),
        { column: 3, field: "no_mail", chosen: true },
      ]);

      expect(response.status).toBe(409);
      expect(text).not.toMatch(/No mail|no_mail/iu);
      await expect(response.text()).resolves.not.toMatch(/No mail|no_mail/iu);
    },
  );

  it("withdraw a stale suggestion without locking the source column", async () => {
    imported = await named(s, "first_name,last_name,No mails\nAna,Reyes,yes");
    expect((await shown()).columns[2]?.proposed).toBe("no_mail");
    s.answers.mayEdit = (field) => field !== "no_mail";
    const { text, columns } = await shown();

    expect(text).not.toContain("no_mail");
    expect(columns[2]?.proposed).toBeNull();
    expect(columns[2]?.restriction).toBeUndefined();

    const response = await send([
      ...OTHER_COLUMNS.slice(0, 2),
      { column: 3, ...LEAVE_OUT },
    ]);

    expect(response.status).toBe(200);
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
    ]);
    expect(columns.flatMap(({ examples }) => examples)).toEqual([]);

    for (const word of [...HEADINGS, ...CELLS]) {
      expect(text).not.toContain(word);
    }
  });

  it("hides typed blank words and keeps them unchanged when saving with values hidden", async () => {
    const columnsWith = (blankTokens: string[]) => [
      { column: 1, field: "first_name", rules: { blankTokens } },
      ...OTHER_COLUMNS.slice(1),
    ];

    const tokens = ["N/A", "John Doe Secret", "No", "-"];
    expect((await send(columnsWith(tokens))).status).toBe(200);
    imported = await storedImport(s, imported.id);
    hidden = true;
    const masked = await shown();

    expect.soft(masked.text).not.toContain("John Doe Secret");
    expect.soft(masked.columns[0]?.rules?.blankTokens).toEqual(["N/A", "-"]);
    expect((await send(columnsWith(["N/A", "-"]))).status).toBe(200);
    hidden = false;
    expect((await shown()).columns[0]?.rules?.blankTokens).toEqual(tokens);
  });

  it("counts offered blanks without case against the limit of twenty", async () => {
    const columnsWith = (blankTokens: string[]) => [
      { column: 1, field: "first_name", rules: { blankTokens } },
      ...OTHER_COLUMNS.slice(1),
    ];

    const tokens = [
      "n/a",
      ...Array.from({ length: 19 }, (_, i) => `private${i}`),
    ];

    expect((await send(columnsWith(tokens))).status).toBe(200);
    imported = await storedImport(s, imported.id);
    hidden = true;
    expect
      .soft((await shown()).columns[0]?.rules?.blankTokens)
      .toEqual(["n/a"]);
    expect.soft((await send(columnsWith(["N/A"]))).status).toBe(200);
    imported = await storedImport(s, imported.id);
    expect((await send(columnsWith(["N/A", "-"]))).ok).toBe(false);
    hidden = false;
    expect((await shown()).columns[0]?.rules?.blankTokens).toEqual(tokens);
  });

  it("drops a hidden unsafe blank when the saved field becomes a restriction", async () => {
    s.offer(
      PERSON.map((field) =>
        field.key === "no_mail" ? { ...field, kind: "yes_no" } : field,
      ),
    );
    imported = await named(s, "first_name,last_name,Preference\nAna,Reyes,oui");

    const columnsWith = (blankTokens: string[]) => [
      ...OTHER_COLUMNS.slice(0, 2),
      { column: 3, field: "no_mail", chosen: true, rules: { blankTokens } },
    ];

    expect((await send(columnsWith(["No", "oui"]))).status).toBe(200);
    imported = await storedImport(s, imported.id);
    s.offer(PERSON);
    hidden = true;
    expect((await shown()).columns[2]?.rules?.blankTokens).toEqual(["No"]);
    expect((await send(columnsWith(["No", "oui"]))).status).toBe(409);
    expect((await send(columnsWith(["No"]))).status).toBe(200);
    hidden = false;
    expect((await shown()).columns[2]?.rules?.blankTokens).toEqual(["No"]);
  });

  it("hide a confirmed restriction if the edit right ends and reject a stale replacement", async () => {
    imported = await named(
      s,
      "first_name,last_name,Preference\nAna,Reyes,Private",
    );
    const names = OTHER_COLUMNS.slice(0, 2);

    const accepted = await send([
      ...names,
      { column: 3, field: "no_mail", chosen: true },
    ]);

    expect(accepted.status).toBe(200);
    imported = await storedImport(s, imported.id);
    s.answers.mayEdit = (field) => field !== "no_mail";
    const { columns, text } = await shown();

    expect(columns[2]).toMatchObject({
      restriction: null,
      field: null,
      examples: [],
    });
    expect(text).not.toMatch(/Preference|Private|no_mail|No mail/iu);
    const response = await send([...names, { column: 3, field: "email" }]);

    expect(response.status).toBe(409);
    await expect(response.text()).resolves.not.toMatch(
      /Preference|Private|no_mail|No mail/iu,
    );
    expect((await shown()).revision).toBe(imported.revision);
  });

  it("withhold a restriction heading and reason in the override list when access changes", async () => {
    imported = await named(
      s,
      `first_name,last_name,Preference,Group\nAna,Reyes,${CARD},${CARD}`,
    );
    const reason = "Our private preference codes";
    const other = "Our group codes";

    const accepted = await send([
      ...OTHER_COLUMNS.slice(0, 2),
      {
        column: 3,
        field: "no_mail",
        chosen: true,
        rules: { override: { reason } },
      },
      {
        column: 4,
        field: "cf_blood_type",
        chosen: true,
        rules: { override: { reason: other } },
      },
    ]);

    expect(accepted.status).toBe(200);

    const visible = {
      column: 3,
      header: "Preference",
      reason,
      at: STAMPED,
      day: STAMPED_DAY,
      yours: true,
    };

    const ordinary = { ...visible, column: 4, header: "Group", reason: other };
    const withheld = { ...visible, header: null, reason: null };
    expect((await shown()).overrides).toEqual([visible, ordinary]);
    s.answers.mayEdit = (field) => field !== "no_mail";
    const { text, columns, overrides } = await shown();

    expect(columns[2]?.restriction).toBeNull();
    expect(overrides).toEqual([withheld, ordinary]);
    expect(text).not.toMatch(/Preference|no_mail|No mail/iu);
    s.answers.mayEdit = undefined;
    hidden = true;
    expect((await shown()).overrides).toEqual([
      withheld,
      { ...withheld, column: 4 },
    ]);
    hidden = false;
    expect((await shown()).overrides).toEqual([visible, ordinary]);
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
